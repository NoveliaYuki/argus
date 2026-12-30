package server

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/config"
	"agentmonitor/internal/source/demo"
)

// devSite writes a small web folder and starts a server on it.
func devSite(t *testing.T, live bool) (*Server, string) {
	t.Helper()
	dir := t.TempDir()
	write := func(name, data string) {
		t.Helper()
		p := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(data), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("index.html", "<!doctype html><html><head><title>t</title></head><body></body></html>")
	write("app.js", "console.log(1)")
	write("app.css", "body{}")
	write("dev/livereload.js", "/* dev */")
	cfg, _ := config.Example("studio")
	coll := collector.New(collector.Options{Source: demo.New(1, time.Now()), Config: cfg, Version: "test", Interval: 20 * time.Millisecond})
	collect(t, coll)
	s, err := New(Options{Port: 0, Web: os.DirFS(dir), Collector: coll, NoCache: true, LiveReload: live})
	if err != nil {
		t.Fatal(err)
	}
	shutdownLater(t, s)
	return s, dir
}

func getVersion(t *testing.T, s *Server) devVersion {
	t.Helper()
	w := req(s, "GET", "/api/dev/version", nil)
	if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("version: %d Cache-Control %q", w.Code, w.Header().Get("Cache-Control"))
	}
	var v devVersion
	if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
		t.Fatal(err)
	}
	return v
}

// Without LiveReload (the product, or a plain -web-dir without it) there is
// no endpoint and the page carries no script.
func TestDevReloadAbsentWithoutOption(t *testing.T) {
	s, _ := devSite(t, false)
	if w := req(s, "GET", "/api/dev/version", nil); w.Code != 404 {
		t.Errorf("endpoint without the option: %d", w.Code)
	}
	for _, r := range s.Routes() {
		if strings.Contains(r, "/api/dev") {
			t.Errorf("route %q registered without the option", r)
		}
	}
	w := req(s, "GET", "/", nil)
	if w.Code != 200 || strings.Contains(w.Body.String(), "livereload") {
		t.Errorf("page without the option: %d %q", w.Code, w.Body.String())
	}
}

// The embedded product holds none of the dev code and serves none of it.
func TestDevReloadNotInEmbeddedBuild(t *testing.T) {
	s, _, _ := newServer(t)
	if w := req(s, "GET", "/api/dev/version", nil); w.Code != 404 {
		t.Errorf("embedded build answers the version: %d", w.Code)
	}
	if w := req(s, "GET", "/dev/livereload.js", nil); w.Code != 404 {
		t.Errorf("embedded build serves the script: %d", w.Code)
	}
	files, err := s.StaticFiles()
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range files {
		if strings.HasPrefix(f, "dev/") || strings.Contains(strings.ToLower(f), "livereload") {
			t.Errorf("embedded file %q", f)
		}
	}
	if w := req(s, "GET", "/", nil); strings.Contains(w.Body.String(), "livereload") || strings.Contains(w.Body.String(), "api/dev") {
		t.Error("embedded page mentions live reload")
	}
}

// A new file and a removed file change the version; a hidden file does not.
func checkFilesAddedAndRemoved(t *testing.T, s *Server, dir string, tick func(), touch func(string, time.Duration)) {
	t.Helper()
	tick()
	before := getVersion(t, s)
	if err := os.WriteFile(filepath.Join(dir, ".hidden"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	tick()
	if v := getVersion(t, s); v != before {
		t.Errorf("a hidden file changed the version: %+v", v)
	}
	if err := os.WriteFile(filepath.Join(dir, "new.js"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	touch("new.js", -time.Hour) // older than the newest: only the count tells
	tick()
	added := getVersion(t, s)
	if added.Version == before.Version || added.Files != before.Files+1 {
		t.Errorf("a new file: %+v then %+v", before, added)
	}
	if err := os.Remove(filepath.Join(dir, "new.js")); err != nil {
		t.Fatal(err)
	}
	tick()
	if v := getVersion(t, s); v.Version == added.Version || v.Files != before.Files {
		t.Errorf("a removed file: %+v then %+v", added, v)
	}
}

func TestDevReloadVersionChangesWithFiles(t *testing.T) {
	s, dir := devSite(t, true)
	// The cache is driven by a clock the test moves.
	clock := time.Unix(1_700_000_000, 0)
	s.dev.now = func() time.Time { return clock }
	tick := func() { clock = clock.Add(devVersionTTL + time.Millisecond) }
	touch := func(name string, d time.Duration) {
		t.Helper()
		when := time.Unix(1_800_000_000, 0).Add(d)
		if err := os.Chtimes(filepath.Join(dir, name), when, when); err != nil {
			t.Fatal(err)
		}
	}

	v0 := getVersion(t, s)
	if v0.Version == "" || v0.Code == "" || v0.Files != 4 {
		t.Fatalf("first version %+v (want 4 files)", v0)
	}

	// Cached for 250 ms: an edit is not seen before the cache runs out ...
	touch("app.js", time.Hour)
	if v := getVersion(t, s); v != v0 {
		t.Errorf("version changed inside the cache time: %+v", v)
	}
	// ... and is seen after.
	tick()
	v1 := getVersion(t, s)
	if v1.Version == v0.Version || v1.Code == v0.Code {
		t.Errorf("a script edit did not change the version: %+v then %+v", v0, v1)
	}

	// A stylesheet edit changes the version but not the code version.
	touch("app.css", 2*time.Hour)
	tick()
	v2 := getVersion(t, s)
	if v2.Version == v1.Version {
		t.Error("a stylesheet edit did not change the version")
	}
	if v2.Code != v1.Code {
		t.Error("a stylesheet edit changed the code version")
	}

	// A longer file changes it, even with the same modification time.
	if err := os.WriteFile(filepath.Join(dir, "app.js"), []byte("console.log(22)"), 0o644); err != nil {
		t.Fatal(err)
	}
	touch("app.js", time.Hour)
	tick()
	if v3 := getVersion(t, s); v3.Version == v2.Version || v3.Code == v2.Code {
		t.Error("a longer file did not change the version")
	}
	checkFilesAddedAndRemoved(t, s, dir, tick, touch)
}

// The page carries the script, with the version it was served at; a folder
// without the script gets the page unchanged; only GET is answered.
func TestDevReloadPageAndScript(t *testing.T) {
	s, dir := devSite(t, true)
	w := req(s, "GET", "/", nil)
	body := w.Body.String()
	v := getVersion(t, s)
	want := `<script src="/dev/livereload.js" data-version="` + v.Version + `" data-code="` + v.Code + `" defer></script>`
	if w.Code != 200 || !strings.Contains(body, want) || strings.Index(body, want) > strings.Index(body, "</head>") {
		t.Errorf("page: %d %q (want %s in the head)", w.Code, body, want)
	}
	if w.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("page Cache-Control %q", w.Header().Get("Cache-Control"))
	}
	if w = req(s, "GET", "/dev/livereload.js", nil); w.Code != 200 || !strings.Contains(w.Body.String(), "/* dev */") {
		t.Errorf("script: %d %q", w.Code, w.Body.String())
	}
	if w = req(s, "POST", "/api/dev/version", nil); w.Code == 200 {
		t.Errorf("POST answered 200")
	}
	if w = req(s, "GET", "/api/dev/version", map[string]string{"Host": "evil.example"}); w.Code == 200 {
		t.Errorf("foreign Host answered 200")
	}

	if err := os.Remove(filepath.Join(dir, "dev", "livereload.js")); err != nil {
		t.Fatal(err)
	}
	if w = req(s, "GET", "/", nil); strings.Contains(w.Body.String(), "livereload") {
		t.Errorf("page references a script the folder does not have: %q", w.Body.String())
	}
}
