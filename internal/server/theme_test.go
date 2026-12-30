package server

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/config"
	"agentmonitor/internal/redact"
	"agentmonitor/internal/source/demo"
	"agentmonitor/internal/theme"
)

// Path data that the redaction step would take for a token: the bundle
// must pass it on as it is.
const tokenLike = "sk-" + "abcdefghijklmnop1234567890"

// themeServer serves a pack: the configuration chooses it, as in the
// program, so the collector keeps the manager on it.
func themeServer(t *testing.T, setting config.ThemeSetting) (*Server, *theme.Manager) {
	t.Helper()
	cfg, _ := config.Example("studio")
	cfg.Theme = setting
	m := theme.NewManager(cfg.ThemeSource(), theme.ManagerOptions{MinInterval: time.Nanosecond})
	coll := collector.New(collector.Options{Source: demo.New(1, time.Now()), Config: cfg, Theme: m, Version: "test"})
	s, err := New(Options{Web: webFS, Collector: coll, Theme: m})
	if err != nil {
		t.Fatal(err)
	}
	shutdownLater(t, s)
	return s, m
}

func writeThemePack(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	files := map[string]string{
		"theme.json": `{"format":"agent-monitor-theme/1","name":"Served","stylesheet":"look.css",
		  "items":{"badge":{"kind":"worn","parts":[{"drawing":"badge.svg"}]}},"logo":{"item":"badge"}}`,
		"badge.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><path class="t-badge" d="M0 0 ` + tokenLike + `"/></svg>`,
		"look.css":  `.t-badge { opacity: 0.5 }`,
		"notes.txt": "never served",
	}
	for name, text := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func checkBundleHeaders(t *testing.T, h http.Header, m *theme.Manager) {
	t.Helper()
	if h.Get("Content-Type") != "application/json" || h.Get("Cache-Control") != "no-cache" || h.Get("ETag") != `"`+m.Info().ID+`"` {
		t.Errorf("bundle headers %v", h)
	}
	for _, k := range []string{"Content-Security-Policy", "X-Content-Type-Options", "X-Frame-Options", "Referrer-Policy", "Cross-Origin-Resource-Policy"} {
		if h.Get(k) == "" {
			t.Errorf("bundle lacks %s", k)
		}
	}
	if h.Get("Access-Control-Allow-Origin") != "" {
		t.Error("CORS header on the bundle")
	}
}

func checkBundle(t *testing.T, body []byte, m *theme.Manager) {
	t.Helper()
	var b struct {
		ID         string            `json:"id"`
		Name       string            `json:"name"`
		Builtin    string            `json:"builtin"`
		Stylesheet bool              `json:"stylesheet"`
		Drawings   map[string]string `json:"drawings"`
	}
	if err := json.Unmarshal(body, &b); err != nil {
		t.Fatal(err)
	}
	if b.ID != m.Info().ID || b.Name != "Served" || b.Builtin != "" || !b.Stylesheet {
		t.Errorf("bundle %+v", b)
	}
	// Not redacted: the path data arrives as drawn.
	if b.Drawings["badge.svg"] != `<path class="t-badge" d="M0 0 `+tokenLike+`"/>` {
		t.Errorf("drawing %q", b.Drawings["badge.svg"])
	}
}

func checkThemeStylesheet(t *testing.T, s *Server) {
	t.Helper()
	w := req(s, "GET", "/theme/theme.css", nil)
	if w.Code != 200 || w.Header().Get("Content-Type") != "text/css; charset=utf-8" || w.Header().Get("Cache-Control") != "no-cache" ||
		w.Header().Get("ETag") == "" || w.Header().Get("Content-Security-Policy") == "" {
		t.Errorf("css: %d %v", w.Code, w.Header())
	}
	if got := w.Body.String(); got != ".t-badge { opacity: 0.5; }\n" {
		t.Errorf("css body %q", got)
	}
}

// Nothing else under /theme/ is served: not the pack's files, not the
// theme file, not a folder listing.
func checkNothingElseServed(t *testing.T, s *Server) {
	t.Helper()
	for _, p := range []string{"/theme/", "/theme/badge.svg", "/theme/theme.json", "/theme/look.css", "/theme/notes.txt",
		"/theme/drawings/badge.svg", "/theme/bundle.json/x", "/theme/%2e%2e/theme.json", "/theme/.%2fnotes.txt"} {
		w := req(s, "GET", p, nil)
		if w.Code != http.StatusNotFound || strings.Contains(w.Body.String(), "opacity") || strings.Contains(w.Body.String(), "Served") {
			t.Errorf("%s: %d %q", p, w.Code, w.Body.String())
		}
	}
}

func TestThemeRoutes(t *testing.T) {
	if redact.String(tokenLike) == tokenLike {
		t.Fatal("the test's token is not one the redaction step takes")
	}
	s, m := themeServer(t, config.ThemeSetting{Dir: writeThemePack(t)})

	w := req(s, "GET", "/theme/bundle.json", nil)
	if w.Code != 200 {
		t.Fatalf("bundle: %d %s", w.Code, w.Body)
	}
	checkBundleHeaders(t, w.Header(), m)
	checkBundle(t, w.Body.Bytes(), m)
	etag := w.Header().Get("ETag")
	if w := req(s, "GET", "/theme/bundle.json", map[string]string{"If-None-Match": etag}); w.Code != http.StatusNotModified {
		t.Errorf("If-None-Match: %d", w.Code)
	}
	if w := req(s, "HEAD", "/theme/bundle.json", nil); w.Code != 200 {
		t.Errorf("HEAD: %d", w.Code)
	}

	checkThemeStylesheet(t, s)
	checkNothingElseServed(t, s)
	// Read only.
	if w := req(s, "POST", "/theme/bundle.json", map[string]string{"Origin": "http://127.0.0.1:" + itoa(s.Port())}); w.Code != http.StatusMethodNotAllowed && w.Code != http.StatusForbidden && w.Code != http.StatusNotFound {
		t.Errorf("POST: %d", w.Code)
	}
	// Cross-site reads are refused like every other request.
	if w := req(s, "GET", "/theme/bundle.json", map[string]string{"Origin": "http://attacker.example"}); w.Code != http.StatusForbidden {
		t.Errorf("foreign origin: %d", w.Code)
	}
}

func TestThemeRoutesBuiltinAndEmptyStylesheet(t *testing.T) {
	// A pack without a stylesheet: an empty one is served.
	dir := writeThemePack(t)
	must(t, os.WriteFile(filepath.Join(dir, "theme.json"), []byte(`{"format":"agent-monitor-theme/1","name":"Plain",
	  "items":{"badge":{"kind":"worn","parts":[{"drawing":"badge.svg"}]}},"logo":{"item":"badge"}}`), 0o644))
	s, _ := themeServer(t, config.ThemeSetting{Dir: dir})
	w := req(s, "GET", "/theme/theme.css", nil)
	if w.Code != 200 || w.Body.Len() != 0 || w.Header().Get("Content-Type") != "text/css; charset=utf-8" {
		t.Errorf("empty css: %d %q", w.Code, w.Body.String())
	}
	if w := req(s, "GET", "/theme/bundle.json", nil); w.Code != 200 || !strings.Contains(w.Body.String(), `"stylesheet":false`) {
		t.Errorf("bundle without a stylesheet: %d", w.Code)
	}
	s, _ = themeServer(t, config.ThemeSetting{})
	w = req(s, "GET", "/theme/bundle.json", nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"builtin":"default"`) {
		t.Errorf("default bundle: %d", w.Code)
	}
	// Without a theme manager nothing is served there.
	coll := collector.New(collector.Options{Source: demo.New(1, time.Now()), Config: &config.Config{Version: 1, Bots: []config.Bot{{ID: "a", Name: "A"}}}})
	bare, err := New(Options{Web: webFS, Collector: coll})
	if err != nil {
		t.Fatal(err)
	}
	shutdownLater(t, bare)
	if w := req(bare, "GET", "/theme/bundle.json", nil); w.Code != http.StatusNotFound {
		t.Errorf("no theme: %d", w.Code)
	}
}

// A page that opens after the pack changed gets the new version at once.
func TestThemeBundleLooksForChanges(t *testing.T) {
	dir := writeThemePack(t)
	s, _ := themeServer(t, config.ThemeSetting{Dir: dir})
	first := req(s, "GET", "/theme/bundle.json", nil).Header().Get("ETag")
	css := filepath.Join(dir, "look.css")
	must(t, os.WriteFile(css, []byte(`.t-badge { opacity: 0.25 }`), 0o644))
	later := time.Now().Add(time.Hour)
	must(t, os.Chtimes(css, later, later))
	w := req(s, "GET", "/theme/bundle.json", nil)
	if w.Header().Get("ETag") == first {
		t.Error("the bundle did not change")
	}
	if got := req(s, "GET", "/theme/theme.css", nil).Body.String(); !strings.Contains(got, "0.25") {
		t.Errorf("css %q", got)
	}
}

func itoa(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}
