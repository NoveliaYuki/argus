package prdrafts

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestGitAllowedWorktreeAndStatus(t *testing.T) {
	good := [][]string{
		{"worktree", "list", "--porcelain"},
		{"status", "--porcelain=v1", "-z", "--untracked-files=normal"},
		{"config", "--null", "--get-regexp", filterKeys},
	}
	for _, a := range good {
		if err := gitAllowed(a); err != nil {
			t.Errorf("%v refused: %v", a, err)
		}
	}
	bad := [][]string{
		{"worktree"},
		{"worktree", "add", "x"},
		{"worktree", "list"},
		{"worktree", "list", "--porcelain", "extra"},
		{"status"},
		{"status", "--short"},
		{"status", "--porcelain=v1", "-z", "--untracked-files=all"},
		{"status", "--porcelain=v1", "-z", "--untracked-files=normal", "path"},
		{"config", "--null", "--get-regexp", "^filter\\..*"},
	}
	for _, a := range bad {
		if err := gitAllowed(a); err == nil {
			t.Errorf("%v allowed", a)
		}
	}
}

func TestParseWorktrees(t *testing.T) {
	base := t.TempDir()
	mainPath := filepath.Join(base, "my-repo")
	featPath := filepath.Join(base, "feat-branch")
	dupPath := filepath.Join(base, "other", "feat-branch")
	detachedPath := filepath.Join(base, "preview space")
	headA := strings.Repeat("a", 40)
	headB := strings.Repeat("b", 40)
	headC := strings.Repeat("c", 40)
	raw := strings.Join([]string{
		"worktree " + mainPath,
		"HEAD " + headA,
		"branch refs/heads/main",
		"",
		"worktree " + featPath,
		"HEAD " + headB,
		"branch refs/heads/feat/picker",
		"locked reason here",
		"",
		"worktree " + dupPath,
		"HEAD " + headB,
		"branch refs/heads/feat/other",
		"prunable gitdir file points to non-existent location",
		"",
		"worktree " + detachedPath,
		"HEAD " + headC,
		"detached",
		"",
		"worktree /",
		"bare",
		"",
		"HEAD " + headA,
		"",
	}, "\n")
	wts := parseWorktrees([]byte(raw), featPath)
	if len(wts) != 5 {
		t.Fatalf("got %d worktrees, want 5", len(wts))
	}
	want := []Worktree{
		{ID: "my-repo", Name: "my-repo", Branch: "main", Head: headA, Short: "aaaaaaa"},
		{ID: "feat-branch", Name: "feat-branch", Branch: "feat/picker", Head: headB, Short: "bbbbbbb", Current: true, Locked: true},
		{ID: "feat-branch-2", Name: "feat-branch", Branch: "feat/other", Head: headB, Short: "bbbbbbb", Prunable: true},
		{ID: "preview-space", Name: "preview space", Head: headC, Short: "ccccccc", Detached: true},
		{ID: "worktree", Name: "worktree", Bare: true},
	}
	for i, w := range want {
		if wts[i].info != w {
			t.Errorf("wt[%d] = %+v, want %+v", i, wts[i].info, w)
		}
	}
	// Ensure serialized JSON never leaks raw directory paths.
	infos := make([]Worktree, len(wts))
	for i, w := range wts {
		infos[i] = w.info
	}
	b, _ := json.Marshal(infos)
	if strings.Contains(string(b), base) || strings.Contains(string(b), filepath.Dir(base)) {
		t.Fatalf("raw path leaked in JSON: %s", b)
	}
}

func TestSafeWorktreeIDEdgeCases(t *testing.T) {
	seen := map[string]int{}
	if got := safeWorktreeID("!!!", seen); got != "worktree" {
		t.Errorf("blank slug = %q", got)
	}
	long := strings.Repeat("a", 80)
	if got := safeWorktreeID(long, seen); len(got) != 60 {
		t.Errorf("long slug len = %d", len(got))
	}
	if got := safeWorktreeID(long, seen); !strings.HasSuffix(got, "-2") {
		t.Errorf("duplicate long slug = %q", got)
	}
}

func makeLinkedWorktreeRepo(t *testing.T) (mainDir, linkedDir, detachedDir string, ids map[string]string) {
	t.Helper()
	needGit(t)
	root := t.TempDir()
	mainDir = filepath.Join(root, "alpha")
	linkedDir = filepath.Join(root, "alpha-feat")
	detachedDir = filepath.Join(root, "alpha-live")
	r := &testRepo{t: t, dir: mainDir, ids: map[string]string{}}
	if err := os.MkdirAll(mainDir, 0o755); err != nil {
		t.Fatal(err)
	}
	r.git("", "init", "-q", "-b", "main", "--template=")
	r.write("README.md", "hello\n", 0o644)
	r.commit("base", "Initial commit")
	r.git("", "update-ref", "refs/remotes/origin/main", r.ids["base"])
	r.git("", "worktree", "add", "-q", "-b", "feat/worktrees", linkedDir)
	lr := &testRepo{t: t, dir: linkedDir, tick: r.tick, ids: r.ids}
	lr.write("feature.txt", "added on branch\n", 0o644)
	lr.commit("feat", "Add feature file")
	r.git("", "worktree", "add", "-q", "--detach", detachedDir, r.ids["feat"])
	// Make linked worktree dirty with an untracked file.
	if err := os.WriteFile(filepath.Join(linkedDir, "scratch.tmp"), []byte("wip\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	// Make main worktree's index stale without changing content.
	later := time.Now().Add(2 * time.Hour)
	if err := os.Chtimes(filepath.Join(mainDir, "README.md"), later, later); err != nil {
		t.Fatal(err)
	}
	return mainDir, linkedDir, detachedDir, r.ids
}

func TestWorktreesFromMainAndLinkedPath(t *testing.T) {
	t.Parallel()
	mainDir, linkedDir, _, ids := makeLinkedWorktreeRepo(t)
	mainIdxBefore := snapshot(t, filepath.Join(mainDir, ".git"))
	linkedBefore := snapshot(t, linkedDir)

	for _, tc := range []struct {
		name      string
		clonePath string
		wantCur   string
	}{
		{"main repo path", mainDir, "alpha"},
		{"linked worktree path", linkedDir, "alpha-feat"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			svc := New(Options{Repos: map[string]string{"example/alpha": tc.clonePath}})
			get := api(t, svc)
			checkWorktreeInfos(t, get, filepath.Dir(mainDir), tc.wantCur, ids)
			checkWorktreeEndpoints(t, get, ids)
		})
	}

	if d := diffSnapshots(mainIdxBefore, snapshot(t, filepath.Join(mainDir, ".git"))); len(d) > 0 {
		t.Fatalf("main .git mutated: %v", d)
	}
	if d := diffSnapshots(linkedBefore, snapshot(t, linkedDir)); len(d) > 0 {
		t.Fatalf("linked worktree mutated: %v", d)
	}
}

func checkWorktreeInfos(t *testing.T, get func(string, any) int, leakRoot, wantCur string, ids map[string]string) {
	t.Helper()
	var rep ReposReply
	if code := get("/api/prdrafts/repos", &rep); code != 200 {
		t.Fatalf("status %d", code)
	}
	b, _ := json.Marshal(rep)
	if strings.Contains(string(b), leakRoot) {
		t.Fatalf("raw path leaked: %s", b)
	}
	if len(rep.Repos) != 1 || !rep.Repos[0].Clone || rep.Repos[0].Repo != "example/alpha" {
		t.Fatalf("repos: %+v", rep)
	}
	if rep.Repos[0].DefaultBase != "origin/main" {
		t.Errorf("defaultBase = %q, want origin/main", rep.Repos[0].DefaultBase)
	}
	checkWorktreeEntries(t, rep.Repos[0].Worktrees, wantCur, ids)
}

func checkWorktreeEntries(t *testing.T, wts []Worktree, wantCur string, ids map[string]string) {
	t.Helper()
	byID := map[string]Worktree{}
	for _, wt := range wts {
		byID[wt.ID] = wt
	}
	if len(byID) != 3 {
		t.Fatalf("worktrees: %+v", wts)
	}
	if !byID[wantCur].Current {
		t.Errorf("expected %q to be current: %+v", wantCur, byID[wantCur])
	}
	if byID["alpha"].Dirty == nil || *byID["alpha"].Dirty {
		t.Errorf("main should be clean: %+v", byID["alpha"])
	}
	if byID["alpha-feat"].Dirty == nil || !*byID["alpha-feat"].Dirty || byID["alpha-feat"].Branch != "feat/worktrees" {
		t.Errorf("linked should be dirty on feat/worktrees: %+v", byID["alpha-feat"])
	}
	if !byID["alpha-live"].Detached || byID["alpha-live"].Head != ids["feat"] {
		t.Errorf("detached worktree: %+v", byID["alpha-live"])
	}
}

func checkWorktreeEndpoints(t *testing.T, get func(string, any) int, ids map[string]string) {
	t.Helper()
	var refs RefsReply
	if code := get("/api/prdrafts/repo/refs?repo="+url.QueryEscape("example/alpha"), &refs); code != 200 || !refs.Clone {
		t.Fatalf("refs: %d %+v", code, refs)
	}
	checkWorktreeCompare(t, get)
	var one CommitReply
	cu := "/api/prdrafts/repo/commit/" + ids["feat"] + "?repo=" + url.QueryEscape("example/alpha")
	if code := get(cu, &one); code != 200 || one.Commit.Subject != "Add feature file" {
		t.Fatalf("commit: %d %+v", code, one)
	}
	if code := get(cu, &one); code != 200 || one.Commit.ID != ids["feat"] {
		t.Fatalf("cached commit: %d %+v", code, one)
	}
	var src SourceReply
	su := "/api/prdrafts/repo/source?repo=" + url.QueryEscape("example/alpha") + "&compare=feat/worktrees"
	if code := get(su, &src); code != 200 || !src.Clone || src.Tip != ids["feat"][:7] {
		t.Fatalf("source: %d %+v", code, src)
	}
}

func checkWorktreeCompare(t *testing.T, get func(string, any) int) {
	t.Helper()
	var cmp CompareReply
	q := url.Values{"repo": {"example/alpha"}, "base": {"main"}, "compare": {"feat/worktrees"}}
	if code := get("/api/prdrafts/repo/compare?"+q.Encode(), &cmp); code != 200 || cmp.Problem != "" {
		t.Fatalf("compare: %d %+v", code, cmp)
	}
	if cmp.Diff == nil || len(cmp.Diff.Files) != 1 || cmp.Diff.Files[0].Path != "feature.txt" {
		t.Errorf("diff: %+v", cmp.Diff)
	}
	if cmp.Total != 1 || len(cmp.Commits) != 1 || cmp.CommitsFrom != "clone" {
		t.Errorf("commits: %+v", cmp)
	}
	var defCmp CompareReply
	if code := get("/api/prdrafts/repo/compare?repo="+url.QueryEscape("example/alpha"), &defCmp); code != 200 || !defCmp.Clone {
		t.Fatalf("default compare: %d %+v", code, defCmp)
	}
}

func TestWorktreesHostileFilterSkipsDirty(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell script trap")
	}
	r := newTestRepo(t)
	trap := newTrap(t)
	hostile := trap.config()
	trap.plant(r, hostile)
	trap.environment(t, hostile)

	svc := New(Options{Repos: map[string]string{"example/sample": r.dir}})
	rep := svc.Repos(context.Background())
	if len(rep.Repos) != 1 || !rep.Repos[0].Clone || len(rep.Repos[0].Worktrees) == 0 {
		t.Fatalf("repos: %+v", rep)
	}
	if rep.Repos[0].Worktrees[0].Dirty != nil {
		t.Errorf("expected dirty to be nil when filters are configured, got %v", *rep.Repos[0].Worktrees[0].Dirty)
	}
	if b, err := os.ReadFile(trap.canary); err == nil {
		t.Fatalf("hostile program ran: %s", b)
	}
}

func TestReposEndpointsErrorsAndListing(t *testing.T) {
	mainDir, _, _, ids := makeLinkedWorktreeRepo(t)
	emptyDrafts := t.TempDir()
	missingRepo := filepath.Join(t.TempDir(), "missing")
	notGitRepo := t.TempDir()
	svc := New(Options{
		Dir:   emptyDrafts,
		Repos: map[string]string{"example/alpha": mainDir, "example/broken": missingRepo, "example/notgit": notGitRepo},
	})
	listing := svc.List()
	if len(listing.Drafts) != 0 || len(listing.Repos) != 3 || listing.Repos[0] != "example/alpha" {
		t.Fatalf("listing: %+v", listing)
	}
	get := api(t, svc)
	checkUnconfiguredRepo(t, get, ids["base"])
	checkBrokenRepo(t, get)
	checkRepoRefAndCommitErrors(t, svc, get)
}

func checkUnconfiguredRepo(t *testing.T, get func(string, any) int, sha string) {
	t.Helper()
	for _, path := range []string{
		"/api/prdrafts/repo/refs?repo=unknown/repo",
		"/api/prdrafts/repo/compare?repo=unknown/repo&base=main&compare=main",
		"/api/prdrafts/repo/commit/" + sha + "?repo=unknown/repo",
		"/api/prdrafts/repo/source?repo=unknown/repo",
	} {
		var errBody map[string]string
		if code := get(path, &errBody); code != http.StatusNotFound {
			t.Errorf("%s: got %d, want 404", path, code)
		}
	}
}

func checkBrokenRepo(t *testing.T, get func(string, any) int) {
	t.Helper()
	var repos ReposReply
	get("/api/prdrafts/repos", &repos)
	if repos.Repos[1].Clone || repos.Repos[1].Problem == "" {
		t.Errorf("broken repo: %+v", repos.Repos[1])
	}
	var badRefs RefsReply
	if code := get("/api/prdrafts/repo/refs?repo=example/broken", &badRefs); code != 200 || badRefs.Clone || badRefs.Problem == "" {
		t.Errorf("broken refs: %d %+v", code, badRefs)
	}
	var badCmp CompareReply
	if code := get("/api/prdrafts/repo/compare?repo=example/broken&base=main&compare=main", &badCmp); code != 200 || badCmp.Clone || badCmp.Problem == "" {
		t.Errorf("broken compare: %d %+v", code, badCmp)
	}
	checkBrokenRepoSource(t, get)
}

func checkBrokenRepoSource(t *testing.T, get func(string, any) int) {
	t.Helper()
	for _, tc := range []struct {
		name string
		path string
	}{
		{"missing empty compare", "/api/prdrafts/repo/source?repo=example/broken"},
		{"missing invalid compare", "/api/prdrafts/repo/source?repo=example/broken&compare=bad..ref"},
		{"notgit empty compare", "/api/prdrafts/repo/source?repo=example/notgit"},
		{"notgit invalid compare", "/api/prdrafts/repo/source?repo=example/notgit&compare=bad..ref"},
	} {
		var badSrc SourceReply
		if code := get(tc.path, &badSrc); code != 200 || badSrc.Clone || badSrc.Problem == "" {
			t.Errorf("broken source (%s): %d %+v", tc.name, code, badSrc)
		}
	}
	var okSrc SourceReply
	if code := get("/api/prdrafts/repo/source?repo=example/alpha", &okSrc); code != 200 || !okSrc.Clone || okSrc.Problem != "" {
		t.Errorf("valid source with empty compare: %d %+v", code, okSrc)
	}
}

func checkRepoRefAndCommitErrors(t *testing.T, svc *Service, get func(string, any) int) {
	t.Helper()
	var refErr CompareReply
	q := url.Values{"repo": {"example/alpha"}, "base": {"no-such-branch"}, "compare": {"main"}}
	if code := get("/api/prdrafts/repo/compare?"+q.Encode(), &refErr); code != 200 || refErr.Which != "base" || refErr.Problem == "" {
		t.Errorf("missing base: %d %+v", code, refErr)
	}
	req := httptest.NewRequest(http.MethodGet, "/api/prdrafts/repo/compare?repo=example/alpha&base="+strings.Repeat("a", 1025), nil)
	rec := httptest.NewRecorder()
	mux := http.NewServeMux()
	svc.Register(mux)
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Errorf("too long: got %d, want 400", rec.Code)
	}
	var noCommit map[string]string
	if code := get("/api/prdrafts/repo/commit/notasha?repo=example/alpha", &noCommit); code != http.StatusNotFound {
		t.Errorf("bad sha: got %d, want 404", code)
	}
	if code := get("/api/prdrafts/repo/commit/"+strings.Repeat("0", 40)+"?repo=example/alpha", &noCommit); code != http.StatusNotFound {
		t.Errorf("missing sha: got %d, want 404", code)
	}
}

func TestDemoReposEndpoints(t *testing.T) {
	svc := New(Options{Demo: true})
	listing := svc.List()
	if !listing.Sample || len(listing.Repos) != 2 {
		t.Fatalf("demo listing: %+v", listing)
	}
	get := api(t, svc)
	checkDemoRepoQueries(t, get)
	checkDemoNotFound(t, get)
}

func checkDemoRepoQueries(t *testing.T, get func(string, any) int) {
	t.Helper()
	var rep ReposReply
	if code := get("/api/prdrafts/repos", &rep); code != 200 || !rep.Sample || len(rep.Repos) != 2 {
		t.Fatalf("demo repos: %d %+v", code, rep)
	}
	var refs RefsReply
	if code := get("/api/prdrafts/repo/refs?repo=example/sample", &refs); code != 200 || !refs.Clone || len(refs.Refs) == 0 {
		t.Fatalf("demo refs: %d %+v", code, refs)
	}
	checkDemoCompares(t, get)
	var one CommitReply
	if code := get("/api/prdrafts/repo/commit/5a1e3c9?repo=example/sample", &one); code != 200 || one.Commit.Short != "5a1e3c9" {
		t.Fatalf("demo commit: %d %+v", code, one)
	}
	var toolsOne CommitReply
	if code := get("/api/prdrafts/repo/commit/5a1e3c9?repo=example/tools", &toolsOne); code != 200 || len(toolsOne.Diff.Files) != 1 {
		t.Fatalf("demo tools commit: %d %+v", code, toolsOne)
	}
	var src SourceReply
	if code := get("/api/prdrafts/repo/source?repo=example/sample", &src); code != 200 || !src.Clone {
		t.Fatalf("demo source: %d %+v", code, src)
	}
}

func checkDemoCompares(t *testing.T, get func(string, any) int) {
	t.Helper()
	var cmp CompareReply
	if code := get("/api/prdrafts/repo/compare?repo=example/sample", &cmp); code != 200 || cmp.Diff == nil || len(cmp.Diff.Files) == 0 {
		t.Fatalf("demo compare: %d %+v", code, cmp)
	}
	var same CompareReply
	if code := get("/api/prdrafts/repo/compare?repo=example/tools&base=main&compare=main", &same); code != 200 || len(same.Diff.Files) != 0 {
		t.Fatalf("demo same compare: %d %+v", code, same)
	}
	var toolsCmp CompareReply
	if code := get("/api/prdrafts/repo/compare?repo=example/tools&base=main&compare=feat/output-format", &toolsCmp); code != 200 || len(toolsCmp.Diff.Files) != 1 {
		t.Fatalf("demo tools compare: %d %+v", code, toolsCmp)
	}
}

func checkDemoNotFound(t *testing.T, get func(string, any) int) {
	t.Helper()
	var nf map[string]string
	for _, p := range []string{
		"/api/prdrafts/repo/refs?repo=nope/x",
		"/api/prdrafts/repo/compare?repo=nope/x",
		"/api/prdrafts/repo/commit/5a1e3c9?repo=nope/x",
		"/api/prdrafts/repo/source?repo=nope/x",
		"/api/prdrafts/repo/commit/deadbeef?repo=example/sample",
	} {
		if code := get(p, &nf); code != http.StatusNotFound {
			t.Errorf("%s: got %d, want 404", p, code)
		}
	}
}

func TestDefaultBaseAndCompareFallbacks(t *testing.T) {
	t.Parallel()
	needGit(t)
	dir := filepath.Join(t.TempDir(), "custom")
	r := &testRepo{t: t, dir: dir, ids: map[string]string{}}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	r.git("", "init", "-q", "-b", "trunk", "--template=")
	r.write("a.txt", "one\n", 0o644)
	r.commit("c1", "First commit")
	c := clone{dir: dir}
	if got := c.defaultBase(context.Background()); got != "trunk" {
		t.Errorf("defaultBase = %q, want trunk", got)
	}
	if got := defaultCompareFor([]Worktree{{Current: true, Head: r.ids["c1"]}}, "trunk"); got != r.ids["c1"] {
		t.Errorf("defaultCompareFor detached = %q, want %q", got, r.ids["c1"])
	}
	if got := defaultCompareFor(nil, "trunk"); got != "trunk" {
		t.Errorf("defaultCompareFor empty = %q, want trunk", got)
	}
	if d := (clone{dir: filepath.Join(t.TempDir(), "absent")}).dirty(context.Background()); d != nil {
		t.Errorf("dirty missing dir = %v, want nil", *d)
	}
	if c.hasFilters(context.Background()) {
		t.Errorf("clean repo reported filters")
	}
	if !(clone{dir: filepath.Join(t.TempDir(), "absent")}).hasFilters(context.Background()) {
		t.Errorf("unreadable repo should fail closed on hasFilters")
	}
}
