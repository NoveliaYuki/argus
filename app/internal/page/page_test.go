package page

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"agentmonitor/internal/server"
)

// front serves a Handler over HTTP, standing in for the window.
func front(t *testing.T, readOnly bool, upstream http.HandlerFunc) *httptest.Server {
	t.Helper()
	up := httptest.NewServer(upstream)
	t.Cleanup(up.Close)
	u, err := url.Parse(up.URL)
	if err != nil {
		t.Fatal(err)
	}
	h := New(1, readOnly)
	h.upstream.Store(u)
	s := httptest.NewServer(h)
	t.Cleanup(s.Close)
	return s
}

func ask(t *testing.T, method, address string, header map[string]string) (*http.Response, string) {
	t.Helper()
	req, err := http.NewRequest(method, address, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Host = Host // what the window asks for, unless a case says otherwise
	for k, v := range header {
		if k == "Host" {
			req.Host = v
			continue
		}
		req.Header.Set(k, v)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return res, string(body)
}

func TestChangesCanBeRefusedAndAllowedAgain(t *testing.T) {
	var passed atomic.Int32
	up := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { passed.Add(1) }))
	t.Cleanup(up.Close)
	u, err := url.Parse(up.URL)
	if err != nil {
		t.Fatal(err)
	}
	h := New(1, false)
	h.upstream.Store(u)
	s := httptest.NewServer(h)
	t.Cleanup(s.Close)
	change := func() int {
		res, _ := ask(t, "POST", s.URL+"/api/answer", map[string]string{server.TokenHeader: "token"})
		return res.StatusCode
	}
	h.SetReadOnly(true)
	if code := change(); code != http.StatusForbidden || passed.Load() != 0 {
		t.Errorf("refused: %d, %d passed on", code, passed.Load())
	}
	h.SetReadOnly(false)
	if code := change(); code != http.StatusOK || passed.Load() != 1 {
		t.Errorf("allowed: %d, %d passed on", code, passed.Load())
	}
}

// checkIndex holds the index to the app's parts, its content policy and the theme.
func checkIndex(t *testing.T, res *http.Response, body string) {
	t.Helper()
	if res.StatusCode != 200 || !strings.Contains(body, "shell/window.css") || !strings.Contains(body, "shell/fill.js") || !strings.Contains(body, "shell/download.js") || !strings.Contains(body, "shell/menu.js") || !strings.Contains(body, "shell/keys.js") || !strings.Contains(body, "shell/notice.js") {
		t.Fatalf("index: %d", res.StatusCode)
	}
	if !strings.Contains(res.Header.Get("Content-Security-Policy"), "script-src 'self'") {
		t.Error("the page has no content policy")
	}
	if !strings.Contains(body, `<html data-ui-theme="light"`) {
		t.Error("the configured theme is not on the page")
	}
}

func TestPageComesFromTheApp(t *testing.T) {
	s := front(t, false, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.Path != "/api/snapshot" {
			t.Errorf("the page asked the server for %s", r.URL.Path)
		}
		fmt.Fprint(w, `{"app":{"name":"agent-monitor","ui":{"theme":"light"}}}`)
	})
	res, body := ask(t, "GET", s.URL+"/", nil)
	checkIndex(t, res, body)
	for path, kind := range map[string]string{"/app/main.js": "text/javascript", "/shell/window.css": "text/css", "/shell/fill.js": "text/javascript"} {
		res, _ := ask(t, "GET", s.URL+path, nil)
		if res.StatusCode != 200 || !strings.HasPrefix(res.Header.Get("Content-Type"), kind) {
			t.Errorf("%s: %d %s", path, res.StatusCode, res.Header.Get("Content-Type"))
		}
	}
	res, body = ask(t, "GET", s.URL+"/frames/mermaid.html", nil)
	if res.StatusCode != 200 || !strings.Contains(res.Header.Get("Content-Security-Policy"), "sandbox allow-scripts") || len(body) < 1000 {
		t.Errorf("diagram frame: %d, %d bytes", res.StatusCode, len(body))
	}
	for _, path := range []string{"/.hidden", "/app/../../go.mod", "/nothing.js"} {
		if res, _ := ask(t, "GET", s.URL+path, nil); res.StatusCode == 200 {
			t.Errorf("%s was served", path)
		}
	}
}

func TestDataIsPassedOnToTheServer(t *testing.T) {
	var host, origin string
	s := front(t, false, func(w http.ResponseWriter, r *http.Request) {
		host, origin = r.Host, r.Header.Get("Origin")
		for k := range r.Header {
			if strings.HasPrefix(k, "X-Forwarded-") || k == "Forwarded" {
				t.Errorf("forwarding header %s", k)
			}
		}
		fmt.Fprint(w, "ok")
	})
	res, body := ask(t, "POST", s.URL+"/api/x", map[string]string{"Origin": Origin, "Sec-Fetch-Site": "same-origin", server.TokenHeader: "t"})
	if res.StatusCode != 200 || body != "ok" {
		t.Fatalf("%d %q", res.StatusCode, body)
	}
	if !strings.HasPrefix(host, "127.0.0.1:") || origin != "http://"+host {
		t.Errorf("host %q origin %q", host, origin)
	}
}

var changing = []string{"POST", "PUT", "PATCH", "DELETE"}

// The window sends neither Origin nor fetch metadata. Only a change with the
// page's token header is given the server's origin.
func TestOnlyAChangeWithTheTokenHeaderGetsAnOrigin(t *testing.T) {
	var origin, got string
	s := front(t, false, func(w http.ResponseWriter, r *http.Request) {
		got, origin = r.Method, r.Header.Get("Origin")
		fmt.Fprint(w, "ok")
	})
	for _, method := range changing {
		got, origin = "", "unset"
		ask(t, method, s.URL+"/api/x", map[string]string{server.TokenHeader: "t", "Referer": Origin + "/"})
		if got != method || !strings.HasPrefix(origin, "http://127.0.0.1:") {
			t.Errorf("%s with the token header: %s, origin %q", method, got, origin)
		}
		for _, header := range []map[string]string{
			{},
			{"Referer": Origin + "/"},
			{"Content-Type": "text/plain"},
		} {
			got, origin = "", "unset"
			ask(t, method, s.URL+"/api/x", header)
			if got != method || origin != "" {
				t.Errorf("%s %v: %s, origin %q", method, header, got, origin)
			}
		}
	}
	for _, method := range []string{"GET", "HEAD"} {
		origin = "unset"
		ask(t, method, s.URL+"/api/x", map[string]string{server.TokenHeader: "t"})
		if origin != "" {
			t.Errorf("%s: origin %q", method, origin)
		}
	}
}

// Even with the window's own origin, no token header means no origin for the
// server, which then refuses the change.
func TestAnOriginAloneGivesNoOrigin(t *testing.T) {
	origin := "unset"
	s := front(t, false, func(w http.ResponseWriter, r *http.Request) {
		origin = r.Header.Get("Origin")
	})
	ask(t, "POST", s.URL+"/api/x", map[string]string{"Origin": Origin})
	if origin != "" {
		t.Errorf("origin %q", origin)
	}
}

// Each thing that names another place is refused by itself, on a change that
// would otherwise pass.
func TestOtherPlacesAreRefusedInTheApp(t *testing.T) {
	s := front(t, false, func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("a refused request reached the server: %v", r.Header)
	})
	for name, header := range map[string]map[string]string{
		"null origin":         {"Origin": "null"},
		"web origin":          {"Origin": "http://example.invalid"},
		"server's own origin": {"Origin": "http://127.0.0.1:7842"},
		"cross-site":          {"Sec-Fetch-Site": "cross-site"},
		"same-site":           {"Sec-Fetch-Site": "same-site"},
		"web referrer":        {"Referer": "https://example.invalid/"},
		"look-alike referrer": {"Referer": Origin + ".example.invalid/"},
		"other host":          {"Host": "example.invalid"},
		"host with a port":    {"Host": "localhost:7842"},
		"loopback address":    {"Host": "127.0.0.1"},
	} {
		header[server.TokenHeader] = "t"
		for _, method := range append([]string{"GET", "HEAD"}, changing...) {
			for _, path := range []string{"/api/x", "/theme/x"} {
				if res, _ := ask(t, method, s.URL+path, header); res.StatusCode != 403 {
					t.Errorf("%s, %s %s: %d", name, method, path, res.StatusCode)
				}
			}
		}
	}
}

// Without a server the window shows "Not connected", and the same handler
// shows the page once the server is there.
func TestNotConnectedRecovers(t *testing.T) {
	var up atomic.Bool
	s := front(t, false, func(w http.ResponseWriter, r *http.Request) {
		if !up.Load() {
			http.Error(w, "not yet", http.StatusServiceUnavailable)
			return
		}
		fmt.Fprint(w, `{"app":{"name":"agent-monitor","ui":{"theme":"dark"}}}`)
	})
	res, body := ask(t, "GET", s.URL+"/", nil)
	if res.StatusCode != 200 || !strings.Contains(body, "Not connected") || !strings.Contains(body, "shell/offline.js") || !strings.Contains(body, "shell/window.css") {
		t.Fatalf("without a server: %d %q", res.StatusCode, body)
	}
	if res, _ := ask(t, "GET", s.URL+"/shell/ready", nil); res.StatusCode != 502 {
		t.Errorf("ready without a server: %d", res.StatusCode)
	}
	for _, path := range []string{"/shell/offline.js", "/shell/offline.css", "/app/theme-boot.js", "/app/tokens.css"} {
		if res, _ := ask(t, "GET", s.URL+path, nil); res.StatusCode != 200 {
			t.Errorf("%s: %d", path, res.StatusCode)
		}
	}
	up.Store(true)
	if res, _ := ask(t, "GET", s.URL+"/shell/ready", nil); res.StatusCode != 204 {
		t.Errorf("ready: %d", res.StatusCode)
	}
	if _, body := ask(t, "GET", s.URL+"/", nil); strings.Contains(body, "Not connected") || !strings.Contains(body, `data-ui-theme="dark"`) {
		t.Error("the page did not come back")
	}
}

// A port setting that cannot be used leaves the window up: it says so in one
// line and asks no server.
func TestABadPortSettingShowsOnThePage(t *testing.T) {
	h := New(0, false)
	s := httptest.NewServer(h)
	t.Cleanup(s.Close)
	res, body := ask(t, "GET", s.URL+"/", nil)
	if res.StatusCode != 200 || !strings.Contains(body, ">The port setting cannot be used</p>") || strings.Contains(body, "Not connected") {
		t.Fatalf("the page: %d %q", res.StatusCode, body)
	}
	for _, path := range []string{"/shell/ready", "/api/snapshot", "/theme/x"} {
		res, body := ask(t, "GET", s.URL+path, nil)
		if res.StatusCode != 502 {
			t.Errorf("%s: %d", path, res.StatusCode)
		}
		if path != "/shell/ready" && !strings.Contains(body, h.system.badSetting) {
			t.Errorf("%s body = %q, want %q", path, body, h.system.badSetting)
		}
	}
	phone := NewPhone(0, false)
	ps := httptest.NewServer(phone)
	t.Cleanup(ps.Close)
	if res, body := ask(t, "GET", ps.URL+"/api/snapshot", nil); res.StatusCode != 502 || !strings.Contains(body, phone.system.badSetting) {
		t.Errorf("phone /api/snapshot: %d %q, want %q", res.StatusCode, body, phone.system.badSetting)
	}
}

func TestAskingToFill(t *testing.T) {
	filled := 0
	h := New(1, true) // filling is not a change of the server's
	service := &Filling{Handler: h}
	service.Toggle() // before there is a window
	h.Fill = func() { filled++ }
	service.Toggle()
	if filled != 1 {
		t.Errorf("filled %d times", filled)
	}
}

func TestReadOnlyNeverSendsAChange(t *testing.T) {
	s := front(t, true, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" && r.Method != "HEAD" {
			t.Errorf("%s reached the server", r.Method)
		}
		fmt.Fprint(w, "ok")
	})
	for _, method := range []string{"POST", "PUT", "PATCH", "DELETE"} {
		if res, _ := ask(t, method, s.URL+"/api/work/answer", map[string]string{"Origin": Origin}); res.StatusCode != 403 {
			t.Errorf("%s: %d", method, res.StatusCode)
		}
	}
	if res, _ := ask(t, "GET", s.URL+"/api/health", nil); res.StatusCode != 200 {
		t.Errorf("GET: %d", res.StatusCode)
	}
}

// Each event must reach the window while the server still holds the stream
// open: the first, and one written only after the first has arrived.
func TestStreamsAreNotHeldBack(t *testing.T) {
	gone, more := make(chan struct{}), make(chan struct{})
	s := front(t, false, func(w http.ResponseWriter, r *http.Request) {
		defer close(gone)
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: first\n\n")
		w.(http.Flusher).Flush()
		select {
		case <-more:
		case <-r.Context().Done():
			return
		}
		fmt.Fprint(w, "data: second\n\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	})
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", s.URL+"/api/stream", nil)
	req.Host = Host
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	lines := bufio.NewReader(res.Body)
	event := func(want string) {
		t.Helper()
		for _, want := range []string{"data: " + want + "\n", "\n"} {
			if line, err := lines.ReadString('\n'); err != nil || line != want {
				t.Fatalf("%q %v, want %q", line, err, want)
			}
		}
	}
	event("first")
	close(more)
	event("second")
	// Closing the stream in the window ends it at the server too.
	cancel()
	res.Body.Close()
	select {
	case <-gone:
	case <-time.After(30 * time.Second):
		t.Fatal("the server's stream stayed open")
	}
}

// The navigation rule is not asked for frames and forms: the content policy of
// every page the window can show holds them.
func TestThePageHoldsFramesAndForms(t *testing.T) {
	var up atomic.Bool
	s := front(t, false, func(w http.ResponseWriter, r *http.Request) {
		if !up.Load() {
			http.Error(w, "not yet", http.StatusServiceUnavailable)
			return
		}
		fmt.Fprint(w, `{"app":{"name":"agent-monitor"}}`)
	})
	for _, connected := range []bool{false, true} {
		up.Store(connected)
		res, _ := ask(t, "GET", s.URL+"/", nil)
		policy := strings.Split(res.Header.Get("Content-Security-Policy"), "; ")
		for _, want := range []string{"default-src 'none'", "frame-src 'self'", "form-action 'none'"} {
			if !slices.Contains(policy, want) {
				t.Errorf("connected %v: the policy lacks %q: %q", connected, want, policy)
			}
		}
	}
}

// A theme the server does not offer is not put on the page.
func TestAnUnknownThemeIsNotStamped(t *testing.T) {
	const page = `<html lang="en">`
	for _, theme := range []string{"", "sepia", `light" onload="x`} {
		if got := string(stampTheme([]byte(page), theme)); got != page {
			t.Errorf("%q: %s", theme, got)
		}
	}
}

// The window is dragged by what the pages mark with --app-region, MyGo's own
// property: without the marks in app.css nothing would drag it, or every
// control would.
func TestThePagesMarkTheDragArea(t *testing.T) {
	pages, err := os.ReadFile("../../../web/app/app.css")
	if err != nil {
		t.Fatal(err)
	}
	for _, mark := range []string{".topbar { --app-region: drag;", "button, a, input,", "{ --app-region: no-drag; }"} {
		if !strings.Contains(strings.Join(strings.Fields(string(pages)), " "), mark) {
			t.Errorf("app.css lacks %q", mark)
		}
	}
	// The "not connected" page does not load app.css.
	offline, err := shellFiles.ReadFile("shell/offline.css")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(offline), "--app-region: drag;") {
		t.Error("the bar of the page without a server drags nothing")
	}
}

// MyGo on Android hands header names on as the page wrote them: the token is
// seen all the same, and so is another origin.
func TestHeaderNamesAreReadInAnyCase(t *testing.T) {
	var origin, token string
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin, token = r.Header.Get("Origin"), r.Header.Get(server.TokenHeader)
	}))
	t.Cleanup(up.Close)
	u, err := url.Parse(up.URL)
	if err != nil {
		t.Fatal(err)
	}
	h := New(1, false)
	h.upstream.Store(u)
	post := func(header http.Header) int {
		r := httptest.NewRequest("POST", Origin+"/api/answer", nil)
		r.Header = header
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code
	}
	if code := post(http.Header{"x-agent-monitor-token": {"token"}}); code != http.StatusOK || origin != u.String() || token != "token" {
		t.Errorf("%d, origin %q, token %q", code, origin, token)
	}
	if code := post(http.Header{"origin": {"https://example.invalid"}, "x-agent-monitor-token": {"token"}}); code != http.StatusForbidden {
		t.Errorf("another origin: %d", code)
	}
}
