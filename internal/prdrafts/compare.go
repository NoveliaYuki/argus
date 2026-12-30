package prdrafts

// Changing a draft's base and compare, and its commits: the
// endpoints that read a configured local clone (git.go), and the draft's
// optional commits.json for drafts without a clone.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"agentmonitor/internal/redact"
)

// The optional commits file of a draft.
const (
	CommitsName    = "commits.json"
	MaxCommitsSize = 256 << 10
	CommitsFormat  = "pr-draft-commits/1"
)

// RefsReply is what GET /api/prdrafts/draft/{id}/refs returns: what the
// base and compare pickers offer.
type RefsReply struct {
	// Configured: prDrafts.repos names a clone of the draft's repository.
	Configured bool `json:"configured"`
	// Clone: that clone can be read (Problem says why not).
	Clone   bool   `json:"clone"`
	Problem string `json:"problem"`
	Repo    string `json:"repo"`
	// Base and Head are the draft's own.
	Base string   `json:"base"`
	Head string   `json:"head"`
	Refs []GitRef `json:"refs"`
	// More counts branches and tags left out beyond 1000.
	More   int         `json:"more"`
	Recent []GitCommit `json:"recent"`
}

// Side is one end of a comparison.
type Side struct {
	// Asked is what the page asked for ("" for the draft's own).
	Asked string `json:"asked"`
	// Name is what was compared (redacted), ID its commit.
	Name string `json:"name"`
	ID   string `json:"id"`
	// Kind says where the draft's own was found: "remote" (its
	// remote-tracking branch, preferred), "local" or "commit"; "" when
	// picked by hand.
	Kind string `json:"kind,omitempty"`
	// Note says when the draft's own branch had no remote-tracking branch
	// in the clone, or was not there at all, and what is used instead.
	Note string `json:"note,omitempty"`
}

// CompareReply is what GET /api/prdrafts/draft/{id}/compare returns.
type CompareReply struct {
	Configured bool `json:"configured"`
	Clone      bool `json:"clone"`
	// Problem: the comparison cannot be made; Which names the side at
	// fault ("base" or "compare") when it is one of them.
	Problem string `json:"problem"`
	Which   string `json:"which,omitempty"`
	// Default: both sides are the draft's own; the page then shows the
	// draft's diff.patch, and Diff is not computed.
	Default   bool   `json:"default"`
	Base      *Side  `json:"base"`
	Compare   *Side  `json:"compare"`
	MergeBase string `json:"mergeBase"`
	// Unrelated: the two have no common ancestor; Diff is then from base
	// to compare directly.
	Unrelated bool `json:"unrelated"`
	// Switch, with Unrelated: a side is a local branch whose
	// remote-tracking namesake does share history with the other side.
	Switch *Switch `json:"switch,omitempty"`
	Diff   *Diff   `json:"diff"`
	// Commits of base..compare, newest first (at most MaxCommits; Total
	// counts all, Capped says some are left out).
	Commits []GitCommit `json:"commits"`
	Total   int         `json:"total"`
	Capped  bool        `json:"capped"`
	// CommitsFrom: "clone", "draft" (its commits.json) or "none";
	// CommitsNote says why there are none or what is wrong with the file.
	CommitsFrom string `json:"commitsFrom"`
	CommitsNote string `json:"commitsNote,omitempty"`
}

// CommitReply is what GET /api/prdrafts/draft/{id}/commit/{sha} returns:
// one commit and its own changes (against its first parent).
type CommitReply struct {
	Commit GitCommit `json:"commit"`
	Diff   Diff      `json:"diff"`
}

// compareCache keeps recent comparisons: the commits of two ids never
// change, so a result is reused until it is pushed out.
type compareCache struct {
	mu sync.Mutex
	m  map[string]any
	k  []string
}

func (c *compareCache) get(key string) (any, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	v, ok := c.m[key]
	return v, ok
}

func (c *compareCache) put(key string, v any) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.m == nil {
		c.m = map[string]any{}
	}
	if _, ok := c.m[key]; !ok {
		c.k = append(c.k, key)
	}
	c.m[key] = v
	for len(c.k) > 16 {
		delete(c.m, c.k[0])
		c.k = c.k[1:]
	}
}

func (s *Service) cache() *compareCache { return &s.compared }

func noCloneNote(repo string) string {
	return fmt.Sprintf("No local clone of %s is configured: add it to prDrafts.repos in the configuration file to change the base and compare and to list the commits.", repo)
}

// cloneFor returns the configured clone of a draft's repository.
func (s *Service) cloneFor(d Summary) (clone, bool) {
	dir, ok := s.opts.Repos[d.Repo]
	if !ok || dir == "" {
		return clone{}, false
	}
	return clone{dir: filepath.Clean(dir)}, true
}

func problemText(err error) string {
	var g gitProblem
	if errors.As(err, &g) {
		return strings.ToUpper(string(g[:1])) + string(g[1:]) + "."
	}
	return "Git could not read the clone."
}

// Refs lists what the pickers offer for a draft.
func (s *Service) Refs(ctx context.Context, id string) (RefsReply, error) {
	d, err := s.Get(id)
	if err != nil {
		return RefsReply{}, err
	}
	r := RefsReply{Repo: d.Draft.Repo, Base: d.Draft.Base, Head: d.Draft.Head, Refs: []GitRef{}, Recent: []GitCommit{}}
	if !d.Draft.Readable {
		r.Problem = "This draft cannot be read."
		return r, nil
	}
	c, ok := s.cloneFor(d.Draft)
	if !ok {
		r.Problem = noCloneNote(d.Draft.Repo)
		return r, nil
	}
	r.Configured = true
	refs, more, recent, err := c.refs(ctx)
	if err != nil {
		r.Problem = problemText(err)
		return r, nil
	}
	r.Clone, r.Refs, r.More, r.Recent = true, refs, more, recent
	return r, nil
}

// candidate is one place to look for a draft's own branch: ref is what git
// is asked for, name what the page shows.
type candidate struct {
	ref, name string
	kind      string // "remote", "local" or "commit"
}

// ownCandidates are the places of a draft's branch, best first:
// its remote-tracking branches (the remotes of remotes, in
// order), then the local branch, then (for compare) the draft's commit.
func ownCandidates(remotes []string, branch, commit string) []candidate {
	var out []candidate
	for _, r := range remotes {
		out = append(out, candidate{ref: "refs/remotes/" + r + "/" + branch, name: r + "/" + branch, kind: "remote"})
	}
	out = append(out, candidate{ref: "refs/heads/" + branch, name: branch, kind: "local"})
	if commit != "" {
		out = append(out, candidate{ref: commit, name: commit, kind: "commit"})
	}
	return out
}

// resolveSide finds the commit of one side: the name asked for, or the
// draft's own branch (with stand-ins when the clone does not have it).
func resolveSide(ctx context.Context, c clone, which, asked, own string, cands []candidate) (*Side, string, error) {
	side := &Side{Asked: redact.Line(asked, maxRefText)}
	if asked != "" {
		problem, err := resolveAsked(ctx, c, side, which, asked)
		return side, problem, err
	}
	cand, id, err := c.first(ctx, cands)
	if err != nil {
		return side, "", err
	}
	if id == "" {
		return side, fmt.Sprintf("The draft's %s %q is not in the clone.", which, redact.Line(own, 80)), nil
	}
	side.Name, side.ID, side.Kind = redact.Line(cand.name, maxRefText), id, cand.kind
	side.Note = standInNote(cand, which, own)
	return side, "", nil
}

// first is the first of the candidates that the clone has, and its commit; ""
// when it has none of them.
func (c clone) first(ctx context.Context, cands []candidate) (candidate, string, error) {
	for _, cand := range cands {
		if !RefOK(cand.ref) {
			continue
		}
		id, found, err := c.resolve(ctx, cand.ref)
		if err != nil {
			return candidate{}, "", err
		}
		if found {
			return cand, id, nil
		}
	}
	return candidate{}, "", nil
}

// resolveAsked sets side from the name the page asked for, or returns what is
// wrong with it.
func resolveAsked(ctx context.Context, c clone, side *Side, which, asked string) (string, error) {
	if !RefOK(asked) {
		return fmt.Sprintf("The %s %q is not a branch, tag or commit name.", which, redact.Line(asked, 80)), nil
	}
	id, found, err := c.resolve(ctx, asked)
	if err != nil {
		return "", err
	}
	if !found {
		return fmt.Sprintf("There is no branch, tag or commit %q in the clone (%s).", redact.Line(asked, 80), which), nil
	}
	side.Name, side.ID = redact.Line(asked, maxRefText), id
	return "", nil
}

// standInNote says what is used instead of the draft's own branch, "" for its
// remote-tracking branch.
func standInNote(cand candidate, which, own string) string {
	switch cand.kind {
	case "local":
		return fmt.Sprintf("The clone has no remote-tracking branch of the draft's %s %q; its local branch is used.", which, redact.Line(own, 80))
	case "commit":
		return fmt.Sprintf("The draft's %s %q is not in the clone; its commit %s is used.", which, redact.Line(own, 80), shortID(cand.name))
	}
	return ""
}

// Switch offers to compare with the remote-tracking branch of the same
// name instead of a local branch that shares no history with the other
// side.
type Switch struct {
	Which string `json:"which"` // "base" or "compare"
	From  string `json:"from"`  // the local branch
	To    string `json:"to"`    // the remote-tracking branch to pick
}

// findSwitch looks, for two sides without a common ancestor, for a side
// that is a local branch whose remote-tracking namesake does share
// history with the other side.
func findSwitch(ctx context.Context, c clone, remotes []string, base, cmp *Side) (*Switch, error) {
	for _, s := range []struct {
		which       string
		side, other *Side
	}{{"base", base, cmp}, {"compare", cmp, base}} {
		local, err := isLocalBranch(ctx, c, s.side)
		if err != nil {
			return nil, err
		}
		if !local {
			continue
		}
		to, err := relatedNamesake(ctx, c, remotes, s.side, s.other)
		if err != nil {
			return nil, err
		}
		if to != "" {
			return &Switch{Which: s.which, From: s.side.Name, To: to}, nil
		}
	}
	return nil, nil
}

// isLocalBranch reports whether the side is the local branch of its name,
// whether it stands in for the draft's own or was picked by hand.
func isLocalBranch(ctx context.Context, c clone, side *Side) (bool, error) {
	if side.Kind != "" || side.Asked == "" {
		return side.Kind == "local", nil
	}
	ref := "refs/heads/" + side.Name
	if !RefOK(ref) {
		return false, nil
	}
	id, found, err := c.resolve(ctx, ref)
	if err != nil {
		return false, err
	}
	return found && id == side.ID, nil
}

// relatedNamesake is the first remote-tracking branch of the side's name that
// is another commit and shares history with other; "" when there is none.
func relatedNamesake(ctx context.Context, c clone, remotes []string, side, other *Side) (string, error) {
	for _, r := range remotes {
		ref := "refs/remotes/" + r + "/" + side.Name
		if !RefOK(ref) {
			continue
		}
		id, found, err := c.resolve(ctx, ref)
		if err != nil {
			return "", err
		}
		if !found || id == side.ID {
			continue
		}
		if _, err := c.mergeBase(ctx, id, other.ID); err == nil {
			return r + "/" + side.Name, nil
		} else if !errors.Is(err, errNoCommonStart) {
			return "", err
		}
	}
	return "", nil
}

// comparison is one answer of the compare endpoint in the making.
type comparison struct {
	s       *Service
	id      string // the draft's
	draft   Summary
	clone   clone
	remotes []string
	reply   CompareReply
}

// Compare compares base and compare ("" for the draft's own) in the
// draft's clone: the merge base, the commits and, unless both are the
// draft's own, the diff (three dots, as GitHub does).
func (s *Service) Compare(ctx context.Context, id, baseQ, compareQ string) (CompareReply, error) {
	d, err := s.Get(id)
	if err != nil {
		return CompareReply{}, err
	}
	m := &comparison{s: s, id: id, draft: d.Draft}
	m.reply = CompareReply{Default: baseQ == "" && compareQ == "", Commits: []GitCommit{}}
	m.run(ctx, baseQ, compareQ)
	return m.reply, nil
}

func (m *comparison) run(ctx context.Context, baseQ, compareQ string) {
	if !m.draft.Readable {
		m.reply.Problem = "This draft cannot be read."
		return
	}
	c, ok := m.s.cloneFor(m.draft)
	if !ok {
		m.fallback()
		if !m.reply.Default {
			m.reply.Problem = noCloneNote(m.draft.Repo)
		}
		return
	}
	m.clone, m.reply.Configured = c, true
	remotes, err := c.remotes(ctx, m.draft.Repo)
	if err != nil {
		m.fail(err)
		return
	}
	m.remotes = remotes
	if m.sides(ctx, baseQ, compareQ) {
		m.changes(ctx)
	}
}

// fallback lists the draft's own commits (commits.json), for when the clone
// gives none.
func (m *comparison) fallback() {
	r := &m.reply
	r.Commits, r.CommitsFrom, r.CommitsNote = m.s.draftCommits(m.id)
	r.Total = len(r.Commits)
	if r.CommitsFrom == "draft" && r.Total > MaxCommits {
		r.Commits, r.Capped = r.Commits[:MaxCommits], true
	}
}

// fail reports that git could not do its part.
func (m *comparison) fail(err error) {
	m.reply.Problem = problemText(err)
	m.fallback()
}

// sides resolves base, then compare; false when there is nothing to compare.
func (m *comparison) sides(ctx context.Context, baseQ, compareQ string) bool {
	r, d := &m.reply, m.draft
	base, problem, err := resolveSide(ctx, m.clone, "base", baseQ, d.Base, ownCandidates(m.remotes, d.Base, ""))
	r.Base = base
	which := "base"
	if err == nil && problem == "" {
		which = "compare"
		r.Compare, problem, err = resolveSide(ctx, m.clone, which, compareQ, d.Head, ownCandidates(m.remotes, d.Head, d.Commit))
	}
	if err != nil {
		m.fail(err)
		return false
	}
	r.Clone = true
	if problem != "" {
		r.Problem, r.Which = problem, which
		if r.Default {
			m.fallback()
		}
		return false
	}
	return true
}

// changes adds what lies between the two sides.
func (m *comparison) changes(ctx context.Context) {
	r := &m.reply
	res, err := m.s.between(ctx, m.clone, r.Base.ID, r.Compare.ID, r.Default)
	if err != nil {
		m.fail(err)
		return
	}
	r.MergeBase, r.Unrelated, r.Diff = res.mb, res.unrelated, res.diff
	if res.unrelated {
		// Only an offer: when it cannot be worked out, there is none.
		r.Switch, _ = findSwitch(ctx, m.clone, m.remotes, r.Base, r.Compare)
	}
	r.Commits, r.Total, r.Capped, r.CommitsFrom = res.commits, res.total, res.total > len(res.commits), "clone"
}

// revRange is what lies between two commits, as cached.
type revRange struct {
	mb        string
	unrelated bool
	diff      *Diff
	commits   []GitCommit
	total     int
}

func (s *Service) between(ctx context.Context, c clone, base, head string, commitsOnly bool) (revRange, error) {
	key := base + ".." + head
	if commitsOnly {
		key += "/commits"
	}
	if v, ok := s.cache().get(key); ok {
		return v.(revRange), nil
	}
	res, err := readRange(ctx, c, base, head, commitsOnly)
	if err == nil {
		s.cache().put(key, res)
	}
	return res, err
}

func readRange(ctx context.Context, c clone, base, head string, commitsOnly bool) (revRange, error) {
	var res revRange
	mb, err := c.mergeBase(ctx, base, head)
	if errors.Is(err, errNoCommonStart) {
		res.unrelated, err = true, nil
	}
	if err != nil {
		return res, err
	}
	res.mb = mb
	res.commits, res.total, err = c.commits(ctx, base, head)
	if err != nil || commitsOnly {
		return res, err
	}
	from := res.mb
	if res.unrelated {
		from = base
	}
	diff, err := c.diff(ctx, from, head)
	res.diff = &diff
	return res, err
}

var shaRe = regexp.MustCompile(`^[0-9a-f]{7,64}$`)

// errNoCommit: the clone has no such commit (or there is no clone).
var errNoCommit = errors.New("no such commit")

// Commit reads one commit of the draft's clone and its own changes.
func (s *Service) Commit(ctx context.Context, id, sha string) (CommitReply, error) {
	d, err := s.Get(id)
	if err != nil {
		return CommitReply{}, err
	}
	c, ok := s.cloneFor(d.Draft)
	if !ok || !d.Draft.Readable || !shaRe.MatchString(sha) {
		return CommitReply{}, errNoCommit
	}
	full, found, err := c.resolve(ctx, sha)
	if err != nil {
		return CommitReply{}, err
	}
	if !found {
		return CommitReply{}, errNoCommit
	}
	key := "commit/" + full
	if v, ok := s.cache().get(key); ok {
		return v.(CommitReply), nil
	}
	info, err := c.commit(ctx, full)
	if err != nil {
		return CommitReply{}, err
	}
	parent := ""
	if len(info.Parents) > 0 {
		parent = info.Parents[0]
	}
	diff, err := c.diff(ctx, parent, full)
	if err != nil {
		return CommitReply{}, err
	}
	out := CommitReply{Commit: info, Diff: diff}
	s.cache().put(key, out)
	return out, nil
}

// draftCommits reads the draft's optional commits.json: the commits and
// "draft", or none, "none" and a note saying why or how to get them.
func (s *Service) draftCommits(id string) ([]GitCommit, string, string) {
	const how = "This draft has no commits.json. Configure a local clone of its repository (prDrafts.repos) to list the commits, or have the draft's writer add commits.json."
	if s.opts.Dir == "" && id == SampleID {
		return sampleCommits(s.started), "draft", ""
	}
	if s.opts.Dir == "" || !ValidID(id) {
		return []GitCommit{}, "none", how
	}
	data, err := readLimited(filepath.Join(s.opts.Dir, id), CommitsName, MaxCommitsSize)
	if err != nil {
		var p problemError
		if errors.As(err, &p) && strings.HasSuffix(string(p), " is missing") {
			return []GitCommit{}, "none", how
		}
		return []GitCommit{}, "none", "The commits cannot be shown: " + Problem(err) + "."
	}
	list, err := ParseCommits(data)
	if err != nil {
		return []GitCommit{}, "none", "The commits cannot be shown: " + Problem(err) + "."
	}
	return list, "draft", ""
}

// commitEntry is one commit as commits.json writes it.
type commitEntry struct {
	ID      *string `json:"id"`
	Subject *string `json:"subject"`
	Author  *string `json:"author"`
	Date    *string `json:"date"`
	Body    *string `json:"body"`
}

// ParseCommits checks a commits.json and returns its commits, newest
// first, redacted. Unknown fields are ignored, as in draft.json.
func ParseCommits(data []byte) ([]GitCommit, error) {
	entries, err := decodeCommits(data)
	if err != nil {
		return nil, err
	}
	list := make([]GitCommit, 0, len(entries))
	for i, e := range entries {
		c, err := e.commit(i + 1)
		if err != nil {
			return nil, err
		}
		list = append(list, c)
	}
	sortCommits(list)
	return list, nil
}

// decodeCommits checks the file as a whole and returns its entries.
func decodeCommits(data []byte) ([]commitEntry, error) {
	if !utf8.Valid(data) {
		return nil, problemError("commits.json is not valid UTF-8 text")
	}
	var f struct {
		Format  *string       `json:"format"`
		Commits []commitEntry `json:"commits"`
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	if err := dec.Decode(&f); err != nil {
		return nil, problemf("commits.json is not valid JSON: %s", jsonProblem(data, err))
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, problemError("commits.json has more than one JSON value")
	}
	if f.Format == nil || *f.Format != CommitsFormat {
		return nil, problemf("commits.json needs \"format\": %q", CommitsFormat)
	}
	if f.Commits == nil {
		return nil, problemError("commits.json has no \"commits\" list")
	}
	return f.Commits, nil
}

// check refuses the n-th entry when a required field is missing or wrong, and
// returns its time.
func (e commitEntry) check(n int) (time.Time, error) {
	var none time.Time
	switch {
	case e.ID == nil || !commitRe.MatchString(*e.ID):
		return none, problemf("commit %d in commits.json has no \"id\" of 7 to 64 hexadecimal digits", n)
	case e.Subject == nil || strings.TrimSpace(*e.Subject) == "" || strings.ContainsAny(*e.Subject, "\r\n"):
		return none, problemf("commit %d in commits.json needs a \"subject\" of one line", n)
	case e.Author == nil || strings.TrimSpace(*e.Author) == "":
		return none, problemf("commit %d in commits.json has no \"author\"", n)
	case e.Date == nil:
		return none, problemf("commit %d in commits.json has no \"date\"", n)
	}
	t, err := time.Parse(time.RFC3339, *e.Date)
	if err != nil {
		return none, problemf("the \"date\" of commit %d in commits.json is not an RFC 3339 time", n)
	}
	return t.UTC(), nil
}

func (e commitEntry) commit(n int) (GitCommit, error) {
	t, err := e.check(n)
	if err != nil {
		return GitCommit{}, err
	}
	id := strings.ToLower(*e.ID)
	c := GitCommit{ID: id, Short: shortID(id), Subject: redact.Line(*e.Subject, 400), Author: redact.Line(*e.Author, 200), Date: &t}
	if e.Body != nil {
		body := strings.TrimSpace(strings.ReplaceAll(*e.Body, "\r\n", "\n"))
		if utf8.RuneCountInString(body) > maxBodyRunes {
			body = string([]rune(body)[:maxBodyRunes-1]) + "…"
		}
		c.Body = redact.String(body)
	}
	if len(id) > 12 {
		// A full id would be masked as random text; the page shows the short
		// one only.
		c.ID = id[:12]
	}
	return c, nil
}

// sortCommits puts the newest first; equal times keep the file's order.
func sortCommits(list []GitCommit) {
	for i := 1; i < len(list); i++ {
		for j := i; j > 0 && list[j].Date.After(*list[j-1].Date); j-- {
			list[j], list[j-1] = list[j-1], list[j]
		}
	}
}

// sampleCommits are the built-in sample draft's invented commits.
func sampleCommits(started time.Time) []GitCommit {
	at := func(h int) *time.Time { t := started.Add(-time.Duration(h) * time.Hour).UTC(); return &t }
	return []GitCommit{
		{ID: "5a1e3c9", Short: "5a1e3c9", Subject: "docs: describe the new settings", Author: "Example Bot", Date: at(1),
			Body: "Explains every setting with an example.\n\nA second paragraph of the message."},
		{ID: "b7d204e", Short: "b7d204e", Subject: "chore: make the helper script executable", Author: "Example Bot", Date: at(3)},
		{ID: "0c9f6a2", Short: "0c9f6a2", Subject: "refactor: rename the old example", Author: "Example Bot", Date: at(5)},
	}
}

// registerCompare adds the read-only endpoints of this file:
//
//	GET /api/prdrafts/draft/{id}/refs           RefsReply
//	GET /api/prdrafts/draft/{id}/compare        CompareReply (?base=&compare=)
//	GET /api/prdrafts/draft/{id}/commit/{sha}   CommitReply
func (s *Service) registerCompare(h Handler) {
	h.Handle("GET /api/prdrafts/draft/{id}/refs", http.HandlerFunc(s.handleRefs))
	h.Handle("GET /api/prdrafts/draft/{id}/compare", http.HandlerFunc(s.handleCompare))
	h.Handle("GET /api/prdrafts/draft/{id}/commit/{sha}", http.HandlerFunc(s.handleCommit))
	s.registerSource(h)
	s.registerRepos(h)
}

func notFound(w http.ResponseWriter, what string) {
	writeJSON(w, http.StatusNotFound, map[string]string{"error": what})
}

func (s *Service) handleRefs(w http.ResponseWriter, r *http.Request) {
	reply, err := s.Refs(r.Context(), r.PathValue("id"))
	if err != nil {
		notFound(w, "This draft does not exist (any more).")
		return
	}
	writeJSON(w, http.StatusOK, reply)
}

func (s *Service) handleCompare(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	base, cmp := q.Get("base"), q.Get("compare")
	if len(base) > 1024 || len(cmp) > 1024 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "The names are too long."})
		return
	}
	reply, err := s.Compare(r.Context(), r.PathValue("id"), base, cmp)
	if err != nil {
		notFound(w, "This draft does not exist (any more).")
		return
	}
	writeJSON(w, http.StatusOK, reply)
}

func (s *Service) handleCommit(w http.ResponseWriter, r *http.Request) {
	reply, err := s.Commit(r.Context(), r.PathValue("id"), r.PathValue("sha"))
	switch {
	case errors.Is(err, ErrNotFound):
		notFound(w, "This draft does not exist (any more).")
	case errors.Is(err, errNoCommit):
		notFound(w, "There is no such commit in the clone.")
	case err != nil:
		writeJSON(w, http.StatusOK, map[string]string{"error": problemText(err)})
	default:
		writeJSON(w, http.StatusOK, reply)
	}
}
