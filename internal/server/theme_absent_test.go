package server

import "testing"

// Without a theme manager nothing is served under /theme/: every route says
// so with a 404 instead of an empty stylesheet or a bundle of nothing.
func TestThemeRoutesAnswer404WithoutAThemeManager(t *testing.T) {
	s, _, _ := newServer(t)
	for _, p := range []string{"/theme/theme.css", "/theme/bundle.json", "/theme/pics/none.png"} {
		if w := req(s, "GET", p, nil); w.Code != 404 {
			t.Errorf("GET %s: %d, want 404", p, w.Code)
		}
	}
}
