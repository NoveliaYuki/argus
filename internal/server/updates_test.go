package server

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"agentmonitor/internal/updates"
)

// The app's releases are served under the rules of the rest.
func TestReleasesKeepTheRules(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "update-darwin-arm64.json"), []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	s, _, stop := newServer(t)
	defer stop()
	s.Handle("GET "+updates.RoutePath, updates.Handler(dir))
	const path = "/updates/update-darwin-arm64.json"
	for _, c := range []struct {
		name   string
		method string
		header map[string]string
		want   int
	}{
		{"the app", http.MethodGet, nil, http.StatusOK},
		{"its size", http.MethodHead, nil, http.StatusOK},
		{"another host", http.MethodGet, map[string]string{"Host": "example.com"}, http.StatusMisdirectedRequest},
		{"another origin", http.MethodGet, map[string]string{"Origin": "http://example.com"}, http.StatusForbidden},
		{"another site", http.MethodGet, map[string]string{"Sec-Fetch-Site": "cross-site"}, http.StatusForbidden},
		{"forwarded", http.MethodGet, map[string]string{"X-Forwarded-For": "100.64.0.1"}, http.StatusForbidden},
		{"a change", http.MethodPost, nil, http.StatusForbidden},
	} {
		if w := req(s, c.method, path, c.header); w.Code != c.want {
			t.Errorf("%s: %d, want %d", c.name, w.Code, c.want)
		}
	}
}

// Nothing released passes the rules too, and a monitor without the route
// does not answer as one that released nothing.
func TestNothingReleasedIsTheReleasesRoutesAnswer(t *testing.T) {
	s, _, stop := newServer(t)
	defer stop()
	const path = "/updates/update-darwin-arm64.json"
	if w := req(s, http.MethodGet, path, nil); w.Code != http.StatusNotFound {
		t.Errorf("without the route: %d, want %d", w.Code, http.StatusNotFound)
	}
	s.Handle("GET "+updates.RoutePath, updates.Handler(t.TempDir()))
	if w := req(s, http.MethodGet, path, nil); w.Code != http.StatusNoContent {
		t.Errorf("an empty folder: %d, want %d", w.Code, http.StatusNoContent)
	}
}
