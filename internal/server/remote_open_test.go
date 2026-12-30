package server

import (
	"errors"
	"net"
	"testing"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/config"
	"agentmonitor/internal/source/demo"
)

func TestRemoteListenerErrors(t *testing.T) {
	cfg, _ := config.Example("studio")
	coll := collector.New(collector.Options{Source: demo.New(1, time.Now()), Config: cfg, Version: "test"})
	for _, p := range []int{-1, 70000} {
		if _, err := New(Options{Web: webFS, Collector: coll, Remote: &Remote{Port: p}}); err == nil {
			t.Errorf("remote port %d accepted", p)
		}
	}
	busy, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	// Closed below; this is for a test that ends before that.
	t.Cleanup(func() {
		if err := busy.Close(); err != nil && !errors.Is(err, net.ErrClosed) {
			t.Error(err)
		}
	})
	bp := busy.Addr().(*net.TCPAddr).Port
	if _, err := New(Options{Web: webFS, Collector: coll, Remote: &Remote{Port: bp}}); err == nil {
		t.Error("a remote port that is already taken was accepted")
	}
	// Same as the main port: free it first, then ask for both.
	must(t, busy.Close())
	if _, err := New(Options{Port: bp, Web: webFS, Collector: coll, Remote: &Remote{Port: bp}}); err == nil {
		t.Error("the main port was accepted as the remote port")
	}
	// The main port is free again after the failed start.
	s, err := New(Options{Port: bp, Web: webFS, Collector: coll, Remote: &Remote{Port: 0}})
	if err != nil {
		t.Fatalf("the failed start left the main port taken: %v", err)
	}
	shutdownLater(t, s)
	if s.RemotePort() == 0 || s.RemotePort() == bp {
		t.Errorf("remote port %d", s.RemotePort())
	}
	if h, _, _ := net.SplitHostPort(s.rln.Addr().String()); h != ListenHost {
		t.Errorf("remote listener on %s", h)
	}
}

func TestNoRemoteListenerByDefault(t *testing.T) {
	s, _, _ := newServer(t)
	if s.RemoteHandler() != nil || s.RemotePort() != 0 {
		t.Error("a remote listener without the option")
	}
	// Forwarded requests are refused on the main listener.
	if w := req(s, "GET", "/api/health", map[string]string{IdentityHeader: testLogin, "Host": testHost}); w.Code != 403 {
		t.Errorf("forwarded request on a server with no remote listener: %d", w.Code)
	}
}
