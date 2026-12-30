package server

import (
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/config"
	"agentmonitor/internal/source/demo"
)

var remoteWeb = fstest.MapFS{
	"index.html":                {Data: []byte("<!doctype html><title>t</title>")},
	"app.js":                    {Data: []byte("console.log(1)")},
	"slimes/catalogue/index.js": {Data: []byte("catalogue")},
	"dev/livereload.js":         {Data: []byte("reload")},
}

// stubCalls counts how often a stub handler ran, per test server.
type stubCalls struct{ n atomic.Int64 }

// remoteServer is a server with the remote listener on, every pattern of
// remoteRules that the server does not register itself answered by a stub
// that counts its calls.
func remoteServer(t *testing.T) (*Server, *stubCalls) {
	t.Helper()
	cfg, _ := config.Example("studio")
	coll := collector.New(collector.Options{Source: demo.New(1, time.Now()), Config: cfg, Version: "test", Interval: 20 * time.Millisecond, Heartbeat: 50 * time.Millisecond})
	collect(t, coll)
	s, err := New(Options{Port: 0, Web: remoteWeb, Collector: coll, Remote: &Remote{Tailnet: tailnetOn()}})
	if err != nil {
		t.Fatal(err)
	}
	shutdownLater(t, s)
	calls := &stubCalls{}
	have := map[string]bool{}
	for _, p := range s.Routes() {
		have[p] = true
	}
	for _, p := range RemotePatterns() {
		if have[p] {
			continue
		}
		h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls.n.Add(1)
			writeJSON(w, 200, map[string]string{"stub": p})
		})
		if strings.HasPrefix(p, "GET ") {
			s.Handle(p, h)
		} else {
			s.HandleAction(p, h)
		}
	}
	return s, calls
}

// concrete turns a route pattern into a request path.
func concrete(pattern string) (method, path string) {
	method, path, _ = strings.Cut(pattern, " ")
	switch path {
	case "/":
		return method, "/app.js"
	case "/api/":
		return method, "/api/nothing-here"
	case "/theme/":
		return method, "/theme/nothing"
	}
	for strings.Contains(path, "{") {
		i, j := strings.Index(path, "{"), strings.Index(path, "}")
		path = path[:i] + "x" + path[j+1:]
	}
	return method, path
}

// onMain sends the request the page on the desktop would send.
func onMain(s *Server, method, path string) *httptest.ResponseRecorder {
	h := map[string]string{"Sec-Fetch-Site": "same-origin"}
	if method == "POST" {
		h["Origin"] = "http://127.0.0.1:" + strconv.Itoa(s.Port())
		h[TokenHeader] = s.Token()
	}
	return req(s, method, path, h)
}

func handlerOK() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, map[string]bool{"ok": true}) })
}
