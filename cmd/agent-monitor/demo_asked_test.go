package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	v3 "agentmonitor/internal/v3"
	"agentmonitor/internal/v3/usagesys"
	"agentmonitor/internal/work"
)

// routes takes the actions of a service beside its reads.
type routes struct{ *http.ServeMux }

func (r routes) HandleAction(pattern string, h http.Handler) { r.Handle(pattern, h) }

// The demo's question was asked at one time, and stays so while the server
// runs: the task's page, the work feed, the log and the daily check say the same
// two hours after the start as at it.
func TestDemoKeepsTheAskedTime(t *testing.T) {
	start := time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)
	// The feed reads the clock on its own goroutine while the test moves it.
	var now atomic.Pointer[time.Time]
	now.Store(&start)
	clock := func() time.Time { return *now.Load() }
	mux := routes{http.NewServeMux()}
	v3.New(v3.Options{Demo: true, Now: clock}).Register(mux)
	usagesys.New(usagesys.Options{Demo: true, Now: clock}).Register(mux)
	feed := work.New(work.Options{Demo: true, Now: clock})
	feed.Register(mux)
	ctx, cancel := context.WithCancel(context.Background())
	ran := make(chan struct{})
	go func() {
		defer close(ran)
		feed.Run(ctx)
	}()
	defer func() {
		cancel()
		<-ran
	}()
	srv := httptest.NewServer(mux)
	defer srv.Close()
	for _, later := range []time.Duration{0, 2 * time.Hour} {
		moved := start.Add(later)
		now.Store(&moved)
		for where, said := range saidAsked(t, srv.URL+"/") {
			if said != "2026-12-20T08:30:00Z" {
				t.Errorf("%v after the start, %s says the question was asked at %q", later, where, said)
			}
		}
	}
}

// saidAsked is when each place says T-41 asked its question.
func saidAsked(t *testing.T, base string) map[string]string {
	t.Helper()
	var page struct {
		Needs struct{ Since string } `json:"needs_owner"`
	}
	var feed struct {
		Needs []struct{ Since string } `json:"needs_owner"`
	}
	var system struct {
		Notifications []struct{ Kind, TS string }
	}
	var checks struct {
		Checks struct {
			Findings []struct{ Kind, Since string }
		}
	}
	for path, into := range map[string]any{"api/v3/task/T-41": &page, "api/work": &feed, "api/v3/system": &system, "api/v3/reports/checks": &checks} {
		resp, err := http.Get(base + path)
		must(t, err)
		must(t, json.NewDecoder(resp.Body).Decode(into))
		must(t, resp.Body.Close())
	}
	said := map[string]string{"page": page.Needs.Since}
	for _, n := range feed.Needs {
		said["feed"] = n.Since
	}
	for _, n := range system.Notifications {
		if n.Kind == "question" {
			said["log"] = n.TS
		}
	}
	for _, f := range checks.Checks.Findings {
		if f.Kind == "waiting_on_owner" {
			said["daily check"] = f.Since
		}
	}
	if len(said) != 4 {
		t.Errorf("only %v say when the question was asked", said)
	}
	return said
}
