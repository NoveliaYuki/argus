package server

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/config"
	"agentmonitor/internal/source/demo"
)

func TestStampUITheme(t *testing.T) {
	page := []byte(`<!doctype html><html lang="en"><head></head></html>`)
	for _, v := range []string{"dark", "light", "system"} {
		got := string(stampUITheme(page, v))
		if got != `<!doctype html><html data-ui-theme="`+v+`" lang="en"><head></head></html>` {
			t.Errorf("%s: %s", v, got)
		}
	}
	for _, v := range []string{"", "blue", `light" onload="x`} {
		if got := string(stampUITheme(page, v)); got != string(page) {
			t.Errorf("%q stamped: %s", v, got)
		}
	}
	if got := string(stampUITheme([]byte("<p>no root</p>"), "light")); got != "<p>no root</p>" {
		t.Errorf("a page without <html> changed: %s", got)
	}
}

// The page carries the configuration's ui.theme on its root element, so it
// can set its theme before the first paint; a changed file
// reaches the next page load (and its ETag) without a restart, and the
// snapshot names it for pages that are open.
func TestIndexCarriesTheConfiguredAppearance(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "config.json")
	write := func(theme string, at time.Time) {
		cfg, _ := config.Example("studio")
		cfg.UI.Theme = theme
		b, _ := json.Marshal(cfg)
		if err := os.WriteFile(path, b, 0o600); err != nil {
			t.Fatal(err)
		}
		must(t, os.Chtimes(path, at, at))
	}
	write("light", time.Now())
	cfg, err := config.Load(path)
	if err != nil {
		t.Fatal(err)
	}
	coll := collector.New(collector.Options{Source: demo.New(1, time.Now()), Config: cfg, Watcher: config.NewWatcher(path), Version: "test", Interval: 20 * time.Millisecond, Heartbeat: 50 * time.Millisecond})
	collect(t, coll)
	web := fstest.MapFS{"index.html": {Data: []byte(`<!doctype html><html lang="en"><title>t</title></html>`)}}
	s, err := New(Options{Port: 0, Web: web, Collector: coll})
	if err != nil {
		t.Fatal(err)
	}
	shutdownLater(t, s)

	w := req(s, "GET", "/", nil)
	if !strings.Contains(w.Body.String(), `<html data-ui-theme="light" lang="en">`) {
		t.Fatalf("page: %s", w.Body.String())
	}
	first := w.Header().Get("ETag")
	if snap := coll.Snapshot(context.Background()); snap.App.UI.Theme != "light" {
		t.Errorf("snapshot app.ui.theme %q", snap.App.UI.Theme)
	}

	write("system", time.Now().Add(time.Hour))
	w = req(s, "GET", "/index.html", map[string]string{"If-None-Match": first})
	if w.Code != 200 || !strings.Contains(w.Body.String(), `data-ui-theme="system"`) || w.Header().Get("ETag") == first {
		t.Fatalf("after the change: %d %q %s", w.Code, w.Header().Get("ETag"), w.Body.String())
	}
	if snap := coll.Snapshot(context.Background()); snap.App.UI.Theme != "system" {
		t.Errorf("snapshot after the change: %q", snap.App.UI.Theme)
	}
}
