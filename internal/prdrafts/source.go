package prdrafts

// Where a draft page's content comes from and how fresh it is: the local
// clone the configuration maps the draft's repository to, what its compare
// branch points to now, and when it was last fetched. Read only; nothing
// here ever fetches (see git.go for the commands it may run).

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"agentmonitor/internal/redact"
)

// DefaultStaleFetchHours is the age of a clone's last fetch after which it
// is called old, when Options.StaleFetchHours is not set.
const DefaultStaleFetchHours = 24

// Kinds of Warning.
const (
	WarnMoved   = "moved"   // the branch in the clone points to another commit than the draft's
	WarnStale   = "stale"   // the clone was not fetched for a long time
	WarnMissing = "missing" // the draft's commit is not in the clone
)

// Warning is one thing the page should say in amber, in one line, with a
// longer explanation for the tooltip.
type Warning struct {
	Kind   string `json:"kind"`
	Text   string `json:"text"`
	Detail string `json:"detail"`
}

// SourceReply is what GET /api/prdrafts/draft/{id}/source returns.
type SourceReply struct {
	// Configured: prDrafts.repos names a clone; Clone: it can be read.
	Configured bool   `json:"configured"`
	Clone      bool   `json:"clone"`
	Problem    string `json:"problem"`
	// Name is the clone folder's own name (never its full path).
	Name string `json:"name"`
	// Branch is the draft's compare branch as found in the clone ("" when
	// it is not there), Tip its short commit id.
	Branch string `json:"branch"`
	Tip    string `json:"tip"`
	// Commit is the draft's own commit (short).
	Commit string `json:"commit"`
	// ReadAt is when the clone was read; FetchedAt when it was last
	// fetched (FETCH_HEAD's time; null: unknown).
	ReadAt     time.Time  `json:"readAt"`
	FetchedAt  *time.Time `json:"fetchedAt"`
	StaleHours int        `json:"staleHours"`
	Warnings   []Warning  `json:"warnings"`
}

func (s *Service) staleHours() int {
	if s.opts.StaleFetchHours > 0 {
		return s.opts.StaleFetchHours
	}
	return DefaultStaleFetchHours
}

// fetchedAt is the time of the clone's last fetch: the modification time
// of FETCH_HEAD in its git folder (the folder's own for a bare clone).
func fetchedAt(dir string) *time.Time {
	for _, p := range []string{filepath.Join(dir, ".git", "FETCH_HEAD"), filepath.Join(dir, "FETCH_HEAD")} {
		if fi, err := os.Stat(p); err == nil && fi.Mode().IsRegular() {
			t := fi.ModTime().UTC()
			return &t
		}
	}
	return nil
}

func cloneName(dir string) string {
	return redact.Line(filepath.Base(dir), 80)
}

// Source reads the clone of a draft's repository: which commit its compare
// branch is at, and whether that agrees with the draft.
func (s *Service) Source(ctx context.Context, id string) (SourceReply, error) {
	d, err := s.Get(id)
	if err != nil {
		return SourceReply{}, err
	}
	now := time.Now().UTC()
	r := SourceReply{ReadAt: now, StaleHours: s.staleHours(), Warnings: []Warning{}}
	if d.Draft.Commit != "" {
		r.Commit = shortID(d.Draft.Commit)
	}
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
	r.Name = cloneName(c.dir)
	tip, commit, err := r.find(ctx, c, d.Draft)
	if err != nil {
		r.Problem = problemText(err)
		return r, nil
	}
	r.Clone = true
	r.Tip = shortID(cmp.Or(tip, commit))
	r.FetchedAt = fetchedAt(c.dir)
	if d.Draft.Commit != "" && commit == "" {
		r.warnMissing()
	}
	if commit != "" && tip != "" && tip != commit {
		r.warnMoved(ctx, c, commit, tip)
	}
	r.warnStale(now)
	s.noteSource(id, r)
	return r, nil
}

// find looks up in the clone the draft's branch, never falling back to the
// commit, and the commit itself; "" for what is not there. It sets Branch.
func (r *SourceReply) find(ctx context.Context, c clone, d Summary) (tip, commit string, err error) {
	remotes, err := c.remotes(ctx, d.Repo)
	if err != nil {
		return "", "", err
	}
	found, tip, err := c.first(ctx, ownCandidates(remotes, d.Head, ""))
	if err != nil {
		return "", "", err
	}
	if tip != "" {
		r.Branch = redact.Line(found.name, maxRefText)
	}
	if d.Commit != "" && RefOK(d.Commit) {
		if commit, _, err = c.resolve(ctx, d.Commit); err != nil {
			return "", "", err
		}
	}
	return tip, commit, nil
}

func (r *SourceReply) warnMissing() {
	r.Warnings = append(r.Warnings, Warning{Kind: WarnMissing,
		Text:   fmt.Sprintf("The draft's commit %s is not in the clone", r.Commit),
		Detail: "The clone does not have the commit this draft was written at, so the comparison uses what is there instead. Fetch it in the clone (git fetch) to see exactly what the draft shows."})
}

// warnMoved says how the branch's commit and the draft's stand to each other.
func (r *SourceReply) warnMoved(ctx context.Context, c clone, commit, tip string) {
	w := Warning{Kind: WarnMoved}
	mb, err := c.mergeBase(ctx, commit, tip)
	switch {
	case err == nil && mb == commit:
		w.Text = fmt.Sprintf("%s in your clone is newer (%s) than the draft's commit %s", r.Branch, r.Tip, r.Commit)
		w.Detail = "The branch in the local clone has moved on since the draft was written. The preview shows the draft's commit, not the newer one; ask the bot to refresh the draft to see the newer changes."
	case err == nil && mb == tip:
		w.Text = fmt.Sprintf("The draft's commit %s is newer than %s in your clone (%s)", r.Commit, r.Branch, r.Tip)
		w.Detail = "The draft was written at a commit newer than the branch in your clone, which is behind (not fetched or pulled yet). The preview shows the draft's commit."
	default:
		w.Text = fmt.Sprintf("%s in your clone (%s) and the draft's commit %s have diverged", r.Branch, r.Tip, r.Commit)
		w.Detail = "Neither commit contains the other (the branch was rewritten or moved elsewhere). The preview shows the draft's commit."
	}
	r.Warnings = append(r.Warnings, w)
}

// warnStale says that the clone's last fetch is older than the limit.
func (r *SourceReply) warnStale(now time.Time) {
	if r.FetchedAt == nil {
		return
	}
	if age := now.Sub(*r.FetchedAt); age > time.Duration(r.StaleHours)*time.Hour {
		r.Warnings = append(r.Warnings, Warning{Kind: WarnStale,
			Text:   fmt.Sprintf("The clone was last fetched %s ago", humanAge(age)),
			Detail: fmt.Sprintf("The remote-tracking branches in the clone are as old as its last fetch, more than %s ago, so GitHub may be further along. The server never fetches by itself: run git fetch in the clone. (Set prDrafts.staleFetchHours to change the limit.)", counted(r.StaleHours, "hour"))})
	}
}

// noteSource tells the freshness table that the clone was read, and
// whether what it shows changed since the last reading for this draft.
func (s *Service) noteSource(id string, r SourceReply) {
	sig := r.Branch + "@" + r.Tip + "/" + r.Commit
	for _, w := range r.Warnings {
		sig += "/" + w.Kind
	}
	s.srcMu.Lock()
	if s.srcSigs == nil {
		s.srcSigs = map[string]string{}
	}
	changed := s.srcSigs[id] != sig
	s.srcSigs[id] = sig
	s.srcMu.Unlock()
	if s.opts.OnClone != nil {
		s.opts.OnClone(changed)
	}
}

// counted says n of a thing, one as one.
func counted(n int, unit string) string {
	if n == 1 {
		return "1 " + unit
	}
	return fmt.Sprintf("%d %ss", n, unit)
}

func humanAge(d time.Duration) string {
	switch {
	case d >= 48*time.Hour:
		return counted(int(d/(24*time.Hour)), "day")
	case d >= time.Hour:
		return counted(int(d/time.Hour), "hour")
	}
	return counted(int(d/time.Minute), "minute")
}

func (s *Service) handleSource(w http.ResponseWriter, r *http.Request) {
	reply, err := s.Source(r.Context(), r.PathValue("id"))
	if errors.Is(err, ErrNotFound) {
		notFound(w, "This draft does not exist (any more).")
		return
	}
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]string{"error": problemText(err)})
		return
	}
	writeJSON(w, http.StatusOK, reply)
}

// handleRefresh scans the folder now and tells every open page.
func (s *Service) handleRefresh(w http.ResponseWriter, r *http.Request) {
	s.refresh()
	now := time.Now().UTC()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "read": true, "checkedAt": now, "serverTime": now})
}

// registerSource adds the endpoints of this file.
func (s *Service) registerSource(h Handler) {
	h.Handle("GET /api/prdrafts/draft/{id}/source", http.HandlerFunc(s.handleSource))
	if a, ok := h.(interface {
		HandleAction(pattern string, h http.Handler)
	}); ok {
		a.HandleAction("POST /api/prdrafts/refresh", http.HandlerFunc(s.handleRefresh))
	}
}
