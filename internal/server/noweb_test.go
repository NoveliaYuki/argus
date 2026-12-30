package server

import (
	"net/http"
	"testing"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/config"
	"agentmonitor/internal/source/demo"
	"agentmonitor/internal/theme"
)

// noWebPair serves the same pack twice: as the program does, and with NoWeb.
// Both get the same two extra routes (a diagram frame and an API route).
func noWebPair(t *testing.T) (plain, noWeb *Server) {
	t.Helper()
	dir := writeThemePack(t)
	build := func(opts Options) *Server {
		cfg, _ := config.Example("studio")
		cfg.Theme = config.ThemeSetting{Dir: dir}
		m := theme.NewManager(cfg.ThemeSource(), theme.ManagerOptions{MinInterval: time.Nanosecond})
		coll := collector.New(collector.Options{Source: demo.New(1, time.Now()), Config: cfg, Theme: m, Version: "test", Interval: 20 * time.Millisecond})
		collect(t, coll)
		opts.Collector, opts.Theme = coll, m
		s, err := New(opts)
		if err != nil {
			t.Fatal(err)
		}
		shutdownLater(t, s)
		s.Handle("GET /frames/mermaid.html", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Write([]byte("frame"))
		}))
		s.Handle("GET /api/other", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Write([]byte("other"))
		}))
		return s
	}
	// With the flag: no web folder at all, and the development switches set.
	return build(Options{Web: webFS}), build(Options{NoWeb: true, NoCache: true, LiveReload: true})
}

// Every browser path checked with the flag exists without it.
func checkBrowserPaths(t *testing.T, plain, noWeb *Server) {
	t.Helper()
	for _, p := range []string{"/", "/index.html", "/app.js", "/style.css", "/mascots/slime.svg", "/frames/mermaid.html"} {
		if w := req(plain, "GET", p, nil); w.Code != 200 || w.Body.Len() == 0 {
			t.Errorf("GET %s without the flag: %d %q, want 200 with content", p, w.Code, w.Body.String())
		}
		w := req(noWeb, "GET", p, nil)
		if w.Code != 404 || w.Body.Len() != 0 || w.Header().Get("Location") != "" {
			t.Errorf("GET %s with the flag: %d %q, want an empty 404", p, w.Code, w.Body.String())
		}
	}
}

func TestNoWebServesNoBrowserFile(t *testing.T) {
	plain, noWeb := noWebPair(t)

	checkBrowserPaths(t, plain, noWeb)
	// A path the browser has no file for answers the same empty 404 either way.
	if w := req(noWeb, "GET", "/dir/x.png", nil); w.Code != 404 || w.Body.Len() != 0 {
		t.Errorf("GET /dir/x.png with the flag: %d %q", w.Code, w.Body.String())
	}
	// The development route exists only for the browser page's reload.
	if w := req(noWeb, "GET", "/api/dev/version", nil); w.Code != 404 {
		t.Errorf("GET /api/dev/version with the flag: %d", w.Code)
	}

	// Native routes answer exactly as without the flag.
	for _, p := range []string{"/api/other", "/theme/theme.css", "/theme/bundle.json", "/theme/pics/none.png", "/theme/other"} {
		a, b := req(plain, "GET", p, nil), req(noWeb, "GET", p, nil)
		if a.Code != b.Code || a.Body.String() != b.Body.String() {
			t.Errorf("GET %s: with the flag %d %q, without %d %q", p, b.Code, b.Body.String(), a.Code, a.Body.String())
		}
	}
	if w := req(plain, "GET", "/theme/theme.css", nil); w.Code != 200 || w.Body.Len() == 0 {
		t.Errorf("GET /theme/theme.css without the flag: %d %q, want 200 with content", w.Code, w.Body.String())
	}
	if w := req(noWeb, "GET", "/api/health", nil); w.Code != 200 {
		t.Errorf("GET /api/health with the flag: %d", w.Code)
	}
	if files, err := noWeb.StaticFiles(); err != nil || len(files) != 0 {
		t.Errorf("StaticFiles: %v %v", files, err)
	}
	if _, err := New(Options{Collector: noWeb.opts.Collector}); err == nil {
		t.Error("New without Web and without NoWeb must fail")
	}
}
