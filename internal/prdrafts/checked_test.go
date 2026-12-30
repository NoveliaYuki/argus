package prdrafts

import (
	"encoding/json"
	"sync"
	"testing"
	"time"
)

type fakeClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *fakeClock) now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *fakeClock) add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

func recv(t *testing.T, sub *subscriber) (Listing, bool) {
	t.Helper()
	select {
	case b := <-sub.ch:
		var l Listing
		if err := json.Unmarshal(b, &l); err != nil {
			t.Fatal(err)
		}
		return l, true
	default:
		return Listing{}, false
	}
}

// The check time comes from the injected clock, and an unchanged listing is
// sent again only after CheckedEvery, with the newer check time.
func TestCheckTimeFollowsTheClockAndIsResentEvery10s(t *testing.T) {
	clock := &fakeClock{t: time.Date(2030, 1, 2, 3, 4, 5, 0, time.UTC)}
	svc := New(Options{Dir: t.TempDir(), Now: clock.now})
	if got := svc.List().CheckedAt; !got.Equal(clock.now()) {
		t.Fatalf("CheckedAt %v, want the clock %v", got, clock.now())
	}
	sub, _, err := svc.subscribe()
	if err != nil {
		t.Fatal(err)
	}
	svc.refresh()
	first, ok := recv(t, sub)
	if !ok || !first.CheckedAt.Equal(clock.now()) {
		t.Fatalf("first send %v %v", ok, first.CheckedAt)
	}
	var seen []bool
	svc.opts.OnCheck = func(changed bool) { seen = append(seen, changed) }
	clock.add(CheckedEvery - time.Second)
	svc.refresh()
	if _, ok := recv(t, sub); ok {
		t.Error("an unchanged listing was sent again before CheckedEvery")
	}
	clock.add(time.Second)
	svc.refresh()
	again, ok := recv(t, sub)
	if !ok {
		t.Fatal("an unchanged listing was not sent again after CheckedEvery")
	}
	if !again.CheckedAt.Equal(clock.now()) || !again.CheckedAt.After(first.CheckedAt) {
		t.Errorf("re-sent with check time %v, want %v (newer than %v)", again.CheckedAt, clock.now(), first.CheckedAt)
	}
	if len(seen) != 2 || seen[0] || seen[1] {
		t.Errorf("OnCheck saw %v, want two unchanged checks", seen)
	}
	// The clock has not moved on: nothing more.
	svc.refresh()
	if _, ok := recv(t, sub); ok {
		t.Error("sent again with no time passed")
	}
}
