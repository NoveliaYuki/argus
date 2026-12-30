package collector

import (
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/config"
)

// A new subscriber is told which kinds are pushed, and everybody is told
// again when that changes, but not otherwise.
func TestPushesAreSentAtTheStartAndWhenTheyChange(t *testing.T) {
	c := New(Options{Source: &fakeSource{obs: idleObs(start)}, Config: &config.Config{Version: 1}})
	names := []string{"work", "usage"}
	c.SetPushes(func() []string { return names })
	got := func(s *Subscription) string {
		var out []string
		for _, m := range drain(s) {
			if m.Event == EventPushes {
				out = append(out, string(m.Data))
			}
		}
		return strings.Join(out, " ")
	}
	check := func() {
		c.mu.Lock()
		c.pushesLocked(nil)
		c.mu.Unlock()
	}
	a, _ := c.Subscribe()
	defer a.Close()
	if g := got(a); g != `{"names":["work","usage"]}` {
		t.Fatalf("at the start: %q", g)
	}
	b, _ := c.Subscribe()
	defer b.Close()
	check()
	if ga, gb := got(a), got(b); ga != "" || gb != `{"names":["work","usage"]}` {
		t.Fatalf("a second page: %q and %q", ga, gb)
	}
	names = nil
	check()
	if ga, gb := got(a), got(b); ga != `{"names":[]}` || gb != `{"names":[]}` {
		t.Fatalf("after a change: %q and %q", ga, gb)
	}
}

// A prompt source's check reaches the pages at once, at most once a second;
// another source's waits for the heartbeat.
func TestACheckOfAPromptSourceIsToldAtOnce(t *testing.T) {
	now := start
	c := New(Options{Source: &fakeSource{obs: idleObs(start)}, Config: &config.Config{Version: 1}, Now: func() time.Time { return now }})
	board := c.Pulse("board", "Task board", 5*time.Second, nil)
	feed := c.Pulse("work", "Work feed", 5*time.Second, nil).Prompt()
	a, _ := c.Subscribe()
	defer a.Close()
	drain(a)
	beats := func() (n int) {
		for _, m := range drain(a) {
			if m.Event == EventHeartbeat {
				n++
				if !strings.Contains(string(m.Data), `"id":"work"`) {
					t.Errorf("a heartbeat without the feed: %s", m.Data)
				}
			}
		}
		return n
	}
	for i, step := range []struct {
		after time.Duration
		p     *Pulse
		want  int
	}{
		{0, board, 0},
		{0, feed, 1},
		{500 * time.Millisecond, feed, 0},
		{500 * time.Millisecond, feed, 1},
	} {
		now = now.Add(step.after)
		step.p.Seen(false)
		if n := beats(); n != step.want {
			t.Errorf("step %d: %d heartbeats, want %d", i, n, step.want)
		}
	}
	// The regular heartbeat is not put off by the ones told at once.
	now = now.Add(c.opts.Heartbeat - 100*time.Millisecond)
	feed.Seen(false)
	drain(a)
	now = now.Add(200 * time.Millisecond)
	c.beat(now)
	if n := beats(); n != 1 {
		t.Errorf("%d regular heartbeats after one told at once, want 1", n)
	}
}
