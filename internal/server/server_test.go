package server

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
	"agentmonitor/internal/source/demo"
)

var webFS = fstest.MapFS{
	"index.html":        {Data: []byte("<!doctype html><title>t</title>")},
	"app.js":            {Data: []byte("console.log(1)")},
	"style.css":         {Data: []byte("body{}")},
	"mascots/slime.svg": {Data: []byte("<svg xmlns='http://www.w3.org/2000/svg'/>")},
	"data.bin":          {Data: []byte{0, 1, 2}},
	".hidden":           {Data: []byte("secret")},
	"dir/.env":          {Data: []byte("X=1")},
}

func newServer(t *testing.T) (*Server, *collector.Collector, context.CancelFunc) {
	t.Helper()
	return newServerReading(t, 20*time.Millisecond, true)
}

// newSteadyServer is a server whose reading is taken once, by the first
// answer, and never again: no loop runs and the interval is an hour, so a slow
// machine cannot slip a new reading between two steps of a test that compares
// the revs of the table.
func newSteadyServer(t *testing.T) (*Server, *collector.Collector, context.CancelFunc) {
	t.Helper()
	return newServerReading(t, time.Hour, false)
}

func newServerReading(t *testing.T, interval time.Duration, run bool) (*Server, *collector.Collector, context.CancelFunc) {
	t.Helper()
	cfg, _ := config.Example("studio")
	coll := collector.New(collector.Options{Source: demo.New(1, time.Now()), Config: cfg, Version: "test", Interval: interval, Heartbeat: 50 * time.Millisecond})
	cancel := context.CancelFunc(func() {})
	if run {
		cancel = collect(t, coll)
	}
	s, err := New(Options{Port: 0, Web: webFS, Collector: coll, KeepAlive: 30 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	shutdownLater(t, s)
	return s, coll, cancel
}

func req(s *Server, method, target string, hdr map[string]string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, target, nil)
	r.Host = fmt.Sprintf("127.0.0.1:%d", s.Port())
	for k, v := range hdr {
		if k == "Host" {
			r.Host = v
			continue
		}
		r.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	return w
}

func TestCheckLoopback(t *testing.T) {
	ok := []string{"127.0.0.1:7842", "127.0.0.1:0"}
	for _, a := range ok {
		if err := CheckLoopback(a); err != nil {
			t.Errorf("CheckLoopback(%q) = %v", a, err)
		}
	}
	bad := []string{"0.0.0.0:7842", ":7842", "[::]:7842", "[::1]:7842", "localhost:7842", "192.168.1.20:7842", "10.0.0.1:80", "127.0.0.2:80", "example.org:80", "127.0.0.1", "127.0.0.1:99999"}
	for _, a := range bad {
		if err := CheckLoopback(a); err == nil {
			t.Errorf("CheckLoopback(%q) accepted", a)
		}
	}
}

func TestListensOnLoopbackOnly(t *testing.T) {
	s, _, _ := newServer(t)
	addr := s.ln.Addr().(*net.TCPAddr)
	if !addr.IP.Equal(net.ParseIP("127.0.0.1")) || addr.Port == 0 || s.Port() != addr.Port {
		t.Fatalf("listening on %v", addr)
	}
	if !strings.HasPrefix(s.URL(), "http://127.0.0.1:") {
		t.Errorf("URL = %s", s.URL())
	}
	if _, err := New(Options{Port: 70000, Web: webFS, Collector: s.opts.Collector}); err == nil {
		t.Error("bad port accepted")
	}
	if _, err := New(Options{}); err == nil {
		t.Error("missing options accepted")
	}
}

func TestSecurityHeadersEverywhere(t *testing.T) {
	s, _, _ := newServer(t)
	for _, target := range []string{"/", "/app.js", "/api/snapshot", "/api/session", "/nope", "/api/nope"} {
		w := req(s, "GET", target, nil)
		h := w.Header()
		if h.Get("Content-Security-Policy") != ContentSecurityPolicy || h.Get("X-Content-Type-Options") != "nosniff" || h.Get("X-Frame-Options") != "DENY" || h.Get("Referrer-Policy") != "no-referrer" {
			t.Errorf("%s: headers %v", target, h)
		}
		for k := range h {
			if strings.HasPrefix(strings.ToLower(k), "access-control-") {
				t.Errorf("%s: CORS header %s sent", target, k)
			}
		}
	}
	// Also on refused requests.
	w := req(s, "GET", "/", map[string]string{"Host": "evil.example:80"})
	if w.Header().Get("Content-Security-Policy") == "" {
		t.Error("refusal without CSP")
	}
	csp := ContentSecurityPolicy
	if strings.Contains(csp, "http") || strings.Contains(csp, "*") || !strings.Contains(csp, "script-src 'self';") || strings.Contains(csp, "'unsafe-eval'") {
		t.Errorf("CSP not strict: %s", csp)
	}
	if strings.Contains(strings.SplitN(strings.SplitN(csp, "script-src", 2)[1], ";", 2)[0], "unsafe-inline") {
		t.Errorf("inline scripts allowed: %s", csp)
	}
}

func TestHostCheck(t *testing.T) {
	s, _, _ := newServer(t)
	p := s.Port()
	good := []string{fmt.Sprintf("127.0.0.1:%d", p), fmt.Sprintf("localhost:%d", p), fmt.Sprintf("LOCALHOST:%d", p)}
	for _, h := range good {
		if w := req(s, "GET", "/", map[string]string{"Host": h}); w.Code != 200 {
			t.Errorf("Host %s refused: %d", h, w.Code)
		}
	}
	bad := []string{"evil.example", fmt.Sprintf("evil.example:%d", p), "127.0.0.1", fmt.Sprintf("127.0.0.1:%d", p+1), fmt.Sprintf("[::1]:%d", p), fmt.Sprintf("0.0.0.0:%d", p), ""}
	for _, h := range bad {
		if w := req(s, "GET", "/api/snapshot", map[string]string{"Host": h}); w.Code != http.StatusMisdirectedRequest {
			t.Errorf("Host %q: code %d", h, w.Code)
		}
	}
}

func TestOriginAndFetchMetadata(t *testing.T) {
	s, _, _ := newServer(t)
	own := fmt.Sprintf("http://127.0.0.1:%d", s.Port())
	cases := []struct {
		name   string
		method string
		path   string
		hdr    map[string]string
		code   int
	}{
		{"plain get", "GET", "/api/snapshot", nil, 200},
		{"own origin", "GET", "/api/snapshot", map[string]string{"Origin": own, "Sec-Fetch-Site": "same-origin"}, 200},
		{"localhost origin", "GET", "/api/snapshot", map[string]string{"Origin": fmt.Sprintf("http://localhost:%d", s.Port())}, 200},
		{"foreign origin", "GET", "/api/snapshot", map[string]string{"Origin": "https://evil.example"}, 403},
		{"null origin", "GET", "/api/snapshot", map[string]string{"Origin": "null"}, 403},
		{"cross-site fetch", "GET", "/api/snapshot", map[string]string{"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "cors"}, 403},
		{"same-site fetch", "GET", "/api/session", map[string]string{"Sec-Fetch-Site": "same-site", "Sec-Fetch-Mode": "no-cors"}, 403},
		{"cross-site navigate to api", "GET", "/api/snapshot", map[string]string{"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate"}, 403},
		{"cross-site navigate to page", "GET", "/", map[string]string{"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate"}, 200},
		{"cross-site script include", "GET", "/app.js", map[string]string{"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "no-cors"}, 403},
		{"typed url", "GET", "/", map[string]string{"Sec-Fetch-Site": "none", "Sec-Fetch-Mode": "navigate"}, 200},
		{"options", "OPTIONS", "/api/snapshot", map[string]string{"Origin": "https://evil.example"}, 403},
		{"options own", "OPTIONS", "/api/snapshot", nil, 405},
		{"trace", "TRACE", "/", nil, 405},
		{"post without origin", "POST", "/api/snapshot", nil, 403},
		{"post foreign", "POST", "/api/snapshot", map[string]string{"Origin": "https://evil.example"}, 403},
		{"post cross-site metadata", "POST", "/api/snapshot", map[string]string{"Origin": own, "Sec-Fetch-Site": "cross-site"}, 403},
		{"delete without origin", "DELETE", "/", nil, 403},
	}
	for _, c := range cases {
		if w := req(s, c.method, c.path, c.hdr); w.Code != c.code {
			t.Errorf("%s: code %d, want %d", c.name, w.Code, c.code)
		}
	}
}

func TestActionsNeedOriginAndToken(t *testing.T) {
	s, _, _ := newServer(t)
	called := 0
	s.HandleAction("POST /api/test/poke", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called++
		if _, err := io.Copy(io.Discard, r.Body); err != nil {
			t.Error(err)
		}
		w.WriteHeader(204)
	}))
	own := fmt.Sprintf("http://127.0.0.1:%d", s.Port())
	if w := req(s, "POST", "/api/test/poke", map[string]string{"Origin": own, "Sec-Fetch-Site": "same-origin"}); w.Code != 403 {
		t.Errorf("no token: %d", w.Code)
	}
	if w := req(s, "POST", "/api/test/poke", map[string]string{"Origin": own, TokenHeader: "wrong"}); w.Code != 403 {
		t.Errorf("wrong token: %d", w.Code)
	}
	if w := req(s, "POST", "/api/test/poke", map[string]string{TokenHeader: s.Token()}); w.Code != 403 {
		t.Errorf("token without origin: %d", w.Code)
	}
	if w := req(s, "POST", "/api/test/poke", map[string]string{"Origin": "https://evil.example", TokenHeader: s.Token()}); w.Code != 403 {
		t.Errorf("token from foreign origin: %d", w.Code)
	}
	if called != 0 {
		t.Fatal("action ran without passing the checks")
	}
	if w := req(s, "POST", "/api/test/poke", map[string]string{"Origin": own, "Sec-Fetch-Site": "same-origin", TokenHeader: s.Token()}); w.Code != 204 || called != 1 {
		t.Errorf("good request: %d called %d", w.Code, called)
	}
	if w := req(s, "GET", "/api/test/poke", nil); w.Code == 204 {
		t.Error("GET reached the action")
	}

	// The page gets the token from /api/session.
	w := req(s, "GET", "/api/session", map[string]string{"Sec-Fetch-Site": "same-origin"})
	var got map[string]string
	must(t, json.Unmarshal(w.Body.Bytes(), &got))
	if got["token"] != s.Token() || len(s.Token()) != 64 || w.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("session: %v", got)
	}

	// Read-only endpoints for other sections.
	s.Handle("GET /api/test/info", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok")) }))
	if w := req(s, "GET", "/api/test/info", nil); w.Body.String() != "ok" {
		t.Errorf("Handle: %d %q", w.Code, w.Body.String())
	}
	if w := req(s, "GET", "/api/test/info", map[string]string{"Origin": "https://evil.example"}); w.Code != 403 {
		t.Errorf("Handle without checks: %d", w.Code)
	}
}

// An action is not run on a body that is too large or is not one JSON value,
// and gets every other body whole.
func TestActionsRefuseABodyThatDoesNotDecode(t *testing.T) {
	s, _, _ := newSteadyServer(t)
	var ran []string
	s.HandleAction("POST /api/test/body", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
		}
		ran = append(ran, string(data))
		w.WriteHeader(http.StatusNoContent)
	}))
	post := func(body string) int {
		r := httptest.NewRequest("POST", "/api/test/body", strings.NewReader(body))
		r.Host = fmt.Sprintf("127.0.0.1:%d", s.Port())
		r.Header.Set("Origin", "http://"+r.Host)
		r.Header.Set(TokenHeader, s.Token())
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, r)
		return w.Code
	}
	for body, want := range map[string]int{
		`{"a":1`:         http.StatusBadRequest,
		`not json`:       http.StatusBadRequest,
		`{"a":1} junk`:   http.StatusBadRequest,
		`{"a":1}}`:       http.StatusBadRequest,
		`{"a":1}{"b":2}`: http.StatusBadRequest,
		" ":              http.StatusBadRequest,
		`{"a":"` + strings.Repeat("y", maxActionBody) + `"}`: http.StatusRequestEntityTooLarge,
	} {
		if got := post(body); got != want || len(ran) != 0 {
			t.Errorf("%.20q: %d want %d, ran %d times", body, got, want, len(ran))
		}
	}
	for _, body := range []string{"", `{"a":1}` + "\n"} {
		ran = nil
		if got := post(body); got != http.StatusNoContent || len(ran) != 1 || ran[0] != body {
			t.Errorf("%q: %d, handed over %q", body, got, ran)
		}
	}
}

func TestStaticFiles(t *testing.T) {
	s, _, _ := newServer(t)
	cases := map[string]struct {
		code int
		ct   string
	}{
		"/":                  {200, "text/html; charset=utf-8"},
		"/index.html":        {200, "text/html; charset=utf-8"},
		"/app.js":            {200, "text/javascript; charset=utf-8"},
		"/style.css":         {200, "text/css; charset=utf-8"},
		"/mascots/slime.svg": {200, "image/svg+xml"},
		"/data.bin":          {200, "application/octet-stream"},
		"/mascots/":          {404, ""},
		"/mascots":           {404, ""},
		"/.hidden":           {404, ""},
		"/dir/.env":          {404, ""},
		"/missing.js":        {404, ""},
		"/../etc/passwd":     {307, ""}, // cleaned and redirected to /etc/passwd
		"/etc/passwd":        {404, ""},
		"/%2e%2e/index.html": {404, ""},
		"/api/nope":          {404, "application/json; charset=utf-8"},
	}
	for path, want := range cases {
		w := req(s, "GET", path, nil)
		if w.Code != want.code || (want.ct != "" && w.Header().Get("Content-Type") != want.ct) {
			t.Errorf("%s: %d %q, want %d %q", path, w.Code, w.Header().Get("Content-Type"), want.code, want.ct)
		}
	}
	w := req(s, "GET", "/app.js", nil)
	etag := w.Header().Get("ETag")
	if etag == "" || w.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("caching headers: %v", w.Header())
	}
	if w := req(s, "GET", "/app.js", map[string]string{"If-None-Match": etag}); w.Code != http.StatusNotModified {
		t.Errorf("conditional GET: %d", w.Code)
	}
	if w := req(s, "HEAD", "/", nil); w.Code != 200 || w.Body.Len() != 0 {
		t.Errorf("HEAD: %d %d", w.Code, w.Body.Len())
	}
	if ContentType("x.WEBMANIFEST") != "application/manifest+json" {
		t.Error("ContentType is case sensitive")
	}
}

func TestSnapshotEndpoint(t *testing.T) {
	s, _, _ := newServer(t)
	w := req(s, "GET", "/api/snapshot", nil)
	if w.Code != 200 || w.Header().Get("Content-Type") != "application/json; charset=utf-8" || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("snapshot: %d %v", w.Code, w.Header())
	}
	var snap model.Snapshot
	if err := json.Unmarshal(w.Body.Bytes(), &snap); err != nil {
		t.Fatal(err)
	}
	if len(snap.Bots) != 7 || snap.State.Counts.Total != 7 || snap.App.Source != "demo" || snap.State.UpdatedAt == nil {
		t.Errorf("snapshot = %+v", snap.State.Counts)
	}
}

// readEvents reads SSE events from a live server until n events arrived.
func readEvents(t *testing.T, body io.Reader, n int, timeout time.Duration) []string {
	t.Helper()
	type res struct{ events []string }
	ch := make(chan res, 1)
	go func() {
		sc := bufio.NewScanner(body)
		sc.Buffer(make([]byte, 1<<20), 1<<22)
		var out []string
		for sc.Scan() {
			line := sc.Text()
			if strings.HasPrefix(line, "event: ") {
				out = append(out, strings.TrimPrefix(line, "event: "))
				if len(out) >= n {
					break
				}
			}
			if strings.HasPrefix(line, ": keep-alive") {
				out = append(out, "keep-alive")
				if len(out) >= n {
					break
				}
			}
		}
		ch <- res{out}
	}()
	select {
	case r := <-ch:
		return r.events
	case <-time.After(timeout):
		t.Fatal("timed out reading the stream")
		return nil
	}
}

// checkReleased waits for the server to give the browser's subscription up.
func checkReleased(t *testing.T, coll *collector.Collector) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for coll.Subscribers() != 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if coll.Subscribers() != 0 {
		t.Error("subscription not released after the browser left")
	}
}

func TestStreamOverRealSocket(t *testing.T) {
	s, coll, _ := newServer(t)
	serve(t, s)

	// Wrong Host on the real socket.
	reqBad, _ := http.NewRequest("GET", s.URL()+"api/stream", nil)
	reqBad.Host = "evil.example"
	resp, err := http.DefaultClient.Do(reqBad)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusMisdirectedRequest {
		t.Errorf("rebinding host: %d", resp.StatusCode)
	}

	resp, err = http.Get(s.URL() + "api/stream")
	if err != nil {
		t.Fatal(err)
	}
	if resp.Header.Get("Content-Type") != "text/event-stream; charset=utf-8" || resp.Header.Get("Content-Security-Policy") == "" {
		t.Errorf("stream headers: %v", resp.Header)
	}
	evs := readEvents(t, resp.Body, 6, 5*time.Second)
	if evs[0] != "snapshot" {
		t.Errorf("first event %q", evs[0])
	}
	seen := strings.Join(evs, ",")
	if !strings.Contains(seen, "heartbeat") && !strings.Contains(seen, "state") && !strings.Contains(seen, "keep-alive") {
		t.Errorf("no live updates: %s", seen)
	}
	if coll.Subscribers() != 1 {
		t.Errorf("subscribers = %d", coll.Subscribers())
	}
	resp.Body.Close()
	checkReleased(t, coll)

	// Shutdown ends open streams promptly.
	resp, err = http.Get(s.URL() + "api/stream")
	if err != nil {
		t.Fatal(err)
	}
	readEvents(t, resp.Body, 1, 2*time.Second)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := s.Shutdown(ctx); err != nil {
		t.Errorf("shutdown: %v", err)
	}
	resp.Body.Close()
}

func TestStreamRefusedWhenFull(t *testing.T) {
	cfg, _ := config.Example("studio")
	coll := collector.New(collector.Options{Source: demo.New(1, time.Now()), Config: cfg, MaxSubscribers: 1})
	s, err := New(Options{Web: webFS, Collector: coll})
	if err != nil {
		t.Fatal(err)
	}
	shutdownLater(t, s)
	sub, _ := coll.Subscribe()
	defer sub.Close()
	if w := req(s, "GET", "/api/stream", nil); w.Code != http.StatusServiceUnavailable {
		t.Errorf("code %d", w.Code)
	}
}
