package server

import (
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/config"
	"agentmonitor/internal/source/demo"
)

const (
	testHost  = "studio.example-tailnet.ts.net"
	testLogin = "owner@example.com"
)

// tailServer is a server with the tailnet mode as given (nil: off) and one
// owner action that counts how often it ran.
func tailServer(t *testing.T, tn *Tailnet) (*Server, *int) {
	t.Helper()
	cfg, _ := config.Example("studio")
	coll := collector.New(collector.Options{Source: demo.New(1, time.Now()), Config: cfg, Version: "test", Interval: 20 * time.Millisecond, Heartbeat: 50 * time.Millisecond})
	collect(t, coll)
	s, err := New(Options{Port: 0, Web: webFS, Collector: coll, Remote: &Remote{Tailnet: tn}, RemoteRules: rulesWith("POST /api/test/poke")})
	if err != nil {
		t.Fatal(err)
	}
	shutdownLater(t, s)
	ran := new(int)
	s.HandleAction("POST /api/test/poke", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		*ran++
		writeJSON(w, 200, map[string]bool{"ok": true})
	}))
	return s, ran
}

func tailnetOn() *Tailnet {
	return &Tailnet{Logins: []string{testLogin, "Second@Example.com"}, Host: testHost}
}

// forward makes the request `tailscale serve` would forward: the served
// host, the identity header and the page's own origin.
func forward(s *Server, method, target string, hdr map[string]string) *httptest.ResponseRecorder {
	h := map[string]string{
		"Host":                testHost,
		IdentityHeader:        testLogin,
		"X-Forwarded-For":     "100.64.0.7",
		"X-Forwarded-Proto":   "https",
		"Sec-Fetch-Site":      "same-origin",
		"Tailscale-User-Name": "Owner",
	}
	if method == "POST" {
		h["Origin"] = "https://" + testHost
		h[TokenHeader] = s.Token()
	}
	for k, v := range hdr {
		if v == "-" {
			delete(h, k)
		} else {
			h[k] = v
		}
	}
	return reqOn(s.RemoteHandler(), method, target, h)
}

// reqOn sends a request to a handler without a network; the Host is the
// served host unless the headers say otherwise.
func reqOn(h http.Handler, method, target string, hdr map[string]string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, target, nil)
	r.Host = testHost
	for k, v := range hdr {
		if k == "Host" {
			r.Host = v
			continue
		}
		r.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

// rulesWith is a copy of the built-in rules with a test-only pattern allowed;
// the shared table is never written.
func rulesWith(pattern string) map[string]bool {
	m := make(map[string]bool, len(remoteRules)+1)
	for p, ok := range remoteRules {
		m[p] = ok
	}
	m[pattern] = true
	return m
}

func TestTailnetAcceptsAllowedLogin(t *testing.T) {
	s, ran := tailServer(t, tailnetOn())
	for _, p := range []string{"/", "/app.js", "/api/health", "/api/snapshot", "/api/session"} {
		if w := forward(s, "GET", p, nil); w.Code != 200 {
			t.Errorf("GET %s through the tailnet: %d %s", p, w.Code, w.Body.String())
		}
	}
	// The login is compared without regard to case, and a second login works.
	for _, l := range []string{"OWNER@Example.com", "second@example.com"} {
		if w := forward(s, "GET", "/api/health", map[string]string{IdentityHeader: l}); w.Code != 200 {
			t.Errorf("login %q: %d", l, w.Code)
		}
	}
	// The token comes from the page's own session answer, as in the browser.
	w := forward(s, "GET", "/api/session", nil)
	if !strings.Contains(w.Body.String(), s.Token()) {
		t.Fatalf("session: %s", w.Body.String())
	}
	if w := forward(s, "POST", "/api/test/poke", nil); w.Code != 200 || *ran != 1 {
		t.Errorf("an owner action through the served origin: %d (ran %d)", w.Code, *ran)
	}
	// The proxy may rewrite the Host to the loopback address and say the
	// real one in X-Forwarded-Host.
	w = forward(s, "GET", "/api/health", map[string]string{"Host": "127.0.0.1:" + strconv.Itoa(s.RemotePort()), "X-Forwarded-Host": testHost})
	if w.Code != 200 {
		t.Errorf("rewritten Host with X-Forwarded-Host: %d", w.Code)
	}
}

func TestTailnetRefusals(t *testing.T) {
	s, ran := tailServer(t, tailnetOn())
	loop := "127.0.0.1:" + strconv.Itoa(s.RemotePort())
	for _, c := range []struct {
		name   string
		method string
		path   string
		hdr    map[string]string
		want   int
	}{
		{"no identity header", "GET", "/api/health", map[string]string{IdentityHeader: "-"}, 403},
		{"empty identity", "GET", "/api/health", map[string]string{IdentityHeader: " "}, 403},
		{"login not on the list", "GET", "/api/health", map[string]string{IdentityHeader: "stranger@example.com"}, 403},
		{"login that only contains a listed one", "GET", "/api/health", map[string]string{IdentityHeader: "x" + testLogin}, 403},
		{"tagged devices", "GET", "/api/health", map[string]string{IdentityHeader: "tagged-devices"}, 403},
		{"wrong host", "GET", "/api/health", map[string]string{"Host": "other.example-tailnet.ts.net"}, 421},
		{"host that only ends like the served one", "GET", "/api/health", map[string]string{"Host": "x." + testHost}, 421},
		{"public name", "GET", "/api/health", map[string]string{"Host": "example.org"}, 421},
		{"loopback host rewritten, no X-Forwarded-Host", "GET", "/api/health", map[string]string{"Host": loop}, 421},
		{"loopback host rewritten, other X-Forwarded-Host", "GET", "/api/health", map[string]string{"Host": loop, "X-Forwarded-Host": "example.org"}, 421},
		{"plain http origin", "GET", "/api/health", map[string]string{"Origin": "http://" + testHost}, 403},
		{"foreign origin", "GET", "/api/health", map[string]string{"Origin": "https://example.org"}, 403},
		{"loopback origin on a forwarded request", "GET", "/api/health", map[string]string{"Origin": "http://" + loop}, 403},
		{"cross-site fetch", "GET", "/api/health", map[string]string{"Sec-Fetch-Site": "cross-site"}, 403},
		{"same-site fetch of the api", "GET", "/api/snapshot", map[string]string{"Sec-Fetch-Site": "same-site"}, 403},
		{"post without origin", "POST", "/api/test/poke", map[string]string{"Origin": "-"}, 403},
		{"post with foreign origin", "POST", "/api/test/poke", map[string]string{"Origin": "https://example.org"}, 403},
		{"post with http origin", "POST", "/api/test/poke", map[string]string{"Origin": "http://" + testHost}, 403},
		{"post cross-site", "POST", "/api/test/poke", map[string]string{"Sec-Fetch-Site": "cross-site"}, 403},
		{"post without token", "POST", "/api/test/poke", map[string]string{TokenHeader: "-"}, 403},
		{"post with wrong token", "POST", "/api/test/poke", map[string]string{TokenHeader: "nope"}, 403},
		{"post without identity", "POST", "/api/test/poke", map[string]string{IdentityHeader: "-"}, 403},
		{"post from another login", "POST", "/api/test/poke", map[string]string{IdentityHeader: "stranger@example.com"}, 403},
		{"delete without origin", "DELETE", "/api/test/poke", nil, 403},
	} {
		w := forward(s, c.method, c.path, c.hdr)
		if w.Code != c.want {
			t.Errorf("%s: %d, want %d (%s)", c.name, w.Code, c.want, strings.TrimSpace(w.Body.String()))
		}
	}
	if *ran != 0 {
		t.Errorf("an owner action ran %d times through a refused request", *ran)
	}
	// Two identity headers are as bad as none (a client may not add its own).
	r := httptest.NewRequest("GET", "/api/health", nil)
	r.Host = testHost
	r.Header["Tailscale-User-Login"] = []string{testLogin, "stranger@example.com"}
	w := httptest.NewRecorder()
	s.RemoteHandler().ServeHTTP(w, r)
	if w.Code != 403 {
		t.Errorf("two identity headers: %d", w.Code)
	}
	// Two forwarded hosts likewise.
	r = httptest.NewRequest("GET", "/api/health", nil)
	r.Host = loop
	r.Header.Set(IdentityHeader, testLogin)
	r.Header["X-Forwarded-Host"] = []string{testHost, testHost}
	w = httptest.NewRecorder()
	s.RemoteHandler().ServeHTTP(w, r)
	if w.Code != 421 {
		t.Errorf("two forwarded hosts: %d", w.Code)
	}
}

func TestTailnetOffRefusesEverythingForwarded(t *testing.T) {
	s, ran := tailServer(t, nil)
	if w := forward(s, "GET", "/api/health", nil); w.Code != 403 && w.Code != 421 {
		t.Errorf("tailnet mode off, forwarded request: %d", w.Code)
	}
	if w := forward(s, "POST", "/api/test/poke", nil); w.Code != 403 && w.Code != 421 {
		t.Errorf("tailnet mode off, forwarded post: %d", w.Code)
	}
	// An identity header on a request for the loopback address is not
	// believed either: it is a forwarded request with no mode to take it.
	w := req(s, "GET", "/api/health", map[string]string{IdentityHeader: testLogin})
	if w.Code != 403 {
		t.Errorf("identity header on a loopback request, mode off: %d", w.Code)
	}
	w = req(s, "GET", "/api/health", map[string]string{"X-Forwarded-For": "100.64.0.7"})
	if w.Code != 403 {
		t.Errorf("X-Forwarded-For on a loopback request, mode off: %d", w.Code)
	}
	if *ran != 0 {
		t.Error("an action ran")
	}
	// And an incomplete mode (no host or no logins) accepts nothing.
	for _, tn := range []*Tailnet{{Logins: []string{testLogin}}, {Host: testHost}} {
		s, _ := tailServer(t, tn)
		if w := forward(s, "GET", "/api/health", nil); w.Code != 403 {
			t.Errorf("incomplete tailnet %+v: %d", tn, w.Code)
		}
	}
}

func TestTailnetKeepsLocalAccessAndOnlyListensOnLoopback(t *testing.T) {
	s, ran := tailServer(t, tailnetOn())
	if w := req(s, "GET", "/api/health", nil); w.Code != 200 {
		t.Errorf("local request with the mode on: %d", w.Code)
	}
	if w := req(s, "GET", "/api/health", map[string]string{"Host": testHost}); w.Code != 421 {
		t.Errorf("the served host without any proxy header: %d (a request nobody forwarded has no identity)", w.Code)
	}
	w := req(s, "POST", "/api/test/poke", map[string]string{"Origin": "http://127.0.0.1:" + strconv.Itoa(s.Port()), TokenHeader: s.Token()})
	if w.Code != 200 || *ran != 1 {
		t.Errorf("local action with the mode on: %d", w.Code)
	}
	host, _, _ := net.SplitHostPort(s.ln.Addr().String())
	if host != ListenHost {
		t.Errorf("listening on %s with the tailnet mode on", host)
	}
	if err := CheckLoopback("0.0.0.0:7000"); err == nil {
		t.Error("CheckLoopback accepts all addresses")
	}
}
