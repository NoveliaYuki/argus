package collector

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

// These tests prove the server's side of freshness: the heartbeat carries
// the time of each source's last check and last change, a source nobody
// watches is left out, and a quiet source keeps its old change time while
// its check time moves on.
func TestHeartbeatFreshnessTable(t *testing.T) {
	c, _, clk := newTest(t)
	watched := false
	pulse := c.Pulse("board", "Task board", 5*time.Second, func() bool { return watched })
	sub, _ := c.Subscribe()
	defer sub.Close()
	c.tick(context.Background())
	drain(sub)

	beat := func() Heartbeat { return nextBeat(t, c, clk, sub) }
	byID := func(hb Heartbeat) map[string]FreshSource {
		m := map[string]FreshSource{}
		for _, s := range hb.Sources {
			m[s.ID] = s
		}
		return m
	}

	hb := beat()
	got := byID(hb)
	if got["orca"].CheckedAt == nil || got["runs"].CheckedAt == nil || got["orca"].EverySeconds != 1 {
		t.Fatalf("reading sources missing or without an interval: %+v", hb.Sources)
	}
	if _, ok := got["board"]; ok {
		t.Fatalf("an unwatched source is in the table: %+v", hb.Sources)
	}

	watched = true
	pulse.Seen(true)
	seen := clk.Now()
	hb = beat()
	b := byID(hb)["board"]
	if b.Name != "Task board" || b.EverySeconds != 5 || b.CheckedAt == nil || !b.CheckedAt.Equal(seen) || b.ChangedAt == nil || !b.ChangedAt.Equal(seen) {
		t.Fatalf("board line = %+v", b)
	}
	// A later check that finds nothing moves the check, not the change.
	clk.Add(3 * time.Second)
	pulse.Seen(false)
	hb = beat()
	b = byID(hb)["board"]
	if !b.CheckedAt.After(*b.ChangedAt) || !b.ChangedAt.Equal(seen) {
		t.Fatalf("a quiet check moved the change: %+v", b)
	}
}

// nextBeat reads once, two seconds later, and returns the heartbeat sent.
func nextBeat(t *testing.T, c *Collector, clk *clock, sub *Subscription) Heartbeat {
	t.Helper()
	clk.Add(2 * time.Second)
	c.tick(context.Background())
	for _, m := range drain(sub) {
		if m.Event == EventHeartbeat {
			var hb Heartbeat
			if err := json.Unmarshal(m.Data, &hb); err != nil {
				t.Fatal(err)
			}
			return hb
		}
	}
	t.Fatal("no heartbeat")
	return Heartbeat{}
}

func TestNilPulseIsHarmless(t *testing.T) {
	var p *Pulse
	p.Seen(true)
}

// A source that is listed but not being checked (its section is closed)
// says so, so a long silence is no stall.
func TestIdlePulseIsMarked(t *testing.T) {
	c, _, _ := newTest(t)
	idle := true
	p := c.Pulse("containers", "Containers", 3*time.Second, func() bool { return true }).WhenIdle(func() bool { return idle })
	p.Seen(true)
	get := func() FreshSource {
		c.mu.Lock()
		defer c.mu.Unlock()
		for _, f := range c.freshLocked() {
			if f.ID == "containers" {
				return f
			}
		}
		t.Fatal("not listed")
		return FreshSource{}
	}
	if f := get(); !f.Idle || f.CheckedAt == nil {
		t.Fatalf("idle: %+v", f)
	}
	idle = false
	if f := get(); f.Idle {
		t.Fatalf("watched: %+v", f)
	}
	var nilPulse *Pulse
	nilPulse.WhenIdle(func() bool { return true })
}
