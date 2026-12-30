package server

import (
	"context"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"
)

// get sends a real request to a port, with the headers given (Host
// included) and returns the status and the body.
func get(t *testing.T, method, port, path string, hdr map[string]string) (int, string) {
	t.Helper()
	r, err := http.NewRequest(method, "http://127.0.0.1:"+port+path, nil)
	if err != nil {
		t.Fatal(err)
	}
	for k, v := range hdr {
		if k == "Host" {
			r.Host = v
		} else {
			r.Header.Set(k, v)
		}
	}
	resp, err := http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<16))
	return resp.StatusCode, string(b)
}

// The remote port: reads and the answer work, everything else is 403.
func checkRemotePort(t *testing.T, calls *stubCalls, rem string, fwd, fwdPost map[string]string) {
	t.Helper()
	if c, _ := get(t, "GET", rem, "/api/health", fwd); c != 200 {
		t.Errorf("remote health: %d", c)
	}
	if c, _ := get(t, "POST", rem, "/api/work/answer", fwdPost); c != 200 {
		t.Errorf("remote answer: %d", c)
	}
	n := calls.n.Load()
	for _, p := range []string{"POST /api/board/action", "POST /api/suites/action", "POST /api/containers/refresh", "POST /api/stacks/add"} {
		m, path := concrete(p)
		h := fwd
		if m == "POST" {
			h = fwdPost
		}
		if c, b := get(t, m, rem, path, h); c != 403 || !strings.Contains(b, "not available") {
			t.Errorf("remote %s: %d %s", p, c, b)
		}
	}
	if calls.n.Load() != n {
		t.Error("a refused remote request ran a handler")
	}
	// A plain local request to the remote port has no identity.
	if c, _ := get(t, "GET", rem, "/api/health", nil); c != 403 && c != 421 {
		t.Errorf("remote port without identity: %d", c)
	}
}

// The same forged headers on the main port are refused, not believed, and the
// owner's page there can still do everything.
func checkMainPort(t *testing.T, s *Server, main string, fwd map[string]string) {
	t.Helper()
	for _, h := range []map[string]string{fwd, {IdentityHeader: testLogin}} {
		if c, _ := get(t, "GET", main, "/api/health", h); c != 403 && c != 421 {
			t.Errorf("forwarded request on the main port: %d", c)
		}
	}
	if c, _ := get(t, "GET", main, "/api/health", nil); c != 200 {
		t.Errorf("main health: %d", c)
	}
	// The owner's page on the main port can still do everything.
	mainPost := map[string]string{"Origin": "http://127.0.0.1:" + main, TokenHeader: s.Token()}
	if c, _ := get(t, "POST", main, "/api/board/action", mainPost); c != 200 {
		t.Errorf("main board action: %d", c)
	}
}

// A stream opens on the remote port too.
func checkRemoteStream(t *testing.T, rem string, fwd map[string]string) {
	t.Helper()
	r, _ := http.NewRequest("GET", "http://127.0.0.1:"+rem+"/api/stream", nil)
	r.Host = testHost
	for k, v := range fwd {
		if k != "Host" {
			r.Header.Set(k, v)
		}
	}
	resp, err := http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 64)
	nr, _ := resp.Body.Read(buf)
	resp.Body.Close()
	if resp.StatusCode != 200 || !strings.Contains(resp.Header.Get("Content-Type"), "text/event-stream") || nr == 0 {
		t.Errorf("remote stream: %d %q", resp.StatusCode, resp.Header.Get("Content-Type"))
	}
}

// TestRemoteIsDecidedBySocket serves both listeners for real. A client that
// copies every header of a forwarded request still gets the restricted set
// on the remote port and nothing on the main port; a plain local request
// to the remote port is refused too.
func TestRemoteIsDecidedBySocket(t *testing.T) {
	s, calls := remoteServer(t)
	done := make(chan error, 1)
	go func() { done <- s.Serve() }()
	t.Cleanup(func() { http.DefaultClient.CloseIdleConnections() })
	main, rem := strconv.Itoa(s.Port()), strconv.Itoa(s.RemotePort())
	if main == rem || rem == "0" {
		t.Fatalf("ports main %s, remote %s", main, rem)
	}
	fwd := map[string]string{"Host": testHost, IdentityHeader: testLogin, "X-Forwarded-For": "100.64.0.7", "Sec-Fetch-Site": "same-origin"}
	fwdPost := map[string]string{"Origin": "https://" + testHost, TokenHeader: s.Token()}
	for k, v := range fwd {
		fwdPost[k] = v
	}
	checkRemotePort(t, calls, rem, fwd, fwdPost)
	checkMainPort(t, s, main, fwd)
	checkRemoteStream(t, rem, fwd)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := s.Shutdown(ctx); err != nil {
		t.Error(err)
	}
	must(t, <-done)
	if c, err := net.DialTimeout("tcp", "127.0.0.1:"+rem, 200*time.Millisecond); err == nil {
		must(t, c.Close())
		t.Error("the remote port still accepts connections after Shutdown")
	}
}
