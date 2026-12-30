package server

import (
	"bytes"
	"net/http"
	"strings"
	"testing"

	"agentmonitor/internal/config"
)

// Only the names a clip gives: no listing, no other file, no way out.
func checkOnlyNamedPictures(t *testing.T, s *Server) {
	t.Helper()
	for _, p := range []string{"/theme/pics/", "/theme/pics/pics/", "/theme/pics/theme.json", "/theme/pics/pics/none.png",
		"/theme/pics/items/bell.svg", "/theme/pics/../theme.json", "/theme/pics/%2e%2e/theme.json", "/theme/pics/pics/glowfin-sleep.png/x"} {
		if w := req(s, "GET", p, nil); w.Code != http.StatusNotFound && w.Code != http.StatusMovedPermanently && w.Code != http.StatusTemporaryRedirect {
			t.Errorf("%s: %d", p, w.Code)
		} else if w.Code == 200 {
			t.Errorf("%s served", p)
		}
	}
}

func TestThemePictures(t *testing.T) {
	s, _ := themeServer(t, config.ThemeSetting{Dir: picturedPack(t)})
	w := req(s, "GET", "/theme/pics/sleep.png", nil)
	if w.Code != 200 {
		t.Fatalf("picture: %d %s", w.Code, w.Body)
	}
	h := w.Header()
	if h.Get("Content-Type") != "image/png" || h.Get("Cache-Control") != "no-cache" || h.Get("ETag") == "" || h.Get("X-Content-Type-Options") != "nosniff" {
		t.Errorf("headers %v", h)
	}
	if !strings.Contains(h.Get("Content-Security-Policy"), "img-src 'self'") {
		t.Errorf("CSP %q", h.Get("Content-Security-Policy"))
	}
	if !bytes.HasPrefix(w.Body.Bytes(), []byte("\x89PNG\r\n\x1a\n")) {
		t.Error("not a PNG")
	}
	if w := req(s, "GET", "/theme/pics/sleep.png", map[string]string{"If-None-Match": h.Get("ETag")}); w.Code != http.StatusNotModified {
		t.Errorf("If-None-Match: %d", w.Code)
	}
	if w := req(s, "HEAD", "/theme/pics/sleep.png", nil); w.Code != 200 {
		t.Errorf("HEAD: %d", w.Code)
	}
	checkOnlyNamedPictures(t, s)
	// The bundle names the sheets, and nothing but the path reaches the page.
	if w := req(s, "GET", "/theme/bundle.json", nil); !strings.Contains(w.Body.String(), `"sheet":"sleep.png"`) {
		t.Error("the bundle does not name the sheets")
	}
	if w := req(s, "POST", "/theme/pics/sleep.png", nil); w.Code == 200 {
		t.Errorf("POST: %d", w.Code)
	}
	// A pack without pictures serves none.
	s2, _ := themeServer(t, config.ThemeSetting{})
	if w := req(s2, "GET", "/theme/pics/sleep.png", nil); w.Code != http.StatusNotFound {
		t.Errorf("default pack: %d", w.Code)
	}
}
