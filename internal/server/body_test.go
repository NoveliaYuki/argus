package server

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"testing"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/config"
	"agentmonitor/internal/source/demo"
)

// bodyTime is short for the tests; the waits around it only end a broken run.
const bodyTime, broken = 300 * time.Millisecond, 30 * time.Second

// listening is a served server with both listeners and a route that takes
// longer than a body may, telling whether its request was still alive then.
func listening(t *testing.T) (*Server, chan error) {
	t.Helper()
	cfg, _ := config.Example("studio")
	coll := collector.New(collector.Options{Source: demo.New(1, time.Now()), Config: cfg, Version: "test", Interval: 20 * time.Millisecond})
	collect(t, coll)
	s, err := New(Options{Web: remoteWeb, Collector: coll, BodyTimeout: bodyTime, KeepAlive: bodyTime / 3, Remote: &Remote{Tailnet: tailnetOn()}})
	if err != nil {
		t.Fatal(err)
	}
	alive := make(chan error, 1)
	s.HandleAction("POST /api/test/long", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
		case <-time.After(3 * bodyTime):
		}
		alive <- r.Context().Err()
		writeJSON(w, 200, map[string]bool{"ok": true})
	}))
	go func() { _ = s.Serve() }()
	t.Cleanup(func() { _ = s.Shutdown(context.Background()) })
	return s, alive
}

// send writes a request's head and what there is of its body, and reads the
// answer's head.
func send(t *testing.T, port int, head, body string) (*http.Response, *bufio.Reader) {
	t.Helper()
	c, err := net.Dial("tcp", "127.0.0.1:"+strconv.Itoa(port))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	_ = c.SetDeadline(time.Now().Add(broken))
	if _, err := io.WriteString(c, head+"\r\n"+body); err != nil {
		t.Fatal(err)
	}
	br := bufio.NewReader(c)
	resp, err := http.ReadResponse(br, nil)
	if err != nil {
		t.Fatalf("no answer: %v", err)
	}
	return resp, br
}

func postHead(s *Server, path, token string, length int) string {
	host := "127.0.0.1:" + strconv.Itoa(s.Port())
	return fmt.Sprintf("POST %s HTTP/1.1\r\nHost: %s\r\nOrigin: http://%s\r\n%s: %s\r\nContent-Length: %d\r\n", path, host, host, TokenHeader, token, length)
}

// A body that does not arrive costs its connection, also when the request is
// refused before anything reads it.
func TestASlowBodyIsNotWaitedFor(t *testing.T) {
	s, _ := listening(t)
	for name, c := range map[string]struct {
		port int
		head string
		code int
	}{
		"an action":        {s.Port(), postHead(s, "/api/test/long", s.Token(), 100), 400},
		"a wrong token":    {s.Port(), postHead(s, "/api/test/long", "no", 100), 403},
		"a remote request": {s.RemotePort(), postHead(s, "/api/test/long", s.Token(), 100), 421},
	} {
		resp, br := send(t, c.port, c.head, `{"a":`)
		if resp.StatusCode != c.code {
			t.Errorf("%s: %d, want %d", name, resp.StatusCode, c.code)
		}
		_, _ = io.Copy(io.Discard, resp.Body)
		if _, err := br.ReadByte(); err != io.EOF {
			t.Errorf("%s: the connection is still open: %v", name, err)
		}
	}
}

// Once the body is there the time is over: a long action goes on, and a
// stream, which has no body, never had one.
func TestTheBodyTimeEndsNoActionAndNoStream(t *testing.T) {
	s, alive := listening(t)
	resp, _ := send(t, s.Port(), postHead(s, "/api/test/long", s.Token(), 2), `{}`)
	if err := <-alive; resp.StatusCode != 200 || err != nil {
		t.Errorf("a long action: %d, its request ended with %v", resp.StatusCode, err)
	}
	stream, _ := send(t, s.Port(), "GET /api/stream HTTP/1.1\r\nHost: 127.0.0.1:"+strconv.Itoa(s.Port())+"\r\n", "")
	sc := bufio.NewScanner(stream.Body)
	sc.Buffer(nil, 1<<20)
	for start := time.Now(); time.Since(start) < 4*bodyTime; {
		if !sc.Scan() {
			t.Fatalf("the stream ended after %v: %v", time.Since(start), sc.Err())
		}
	}
}
