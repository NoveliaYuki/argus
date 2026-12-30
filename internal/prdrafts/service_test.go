package prdrafts

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

const goodMeta = `{
  "format": "pr-draft/1",
  "title": "docs: explain the example",
  "repo": "example/sample",
  "base": "main",
  "head": "docs/example",
  "commit": "abc1234def5678abc1234def5678abc1234def56",
  "state": "ready",
  "created": "2026-12-01T10:00:00Z"
}`

const goodBody = "## Summary\n\nAn invented **sample**.\n"
const goodDiff = "diff --git a/a.md b/a.md\n--- a/a.md\n+++ b/a.md\n@@ -1 +1 @@\n-old\n+new\n"

// writeDraft writes a complete draft the way the bots do: under a dot-name
// first, then renamed.
func writeDraft(t *testing.T, root, id, meta, body, diff string) {
	t.Helper()
	tmp := filepath.Join(root, "."+id+".tmp")
	if err := os.MkdirAll(tmp, 0o755); err != nil {
		t.Fatal(err)
	}
	for name, data := range map[string]string{BodyName: body, PatchName: diff, MetaName: meta} {
		if err := os.WriteFile(filepath.Join(tmp, name), []byte(data), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Rename(tmp, filepath.Join(root, id)); err != nil {
		t.Fatal(err)
	}
}

func metaWith(field, value string) string {
	var m map[string]any
	if err := json.Unmarshal([]byte(goodMeta), &m); err != nil {
		panic(err)
	}
	if value == "<delete>" {
		delete(m, field)
	} else {
		var v any
		if err := json.Unmarshal([]byte(value), &v); err != nil {
			panic(err)
		}
		m[field] = v
	}
	b, _ := json.Marshal(m)
	return string(b)
}

func TestParseMeta(t *testing.T) {
	s, err := parseMeta("x", []byte(goodMeta))
	if err != nil {
		t.Fatal(err)
	}
	if !s.Readable || s.Title != "docs: explain the example" || s.Repo != "example/sample" || s.Head != "docs/example" ||
		s.Base != "main" || s.Commit != "abc1234" || s.State != "ready" || s.Created == nil || s.Updated != nil {
		t.Errorf("summary %+v", s)
	}
}

func TestParseMetaOptionalFields(t *testing.T) {
	s, err := parseMeta("x", []byte(metaWith("updated", `"2026-12-02T08:00:00+01:00"`)))
	if err != nil || s.Updated == nil || s.Updated.Hour() != 7 || s.Updated.Location() != time.UTC {
		t.Errorf("updated: %v %v", s.Updated, err)
	}
	s, err = parseMeta("x", []byte(metaWith("pr_url", `"https://github.com/example/sample/pull/3"`)))
	if err != nil || s.PRURL != "https://github.com/example/sample/pull/3" {
		t.Errorf("pr_url: %q %v", s.PRURL, err)
	}
	if _, err := parseMeta("x", []byte(metaWith("extra", `{"future": true}`))); err != nil {
		t.Errorf("unknown fields must be ignored: %v", err)
	}
}

func TestParseMetaRefuses(t *testing.T) {
	bad := map[string]string{
		"not json":         `{"format": `,
		"two values":       goodMeta + "{}",
		"array":            `[1,2]`,
		"wrong format":     metaWith("format", `"pr-draft/2"`),
		"no title":         metaWith("title", "<delete>"),
		"empty title":      metaWith("title", `"  "`),
		"two-line title":   metaWith("title", `"a\nb"`),
		"title not text":   metaWith("title", `42`),
		"bad repo":         metaWith("repo", `"just-a-name"`),
		"repo with spaces": metaWith("repo", `"a b/c"`),
		"bad branch":       metaWith("head", `"has space"`),
		"bad commit":       metaWith("commit", `"not-a-hash"`),
		"bad state":        metaWith("state", `"merged"`),
		"bad created":      metaWith("created", `"yesterday"`),
		"no created":       metaWith("created", "<delete>"),
		"bad updated":      metaWith("updated", `"soon"`),
		"js pr_url":        metaWith("pr_url", `"javascript:alert(1)"`),
		"invalid utf-8":    "{\"title\": \"\xff\"}",
	}
	for name, data := range bad {
		if s, err := parseMeta("x", []byte(data)); err == nil || s.Readable {
			t.Errorf("%s: accepted", name)
		} else if p := Problem(err); p == "" || strings.Contains(p, "/") && !strings.Contains(p, "owner/name") && !strings.Contains(p, "pr-draft/") {
			t.Errorf("%s: problem %q", name, p)
		}
	}
}

func TestListAndGet(t *testing.T) {
	root := t.TempDir()
	svc := New(Options{Dir: root})

	l := svc.List()
	if !l.Configured || !l.Available || len(l.Drafts) != 0 {
		t.Fatalf("empty folder: %+v", l)
	}

	writeDraft(t, root, "older", metaWith("created", `"2026-11-01T00:00:00Z"`), goodBody, goodDiff)
	writeDraft(t, root, "newer", metaWith("state", `"discarded"`), goodBody, goodDiff)
	writeDraft(t, root, "broken", `{"format":`, goodBody, goodDiff)
	writeDraft(t, root, "too-big", goodMeta, strings.Repeat("x", MaxBodySize+1), goodDiff)
	// A draft still being built, and things that are not drafts.
	writeFiles(t, root, map[string]string{".building/" + MetaName: goodMeta, "notes.txt": "x"})
	must(t, os.MkdirAll(filepath.Join(root, "Bad Name"), 0o750))
	// A draft without its diff.
	writeFiles(t, root, map[string]string{"partial/" + MetaName: goodMeta, "partial/" + BodyName: goodBody})
	checkListing(t, svc.List(), root)
	checkDetails(t, svc, root)
}

func checkListing(t *testing.T, l Listing, root string) {
	t.Helper()
	byID := map[string]Summary{}
	for _, d := range l.Drafts {
		byID[d.ID] = d
	}
	if len(l.Drafts) != 6 {
		t.Fatalf("got %d drafts: %+v", len(l.Drafts), l.Drafts)
	}
	pos := map[string]int{}
	for i, d := range l.Drafts {
		pos[d.ID] = i
	}
	if pos["newer"] > pos["older"] {
		t.Errorf("not newest first: %v", pos)
	}
	if !byID["older"].Readable || !byID["newer"].Readable || byID["newer"].State != "discarded" {
		t.Errorf("readable drafts: %+v %+v", byID["older"], byID["newer"])
	}
	for id, want := range map[string]string{"broken": "not valid JSON", "too-big": "body.md is larger than 256 KiB", "partial": "diff.patch is missing", "Bad Name": "not a valid draft id"} {
		if d := byID[id]; d.Readable || !strings.Contains(d.Problem, want) {
			t.Errorf("%s: %+v, want problem with %q", id, d, want)
		}
	}
	if c := byID["Bad Name"].Changed; c.Year() < 2000 {
		t.Errorf("a badly named folder has no time: %v", c)
	}
	if _, ok := byID[".building"]; ok {
		t.Error("dot-folder listed")
	}
	if strings.Contains(mustJSON(t, l), root) {
		t.Error("the folder path leaked into the listing")
	}

}

func checkDetails(t *testing.T, svc *Service, root string) {
	t.Helper()
	d, err := svc.Get("older")
	if err != nil || !d.Draft.Readable || !strings.Contains(d.BodyHTML, "<h2>Summary</h2>") || d.Diff == nil || d.Diff.Additions != 1 {
		t.Fatalf("detail %+v %v", d, err)
	}
	d2, _ := svc.Get("older")
	if d2.Draft.Version != d.Draft.Version {
		t.Error("version changed without a change")
	}
	if d, err := svc.Get("too-big"); err != nil || d.Draft.Readable || d.Diff != nil || !strings.Contains(d.Draft.Problem, "larger") {
		t.Errorf("too big: %+v %v", d, err)
	}
	for _, id := range []string{"missing", "../etc", "Bad Name", ".building", "", "a/b"} {
		if _, err := svc.Get(id); err != ErrNotFound {
			t.Errorf("Get(%q) = %v", id, err)
		}
	}

	checkChangeSeen(t, svc, root, d.Draft.Version)
}

// A change is noticed: new version, new content.
func checkChangeSeen(t *testing.T, svc *Service, root, before string) {
	t.Helper()
	later := time.Now().Add(2 * time.Second)
	writeFiles(t, root, map[string]string{"older/" + BodyName: "## Rewritten\n"})
	must(t, os.Chtimes(filepath.Join(root, "older", BodyName), later, later))
	d3, _ := svc.Get("older")
	if d3.Draft.Version == before || !strings.Contains(d3.BodyHTML, "Rewritten") {
		t.Errorf("change not seen: %s", d3.BodyHTML)
	}
	l2 := svc.List()
	for _, s := range l2.Drafts {
		if s.ID == "older" && s.Version != d3.Draft.Version {
			t.Errorf("list version %s, detail version %s", s.Version, d3.Draft.Version)
		}
	}
}

// must ends the test on an error of its own setting up.
func must(t testing.TB, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func mustJSON(t *testing.T, v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestReadsOnlyRegularFiles(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symbolic links need privileges on Windows")
	}
	root := t.TempDir()
	outside := t.TempDir()
	writeFiles(t, outside, map[string]string{"secret.txt": "do not read"})
	writeDraft(t, root, "linked", goodMeta, goodBody, goodDiff)
	must(t, os.Remove(filepath.Join(root, "linked", BodyName)))
	if err := os.Symlink(filepath.Join(outside, "secret.txt"), filepath.Join(root, "linked", BodyName)); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(root, "linked"), filepath.Join(root, "alias")); err != nil {
		t.Fatal(err)
	}
	svc := New(Options{Dir: root})
	l := svc.List()
	if len(l.Drafts) != 1 || l.Drafts[0].Readable || !strings.Contains(l.Drafts[0].Problem, "not a plain file") {
		t.Errorf("listing %+v", l.Drafts)
	}
	if d, err := svc.Get("linked"); err != nil || d.Draft.Readable || strings.Contains(d.BodyHTML, "do not read") {
		t.Errorf("linked body was read: %+v %v", d, err)
	}
	if _, err := svc.Get("alias"); err != ErrNotFound {
		t.Errorf("a linked draft folder was opened: %v", err)
	}
	if _, err := readLimited(filepath.Join(root, "linked"), BodyName, MaxBodySize); err == nil {
		t.Error("readLimited followed a link")
	}
}

func TestReadLimitedGrowing(t *testing.T) {
	dir := t.TempDir()
	writeFiles(t, dir, map[string]string{"f": strings.Repeat("a", 11)})
	if _, err := readLimited(dir, "f", 10); err == nil || !strings.Contains(err.Error(), "larger") {
		t.Errorf("got %v", err)
	}
	if b, err := readLimited(dir, "f", 11); err != nil || len(b) != 11 {
		t.Errorf("got %d %v", len(b), err)
	}
}

func TestNotConfiguredAndMissing(t *testing.T) {
	l := New(Options{}).List()
	if l.Configured || !l.Sample || len(l.Drafts) != 1 || l.Drafts[0].ID != SampleID {
		t.Errorf("not configured: %+v", l)
	}
	l = New(Options{Dir: filepath.Join(t.TempDir(), "nope")}).List()
	if !l.Configured || l.Available || !l.Missing || !strings.Contains(l.Problem, "does not exist") || strings.Contains(l.Problem, "nope") {
		t.Errorf("missing folder: %+v", l)
	}
	if l.Sample || len(l.Drafts) != 0 {
		t.Errorf("a configured but missing folder shows no sample: %+v", l)
	}
	if _, err := New(Options{}).Get("x"); err != ErrNotFound {
		t.Errorf("Get without folder: %v", err)
	}
}

func TestBuiltInSample(t *testing.T) {
	s := New(Options{})
	l := s.List()
	sum := l.Drafts[0]
	if !sum.Readable || sum.Title == "" || sum.Repo != "example/sample" || sum.Head != "docs/example" || sum.Base != "main" ||
		sum.State != "ready" || sum.Created == nil || sum.Version == "" {
		t.Fatalf("sample summary: %+v", sum)
	}
	// The sample exists only while no folder is configured.
	if _, err := New(Options{Dir: t.TempDir()}).Get(SampleID); err != ErrNotFound {
		t.Errorf("sample with a folder: %v", err)
	}
}

func TestBuiltInSamplePage(t *testing.T) {
	d, err := New(Options{}).Get(SampleID)
	if err != nil {
		t.Fatal(err)
	}
	if d.Draft.ID != SampleID || !strings.Contains(d.BodyHTML, "<h2>What changed</h2>") || !strings.Contains(d.BodyHTML, "task-list-item") || !strings.Contains(d.BodyHTML, "<table>") {
		t.Errorf("sample body: %.300s", d.BodyHTML)
	}
	if d.Diff == nil || d.Diff.Truncated {
		t.Fatalf("sample diff: %+v", d.Diff)
	}
	kinds := diffKinds(d.Diff.Files)
	for _, k := range []string{"modified", "added", "deleted", "renamed", "binary", "mode", "large", "hunks"} {
		if !kinds[k] {
			t.Errorf("the sample has no %s file (has %v)", k, kinds)
		}
	}
}

// diffKinds tells which kinds of file and of change a diff shows.
func diffKinds(files []DiffFile) map[string]bool {
	kinds := map[string]bool{}
	for _, f := range files {
		lines := 0
		for _, h := range f.Hunks {
			lines += len(h.Lines)
		}
		for kind, is := range map[string]bool{f.Status: true, "binary": f.Binary, "mode": f.Mode != "", "large": lines > 400, "hunks": len(f.Hunks) > 1} {
			kinds[kind] = kinds[kind] || is
		}
	}
	return kinds
}

func TestDraftCountLimit(t *testing.T) {
	root := t.TempDir()
	for i := 0; i < MaxDrafts+3; i++ {
		must(t, os.MkdirAll(filepath.Join(root, fmt.Sprintf("d%04d", i)), 0o750))
	}
	l := New(Options{Dir: root}).List()
	if len(l.Drafts) != MaxDrafts || l.More != 3 {
		t.Errorf("drafts %d, more %d", len(l.Drafts), l.More)
	}
}

func TestHTTP(t *testing.T) {
	root := t.TempDir()
	writeDraft(t, root, "one", goodMeta, goodBody, goodDiff)
	svc := New(Options{Dir: root})
	mux := http.NewServeMux()
	svc.Register(mux)

	get := func(path string) (int, string) {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("GET", path, nil))
		if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
			t.Errorf("%s: content type %q", path, ct)
		}
		return rec.Code, rec.Body.String()
	}
	if code, body := get("/api/prdrafts"); code != 200 || !strings.Contains(body, `"id":"one"`) || !strings.Contains(body, `"configured":true`) {
		t.Errorf("list: %d %s", code, body)
	}
	if code, body := get("/api/prdrafts/draft/one"); code != 200 || !strings.Contains(body, `"bodyHtml"`) || !strings.Contains(body, `"files"`) {
		t.Errorf("draft: %d %s", code, body)
	}
	if code, _ := get("/api/prdrafts/draft/nope"); code != 404 {
		t.Errorf("missing draft: %d", code)
	}
	if code, _ := get("/api/prdrafts/draft/..%2Fx"); code != 404 {
		t.Errorf("escaping id: %d", code)
	}
}

// readEvent reads one "drafts" event from a stream.
func readEvent(t *testing.T, r *bufio.Reader) Listing {
	t.Helper()
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			t.Fatalf("stream: %v", err)
		}
		if strings.HasPrefix(line, "data: ") {
			var l Listing
			if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &l); err != nil {
				t.Fatal(err)
			}
			return l
		}
	}
}

func TestStreamReadsOnlyWhileWatched(t *testing.T) {
	root := t.TempDir()
	svc := New(Options{Dir: root, Interval: 20 * time.Millisecond, MaxStreams: 2})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan struct{})
	go func() {
		svc.Run(ctx)
		close(done)
	}()
	mux := http.NewServeMux()
	svc.Register(mux)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	time.Sleep(150 * time.Millisecond)
	if n := svc.Scans(); n != 0 {
		t.Fatalf("%d scans while nobody watched", n)
	}

	resp, err := http.Get(srv.URL + "/api/prdrafts/stream")
	if err != nil {
		t.Fatal(err)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/event-stream") {
		t.Fatalf("content type %q", ct)
	}
	r := bufio.NewReader(resp.Body)
	if l := readEvent(t, r); len(l.Drafts) != 0 {
		t.Fatalf("first event %+v", l)
	}
	writeDraft(t, root, "fresh", goodMeta, goodBody, goodDiff)
	if l := readEvent(t, r); len(l.Drafts) != 1 || l.Drafts[0].ID != "fresh" {
		t.Fatalf("appear: %+v", l)
	}
	later := time.Now().Add(3 * time.Second)
	writeFiles(t, root, map[string]string{"fresh/" + MetaName: metaWith("state", `"approved"`)})
	must(t, os.Chtimes(filepath.Join(root, "fresh", MetaName), later, later))
	if l := readEvent(t, r); len(l.Drafts) != 1 || l.Drafts[0].State != "approved" {
		t.Fatalf("change: %+v", l)
	}
	must(t, os.RemoveAll(filepath.Join(root, "fresh")))
	if l := readEvent(t, r); len(l.Drafts) != 0 {
		t.Fatalf("vanish: %+v", l)
	}

	checkStreamLimit(t, srv.URL, resp)
	checkScansStop(t, svc)
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Error("Run did not stop")
	}
}

// checkStreamLimit opens a third stream where two are allowed, then closes all.
func checkStreamLimit(t *testing.T, url string, first *http.Response) {
	t.Helper()
	r2, err := http.Get(url + "/api/prdrafts/stream")
	must(t, err)
	r3, err := http.Get(url + "/api/prdrafts/stream")
	must(t, err)
	if r3.StatusCode != http.StatusServiceUnavailable {
		t.Errorf("third stream: %d", r3.StatusCode)
	}
	for _, r := range []*http.Response{r3, r2, first} {
		must(t, r.Body.Close())
	}
}

// Once every stream is closed, scanning stops.
func checkScansStop(t *testing.T, svc *Service) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for svc.subscribers() > 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	time.Sleep(60 * time.Millisecond)
	n := svc.Scans()
	time.Sleep(200 * time.Millisecond)
	if m := svc.Scans(); m != n {
		t.Errorf("%d scans after the last stream closed", m-n)
	}
}

// A change of a draft file reaches an open stream without waiting for the
// interval.
func TestAChangedDraftIsSentAtOnce(t *testing.T) {
	root := t.TempDir()
	svc := New(Options{Dir: root, Interval: time.Hour})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { svc.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()
	sub, _, err := svc.subscribe()
	if err != nil {
		t.Fatal(err)
	}
	defer svc.unsubscribe(sub)
	wait := func(what string) {
		select {
		case <-sub.ch:
		case <-time.After(2 * time.Second):
			t.Fatal("nothing sent after " + what)
		}
	}
	wait("the first reading")
	if err := os.Mkdir(filepath.Join(root, "Bad Name"), 0o755); err != nil {
		t.Fatal(err)
	}
	wait("a new folder")
}

// Scans returns how many times the folder was looked at.
func (s *Service) Scans() int64 { return s.scans.Load() }
