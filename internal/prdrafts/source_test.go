package prdrafts

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// sourceFor writes a draft of the invented clone with the given commit and
// returns the source reply for it.
func sourceFor(t *testing.T, r *testRepo, commit string, opts Options) (SourceReply, *Service) {
	t.Helper()
	root := t.TempDir()
	var m map[string]any
	_ = json.Unmarshal([]byte(goodMeta), &m)
	m["repo"], m["base"], m["head"], m["commit"] = "example/sample", "main", "feature", commit
	b, _ := json.Marshal(m)
	writeDraft(t, root, "src-x", string(b), goodBody, goodDiff)
	opts.Dir, opts.Repos = root, map[string]string{"example/sample": r.dir}
	svc := New(opts)
	get := api(t, svc)
	var rep SourceReply
	if code := get("/api/prdrafts/draft/src-x/source", &rep); code != 200 {
		t.Fatalf("source: status %d", code)
	}
	return rep, svc
}

func setFetched(t *testing.T, r *testRepo, ago time.Duration) {
	t.Helper()
	p := filepath.Join(r.dir, ".git", "FETCH_HEAD")
	if err := os.WriteFile(p, []byte(r.ids["c5"]+"\t\tbranch 'feature' of example\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	at := time.Now().Add(-ago)
	if err := os.Chtimes(p, at, at); err != nil {
		t.Fatal(err)
	}
}

func warnKinds(rep SourceReply) string {
	var k []string
	for _, w := range rep.Warnings {
		k = append(k, w.Kind)
	}
	return strings.Join(k, ",")
}

func TestSourceFresh(t *testing.T) {
	t.Parallel()
	r := newTestRepo(t)
	setFetched(t, r, 2*time.Hour)
	before := snapshot(t, r.dir)
	var seen []bool
	rep, _ := sourceFor(t, r, r.ids["c5"][:12], Options{OnClone: func(c bool) { seen = append(seen, c) }})
	if !rep.Configured || !rep.Clone || rep.Name != "clone" || rep.Branch != "origin/feature" || rep.Tip != r.ids["c5"][:7] || len(rep.Warnings) != 0 {
		t.Fatalf("fresh: %+v", rep)
	}
	if rep.FetchedAt == nil || time.Since(rep.ReadAt) > time.Minute || rep.StaleHours != 24 {
		t.Errorf("times: %+v", rep)
	}
	if len(seen) != 1 || !seen[0] {
		t.Errorf("OnClone: %v", seen)
	}
	if d := diffSnapshots(before, snapshot(t, r.dir)); len(d) > 0 {
		t.Fatalf("the clone changed: %v", d)
	}
}

func TestSourceMovedBranch(t *testing.T) {
	t.Parallel()
	r := newTestRepo(t)
	setFetched(t, r, time.Hour)
	// The clone's branch moved on: a newer commit on feature.
	r.git("", "checkout", "-q", "feature")
	r.write("src/app.go", "package app\n\nfunc Name() string { return \"four\" }\n", 0o644)
	r.commit("c7", "Change the name again")
	r.git("", "update-ref", "refs/remotes/origin/feature", r.ids["c7"])
	rep, _ := sourceFor(t, r, r.ids["c5"][:12], Options{})
	if warnKinds(rep) != "moved" || rep.Tip != r.ids["c7"][:7] || !strings.Contains(rep.Warnings[0].Text, "is newer") ||
		!strings.Contains(rep.Warnings[0].Text, r.ids["c5"][:7]) || !strings.Contains(rep.Warnings[0].Detail, "draft's commit") {
		t.Fatalf("moved: %+v", rep)
	}
	// The same commit: nothing to say.
	rep, _ = sourceFor(t, r, r.ids["c7"][:12], Options{})
	if warnKinds(rep) != "" {
		t.Fatalf("same commit: %+v", rep)
	}
	// The draft is the newer one: the clone's branch is behind.
	r.git("", "update-ref", "refs/remotes/origin/feature", r.ids["c3"])
	rep, _ = sourceFor(t, r, r.ids["c5"][:12], Options{})
	if warnKinds(rep) != "moved" || !strings.Contains(rep.Warnings[0].Text, "draft's commit") || !strings.Contains(rep.Warnings[0].Text, "is newer than") {
		t.Fatalf("draft newer: %+v", rep)
	}
	// Neither contains the other.
	rep, _ = sourceFor(t, r, r.ids["pages"][:12], Options{})
	if warnKinds(rep) != "moved" || !strings.Contains(rep.Warnings[0].Text, "diverged") {
		t.Fatalf("diverged: %+v", rep)
	}
}

func TestSourceStaleFetch(t *testing.T) {
	t.Parallel()
	r := newTestRepo(t)
	setFetched(t, r, 50*time.Hour)
	rep, _ := sourceFor(t, r, r.ids["c5"][:12], Options{})
	if warnKinds(rep) != "stale" || !strings.Contains(rep.Warnings[0].Text, "2 days") || !strings.Contains(rep.Warnings[0].Detail, "never fetches by itself") {
		t.Fatalf("stale: %+v", rep)
	}
	// The limit is configurable.
	rep, _ = sourceFor(t, r, r.ids["c5"][:12], Options{StaleFetchHours: 72})
	if warnKinds(rep) != "" || rep.StaleHours != 72 {
		t.Fatalf("limit 72: %+v", rep)
	}
	setFetched(t, r, 2*time.Hour)
	rep, _ = sourceFor(t, r, r.ids["c5"][:12], Options{StaleFetchHours: 1})
	if warnKinds(rep) != "stale" || !strings.Contains(rep.Warnings[0].Text, "2 hours") {
		t.Fatalf("limit 1: %+v", rep)
	}
	// Never fetched here (no FETCH_HEAD): nothing to judge, no warning.
	if err := os.Remove(filepath.Join(r.dir, ".git", "FETCH_HEAD")); err != nil {
		t.Fatal(err)
	}
	rep, _ = sourceFor(t, r, r.ids["c5"][:12], Options{})
	if warnKinds(rep) != "" || rep.FetchedAt != nil {
		t.Fatalf("no FETCH_HEAD: %+v", rep)
	}
}

// One is said as one, in the warning's line and in its detail.
func TestSourceSaysOneAsOne(t *testing.T) {
	t.Parallel()
	r := newTestRepo(t)
	setFetched(t, r, 90*time.Minute)
	rep, _ := sourceFor(t, r, r.ids["c5"][:12], Options{StaleFetchHours: 1})
	if warnKinds(rep) != "stale" || !strings.Contains(rep.Warnings[0].Text, "fetched 1 hour ago") || !strings.Contains(rep.Warnings[0].Detail, "more than 1 hour ago") {
		t.Fatalf("one hour: %+v", rep)
	}
	for age, want := range map[time.Duration]string{time.Minute: "1 minute", 2 * time.Minute: "2 minutes", time.Hour: "1 hour", 47 * time.Hour: "47 hours", 48 * time.Hour: "2 days"} {
		if got := humanAge(age); got != want {
			t.Errorf("humanAge(%s) = %q, want %q", age, got, want)
		}
	}
}

func TestSourceMissingCommit(t *testing.T) {
	t.Parallel()
	r := newTestRepo(t)
	setFetched(t, r, time.Hour)
	rep, _ := sourceFor(t, r, "abcdef0123456789", Options{})
	if warnKinds(rep) != "missing" || !rep.Clone || rep.Branch != "origin/feature" || !strings.Contains(rep.Warnings[0].Text, "abcdef0") {
		t.Fatalf("missing: %+v", rep)
	}
}

func TestSourceWithoutClone(t *testing.T) {
	root := t.TempDir()
	writeDraft(t, root, "src-x", goodMeta, goodBody, goodDiff)
	var seen int
	svc := New(Options{Dir: root, OnClone: func(bool) { seen++ }})
	rep, err := svc.Source(t.Context(), "src-x")
	if err != nil || rep.Configured || rep.Clone || rep.Problem == "" || seen != 0 {
		t.Fatalf("no clone: %+v %v %d", rep, err, seen)
	}
	if _, err := svc.Source(t.Context(), "no-such"); err != ErrNotFound {
		t.Errorf("unknown draft: %v", err)
	}
}
