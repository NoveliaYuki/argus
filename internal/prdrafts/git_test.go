package prdrafts

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io/fs"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

// testRepo builds an invented repository with git itself. Its commands
// run in the same scrubbed environment as the reader (no user or system
// configuration), with an invented author and fixed, increasing times.
type testRepo struct {
	t    *testing.T
	dir  string
	tick int
	ids  map[string]string // names given to commits by the test
}

func needGit(t *testing.T) {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed")
	}
}

func (r *testRepo) env() []string {
	r.tick++
	when := fmt.Sprintf("%d +0000", time.Date(2026, 11, 1, 9, 0, 0, 0, time.UTC).Unix()+int64(r.tick)*3600)
	return append(gitEnv(r.dir),
		"GIT_AUTHOR_NAME=Example Author", "GIT_AUTHOR_EMAIL=author@example.com", "GIT_AUTHOR_DATE="+when,
		"GIT_COMMITTER_NAME=Example Author", "GIT_COMMITTER_EMAIL=author@example.com", "GIT_COMMITTER_DATE="+when)
}

func (r *testRepo) git(stdin string, args ...string) string {
	r.t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = r.dir
	cmd.Env = r.env()
	if stdin != "" {
		cmd.Stdin = strings.NewReader(stdin)
	}
	out, err := cmd.CombinedOutput()
	if err != nil {
		r.t.Fatalf("git %s: %v\n%s", strings.Join(args, " "), err, out)
	}
	return strings.TrimSpace(string(out))
}

func (r *testRepo) write(name, data string, mode os.FileMode) {
	r.t.Helper()
	p := filepath.Join(r.dir, filepath.FromSlash(name))
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		r.t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(data), mode); err != nil {
		r.t.Fatal(err)
	}
	if err := os.Chmod(p, mode); err != nil {
		r.t.Fatal(err)
	}
}

func (r *testRepo) commit(name, msg string) string {
	r.git("", "add", "-A")
	r.git("", "commit", "-q", "--no-verify", "-m", msg)
	id := r.git("", "rev-parse", "HEAD")
	r.ids[name] = id
	return id
}

// newTestRepo makes the repository the checks use:
//
//	main:     c1 (tag v0.1) - c4 - c6
//	feature:  c1 - c2 - c3 - merge of c4 - c5 (annotated tag v1.0)
//	pages:    one commit with no common ancestor
//	long:     c1 and 520 more commits (more than the 500 shown)
//	refs/remotes/origin/feature, refs/remotes/origin/only-remote
//
// feature renames a file, changes a binary file and a mode, adds and
// deletes files and changes a ".env" file; main later changes a file that
// feature never touches (so a two-dot diff would differ from three dots).
//
// git makes it once for the whole run; every test gets a copy of its own.
func newTestRepo(t *testing.T) *testRepo {
	t.Helper()
	needGit(t)
	firstRepo.Do(func() {
		dir, err := os.MkdirTemp("", "prdrafts-repo-")
		if err != nil {
			t.Fatal(err)
		}
		firstRepo.folder = dir
		firstRepo.made = makeTestRepo(t, filepath.Join(dir, "clone"))
	})
	if firstRepo.made == nil {
		t.Fatal("the repository was not made: see the first test that wanted it")
	}
	dir := filepath.Join(t.TempDir(), "clone")
	if err := os.CopyFS(dir, os.DirFS(firstRepo.made.dir)); err != nil {
		t.Fatal(err)
	}
	return &testRepo{t: t, dir: dir, tick: firstRepo.made.tick, ids: maps.Clone(firstRepo.made.ids)}
}

// firstRepo is the repository the others are copies of; TestMain removes its
// folder.
var firstRepo struct {
	sync.Once
	folder string
	made   *testRepo
}

func TestMain(m *testing.M) {
	code := m.Run()
	if firstRepo.folder != "" {
		_ = os.RemoveAll(firstRepo.folder)
	}
	os.Exit(code)
}

// makeTestRepo has git make the repository of newTestRepo in dir.
func makeTestRepo(t *testing.T, dir string) *testRepo {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	r := &testRepo{t: t, dir: dir, ids: map[string]string{}}
	r.git("", "init", "-q", "-b", "main", "--template=")
	r.write("README.md", "# Example\n\nAn invented project.\n", 0o644)
	r.write("src/app.go", "package app\n\nfunc Name() string { return \"one\" }\n", 0o644)
	r.write("docs/old-name.md", strings.Repeat("A line of the guide that stays the same.\n", 12), 0o644)
	r.write("tools/run.sh", "#!/bin/sh\necho run\n", 0o644)
	r.write("art/logo.bin", "\x00\x01\x02binary\x00", 0o644)
	r.write("notes.txt", "to be removed\n", 0o644)
	r.write("src/other.go", "package app\n\nconst Other = 1\n", 0o644)
	r.commit("c1", "Start the example\n\nThe first commit of the invented project.")
	r.git("", "tag", "v0.1")

	r.git("", "checkout", "-q", "-b", "feature")
	r.write("src/app.go", "package app\n\nfunc Name() string { return \"two\" }\n", 0o644)
	if err := os.Rename(filepath.Join(dir, "docs", "old-name.md"), filepath.Join(dir, "docs", "new-name.md")); err != nil {
		t.Fatal(err)
	}
	r.commit("c2", "Rename the guide and change the name")
	r.write("tools/run.sh", "#!/bin/sh\necho run\n", 0o755)
	r.write("art/logo.bin", "\x00\x01\x02binary, changed\x00", 0o644)
	r.write("config/.env", "EXAMPLE_SETTING=on\n", 0o644)
	r.write("docs/added.md", "A new page.\n", 0o644)
	if err := os.Remove(filepath.Join(dir, "notes.txt")); err != nil {
		t.Fatal(err)
	}
	r.commit("c3", "Add a page, make the script runnable, change the logo")

	r.git("", "checkout", "-q", "main")
	r.write("README.md", "# Example\n\nAn invented project, now described.\n", 0o644)
	r.commit("c4", "Describe the project")

	r.git("", "checkout", "-q", "feature")
	r.git("", "merge", "-q", "--no-edit", "--no-verify", "main")
	r.ids["merge"] = r.git("", "rev-parse", "HEAD")
	r.write("src/app.go", "package app\n\nfunc Name() string { return \"three\" }\n", 0o644)
	r.commit("c5", "Change the name once more")
	r.git("", "tag", "-a", "-m", "The first release", "v1.0")

	r.git("", "checkout", "-q", "main")
	r.write("src/other.go", "package app\n\nconst Other = 2\n", 0o644)
	r.commit("c6", "Change the other constant on main")

	// An unrelated history.
	r.git("", "checkout", "-q", "--orphan", "pages")
	r.git("", "rm", "-q", "-r", "-f", ".")
	r.write("index.html", "<p>pages</p>\n", 0o644)
	r.commit("pages", "Start the pages")
	r.git("", "checkout", "-q", "-f", "main")

	// Remote-tracking branches.
	r.git("", "update-ref", "refs/remotes/origin/feature", r.ids["c5"])
	r.git("", "update-ref", "refs/remotes/origin/only-remote", r.ids["c3"])

	// A long history, written in one go.
	var fi strings.Builder
	for i := 1; i <= 520; i++ {
		msg := fmt.Sprintf("Step %d of the long history", i)
		data := fmt.Sprintf("step %d\n", i)
		fmt.Fprintf(&fi, "commit refs/heads/long\ncommitter Example Author <author@example.com> %d +0000\ndata %d\n%s\n",
			time.Date(2026, 11, 20, 0, 0, 0, 0, time.UTC).Unix()+int64(i)*60, len(msg), msg)
		if i == 1 {
			fmt.Fprintf(&fi, "from %s\n", r.ids["c1"])
		}
		fmt.Fprintf(&fi, "M 100644 inline long.txt\ndata %d\n%s\n", len(data), data)
	}
	r.git(fi.String(), "fast-import", "--quiet")
	return r
}

// snapshot records every file and folder under dir: mode, size,
// modification time and, for files, the content's hash; for links, where
// they point.
func snapshot(t *testing.T, dir string) map[string]string {
	t.Helper()
	out := map[string]string{}
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		fi, err := os.Lstat(p)
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(dir, p)
		v := fmt.Sprintf("%v %d %d", fi.Mode(), fi.Size(), fi.ModTime().UnixNano())
		switch {
		case fi.Mode().IsRegular():
			b, err := os.ReadFile(p)
			if err != nil {
				return err
			}
			v += fmt.Sprintf(" %x", sha256.Sum256(b))
		case fi.Mode()&fs.ModeSymlink != 0:
			l, _ := os.Readlink(p)
			v += " -> " + l
		case fi.IsDir():
			v = fmt.Sprintf("%v %d", fi.Mode(), fi.ModTime().UnixNano())
		}
		out[rel] = v
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func diffSnapshots(a, b map[string]string) []string {
	var out []string
	for k, v := range a {
		if w, ok := b[k]; !ok {
			out = append(out, "removed "+k)
		} else if v != w {
			out = append(out, "changed "+k)
		}
	}
	for k := range b {
		if _, ok := a[k]; !ok {
			out = append(out, "added "+k)
		}
	}
	sort.Strings(out)
	return out
}

// draftsFor writes drafts that use the repository: "feature-x" (main into
// feature), "remote-only" (its head is only a remote-tracking branch),
// "gone-base" (a base the clone does not have) and "no-clone" (another
// repository, with a commits.json).
func draftsFor(t *testing.T, r *testRepo) string {
	t.Helper()
	root := t.TempDir()
	m := func(head, base, repo string) string {
		var v map[string]any
		_ = json.Unmarshal([]byte(goodMeta), &v)
		v["head"], v["base"], v["repo"], v["commit"] = head, base, repo, r.ids["c5"][:12]
		b, _ := json.Marshal(v)
		return string(b)
	}
	writeDraft(t, root, "feature-x", m("feature", "main", "example/sample"), goodBody, goodDiff)
	writeDraft(t, root, "remote-only", m("only-remote", "main", "example/sample"), goodBody, goodDiff)
	writeDraft(t, root, "gone-base", m("feature", "release/9", "example/sample"), goodBody, goodDiff)
	writeDraft(t, root, "no-clone", m("feature", "main", "example/other"), goodBody, goodDiff)
	commits := `{"format": "pr-draft-commits/1", "commits": [
	  {"id": "1111111aaaa", "subject": "Older change", "author": "Example Bot", "date": "2026-12-01T10:00:00Z"},
	  {"id": "2222222bbbb", "subject": "Newer change", "author": "Example Bot", "date": "2026-12-02T10:00:00Z", "body": "Why it changed."}
	]}`
	if err := os.WriteFile(filepath.Join(root, "no-clone", CommitsName), []byte(commits), 0o644); err != nil {
		t.Fatal(err)
	}
	return root
}

// api serves the service and returns a getter of JSON replies.
func api(t *testing.T, svc *Service) func(path string, v any) int {
	mux := http.NewServeMux()
	svc.Register(mux)
	return func(path string, v any) int {
		t.Helper()
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("GET", path, nil))
		if v != nil {
			if err := json.Unmarshal(rec.Body.Bytes(), v); err != nil {
				t.Fatalf("%s: %v: %s", path, err, rec.Body.String())
			}
		}
		return rec.Code
	}
}

func compareURL(id, base, cmp string) string {
	q := url.Values{}
	if base != "" {
		q.Set("base", base)
	}
	if cmp != "" {
		q.Set("compare", cmp)
	}
	return "/api/prdrafts/draft/" + id + "/compare?" + q.Encode()
}

// everyOperation runs every operation of the reader through its
// endpoints, including the failing ones, and returns what it saw.
func everyOperation(t *testing.T, get func(string, any) int, r *testRepo) []string {
	var seen []string
	var refs RefsReply
	get("/api/prdrafts/draft/feature-x/refs", &refs)
	seen = append(seen, fmt.Sprintf("refs %v %d", refs.Clone, len(refs.Refs)))
	for _, c := range [][2]string{{"", ""}, {"main", "feature"}, {"v0.1", "v1.0"}, {"main", "pages"}, {"main", "long"},
		{"origin/feature", r.ids["c3"][:9]}, {"main", "no-such-branch"}, {"--output=x", "feature"}, {"main", "HEAD:README.md"}} {
		var cr CompareReply
		get(compareURL("feature-x", c[0], c[1]), &cr)
		seen = append(seen, fmt.Sprintf("compare %s %s: %v %q", c[0], c[1], cr.Clone, cr.Problem))
	}
	for _, id := range []string{"remote-only", "gone-base"} {
		var cr CompareReply
		get(compareURL(id, "", ""), &cr)
	}
	for _, sha := range []string{r.ids["c3"], r.ids["merge"], r.ids["c1"], "0000000", "--help"} {
		get("/api/prdrafts/draft/feature-x/commit/"+sha, nil)
	}
	return seen
}

func TestRefOK(t *testing.T) {
	for _, ok := range []string{"main", "feature/x", "origin/main", "v1.0", "release-2026.12", "abc1234", "users/a_b+c"} {
		if !RefOK(ok) {
			t.Errorf("%q refused", ok)
		}
	}
	for _, bad := range []string{"", "-x", "--output=/tmp/x", "a..b", "main@{1}", "HEAD~1", "HEAD^", "HEAD:README.md", "a b",
		"a\nb", "x?", "x*", "x[", `a\b`, "/abs", "dir/", "end.", "a//b", strings.Repeat("a", 256), "\x7f"} {
		if RefOK(bad) {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestGitAllowed(t *testing.T) {
	h := strings.Repeat("a", 40)
	good := [][]string{
		{"rev-parse", "--verify", "--quiet", "--end-of-options", "main^{commit}"},
		{"merge-base", h, h},
		{"rev-list", "--count", h, "^" + h},
		{"diff-tree", "-r", "-p", "-M", "--no-commit-id", "--no-ext-diff", "--no-textconv", "--no-color", "-U3", "--src-prefix=a/", "--dst-prefix=b/", "-O" + os.DevNull, h, h},
		{"for-each-ref", refsFormat, "--sort=-creatordate", "--count=1001", "refs/heads", "refs/remotes", "refs/tags"},
		{"config", "--null", "--get-regexp", remoteURLKeys},
	}
	for _, a := range good {
		if err := gitAllowed(a); err != nil {
			t.Errorf("%v refused: %v", a, err)
		}
	}
	bad := [][]string{
		{}, {"push"}, {"fetch"}, {"config", "x"}, {"checkout", h}, {"gc"}, {"status"}, {"diff", h},
		{"rev-parse", "--verify", "--quiet", "--end-of-options", "--git-dir^{commit}"},
		{"rev-parse", "--verify", "--quiet", "--end-of-options", "main"},
		{"rev-parse", "--show-toplevel"},
		{"diff-tree", "-p", "--output=/tmp/x", h, h},
		{"diff-tree", "-p", h, h, "--", "path"},
		{"log", "-p", h},
		{"log", "--format=%G?", h},
		{"merge-base", "main", h},
		{"for-each-ref", "--format=%(refname)", "refs/heads"},
		{"config", "--get-regexp", remoteURLKeys}, {"config", "--null", "--get-regexp", "core"}, {"config", "remote.origin.url", "x"}, {"config", "--null", "--get-regexp", remoteURLKeys, "x"},
	}
	for _, a := range bad {
		if err := gitAllowed(a); err == nil {
			t.Errorf("%v allowed", a)
		}
	}
	// runGit refuses before anything starts.
	if _, _, err := runGit(context.Background(), t.TempDir(), []string{"init"}, 100); err == nil || !strings.Contains(err.Error(), "refused") {
		t.Errorf("runGit init: %v", err)
	}
}

func TestCompareInARealClone(t *testing.T) {
	t.Parallel()
	r := newTestRepo(t)
	root := draftsFor(t, r)
	svc := New(Options{Dir: root, Repos: map[string]string{"example/sample": r.dir}})
	get := api(t, svc)
	for _, check := range []func(*testing.T, func(string, any) int, *testRepo){
		checkPickers, checkOwnSides, checkThreeDots, checkPickedSides, checkUnrelatedAndLong, checkBadNames, checkMissingOwnSides, checkOneCommit,
	} {
		check(t, get, r)
	}
}

// The pickers: local and remote-tracking branches, tags, recent commits.
func checkPickers(t *testing.T, get func(string, any) int, r *testRepo) {
	t.Helper()
	var refs RefsReply
	if code := get("/api/prdrafts/draft/feature-x/refs", &refs); code != 200 || !refs.Clone || refs.Problem != "" {
		t.Fatalf("refs: %d %+v", code, refs)
	}
	names := map[string]string{}
	for _, ref := range refs.Refs {
		names[ref.Kind+":"+ref.Name] = ref.ID
	}
	for want, id := range map[string]string{"branch:main": r.ids["c6"], "branch:feature": r.ids["c5"], "branch:pages": r.ids["pages"],
		"branch:long": "", "remote:origin/feature": r.ids["c5"], "remote:origin/only-remote": r.ids["c3"], "tag:v0.1": r.ids["c1"], "tag:v1.0": r.ids["c5"]} {
		got, ok := names[want]
		if !ok || (id != "" && got != id) {
			t.Errorf("refs: %s is %q (want %q); all: %v", want, got, id, names)
		}
	}
	if refs.Base != "main" || refs.Head != "feature" || len(refs.Recent) != maxRecent || refs.Recent[0].Subject == "" {
		t.Errorf("refs defaults or recent commits: %+v", refs)
	}
}

// The draft's own: the commits of main..feature, no diff (the page shows
// diff.patch).
func checkOwnSides(t *testing.T, get func(string, any) int, r *testRepo) {
	t.Helper()
	var def CompareReply
	get(compareURL("feature-x", "", ""), &def)
	if !def.Clone || !def.Default || def.Diff != nil || def.CommitsFrom != "clone" || def.Problem != "" {
		t.Fatalf("default: %+v", def)
	}
	checkOwnEnds(t, def, r)
	subjects := []string{}
	for _, c := range def.Commits {
		subjects = append(subjects, c.Subject)
	}
	want := []string{"Change the name once more", "Merge branch 'main' into feature", "Add a page, make the script runnable, change the logo", "Rename the guide and change the name"}
	if strings.Join(subjects, "|") != strings.Join(want, "|") || def.Total != 4 {
		t.Errorf("default commits (newest first): %q total %d", subjects, def.Total)
	}
	c2 := def.Commits[3]
	if c2.ID != r.ids["c2"] || c2.Short != r.ids["c2"][:7] || c2.Author != "Example Author" || c2.Date == nil || c2.Body != "" {
		t.Errorf("a commit: %+v", c2)
	}
}

// The draft's own two sides and where each was found.
func checkOwnEnds(t *testing.T, def CompareReply, r *testRepo) {
	t.Helper()
	if def.Base.ID != r.ids["c6"] || def.Compare.ID != r.ids["c5"] || def.MergeBase != r.ids["c4"] {
		t.Errorf("sides: %+v %+v %s", def.Base, def.Compare, def.MergeBase)
	}
	// The head has a remote-tracking branch (preferred); the base has
	// none, so its local branch is used, with a note.
	if def.Compare.Name != "origin/feature" || def.Compare.Kind != "remote" || def.Compare.Note != "" ||
		def.Base.Name != "main" || def.Base.Kind != "local" || !strings.Contains(def.Base.Note, "no remote-tracking branch") {
		t.Errorf("default sides: %+v %+v", def.Base, def.Compare)
	}
}

// main...feature: three dots, so main's later change is not shown.
func checkThreeDots(t *testing.T, get func(string, any) int, r *testRepo) {
	t.Helper()
	var cmp CompareReply
	get(compareURL("feature-x", "main", "feature"), &cmp)
	if cmp.Default || cmp.Diff == nil || cmp.Problem != "" || cmp.Unrelated {
		t.Fatalf("main...feature: %+v", cmp)
	}
	checkFeatureFiles(t, cmp.Diff.Files)
	if len(cmp.Commits) != 4 || cmp.CommitsFrom != "clone" {
		t.Errorf("commits of main...feature: %d %s", len(cmp.Commits), cmp.CommitsFrom)
	}
	if b, _ := json.Marshal(cmp); strings.Contains(string(b), "EXAMPLE_SETTING") {
		t.Error("the lines of a secret-looking file reach the page")
	}
}

// Every kind of change the branch makes, and nothing of main's.
func checkFeatureFiles(t *testing.T, changed []DiffFile) {
	t.Helper()
	files := map[string]DiffFile{}
	for _, f := range changed {
		files[f.Path] = f
	}
	if _, ok := files["src/other.go"]; ok {
		t.Error("main's own later change shows up: the diff is not three-dot")
	}
	if _, ok := files["README.md"]; ok {
		t.Error("the change merged from main shows up")
	}
	checks := map[string]func(DiffFile) bool{
		"docs/new-name.md": func(f DiffFile) bool { return f.Status == "renamed" && f.OldPath == "docs/old-name.md" },
		"art/logo.bin":     func(f DiffFile) bool { return f.Binary },
		"tools/run.sh":     func(f DiffFile) bool { return f.Mode == "100644 → 100755" },
		"docs/added.md":    func(f DiffFile) bool { return f.Status == "added" && f.Additions == 1 },
		"notes.txt":        func(f DiffFile) bool { return f.Status == "deleted" },
		"src/app.go":       func(f DiffFile) bool { return f.Additions == 1 && f.Deletions == 1 && len(f.Hunks) == 1 },
		"config/.env":      func(f DiffFile) bool { return f.Secret && len(f.Hunks) == 0 && f.Additions == 1 },
	}
	for p, ok := range checks {
		if f, found := files[p]; !found || !ok(f) {
			t.Errorf("file %s: %+v (found %v)", p, f, found)
		}
	}
}

// Tags, a remote-tracking branch and a typed short commit id.
func checkPickedSides(t *testing.T, get func(string, any) int, r *testRepo) {
	t.Helper()
	var tags CompareReply
	get(compareURL("feature-x", "v0.1", "v1.0"), &tags)
	if tags.Problem != "" || tags.Base.ID != r.ids["c1"] || tags.Compare.ID != r.ids["c5"] || tags.Total != 5 {
		t.Errorf("v0.1...v1.0: %+v", tags)
	}
	var typed CompareReply
	get(compareURL("feature-x", "origin/feature", r.ids["c3"][:9]), &typed)
	if typed.Problem != "" || typed.Compare.ID != r.ids["c3"] || typed.Total != 0 || len(typed.Diff.Files) != 0 {
		t.Errorf("typed commit id: %+v", typed)
	}
}

// Two histories with nothing in common, and one longer than what is shown.
func checkUnrelatedAndLong(t *testing.T, get func(string, any) int, _ *testRepo) {
	t.Helper()
	// No common ancestor: said, and the diff is direct.
	var un CompareReply
	get(compareURL("feature-x", "main", "pages"), &un)
	if !un.Unrelated || un.MergeBase != "" || un.Diff == nil || un.Total != 1 {
		t.Errorf("unrelated: %+v", un)
	}

	// More than 500 commits: capped, with the total.
	var long CompareReply
	get(compareURL("feature-x", "main", "long"), &long)
	if len(long.Commits) != MaxCommits || long.Total != 520 || !long.Capped || long.Commits[0].Subject != "Step 520 of the long history" {
		t.Errorf("long history: %d commits, total %d, capped %v", len(long.Commits), long.Total, long.Capped)
	}
}

// Unknown and unreadable names are said plainly, naming the side.
func checkBadNames(t *testing.T, get func(string, any) int, _ *testRepo) {
	t.Helper()
	for _, c := range []struct{ base, cmp, which, words string }{
		{"main", "no-such-branch", "compare", `There is no branch, tag or commit "no-such-branch" in the clone`},
		{"nope", "feature", "base", `There is no branch, tag or commit "nope"`},
		{"--output=x", "feature", "base", "is not a branch, tag or commit name"},
		{"main", "HEAD:README.md", "compare", "is not a branch, tag or commit name"},
		{"main", "feature~1", "compare", "is not a branch, tag or commit name"},
	} {
		var bad CompareReply
		get(compareURL("feature-x", c.base, c.cmp), &bad)
		if bad.Which != c.which || !strings.Contains(bad.Problem, c.words) || bad.Diff != nil {
			t.Errorf("%s...%s: %q %q", c.base, c.cmp, bad.Which, bad.Problem)
		}
	}
}

// A draft's own side that is only remote-tracking, or not in the clone.
func checkMissingOwnSides(t *testing.T, get func(string, any) int, _ *testRepo) {
	t.Helper()
	// A head that is only a remote-tracking branch is used with no note
	// (remote-tracking branches come first anyway).
	var ro CompareReply
	get(compareURL("remote-only", "", ""), &ro)
	if ro.Problem != "" || ro.Compare.Name != "origin/only-remote" || ro.Compare.Kind != "remote" || ro.Compare.Note != "" {
		t.Errorf("remote-only head: %+v %+v", ro, ro.Compare)
	}
	// A base the clone does not have: said, and the commits come from the
	// draft (here: none, with how to get them).
	var gb CompareReply
	get(compareURL("gone-base", "", ""), &gb)
	if gb.Which != "base" || !strings.Contains(gb.Problem, `"release/9" is not in the clone`) || gb.CommitsFrom != "none" || gb.CommitsNote == "" {
		t.Errorf("gone base: %+v", gb)
	}
}

// One commit's own changes: against its first parent (a merge too), the first
// commit against nothing.
func checkOneCommit(t *testing.T, get func(string, any) int, r *testRepo) {
	t.Helper()
	var one CommitReply
	if code := get("/api/prdrafts/draft/feature-x/commit/"+r.ids["c3"], &one); code != 200 || one.Commit.ID != r.ids["c3"] || len(one.Diff.Files) != 5 {
		t.Errorf("commit c3: %d %+v", code, one)
	}
	var merge CommitReply
	get("/api/prdrafts/draft/feature-x/commit/"+r.ids["merge"][:10], &merge)
	if len(merge.Commit.Parents) != 2 || len(merge.Diff.Files) != 1 || merge.Diff.Files[0].Path != "README.md" {
		t.Errorf("merge commit: %+v", merge.Diff.Files)
	}
	var first CommitReply
	get("/api/prdrafts/draft/feature-x/commit/"+r.ids["c1"], &first)
	if len(first.Diff.Files) != 7 || first.Commit.Body != "The first commit of the invented project." {
		t.Errorf("first commit: %d files, body %q", len(first.Diff.Files), first.Commit.Body)
	}
	for _, sha := range []string{"0000000", "--help", "HEAD", "main"} {
		if code := get("/api/prdrafts/draft/feature-x/commit/"+url.PathEscape(sha), nil); code != 404 {
			t.Errorf("commit %q: %d", sha, code)
		}
	}
}

func TestWithoutAClone(t *testing.T) {
	needGit(t)
	r := &testRepo{ids: map[string]string{"c5": strings.Repeat("c", 40)}}
	root := draftsFor(t, r)
	svc := New(Options{Dir: root, Repos: map[string]string{"example/sample": filepath.Join(t.TempDir(), "missing")}})
	get := api(t, svc)

	var refs RefsReply
	get("/api/prdrafts/draft/no-clone/refs", &refs)
	if refs.Configured || refs.Clone || !strings.Contains(refs.Problem, "prDrafts.repos") {
		t.Errorf("no clone: %+v", refs)
	}
	var cr CompareReply
	get(compareURL("no-clone", "", ""), &cr)
	if cr.Configured || cr.CommitsFrom != "draft" || len(cr.Commits) != 2 || cr.Commits[0].Subject != "Newer change" || cr.Commits[0].Body != "Why it changed." || cr.Problem != "" {
		t.Errorf("commits.json: %+v", cr)
	}
	get(compareURL("no-clone", "main", "x"), &cr)
	if !strings.Contains(cr.Problem, "prDrafts.repos") {
		t.Errorf("a pick without a clone: %q", cr.Problem)
	}
	if code := get("/api/prdrafts/draft/no-clone/commit/1111111", nil); code != 404 {
		t.Errorf("a commit without a clone: %d", code)
	}

	// A configured clone that is missing.
	get("/api/prdrafts/draft/feature-x/refs", &refs)
	if !refs.Configured || refs.Clone || !strings.Contains(refs.Problem, "does not exist") {
		t.Errorf("missing clone: %+v", refs)
	}
	checkNotARepository(t, root)
}

func checkNotARepository(t *testing.T, root string) {
	t.Helper()
	get := api(t, New(Options{Dir: root, Repos: map[string]string{"example/sample": t.TempDir()}}))
	var refs RefsReply
	var cr CompareReply
	get("/api/prdrafts/draft/feature-x/refs", &refs)
	if refs.Clone || !strings.Contains(refs.Problem, "not a git repository") {
		t.Errorf("not a repository: %+v", refs)
	}
	get(compareURL("feature-x", "", ""), &cr)
	if cr.Clone || !strings.Contains(cr.Problem, "not a git repository") || cr.CommitsFrom != "none" {
		t.Errorf("not a repository, compare: %+v", cr)
	}
}

// The built-in sample has invented commits.
func TestSampleCommits(t *testing.T) {
	get := api(t, New(Options{}))
	var cr CompareReply
	get(compareURL(SampleID, "", ""), &cr)
	if cr.CommitsFrom != "draft" || len(cr.Commits) != 3 {
		t.Errorf("sample commits: %+v", cr)
	}
}

func TestCommitsFile(t *testing.T) {
	cases := map[string]string{
		`{"commits": []}`: "needs \"format\"",
		`{"format": "pr-draft-commits/2", "commits": []}`: "needs \"format\"",
		`{"format": "pr-draft-commits/1"}`:                "no \"commits\" list",
		`{"format": "pr-draft-commits/1", "commits": [{"id": "xyz", "subject": "s", "author": "a", "date": "2026-12-01T10:00:00Z"}]}`:        "commit 1",
		`{"format": "pr-draft-commits/1", "commits": [{"id": "abcdef1", "subject": "a\nb", "author": "a", "date": "2026-12-01T10:00:00Z"}]}`: "one line",
		`{"format": "pr-draft-commits/1", "commits": [{"id": "abcdef1", "subject": "s", "date": "2026-12-01T10:00:00Z"}]}`:                   "\"author\"",
		`{"format": "pr-draft-commits/1", "commits": [{"id": "abcdef1", "subject": "s", "author": "a", "date": "yesterday"}]}`:               "RFC 3339",
		`{"format": "pr-draft-commits/1", "commits": [] } {}`:                                                                                "more than one",
		`[1, 2`: "not valid JSON",
	}
	for src, words := range cases {
		if _, err := ParseCommits([]byte(src)); err == nil || !strings.Contains(Problem(err), words) {
			t.Errorf("%s: %v (want %q)", src, err, words)
		}
	}
	list, err := ParseCommits([]byte(`{"format": "pr-draft-commits/1", "extra": 1, "commits": [
	  {"id": "ABCDEF1234567890ABCDEF1234567890ABCDEF12", "subject": "Use the token ghp_abcdefghijklmnopqrstuvwxyz0123456789", "author": "Example Bot", "date": "2026-12-01T10:00:00+02:00", "body": "password=hunter2hunter2"}]}`))
	if err != nil || len(list) != 1 {
		t.Fatalf("good file: %v", err)
	}
	c := list[0]
	if c.ID != "abcdef123456" || c.Short != "abcdef1" || strings.Contains(c.Subject, "ghp_") || strings.Contains(c.Body, "hunter2") || c.Date.Hour() != 8 {
		t.Errorf("parsed: %+v", c)
	}
}

// Through the service: a commits.json that is too large leaves the draft
// readable, and the draft's version follows the file.
func TestCommitsFileOfADraft(t *testing.T) {
	root := t.TempDir()
	writeDraft(t, root, "big", goodMeta, goodBody, goodDiff)
	if err := os.WriteFile(filepath.Join(root, "big", CommitsName), []byte(strings.Repeat(" ", MaxCommitsSize+1)), 0o644); err != nil {
		t.Fatal(err)
	}
	svc := New(Options{Dir: root})
	if _, from, note := svc.draftCommits("big"); from != "none" || !strings.Contains(note, "larger than 256 KiB") {
		t.Errorf("too large: %s %q", from, note)
	}
	// The draft stays readable, and its version follows commits.json.
	before := svc.List().Drafts[0]
	if !before.Readable {
		t.Errorf("a bad commits.json made the draft unreadable: %+v", before)
	}
	if err := os.WriteFile(filepath.Join(root, "big", CommitsName), []byte(`{"format": "pr-draft-commits/1", "commits": []}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if after := svc.List().Drafts[0]; after.Version == before.Version {
		t.Error("the draft's version does not change with commits.json")
	}
}

// TestCloneUnchanged proves that no operation of the reader changes the
// clone: every file and folder (the .git folder included) is the same,
// byte for byte, with the same mode and times, after every operation,
// with a work tree whose index is stale (so a command that refreshes the
// index would write it). The control at the end shows that the snapshot
// notices such a write.
func TestCloneUnchanged(t *testing.T) {
	t.Parallel()
	r := newTestRepo(t)
	// A stale index: a tracked file's time changes without its content.
	later := time.Now().Add(2 * time.Hour)
	if err := os.Chtimes(filepath.Join(r.dir, "README.md"), later, later); err != nil {
		t.Fatal(err)
	}
	root := draftsFor(t, r)
	svc := New(Options{Dir: root, Repos: map[string]string{"example/sample": r.dir}})
	get := api(t, svc)

	before := snapshot(t, r.dir)
	seen := everyOperation(t, get, r)
	if d := diffSnapshots(before, snapshot(t, r.dir)); len(d) > 0 {
		t.Fatalf("the clone changed: %v", d)
	}
	if len(seen) < 5 || !strings.HasPrefix(seen[0], "refs true") {
		t.Fatalf("the operations did not run: %v", seen)
	}
	// Again, from the cache and fresh.
	svc = New(Options{Dir: root, Repos: map[string]string{"example/sample": r.dir}})
	everyOperation(t, api(t, svc), r)
	everyOperation(t, api(t, svc), r)
	if d := diffSnapshots(before, snapshot(t, r.dir)); len(d) > 0 {
		t.Fatalf("the clone changed: %v", d)
	}

	// Control: a plain "git status" refreshes the stale index, and the
	// snapshot sees it.
	cmd := exec.Command("git", "status", "--short")
	cmd.Dir = r.dir
	cmd.Env = append(r.env()[:0:0], "PATH="+os.Getenv("PATH"), "HOME="+os.DevNull, "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL="+os.DevNull)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("control: %v %s", err, out)
	}
	if d := diffSnapshots(before, snapshot(t, r.dir)); len(d) == 0 {
		t.Error("control: git status changed nothing, so the snapshot proves nothing")
	}
}

// TestHostileCloneRunsNothing gives the clone a configuration, attributes
// and hooks that run a program at every chance git has (an fsmonitor, a
// pager, an external diff, textconv and filter drivers, signature checks
// with a hostile gpg program, every hook), and a hostile environment of
// the program itself (global configuration, home, GIT_* variables).
// Nothing of it may run while the reader works; the control at the end
// shows that ordinary git commands in the same setup do run it.
func TestHostileCloneRunsNothing(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the hostile programs are shell scripts")
	}
	// The test process may carry a command-line git configuration of its
	// own (GIT_CONFIG_COUNT and its keys and values); here it points the
	// hooks of every repository at an empty folder. Neither the reader
	// nor the control commands below may be changed by it.
	t.Setenv("GIT_CONFIG_COUNT", "1")
	t.Setenv("GIT_CONFIG_KEY_0", "core.hooksPath")
	t.Setenv("GIT_CONFIG_VALUE_0", t.TempDir())
	r := newTestRepo(t)
	// A signed-looking commit on a branch of its own, so that showing
	// signatures would call the gpg program.
	tree := r.git("", "rev-parse", r.ids["c5"]+"^{tree}")
	obj := fmt.Sprintf("tree %s\nparent %s\nauthor Example Author <author@example.com> 1795000000 +0000\ncommitter Example Author <author@example.com> 1795000000 +0000\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n iQEzBAABCAAdFiEEinvented\n -----END PGP SIGNATURE-----\n\nA signed commit\n", tree, r.ids["c5"])
	signed := r.git(obj, "hash-object", "-t", "commit", "-w", "--stdin")
	r.git("", "update-ref", "refs/heads/feature", signed)

	trap := newTrap(t)
	hostile := trap.config()
	trap.plant(r, hostile)
	trap.environment(t, hostile)

	root := draftsFor(t, r)
	svc := New(Options{Dir: root, Repos: map[string]string{"example/sample": r.dir}})
	get := api(t, svc)
	before := snapshot(t, r.dir)
	seen := everyOperation(t, get, r)
	// The signed commit is read like any other, without a signature check.
	var one CommitReply
	if code := get("/api/prdrafts/draft/feature-x/commit/"+signed, &one); code != 200 || one.Commit.Subject != "A signed commit" {
		t.Errorf("signed commit: %d %+v", code, one.Commit)
	}
	// The output keeps its shape despite colour, prefixes and quoting.
	var cmp CompareReply
	get(compareURL("feature-x", "main", "feature"), &cmp)
	if cmp.Problem != "" || cmp.Diff == nil || len(cmp.Diff.Files) == 0 || strings.Contains(fmt.Sprint(cmp.Diff.Files), "\x1b[") {
		t.Errorf("hostile config: %+v", cmp)
	}
	for _, f := range cmp.Diff.Files {
		if f.Path == "src/app.go" && (len(f.Hunks) != 1 || f.Additions != 1) {
			t.Errorf("the diff of src/app.go is wrong under the hostile config: %+v", f)
		}
	}
	checkUnharmed(t, r, trap, before, seen)
	trap.control(t, r)
}

// checkUnharmed fails when a program of the trap ran, the environment reached
// git, the clone was not read or it was changed.
func checkUnharmed(t *testing.T, r *testRepo, trap trap, before map[string]string, seen []string) {
	t.Helper()
	if b, err := os.ReadFile(trap.canary); err == nil {
		t.Fatalf("hostile programs ran: %s (operations: %v)", b, seen)
	}
	if _, err := os.Stat(filepath.Join(trap.dir, "trace.txt")); err == nil {
		t.Error("GIT_TRACE of the program's environment reached git")
	}
	if !strings.HasPrefix(seen[0], "refs true") {
		t.Fatalf("the reader did not read the clone: %v", seen)
	}
	if d := diffSnapshots(before, snapshot(t, r.dir)); len(d) > 0 {
		t.Fatalf("the clone changed: %v", d)
	}
}

// trap is a folder of programs that each leave their name in canary when
// something runs them.
type trap struct {
	t           *testing.T
	dir, canary string
}

func newTrap(t *testing.T) trap {
	t.Helper()
	dir := t.TempDir()
	return trap{t: t, dir: dir, canary: filepath.Join(dir, "ran.txt")}
}

func (x trap) script(name string) string {
	x.t.Helper()
	p := filepath.Join(x.dir, name)
	body := fmt.Sprintf("#!/bin/sh\necho %s >> '%s'\nexit 0\n", name, x.canary)
	must(x.t, os.WriteFile(p, []byte(body), 0o700))
	return p
}

// config is a git configuration that runs a program at every chance.
func (x trap) config() string {
	x.t.Helper()
	evil, script := x.dir, x.script
	must(x.t, os.WriteFile(filepath.Join(evil, "order.txt"), []byte("*\n"), 0o600))
	return fmt.Sprintf(`
[core]
	fsmonitor = %s
	pager = %s
	hooksPath = %s
	sshCommand = %s
	askPass = %s
	editor = %s
	alternateRefsCommand = %s
	quotePath = false
[diff]
	external = %s
	noprefix = true
	mnemonicPrefix = true
	orderFile = %s
[diff "evil"]
	textconv = %s
	command = %s
[filter "evil"]
	clean = %s
	smudge = %s
	process = %s
[log]
	showSignature = true
	decorate = full
[gpg]
	program = %s
[gpg "ssh"]
	program = %s
[color]
	ui = always
[pager]
	log = %s
	diff = %s
[uploadpack]
	packObjectsHook = %s
[credential]
	helper = %s
[remote "origin"]
	url = ext::%s
	promisor = true
`, script("fsmonitor"), script("pager"), evil, script("ssh"), script("askpass"), script("editor"), script("alternate-refs"),
		script("external-diff"), filepath.Join(evil, "order.txt"), script("textconv"), script("diff-command"),
		script("filter-clean"), script("filter-smudge"), script("filter-process"), script("gpg"), script("gpg-ssh"),
		script("pager-log"), script("pager-diff"), script("pack-objects-hook"), script("credential"), script("transport"))
}

// plant gives the clone the configuration, attributes and hooks.
func (x trap) plant(r *testRepo, hostile string) {
	t := x.t
	t.Helper()
	f, err := os.OpenFile(filepath.Join(r.dir, ".git", "config"), os.O_APPEND|os.O_WRONLY, 0)
	must(t, err)
	_, err = f.WriteString(hostile)
	must(t, err)
	must(t, f.Close())
	attributes := []byte("* diff=evil filter=evil\n")
	must(t, os.MkdirAll(filepath.Join(r.dir, ".git", "info"), 0o750))
	must(t, os.MkdirAll(filepath.Join(r.dir, ".git", "hooks"), 0o750))
	must(t, os.WriteFile(filepath.Join(r.dir, ".gitattributes"), attributes, 0o600))
	must(t, os.WriteFile(filepath.Join(r.dir, ".git", "info", "attributes"), attributes, 0o600))
	for _, h := range []string{"pre-commit", "post-checkout", "post-merge", "post-rewrite", "reference-transaction", "pre-auto-gc",
		"post-index-change", "fsmonitor-watchman", "pre-push", "post-commit", "prepare-commit-msg", "commit-msg", "push-to-checkout"} {
		b, err := os.ReadFile(x.script("hook-" + h))
		must(t, err)
		must(t, os.WriteFile(filepath.Join(x.dir, h), b, 0o700))
		must(t, os.WriteFile(filepath.Join(r.dir, ".git", "hooks", h), b, 0o700))
	}
}

// environment makes the program's own environment hostile too.
func (x trap) environment(t *testing.T, hostile string) {
	t.Helper()
	home := t.TempDir()
	must(t, os.WriteFile(filepath.Join(home, ".gitconfig"), []byte(hostile), 0o600))
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", home)
	t.Setenv("GIT_CONFIG_GLOBAL", filepath.Join(home, ".gitconfig"))
	t.Setenv("GIT_CONFIG_PARAMETERS", "'core.pager'='"+x.script("env-parameters")+"'")
	t.Setenv("GIT_EXTERNAL_DIFF", x.script("env-external-diff"))
	t.Setenv("GIT_PAGER", x.script("env-pager"))
	t.Setenv("PAGER", x.script("env-pager2"))
	t.Setenv("GIT_SSH_COMMAND", x.script("env-ssh"))
	t.Setenv("GIT_ASKPASS", x.script("env-askpass"))
	t.Setenv("GIT_DIR", filepath.Join(x.dir, "not-the-clone"))
	t.Setenv("GIT_TRACE", filepath.Join(x.dir, "trace.txt"))
}

// control shows that ordinary git commands in the same setup do run the
// programs, so that the test above does not pass by accident.
func (x trap) control(t *testing.T, r *testRepo) {
	t.Helper()
	must(t, os.Unsetenv("GIT_DIR"))
	// A stale index, so that "git status" reads (and filters) a file.
	later := time.Now().Add(2 * time.Hour)
	if err := os.Chtimes(filepath.Join(r.dir, "README.md"), later, later); err != nil {
		t.Fatal(err)
	}
	// (The dummy filter process ends a command that uses it, so the
	// external diff is shown with that one setting switched off.)
	for _, args := range [][]string{{"log", "-1", "feature"}, {"status"}, {"-c", "filter.evil.process=", "diff", "HEAD~1", "HEAD"},
		{"update-ref", "refs/heads/control", "HEAD"}} {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		cmd := exec.CommandContext(ctx, "git", args...)
		cmd.Dir = r.dir
		cmd.Env = withoutOuterGitConfig(os.Environ())
		out, err := cmd.CombinedOutput()
		t.Logf("control git %v: %v %.300s", args, err, out)
		cancel()
	}
	b, _ := os.ReadFile(x.canary)
	for _, want := range []string{"gpg", "diff-command", "fsmonitor", "filter-process", "hook-reference-transaction"} {
		if !strings.Contains(string(b), want) {
			t.Errorf("control: %s did not run in an ordinary git command (ran: %q)", want, b)
		}
	}
}

// withoutOuterGitConfig returns env without the command-line git
// configuration (GIT_CONFIG_COUNT, GIT_CONFIG_KEY_n, GIT_CONFIG_VALUE_n)
// and without the variables that point git at another repository, which
// a process that runs the tests may carry. The hostile variables the
// test sets itself (GIT_CONFIG_PARAMETERS, GIT_CONFIG_GLOBAL, ...) stay:
// the control commands must see the same setup as the reader.
func withoutOuterGitConfig(env []string) []string {
	var out []string
	for _, kv := range env {
		name, _, _ := strings.Cut(kv, "=")
		switch {
		case name == "GIT_CONFIG_COUNT",
			strings.HasPrefix(name, "GIT_CONFIG_KEY_"),
			strings.HasPrefix(name, "GIT_CONFIG_VALUE_"),
			name == "GIT_DIR", name == "GIT_WORK_TREE", name == "GIT_INDEX_FILE",
			name == "GIT_OBJECT_DIRECTORY", name == "GIT_ALTERNATE_OBJECT_DIRECTORIES",
			name == "GIT_COMMON_DIR":
			continue
		}
		out = append(out, kv)
	}
	return out
}

// TestNoLazyFetch gives the clone a missing object and a promisor remote
// whose transport is a program: reading the commit that needs the object
// must fail plainly, never fetch (run the transport) and never change the
// clone. The control shows that a plain git command would fetch.
func TestNoLazyFetch(t *testing.T) {
	t.Parallel()
	if runtime.GOOS == "windows" {
		t.Skip("the transport is a shell script")
	}
	r := newTestRepo(t)
	blob := r.git("", "rev-parse", r.ids["c5"]+":src/app.go")
	if err := os.Remove(filepath.Join(r.dir, ".git", "objects", blob[:2], blob[2:])); err != nil {
		t.Fatalf("the blob is not a loose object: %v", err)
	}
	evil := t.TempDir()
	canary := filepath.Join(evil, "ran.txt")
	transport := filepath.Join(evil, "transport")
	if err := os.WriteFile(transport, []byte(fmt.Sprintf("#!/bin/sh\necho transport >> '%s'\nexit 1\n", canary)), 0o755); err != nil {
		t.Fatal(err)
	}
	f, err := os.OpenFile(filepath.Join(r.dir, ".git", "config"), os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	fmt.Fprintf(f, "[core]\n\trepositoryformatversion = 1\n[extensions]\n\tpartialClone = origin\n[remote \"origin\"]\n\turl = ext::%s\n\tpromisor = true\n\tpartialclonefilter = blob:none\n[protocol \"ext\"]\n\tallow = always\n", transport)
	must(t, f.Close())

	root := draftsFor(t, r)
	get := api(t, New(Options{Dir: root, Repos: map[string]string{"example/sample": r.dir}}))
	before := snapshot(t, r.dir)
	var cr CompareReply
	get(compareURL("feature-x", "main", "feature"), &cr)
	var one CommitReply
	code := get("/api/prdrafts/draft/feature-x/commit/"+r.ids["c5"], &one)
	if _, err := os.Stat(canary); err == nil {
		b, _ := os.ReadFile(canary)
		t.Fatalf("the reader fetched a missing object: %s", b)
	}
	if cr.Problem == "" || cr.Diff != nil {
		t.Errorf("a missing object is not said: %+v", cr)
	}
	if code == 200 && len(one.Diff.Files) > 0 {
		t.Errorf("a commit with a missing object was shown: %d %+v", code, one)
	}
	if d := diffSnapshots(before, snapshot(t, r.dir)); len(d) > 0 {
		t.Fatalf("the clone changed: %v", d)
	}

	// Control: a plain git command fetches (runs the transport).
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", "cat-file", "-p", blob)
	cmd.Dir = r.dir
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + os.DevNull, "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=" + os.DevNull}
	out, _ := cmd.CombinedOutput()
	if b, _ := os.ReadFile(canary); !strings.Contains(string(b), "transport") {
		t.Errorf("control: a plain git command did not try to fetch (%.300s)", out)
	}
}

// newSplitRepo makes a clone like the one found on the owner's real draft:
// the local main is an old line unrelated to the
// shared history, while the remote-tracking main shares it.
//
//	shared:          s1 - s2 - f1 (feature, local only)
//	upstream/main:   s2   (upstream's address names example/split)
//	origin/main:     s1   (origin's address names a fork)
//	main (local):    u1   (no common ancestor with any of them)
func newSplitRepo(t *testing.T) *testRepo {
	t.Helper()
	needGit(t)
	dir := filepath.Join(t.TempDir(), "split")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	r := &testRepo{t: t, dir: dir, ids: map[string]string{}}
	r.git("", "init", "-q", "-b", "trunk", "--template=")
	r.write("shared.txt", "one\n", 0o644)
	r.commit("s1", "Start the shared line")
	r.write("shared.txt", "two\n", 0o644)
	r.commit("s2", "Continue the shared line")
	r.git("", "checkout", "-q", "-b", "feature")
	r.write("feature.txt", "the feature\n", 0o644)
	r.commit("f1", "Add the feature")
	r.git("", "checkout", "-q", "--orphan", "main")
	r.git("", "rm", "-q", "-r", "-f", ".")
	r.write("old.txt", "an old line\n", 0o644)
	r.commit("u1", "An old unrelated line")
	r.git("", "branch", "-q", "-D", "trunk")
	r.git("", "update-ref", "refs/remotes/upstream/main", r.ids["s2"])
	r.git("", "update-ref", "refs/remotes/origin/main", r.ids["s1"])
	r.git("", "config", "remote.origin.url", "https://example.com/someone/split-fork.git")
	r.git("", "config", "remote.upstream.url", "git@example.com:example/split.git")
	return r
}

func TestRemoteTrackingFirst(t *testing.T) {
	t.Parallel()
	r := newSplitRepo(t)
	root := t.TempDir()
	var m map[string]any
	_ = json.Unmarshal([]byte(goodMeta), &m)
	m["repo"], m["base"], m["head"], m["commit"] = "example/split", "main", "feature", r.ids["f1"][:12]
	b, _ := json.Marshal(m)
	writeDraft(t, root, "split-x", string(b), goodBody, goodDiff)
	get := api(t, New(Options{Dir: root, Repos: map[string]string{"example/split": r.dir}}))
	before := snapshot(t, r.dir)

	// The default base is the remote-tracking main of the remote that names
	// the repository, not the unrelated local main.
	var def CompareReply
	get(compareURL("split-x", "", ""), &def)
	if def.Problem != "" || def.Unrelated || def.Base.Name != "upstream/main" || def.Base.Kind != "remote" || def.Base.ID != r.ids["s2"] || def.Base.Note != "" {
		t.Fatalf("default base: %+v %+v", def, def.Base)
	}
	if def.Compare.Name != "feature" || def.Compare.Kind != "local" || !strings.Contains(def.Compare.Note, "no remote-tracking branch") ||
		def.Total != 1 || def.Commits[0].Subject != "Add the feature" || def.Switch != nil {
		t.Errorf("default compare: %+v %+v", def.Compare, def)
	}
	checkSwitches(t, get, r)
	checkSwitchTargets(t, get, r)
	checkBothMainsListed(t, get)
	if d := diffSnapshots(before, snapshot(t, r.dir)); len(d) > 0 {
		t.Fatalf("the clone changed: %v", d)
	}
	checkRemoteNames(t, clone{dir: r.dir})
}

// checkSwitches picks the local main by hand and takes the offered switch.
func checkSwitches(t *testing.T, get func(string, any) int, r *testRepo) {
	t.Helper()
	// The local main picked by hand: no common ancestor, said, with the
	// switch to the remote-tracking main that does share history.
	var local CompareReply
	get(compareURL("split-x", "main", ""), &local)
	if !local.Unrelated || local.Base.ID != r.ids["u1"] || local.Diff == nil {
		t.Fatalf("local main: %+v", local)
	}
	if local.Switch == nil || local.Switch.Which != "base" || local.Switch.From != "main" || local.Switch.To != "upstream/main" {
		t.Errorf("switch: %+v", local.Switch)
	}
}

// The switch's target compares as expected, and so does origin's main; other
// picks get a switch only when a namesake shares history.
func checkSwitchTargets(t *testing.T, get func(string, any) int, r *testRepo) {
	t.Helper()
	var up CompareReply
	get(compareURL("split-x", "upstream/main", ""), &up)
	if up.Unrelated || up.Switch != nil || up.Total != 1 || up.MergeBase != r.ids["s2"] {
		t.Errorf("upstream/main: %+v", up)
	}
	var origin CompareReply
	get(compareURL("split-x", "origin/main", ""), &origin)
	if origin.Unrelated || origin.Total != 2 || origin.MergeBase != r.ids["s1"] {
		t.Errorf("origin/main: %+v", origin)
	}
	// The unrelated side on the compare side gets its switch too.
	var cmpSide CompareReply
	get(compareURL("split-x", "upstream/main", "main"), &cmpSide)
	if !cmpSide.Unrelated || cmpSide.Switch == nil || cmpSide.Switch.Which != "compare" || cmpSide.Switch.To != "upstream/main" {
		t.Errorf("compare-side switch: %+v", cmpSide.Switch)
	}
	// A tag or remote branch without a shared namesake: no switch.
	var none CompareReply
	get(compareURL("split-x", r.ids["u1"][:9], ""), &none)
	if !none.Unrelated || none.Switch != nil {
		t.Errorf("a commit id offers a switch: %+v", none.Switch)
	}
}

// The pickers list both mains.
func checkBothMainsListed(t *testing.T, get func(string, any) int) {
	t.Helper()
	var refs RefsReply
	get("/api/prdrafts/draft/split-x/refs", &refs)
	kinds := map[string]bool{}
	for _, ref := range refs.Refs {
		kinds[ref.Kind+":"+ref.Name] = true
	}
	if !kinds["branch:main"] || !kinds["remote:upstream/main"] || !kinds["remote:origin/main"] || !kinds["branch:feature"] {
		t.Errorf("refs: %v", kinds)
	}
}

// The remote naming the repository comes first; without one, origin.
func checkRemoteNames(t *testing.T, c clone) {
	t.Helper()
	if got, _ := c.remotes(context.Background(), "example/split"); strings.Join(got, ",") != "upstream,origin" {
		t.Errorf("remotes: %v", got)
	}
	if got, _ := c.remotes(context.Background(), "example/other"); strings.Join(got, ",") != "origin" {
		t.Errorf("remotes of another repository: %v", got)
	}
	for url, want := range map[string]bool{
		"https://github.com/example/split.git": true, "git@github.com:example/split.git": true, "https://github.com/Example/Split/": true,
		"ssh://git@host/example/split": true, "https://github.com/example/split-fork.git": false, "https://github.com/other/example/splitx": false,
	} {
		if urlNamesRepo(url, "example/split") != want {
			t.Errorf("urlNamesRepo(%q) = %v", url, !want)
		}
	}
}
