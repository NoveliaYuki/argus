package page

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"agentmonitor/internal/server"
)

// handlerOf is a handler of one system's, in front of a server.
func handlerOf(t *testing.T, s system, upstream http.HandlerFunc) *Handler {
	t.Helper()
	up := httptest.NewServer(upstream)
	t.Cleanup(up.Close)
	u, err := url.Parse(up.URL)
	if err != nil {
		t.Fatal(err)
	}
	h := New(1, false)
	h.system = s
	h.upstream.Store(u)
	return h
}

// Who may change something, on the Mac and on Android: only the page, by its
// own system's origin, and only with the token header, whatever the case its
// name is written in.
func TestWhoMayChangeSomething(t *testing.T) {
	var origin, token string
	passed := 0
	for name, c := range map[string]struct {
		system       system
		own, another string
	}{
		"mac":     {macSystem(), "mygo://localhost", "https://mygo.localhost"},
		"android": {androidSystem(), "https://mygo.localhost", "mygo://localhost"},
	} {
		h := handlerOf(t, c.system, func(_ http.ResponseWriter, r *http.Request) {
			passed++
			origin, token = r.Header.Get("Origin"), r.Header.Get(server.TokenHeader)
		})
		send := func(header map[string]string) int {
			origin, token = "", ""
			r := httptest.NewRequest(http.MethodPost, "/api/answer", nil)
			r.Host = Host
			// As Android's web view hands the names on: as the page wrote them.
			for k, v := range header {
				r.Header[k] = []string{v}
			}
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			return w.Code
		}
		lower := strings.ToLower(server.TokenHeader)
		if code := send(map[string]string{"origin": c.own, lower: "t", "referer": c.own + "/"}); code != http.StatusOK || token != "t" || !strings.HasPrefix(origin, "http://127.0.0.1:") {
			t.Errorf("%s: its own change: %d, origin %q, token %q", name, code, origin, token)
		}
		if code := send(map[string]string{"origin": c.own}); code != http.StatusOK || origin != "" {
			t.Errorf("%s: without the token: %d, origin %q", name, code, origin)
		}
		before := passed
		for _, header := range []map[string]string{
			{"origin": c.another, lower: "t"},
			{"origin": "https://example.invalid", lower: "t"},
			{"origin": "https://mygo.localhost.example.invalid", lower: "t"},
			{"referer": c.another + "/", lower: "t"},
			{"referer": "https://example.invalid/", lower: "t"},
			{"sec-fetch-site": "cross-site", lower: "t"},
		} {
			if code := send(header); code != http.StatusForbidden {
				t.Errorf("%s: %v: %d", name, header, code)
			}
		}
		if passed != before {
			t.Errorf("%s: a refused change reached the server", name)
		}
	}
}

// Each system's window adds its own to the page: the phone has no title bar and
// no menus, the Mac names no streams.
func TestEachSystemsPage(t *testing.T) {
	for name, c := range map[string]struct {
		system        system
		holds, holds2 []string
	}{
		"mac": {macSystem(),
			[]string{"window.css", "notice.css", "fill.js", "download.js", "menu.js", "keys.js", "notice.js", "update.js"},
			[]string{"streams.js", "bars.js"}},
		"android": {androidSystem(),
			[]string{"android.css", "notice.css", "download.js", "streams.js", "bars.js", "notice.js"},
			[]string{"window.css", "fill.js", "menu.js", "keys.js", "update.js"}},
	} {
		h := handlerOf(t, c.system, func(w http.ResponseWriter, _ *http.Request) {
			w.Write([]byte(`{"app":{"name":"agent-monitor","ui":{"theme":"dark"}}}`))
		})
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/", nil))
		page := w.Body.String()
		for _, file := range c.holds {
			if !strings.Contains(page, `shell/`+file+`"`) {
				t.Errorf("%s: no %s", name, file)
			}
			asked := httptest.NewRecorder()
			h.ServeHTTP(asked, httptest.NewRequest(http.MethodGet, "/shell/"+file, nil))
			if asked.Code != http.StatusOK {
				t.Errorf("%s: %s: %d", name, file, asked.Code)
			}
		}
		for _, file := range c.holds2 {
			if strings.Contains(page, `shell/`+file+`"`) {
				t.Errorf("%s: holds %s", name, file)
			}
		}
		h.SetAddress(noAddress)
		w = httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/", nil))
		if got := w.Body.String(); !strings.Contains(got, ">"+c.system.badSetting+"<") {
			t.Errorf("%s: a setting that cannot be used shows %q", name, got)
		}
	}
}

func TestOnlyThePagesColoursPaintTheBars(t *testing.T) {
	h := New(1, false)
	(&Bars{Handler: h}).Paint("dark", "#22272e") // before there is a window
	var painted []string
	h.Painted = func(theme, colour string) { painted = append(painted, theme+" "+colour) }
	bars := &Bars{Handler: h}
	bars.Paint("dark", "#22272e")
	bars.Paint("light", "#f6f8fa")
	for _, c := range [][2]string{{"system", "#22272e"}, {"", "#22272e"}, {"dark", "red"}, {"dark", "#22272e; x"}, {"dark", ""}} {
		bars.Paint(c[0], c[1])
	}
	if strings.Join(painted, ",") != "dark #22272e,light #f6f8fa" {
		t.Errorf("painted %q", painted)
	}
}
