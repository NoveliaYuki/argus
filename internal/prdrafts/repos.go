package prdrafts

// Read-only discovery and direct comparison of configured local repositories
// and their linked git worktrees (prDrafts.repos), so PR previews can browse
// any project, repository, worktree, and branch even when no draft files exist.
//
// No raw filesystem path ever leaves this package: worktrees are identified by
// a redacted basename label and a unique slug id, and every HTTP endpoint looks
// up the repository key in prDrafts.repos.

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	"agentmonitor/internal/redact"
)

const (
	dirtyTimeout = 1500 * time.Millisecond
	dirtyBudget  = 5 * time.Second
)

// Worktree describes one git worktree of a configured repository. Its raw
// filesystem path is never exposed.
type Worktree struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Branch   string `json:"branch,omitempty"`
	Head     string `json:"head,omitempty"`
	Short    string `json:"short,omitempty"`
	Detached bool   `json:"detached,omitempty"`
	Bare     bool   `json:"bare,omitempty"`
	Locked   bool   `json:"locked,omitempty"`
	Prunable bool   `json:"prunable,omitempty"`
	// Dirty reports uncommitted changes (nil when unreadable or skipped).
	Dirty *bool `json:"dirty,omitempty"`
	// Current marks the worktree that prDrafts.repos points to.
	Current bool `json:"current,omitempty"`
}

// RepoInfo summarizes one configured local repository and its worktrees.
type RepoInfo struct {
	Repo        string     `json:"repo"`
	Name        string     `json:"name"`
	Clone       bool       `json:"clone"`
	Problem     string     `json:"problem,omitempty"`
	DefaultBase string     `json:"defaultBase,omitempty"`
	Worktrees   []Worktree `json:"worktrees"`
	Sample      bool       `json:"sample,omitempty"`
}

// ReposReply is what GET /api/prdrafts/repos returns.
type ReposReply struct {
	Repos  []RepoInfo `json:"repos"`
	Sample bool       `json:"sample,omitempty"`
}

type parsedWorktree struct {
	path string
	info Worktree
}

func (s *Service) demoReposActive() bool {
	return s.opts.Demo && s.opts.Dir == "" && len(s.opts.Repos) == 0
}

func (s *Service) repoNames() []string {
	if s.demoReposActive() {
		return demoRepoNames()
	}
	if len(s.opts.Repos) == 0 {
		return nil
	}
	names := make([]string, 0, len(s.opts.Repos))
	for repo, dir := range s.opts.Repos {
		if dir != "" {
			names = append(names, repo)
		}
	}
	sort.Strings(names)
	return names
}

func (s *Service) cloneByRepo(repo string) (clone, bool) {
	dir, ok := s.opts.Repos[repo]
	if !ok || dir == "" {
		return clone{}, false
	}
	return clone{dir: filepath.Clean(dir)}, true
}

func canonicalDir(p string) string {
	clean := filepath.Clean(p)
	if resolved, err := filepath.EvalSymlinks(clean); err == nil {
		return resolved
	}
	return clean
}

func safeWorktreeName(p string) string {
	base := filepath.Base(filepath.Clean(p))
	if base == "" || base == "." || base == string(filepath.Separator) {
		return "worktree"
	}
	return redact.Line(base, 80)
}

func safeWorktreeID(name string, seen map[string]int) string {
	var b strings.Builder
	for _, r := range strings.ToLower(name) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '-', r == '_', r == '.':
			b.WriteRune(r)
		case unicode.IsSpace(r) || r == '/':
			b.WriteByte('-')
		}
	}
	slug := strings.Trim(b.String(), "-_.")
	if slug == "" {
		slug = "worktree"
	}
	if len(slug) > 60 {
		slug = slug[:60]
	}
	seen[slug]++
	if seen[slug] == 1 {
		return slug
	}
	return slug + "-" + strconv.Itoa(seen[slug])
}

func parseWorktrees(out []byte, configuredDir string) []parsedWorktree {
	want := canonicalDir(configuredDir)
	seen := map[string]int{}
	var list []parsedWorktree
	blocks := strings.Split(strings.ReplaceAll(string(out), "\r\n", "\n"), "\n\n")
	for _, block := range blocks {
		if len(list) >= maxWorktrees {
			break
		}
		wt, ok := parseWorktreeBlock(block, want, seen)
		if ok {
			list = append(list, wt)
		}
	}
	return list
}

func parseWorktreeBlock(block, want string, seen map[string]int) (parsedWorktree, bool) {
	var wt parsedWorktree
	for _, line := range strings.Split(block, "\n") {
		switch {
		case strings.HasPrefix(line, "worktree "):
			wt.path = strings.TrimPrefix(line, "worktree ")
		case strings.HasPrefix(line, "HEAD "):
			h := strings.TrimPrefix(line, "HEAD ")
			if hashRe.MatchString(h) {
				wt.info.Head = h
				wt.info.Short = shortID(h)
			}
		case strings.HasPrefix(line, "branch "):
			b := strings.TrimPrefix(line, "branch ")
			b = strings.TrimPrefix(b, "refs/heads/")
			wt.info.Branch = redact.Line(b, maxRefText)
		case line == "detached":
			wt.info.Detached = true
		case line == "bare":
			wt.info.Bare = true
		case line == "locked" || strings.HasPrefix(line, "locked "):
			wt.info.Locked = true
		case line == "prunable" || strings.HasPrefix(line, "prunable "):
			wt.info.Prunable = true
		}
	}
	if wt.path == "" {
		return parsedWorktree{}, false
	}
	wt.info.Name = safeWorktreeName(wt.path)
	wt.info.ID = safeWorktreeID(wt.info.Name, seen)
	wt.info.Current = canonicalDir(wt.path) == want
	return wt, true
}

func (c clone) worktrees(ctx context.Context) ([]parsedWorktree, error) {
	out, _, err := c.run(ctx, maxListOutput, "worktree", "list", "--porcelain")
	if err != nil {
		return nil, err
	}
	return parseWorktrees(out, c.dir), nil
}

// hasFilters reports whether the repository configures any clean, smudge, or
// process filter driver. Failing closed prevents git status from executing a
// hostile filter program.
func (c clone) hasFilters(ctx context.Context) bool {
	out, _, err := c.run(ctx, 64<<10, "config", "--null", "--get-regexp", filterKeys)
	if errors.Is(err, errExitOne) {
		return false
	}
	if err != nil {
		return true
	}
	return len(bytes.TrimSpace(out)) > 0
}

// dirty checks whether a worktree has uncommitted or untracked changes without
// modifying its index (GIT_OPTIONAL_LOCKS=0). Returns nil if unreadable.
func (c clone) dirty(ctx context.Context) *bool {
	if fi, err := os.Stat(c.dir); err != nil || !fi.IsDir() {
		return nil
	}
	dctx, cancel := context.WithTimeout(ctx, dirtyTimeout)
	defer cancel()
	out, _, err := runGit(dctx, c.dir, []string{"status", "--porcelain=v1", "-z", "--untracked-files=normal"}, 64<<10)
	if err != nil {
		return nil
	}
	v := len(out) > 0
	return &v
}

var defaultBaseCandidates = []string{
	"origin/main", "main", "origin/master", "master", "upstream/main", "upstream/master",
}

func (c clone) defaultBase(ctx context.Context) string {
	for _, cand := range defaultBaseCandidates {
		if _, found, err := c.resolve(ctx, cand); err == nil && found {
			return cand
		}
	}
	refs, _, _, err := c.refs(ctx)
	if err != nil || len(refs) == 0 {
		return ""
	}
	for _, kind := range []string{"remote", "branch", "tag"} {
		for _, r := range refs {
			if r.Kind == kind && r.Value != "" {
				return r.Value
			}
		}
	}
	return ""
}

func defaultCompareFor(wts []Worktree, fallback string) string {
	for _, wt := range wts {
		if wt.Current {
			if wt.Branch != "" {
				return wt.Branch
			}
			if wt.Head != "" {
				return wt.Head
			}
		}
	}
	return fallback
}

// Repos lists all configured repositories (or built-in demo repositories in
// demo mode with no folder/repos configured) along with their git worktrees.
func (s *Service) Repos(ctx context.Context) ReposReply {
	if s.demoReposActive() {
		return demoRepos()
	}
	names := s.repoNames()
	reply := ReposReply{Repos: make([]RepoInfo, 0, len(names))}
	for _, repo := range names {
		reply.Repos = append(reply.Repos, s.inspectRepo(ctx, repo))
	}
	return reply
}

func (s *Service) inspectRepo(ctx context.Context, repo string) RepoInfo {
	c, _ := s.cloneByRepo(repo)
	info := RepoInfo{Repo: repo, Name: cloneName(c.dir), Worktrees: []Worktree{}}
	wts, err := c.worktrees(ctx)
	if err != nil {
		info.Problem = problemText(err)
		return info
	}
	info.Clone = true
	info.DefaultBase = c.defaultBase(ctx)
	checkDirty := !c.hasFilters(ctx)
	deadline := time.Now().Add(dirtyBudget)
	for _, wt := range wts {
		if checkDirty && !wt.info.Bare && !wt.info.Prunable && time.Now().Before(deadline) {
			wt.info.Dirty = (clone{dir: wt.path}).dirty(ctx)
		}
		info.Worktrees = append(info.Worktrees, wt.info)
	}
	return info
}

// ErrRepoNotFound says that the requested repository is not configured.
var ErrRepoNotFound = errors.New("no such repository")

// RepoRefs lists branches, remote-tracking branches, tags, and recent commits
// for a configured repository.
func (s *Service) RepoRefs(ctx context.Context, repo string) (RefsReply, error) {
	if s.demoReposActive() {
		return demoRepoRefs(repo)
	}
	c, ok := s.cloneByRepo(repo)
	if !ok {
		return RefsReply{}, ErrRepoNotFound
	}
	r := RefsReply{Configured: true, Repo: repo, Refs: []GitRef{}, Recent: []GitCommit{}}
	refs, more, recent, err := c.refs(ctx)
	if err != nil {
		r.Problem = problemText(err)
		return r, nil
	}
	r.Clone, r.Refs, r.More, r.Recent = true, refs, more, recent
	r.Base = c.defaultBase(ctx)
	if wts, err := c.worktrees(ctx); err == nil {
		items := make([]Worktree, len(wts))
		for i, wt := range wts {
			items[i] = wt.info
		}
		r.Head = defaultCompareFor(items, r.Base)
	}
	return r, nil
}

// RepoCompare compares base and compare refs inside a configured repository,
// reusing the three-dot merge-base diff and commit listing machinery.
func (s *Service) RepoCompare(ctx context.Context, repo, baseQ, compareQ string) (CompareReply, error) {
	if s.demoReposActive() {
		return demoRepoCompare(repo, baseQ, compareQ, s.started)
	}
	c, ok := s.cloneByRepo(repo)
	if !ok {
		return CompareReply{}, ErrRepoNotFound
	}
	reply := CompareReply{Configured: true, Commits: []GitCommit{}, CommitsFrom: "none"}
	remotes, err := c.remotes(ctx, repo)
	if err != nil {
		reply.Problem = problemText(err)
		return reply, nil
	}
	reply.Clone = true
	if baseQ == "" {
		baseQ = c.defaultBase(ctx)
	}
	if compareQ == "" {
		if wts, err := c.worktrees(ctx); err == nil {
			items := make([]Worktree, len(wts))
			for i, wt := range wts {
				items[i] = wt.info
			}
			compareQ = defaultCompareFor(items, baseQ)
		} else {
			compareQ = baseQ
		}
	}
	base, problem, err := resolveSide(ctx, c, "base", baseQ, baseQ, nil)
	reply.Base = base
	which := "base"
	if err == nil && problem == "" {
		which = "compare"
		reply.Compare, problem, err = resolveSide(ctx, c, which, compareQ, compareQ, nil)
	}
	if err != nil {
		reply.Clone = false
		reply.Problem = problemText(err)
		return reply, nil
	}
	if problem != "" {
		reply.Problem, reply.Which = problem, which
		return reply, nil
	}
	res, err := s.between(ctx, c, reply.Base.ID, reply.Compare.ID, false)
	if err != nil {
		reply.Problem = problemText(err)
		return reply, nil
	}
	reply.MergeBase, reply.Unrelated, reply.Diff = res.mb, res.unrelated, res.diff
	if res.unrelated {
		reply.Switch, _ = findSwitch(ctx, c, remotes, reply.Base, reply.Compare)
	}
	reply.Commits, reply.Total, reply.Capped, reply.CommitsFrom = res.commits, res.total, res.total > len(res.commits), "clone"
	return reply, nil
}

// RepoCommit reads one commit and its diff from a configured repository.
func (s *Service) RepoCommit(ctx context.Context, repo, sha string) (CommitReply, error) {
	if s.demoReposActive() {
		return demoRepoCommit(repo, sha, s.started)
	}
	c, ok := s.cloneByRepo(repo)
	if !ok {
		return CommitReply{}, ErrRepoNotFound
	}
	if !shaRe.MatchString(sha) {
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

// RepoSource returns clone freshness metadata for a configured repository.
func (s *Service) RepoSource(ctx context.Context, repo, compareQ string) (SourceReply, error) {
	if s.demoReposActive() {
		return demoRepoSource(repo, compareQ, s.staleHours())
	}
	c, ok := s.cloneByRepo(repo)
	if !ok {
		return SourceReply{}, ErrRepoNotFound
	}
	now := s.opts.Now().UTC()
	r := SourceReply{Configured: true, Name: cloneName(c.dir), ReadAt: now, StaleHours: s.staleHours(), Warnings: []Warning{}}
	if compareQ != "" && RefOK(compareQ) {
		id, found, err := c.resolve(ctx, compareQ)
		if err != nil {
			r.Problem = problemText(err)
			return r, nil
		}
		if found {
			r.Branch = redact.Line(compareQ, maxRefText)
			r.Tip = shortID(id)
		}
	} else if _, _, err := c.resolve(ctx, "HEAD"); err != nil {
		r.Problem = problemText(err)
		return r, nil
	}
	r.Clone = true
	r.FetchedAt = fetchedAt(c.dir)
	r.warnStale(now)
	return r, nil
}

// registerRepos adds the read-only repository and worktree browsing endpoints:
//
//	GET /api/prdrafts/repos                 ReposReply
//	GET /api/prdrafts/repo/refs             RefsReply (?repo=)
//	GET /api/prdrafts/repo/compare          CompareReply (?repo=&base=&compare=)
//	GET /api/prdrafts/repo/commit/{sha}     CommitReply (?repo=)
//	GET /api/prdrafts/repo/source           SourceReply (?repo=&compare=)
func (s *Service) registerRepos(h Handler) {
	h.Handle("GET /api/prdrafts/repos", http.HandlerFunc(s.handleRepos))
	h.Handle("GET /api/prdrafts/repo/refs", http.HandlerFunc(s.handleRepoRefs))
	h.Handle("GET /api/prdrafts/repo/compare", http.HandlerFunc(s.handleRepoCompare))
	h.Handle("GET /api/prdrafts/repo/commit/{sha}", http.HandlerFunc(s.handleRepoCommit))
	h.Handle("GET /api/prdrafts/repo/source", http.HandlerFunc(s.handleRepoSource))
}

func (s *Service) handleRepos(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.Repos(r.Context()))
}

func (s *Service) handleRepoRefs(w http.ResponseWriter, r *http.Request) {
	repo := r.URL.Query().Get("repo")
	reply, err := s.RepoRefs(r.Context(), repo)
	if errors.Is(err, ErrRepoNotFound) {
		notFound(w, "This repository is not configured.")
		return
	}
	writeJSON(w, http.StatusOK, reply)
}

func (s *Service) handleRepoCompare(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	repo, base, cmp := q.Get("repo"), q.Get("base"), q.Get("compare")
	if len(base) > 1024 || len(cmp) > 1024 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "The names are too long."})
		return
	}
	reply, err := s.RepoCompare(r.Context(), repo, base, cmp)
	if errors.Is(err, ErrRepoNotFound) {
		notFound(w, "This repository is not configured.")
		return
	}
	writeJSON(w, http.StatusOK, reply)
}

func (s *Service) handleRepoCommit(w http.ResponseWriter, r *http.Request) {
	repo := r.URL.Query().Get("repo")
	reply, err := s.RepoCommit(r.Context(), repo, r.PathValue("sha"))
	switch {
	case errors.Is(err, ErrRepoNotFound):
		notFound(w, "This repository is not configured.")
	case errors.Is(err, errNoCommit):
		notFound(w, "There is no such commit in the clone.")
	case err != nil:
		writeJSON(w, http.StatusOK, map[string]string{"error": problemText(err)})
	default:
		writeJSON(w, http.StatusOK, reply)
	}
}

func (s *Service) handleRepoSource(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	reply, err := s.RepoSource(r.Context(), q.Get("repo"), q.Get("compare"))
	if errors.Is(err, ErrRepoNotFound) {
		notFound(w, "This repository is not configured.")
		return
	}
	writeJSON(w, http.StatusOK, reply)
}
