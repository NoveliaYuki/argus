package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func refreshed(t *testing.T, w *httptest.ResponseRecorder) refreshAnswer {
	t.Helper()
	var a refreshAnswer
	if err := json.Unmarshal(w.Body.Bytes(), &a); err != nil || w.Code != 200 {
		t.Fatalf("refresh: %d %q", w.Code, w.Body.String())
	}
	return a
}

func TestRefreshReadsEverySourceAtOnceAndNamesTheFailed(t *testing.T) {
	s, _ := remoteServer(t)
	// Each waits for the other, so one after the other would fail.
	a, b := make(chan struct{}), make(chan struct{})
	meet := func(mine, other chan struct{}) error {
		close(mine)
		select {
		case <-other:
			return nil
		case <-time.After(10 * time.Second):
			return errors.New("read alone")
		}
	}
	s.AddRefresh("first", func(context.Context) error { return meet(a, b) })
	s.AddRefresh("second", func(context.Context) error { return meet(b, a) })
	s.AddRefresh("third", func(context.Context) error { return errors.New("no answer") })
	s.AddRefresh("unused", func(context.Context) error { return ErrNotSetUp })
	got := refreshed(t, onMain(s, "POST", "/api/refresh"))
	want := []refreshResult{{Name: "first", OK: true}, {Name: "second", OK: true}, {Name: "third", Error: "no answer"}}
	if got.OK || strings.Join(got.Failed, ",") != "third" || len(got.Sources) != len(want) {
		t.Fatalf("answer: %+v", got)
	}
	for i := range want {
		if got.Sources[i] != want[i] {
			t.Errorf("source %d: %+v, want %+v", i, got.Sources[i], want[i])
		}
	}
}

// signal is a request context that tells when the handler starts to wait.
type signal struct {
	context.Context
	once    sync.Once
	waiting chan struct{}
}

func (c *signal) Done() <-chan struct{} {
	c.once.Do(func() { close(c.waiting) })
	return nil
}

func TestRefreshJoinsTheRunInProgress(t *testing.T) {
	s, _ := remoteServer(t)
	var reads atomic.Int32
	started, release := make(chan struct{}, 2), make(chan struct{})
	s.AddRefresh("slow", func(context.Context) error {
		reads.Add(1)
		started <- struct{}{}
		<-release
		return nil
	})
	answers := make(chan *httptest.ResponseRecorder, 2)
	go func() { answers <- onMain(s, "POST", "/api/refresh") }()
	<-started
	ctx := &signal{Context: context.Background(), waiting: make(chan struct{})}
	go func() {
		w := httptest.NewRecorder()
		s.handleRefresh(w, httptest.NewRequest("POST", "/api/refresh", nil).WithContext(ctx))
		answers <- w
	}()
	<-ctx.waiting
	close(release)
	for range 2 {
		if a := refreshed(t, <-answers); !a.OK {
			t.Errorf("answer: %+v", a)
		}
	}
	if n := reads.Load(); n != 1 {
		t.Errorf("%d reads for two calls that overlap", n)
	}
	refreshed(t, onMain(s, "POST", "/api/refresh"))
	if n := reads.Load(); n != 2 {
		t.Errorf("%d reads after a later call, want 2", n)
	}
}

func TestRefreshChecksTheTokenTheOriginAndTheListener(t *testing.T) {
	s, _ := remoteServer(t)
	var reads atomic.Int32
	s.AddRefresh("one", func(context.Context) error { reads.Add(1); return nil })
	origin := "http://127.0.0.1:" + strconv.Itoa(s.Port())
	for name, h := range map[string]map[string]string{
		"no token":     {"Origin": origin},
		"wrong token":  {"Origin": origin, TokenHeader: "nope"},
		"no origin":    {TokenHeader: s.Token()},
		"other origin": {"Origin": "http://example.com", TokenHeader: s.Token()},
	} {
		if w := req(s, "POST", "/api/refresh", h); w.Code != 403 {
			t.Errorf("%s: %d", name, w.Code)
		}
	}
	if w := forward(s, "POST", "/api/refresh", nil); w.Code != 403 {
		t.Errorf("remote: %d", w.Code)
	}
	if n := reads.Load(); n != 0 {
		t.Errorf("a refused call read %d times", n)
	}
}

// What was told while the sources were read has a rev the answer covers; what
// is told later has a newer one.
func TestRefreshAnswersWithTheRevOfWhatItTold(t *testing.T) {
	s, _ := remoteServer(t)
	c := s.opts.Collector
	sub, _ := c.Subscribe()
	defer sub.Close()
	before := c.Rev()
	s.AddRefresh("one", func(context.Context) error { c.Publish("usage", nil); return nil })
	got := refreshed(t, onMain(s, "POST", "/api/refresh"))
	if got.Epoch != c.Epoch() || got.Rev <= before || got.Rev > c.Rev() {
		t.Errorf("answer: epoch %q rev %d; the collector: %q, %d before and %d now", got.Epoch, got.Rev, c.Epoch(), before, c.Rev())
	}
}
