package server

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/config"
	"agentmonitor/internal/source/demo"
)

// The development mode (Options.NoCache, the -web-dir flag): files come
// from the disk on every request, never cached, so an edit shows on reload.
func TestNoCacheServesEditedFilesAtOnce(t *testing.T) {
	dir := t.TempDir()
	write := func(name, data string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(data), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("index.html", "<!doctype html><title>t</title>")
	write("app.js", "console.log('one')")

	cfg, _ := config.Example("studio")
	coll := collector.New(collector.Options{Source: demo.New(1, time.Now()), Config: cfg, Version: "test", Interval: 20 * time.Millisecond})
	collect(t, coll)
	s, err := New(Options{Port: 0, Web: os.DirFS(dir), Collector: coll, NoCache: true})
	if err != nil {
		t.Fatal(err)
	}
	shutdownLater(t, s)

	w := req(s, "GET", "/app.js", nil)
	if w.Code != 200 || w.Body.String() != "console.log('one')" {
		t.Fatalf("first read: %d %q", w.Code, w.Body.String())
	}
	if got := w.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", got)
	}
	etag1 := w.Header().Get("ETag")

	// An edit (same length, so only the bytes tell) is served at once.
	write("app.js", "console.log('two')")
	w = req(s, "GET", "/app.js", nil)
	if w.Body.String() != "console.log('two')" {
		t.Errorf("after the edit the page still got %q", w.Body.String())
	}
	if w.Header().Get("ETag") == etag1 {
		t.Error("the ETag did not change with the file")
	}

	// A new file appears without a restart; the index is no-store too.
	write("later.css", "body{}")
	if w = req(s, "GET", "/later.css", nil); w.Code != 200 {
		t.Errorf("a file added later: %d", w.Code)
	}
	w = req(s, "GET", "/", nil)
	if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("index: %d Cache-Control %q", w.Code, w.Header().Get("Cache-Control"))
	}
	// The usual checks still apply: no hidden files.
	write(".secret", "x")
	if w = req(s, "GET", "/.secret", nil); w.Code != 404 {
		t.Errorf("hidden file: %d", w.Code)
	}
}

// Without NoCache (the product) the files keep their cached answer.
func TestWithoutNoCacheFilesAreCachedByETag(t *testing.T) {
	s, _, _ := newServer(t)
	w := req(s, "GET", "/app.js", nil)
	if got := w.Header().Get("Cache-Control"); got != "no-cache" {
		t.Errorf("Cache-Control = %q, want no-cache", got)
	}
}

func TestHealth(t *testing.T) {
	s, _, _ := newServer(t)
	s.opts.Version = "9.9-test"
	w := req(s, "GET", "/api/health", nil)
	if w.Code != 200 || w.Body.String() != `{"dropped_subscribers":0,"ok":true,"version":"9.9-test"}` || w.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("GET /api/health: %d %q %v", w.Code, w.Body.String(), w.Header())
	}
	// Like every other request it must come from our own page or a plain client.
	if w := req(s, "GET", "/api/health", map[string]string{"Origin": "http://evil.example"}); w.Code != 403 {
		t.Errorf("foreign Origin: %d", w.Code)
	}
	if w := req(s, "GET", "/api/health", map[string]string{"Host": "evil.example"}); w.Code != 421 {
		t.Errorf("foreign Host: %d", w.Code)
	}
}
