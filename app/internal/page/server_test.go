package page

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/config"
	"agentmonitor/internal/server"
	"agentmonitor/internal/source/demo"
)

// sent counts the requests the page handler passes on.
type sent struct{ n atomic.Int32 }

func (s *sent) RoundTrip(r *http.Request) (*http.Response, error) {
	s.n.Add(1)
	return http.DefaultTransport.RoundTrip(r)
}

// The window's handler in front of the monitor's own server and its checks:
// a change goes through only from the page, with the session's token.
func TestAChangeAgainstTheRealServer(t *testing.T) {
	cfg, _ := config.Example("studio")
	coll := collector.New(collector.Options{Source: demo.New(1, time.Now()), Config: cfg, Version: "test"})
	srv, err := server.New(server.Options{Port: 0, NoWeb: true, Collector: coll})
	if err != nil {
		t.Fatal(err)
	}
	var ran atomic.Int32
	srv.HandleAction("POST /api/try", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ran.Add(1)
		w.WriteHeader(http.StatusNoContent)
	}))
	served := make(chan error, 1)
	go func() { served <- srv.Serve() }()
	t.Cleanup(func() {
		must(t, srv.Shutdown(context.Background()))
		must(t, <-served)
	})

	h := New(srv.Port(), false)
	passed := &sent{}
	h.proxy.Transport = passed
	s := httptest.NewServer(h)
	t.Cleanup(s.Close)

	var session struct{ Token string }
	res, body := ask(t, "GET", s.URL+"/api/session", nil)
	if err := json.Unmarshal([]byte(body), &session); err != nil || res.StatusCode != 200 || session.Token == "" {
		t.Fatalf("session: %d %q %v", res.StatusCode, body, err)
	}
	for _, c := range []struct {
		name       string
		header     map[string]string
		status     int
		says       string
		sent, runs int32
	}{
		{"no token", map[string]string{}, 403, "missing Origin", 1, 0},
		{"wrong token", map[string]string{server.TokenHeader: "wrong"}, 403, "wrong session token", 1, 0},
		{"right token", map[string]string{server.TokenHeader: session.Token}, 204, "", 1, 1},
		{"other origin", map[string]string{server.TokenHeader: session.Token, "Origin": "http://example.invalid"}, 403, "cross-origin", 0, 0},
	} {
		passed.n.Store(0)
		ran.Store(0)
		res, body := ask(t, "POST", s.URL+"/api/try", c.header)
		if res.StatusCode != c.status || !strings.Contains(body, c.says) {
			t.Errorf("%s: %d %q", c.name, res.StatusCode, body)
		}
		if passed.n.Load() != c.sent || ran.Load() != c.runs {
			t.Errorf("%s: passed on %d times, ran %d times", c.name, passed.n.Load(), ran.Load())
		}
	}
}
