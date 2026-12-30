// Package prdrafts reads the pull-request drafts the bots prepare for the
// owner (the "PR previews" section), renders their GitHub-flavoured
// markdown safely, parses their unified diffs and serves both to the page.
//
// The draft format (one sub-folder per draft):
//
//	<dir>/<id>/draft.json   metadata, written last (at most 64 KiB)
//	<dir>/<id>/body.md      the description, GitHub-flavoured markdown (256 KiB)
//	<dir>/<id>/diff.patch   unified diff with "diff --git" headers (2 MiB)
//
// <id> matches [a-z0-9][a-z0-9._-]{0,63}; folders starting with "." are
// drafts still being built and are ignored. Everything is read only: the
// package never creates, changes or removes anything in the folder.
package prdrafts

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"agentmonitor/internal/redact"
)

// File names and size limits of the draft format.
const (
	MetaName  = "draft.json"
	BodyName  = "body.md"
	PatchName = "diff.patch"

	MaxMetaSize = 64 << 10
	MaxBodySize = 256 << 10
	MaxDiffSize = 2 << 20

	// MaxDrafts is the most drafts listed; further folders are left out.
	MaxDrafts = 500

	// Format is the only draft.json format understood.
	Format = "pr-draft/1"
)

// States of a draft.
const (
	StateReady     = "ready"
	StateApproved  = "approved"
	StateOpened    = "opened"
	StateDiscarded = "discarded"
)

var (
	idRe     = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)
	repoRe   = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$`)
	commitRe = regexp.MustCompile(`^[0-9a-fA-F]{7,64}$`)
)

// ValidID reports whether name is a valid draft id (folder name).
func ValidID(name string) bool { return idRe.MatchString(name) }

// Summary is one draft in the list. All text is redacted. A draft that
// cannot be read has Readable false, a plain-words Problem and only ID
// (and Changed) set.
type Summary struct {
	ID       string     `json:"id"`
	Readable bool       `json:"readable"`
	Problem  string     `json:"problem,omitempty"`
	Title    string     `json:"title"`
	Repo     string     `json:"repo"`
	Base     string     `json:"base"`
	Head     string     `json:"head"`
	Commit   string     `json:"commit"`
	State    string     `json:"state"`
	Created  *time.Time `json:"created"`
	Updated  *time.Time `json:"updated"`
	PRURL    string     `json:"prUrl"`
	// Changed is the newest modification time of the draft's files; it
	// orders unreadable drafts and drafts without times.
	Changed time.Time `json:"changed"`
	// Version changes whenever any of the draft's files changes (size or
	// modification time); the page uses it to refresh an open draft.
	Version string `json:"version"`
}

// sortTime is the time a draft is ordered by (newest first).
func (s Summary) sortTime() time.Time {
	switch {
	case s.Updated != nil:
		return *s.Updated
	case s.Created != nil:
		return *s.Created
	}
	return s.Changed
}

// meta is draft.json as written by the bots. Unknown fields are ignored so
// that a later minor addition to the format does not hide drafts.
type meta struct {
	Format  *string `json:"format"`
	Title   *string `json:"title"`
	Repo    *string `json:"repo"`
	Base    *string `json:"base"`
	Head    *string `json:"head"`
	Commit  *string `json:"commit"`
	State   *string `json:"state"`
	Created *string `json:"created"`
	Updated *string `json:"updated"`
	PRURL   *string `json:"pr_url"`
}

// problemError is a reason in plain words, safe to show (no paths).
type problemError string

func (p problemError) Error() string { return string(p) }

func problemf(format string, a ...any) error { return problemError(fmt.Sprintf(format, a...)) }

// Problem returns the plain-words reason of err for the page. Errors of
// the file system are reduced to their kind so no path ever leaves.
func Problem(err error) string {
	var p problemError
	switch {
	case err == nil:
		return ""
	case errors.As(err, &p):
		return redact.Line(string(p), 300)
	case errors.Is(err, fs.ErrNotExist):
		return "a file is missing"
	case errors.Is(err, fs.ErrPermission):
		return "a file cannot be read (permission denied)"
	}
	return "a file cannot be read"
}

// parseMeta checks draft.json and turns it into a Summary (redacted). The
// first fault in the order of the format's fields is the one told.
func parseMeta(id string, data []byte) (Summary, error) {
	s := Summary{ID: id}
	m, err := decodeMeta(data)
	if err != nil {
		return s, err
	}
	title, repo, err := m.subject()
	if err != nil {
		return s, err
	}
	base, head, err := m.branches()
	if err != nil {
		return s, err
	}
	commit, state, err := m.progress()
	if err != nil {
		return s, err
	}
	if err := m.times(&s); err != nil {
		return s, err
	}
	if err := m.pullRequest(&s); err != nil {
		return s, err
	}
	s.Readable = true
	s.Title = redact.Line(title, 400)
	s.Repo = redact.String(repo)
	s.Base = redact.Line(base, 255)
	s.Head = redact.Line(head, 255)
	if len(commit) > 7 {
		commit = commit[:7]
	}
	s.Commit = strings.ToLower(redact.String(commit))
	s.State = state
	return s, nil
}

// decodeMeta reads draft.json as one JSON object of UTF-8 text.
func decodeMeta(data []byte) (meta, error) {
	var m meta
	if !utf8.Valid(data) {
		return m, problemError("draft.json is not valid UTF-8 text")
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	if err := dec.Decode(&m); err != nil {
		return m, problemf("draft.json is not valid JSON: %s", jsonProblem(data, err))
	}
	if _, err := dec.Token(); err != io.EOF {
		return m, problemError("draft.json has more than one JSON value")
	}
	return m, nil
}

// need is the text of a field that must be there.
func need(name string, v *string) (string, error) {
	if v == nil {
		return "", problemf("draft.json has no %q", name)
	}
	if strings.TrimSpace(*v) == "" {
		return "", problemf("draft.json has an empty %q", name)
	}
	return *v, nil
}

// subject checks the format and returns what the draft is called and where it
// goes.
func (m meta) subject() (title, repo string, err error) {
	f, err := need("format", m.Format)
	if err != nil {
		return "", "", err
	}
	if f != Format {
		return "", "", problemf("draft.json has format %q; only %q is understood", cut(f, 40), Format)
	}
	title, err = need("title", m.Title)
	if err != nil {
		return "", "", err
	}
	if strings.ContainsAny(title, "\r\n") {
		return "", "", problemError("the title in draft.json has more than one line")
	}
	if utf8.RuneCountInString(title) > 400 {
		return "", "", problemError("the title in draft.json is longer than 400 characters")
	}
	repo, err = need("repo", m.Repo)
	if err != nil {
		return "", "", err
	}
	if !repoRe.MatchString(repo) {
		return "", "", problemError(`the repo in draft.json is not of the form "owner/name"`)
	}
	return title, repo, nil
}

// branches returns the two branches; both must be there before either name is
// checked.
func (m meta) branches() (base, head string, err error) {
	base, err = need("base", m.Base)
	if err != nil {
		return "", "", err
	}
	head, err = need("head", m.Head)
	if err != nil {
		return "", "", err
	}
	for _, b := range []struct{ name, v string }{{"base", base}, {"head", head}} {
		if !branchOK(b.v) {
			return "", "", problemf("the %s branch in draft.json is not a valid branch name", b.name)
		}
	}
	return base, head, nil
}

// progress returns the commit the draft was written at and its state.
func (m meta) progress() (commit, state string, err error) {
	commit, err = need("commit", m.Commit)
	if err != nil {
		return "", "", err
	}
	if !commitRe.MatchString(commit) {
		return "", "", problemError("the commit in draft.json is not a commit hash")
	}
	state, err = need("state", m.State)
	if err != nil {
		return "", "", err
	}
	switch state {
	case StateReady, StateApproved, StateOpened, StateDiscarded:
		return commit, state, nil
	}
	return "", "", problemf("draft.json has state %q; expected ready, approved, opened or discarded", cut(state, 40))
}

// times sets when the draft was made and, if it says so, last changed.
func (m meta) times(s *Summary) error {
	cs, err := need("created", m.Created)
	if err != nil {
		return err
	}
	created, err := time.Parse(time.RFC3339, cs)
	if err != nil {
		return problemError(`the "created" time in draft.json is not an RFC 3339 time`)
	}
	created = created.UTC()
	s.Created = &created
	if m.Updated == nil || *m.Updated == "" {
		return nil
	}
	u, err := time.Parse(time.RFC3339, *m.Updated)
	if err != nil {
		return problemError(`the "updated" time in draft.json is not an RFC 3339 time`)
	}
	u = u.UTC()
	s.Updated = &u
	return nil
}

// pullRequest sets the address of the opened pull request, if there is one.
func (m meta) pullRequest(s *Summary) error {
	if m.PRURL == nil || *m.PRURL == "" {
		return nil
	}
	u := strings.TrimSpace(*m.PRURL)
	if !SafeURL(u) {
		return problemError(`the "pr_url" in draft.json is not an http(s) address`)
	}
	s.PRURL = redact.String(u)
	return nil
}

// branchOK is a loose check of a git branch name: printable, no spaces.
func branchOK(b string) bool {
	if len(b) > 255 {
		return false
	}
	for _, r := range b {
		if r <= ' ' || r == 0x7f || r == utf8.RuneError {
			return false
		}
	}
	return true
}

func cut(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n-1]) + "…"
}

// jsonProblem describes a JSON error with the line it happened on.
func jsonProblem(data []byte, err error) string {
	var se *json.SyntaxError
	var te *json.UnmarshalTypeError
	switch {
	case errors.As(err, &se):
		return fmt.Sprintf("syntax error on line %d", lineOf(data, se.Offset))
	case errors.As(err, &te):
		if te.Field != "" {
			return fmt.Sprintf("%q must be text", te.Field)
		}
		return "it must be a JSON object"
	case errors.Is(err, io.EOF), errors.Is(err, io.ErrUnexpectedEOF):
		return "it is empty or cut short"
	}
	return "it cannot be decoded"
}

func lineOf(data []byte, off int64) int {
	if off > int64(len(data)) {
		off = int64(len(data))
	}
	return bytes.Count(data[:off], []byte("\n")) + 1
}

// fileStat is what change detection compares for one file.
type fileStat struct {
	Exists bool
	Size   int64
	Mod    time.Time
}

// fingerprint covers the three files of one draft and its optional
// commits.json (see compare.go).
type fingerprint [4]fileStat

func (f fingerprint) version() string {
	h := uint64(1469598103934665603)
	mix := func(v uint64) {
		for i := 0; i < 8; i++ {
			h ^= v & 0xff
			h *= 1099511628211
			v >>= 8
		}
	}
	for _, s := range f {
		if s.Exists {
			mix(1)
		}
		mix(uint64(s.Size))           //nolint:gosec // hashed: the bits count, not the number
		mix(uint64(s.Mod.UnixNano())) //nolint:gosec // hashed: the bits count, not the number
	}
	return fmt.Sprintf("%016x", h)
}

func (f fingerprint) newest() time.Time {
	var t time.Time
	for _, s := range f {
		if s.Exists && s.Mod.After(t) {
			t = s.Mod
		}
	}
	return t.UTC()
}

var draftFiles = [3]string{MetaName, BodyName, PatchName}
var draftLimits = [3]int64{MaxMetaSize, MaxBodySize, MaxDiffSize}

// statDraft looks at the three files without opening them. It returns a
// problem when a file is missing, too big, or not a regular file.
func statDraft(dir string) (fingerprint, error) {
	var fp fingerprint
	var problem error
	for i, name := range draftFiles {
		fi, err := os.Lstat(filepath.Join(dir, name))
		if err != nil {
			if problem == nil {
				if errors.Is(err, fs.ErrNotExist) {
					problem = problemf("%s is missing", name)
				} else {
					problem = problemf("%s cannot be read", name)
				}
			}
			continue
		}
		fp[i] = fileStat{Exists: true, Size: fi.Size(), Mod: fi.ModTime()}
		if problem != nil {
			continue
		}
		if !fi.Mode().IsRegular() {
			problem = problemf("%s is not a plain file", name)
		} else if fi.Size() > draftLimits[i] {
			problem = problemf("%s is larger than %s", name, sizeWords(draftLimits[i]))
		}
	}
	// The optional commits.json changes the version, never the problem.
	if fi, err := os.Lstat(filepath.Join(dir, CommitsName)); err == nil {
		fp[3] = fileStat{Exists: true, Size: fi.Size(), Mod: fi.ModTime()}
	}
	return fp, problem
}

func sizeWords(n int64) string {
	if n >= 1<<20 && n%(1<<20) == 0 {
		return fmt.Sprintf("%d MiB", n>>20)
	}
	return fmt.Sprintf("%d KiB", n>>10)
}

// readLimited reads one draft file: it must be a regular file (never a
// link, a device or a pipe) of at most limit bytes. The limit is enforced
// while reading, so a file that grows after the size check is refused too.
func readLimited(dir, name string, limit int64) ([]byte, error) {
	p := filepath.Join(dir, name)
	before, err := os.Lstat(p)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, problemf("%s is missing", name)
		}
		return nil, problemf("%s cannot be read", name)
	}
	if !before.Mode().IsRegular() {
		return nil, problemf("%s is not a plain file", name)
	}
	if before.Size() > limit {
		return nil, problemf("%s is larger than %s", name, sizeWords(limit))
	}
	f, err := openNoFollow(p)
	if err != nil {
		return nil, problemf("%s cannot be read", name)
	}
	defer func() { _ = f.Close() }() // only read
	after, err := f.Stat()
	if err != nil || !after.Mode().IsRegular() || !os.SameFile(before, after) {
		return nil, problemf("%s changed while it was read", name)
	}
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return nil, problemf("%s cannot be read", name)
	}
	if int64(len(data)) > limit {
		return nil, problemf("%s is larger than %s", name, sizeWords(limit))
	}
	return data, nil
}

// draftDirs returns the candidate draft folders (sorted by name) and the
// number of further folders left out. Dot-folders, files and links are
// skipped silently; a folder whose name is not a draft id is returned in bad,
// so that a typo is noticed.
func draftDirs(dir string) (ids []string, bad []string, more int, err error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, nil, 0, err
	}
	for _, e := range entries {
		name := e.Name()
		if strings.HasPrefix(name, ".") || e.Type()&fs.ModeSymlink != 0 || !e.IsDir() {
			continue
		}
		if !ValidID(name) {
			bad = append(bad, name)
			continue
		}
		if len(ids) >= MaxDrafts {
			more++
			continue
		}
		ids = append(ids, name)
	}
	if len(bad) > 20 {
		more += len(bad) - 20
		bad = bad[:20]
	}
	return ids, bad, more, nil
}

func sortSummaries(list []Summary) {
	sort.SliceStable(list, func(i, j int) bool {
		ti, tj := list[i].sortTime(), list[j].sortTime()
		if !ti.Equal(tj) {
			return ti.After(tj)
		}
		return list[i].ID < list[j].ID
	})
}
