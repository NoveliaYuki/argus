package push

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// Writes that never pause for the settle time do not hold the event back: it
// comes while they go on.
func TestABurstThatDoesNotEndStillSends(t *testing.T) {
	file := filepath.Join(t.TempDir(), "db")
	must(t, os.WriteFile(file, []byte("0"), 0o644))
	got, stop := collect(&Files{Event: "usage", Paths: []string{file}, Settle: 100 * time.Millisecond})
	defer stop()
	tick := time.NewTicker(10 * time.Millisecond)
	defer tick.Stop()
	end := time.After(3 * time.Second)
	for n := 0; ; n++ {
		select {
		case <-got:
			return
		case <-tick.C:
			must(t, os.WriteFile(file, make([]byte, n%50+1), 0o644))
		case <-end:
			t.Fatal("no event while the writes went on")
		}
	}
}

// The first change is told at once; writes that go on are told no closer
// together than the floor, and the last of them is told too.
func TestEventsKeepTheFloorBetweenThem(t *testing.T) {
	file := filepath.Join(t.TempDir(), "db")
	must(t, os.WriteFile(file, []byte("0"), 0o644))
	at := make(chan time.Time, 100)
	f := &Files{Event: "usage", Paths: []string{file}}
	defer f.Start(func(string, any) { at <- time.Now() })()
	start := time.Now()
	var last time.Time
	for n := 1; time.Since(start) < time.Second; n++ {
		last = time.Now()
		must(t, os.WriteFile(file, make([]byte, n), 0o644))
		time.Sleep(20 * time.Millisecond)
	}
	time.Sleep(2 * Floor)
	var got []time.Time
	for len(at) > 0 {
		got = append(got, <-at)
	}
	if len(got) < 3 {
		t.Fatalf("%d events", len(got))
	}
	if d := got[0].Sub(start); d > 150*time.Millisecond {
		t.Errorf("the first event came after %v", d)
	}
	for i := 1; i < len(got); i++ {
		if d := got[i].Sub(got[i-1]); d < Floor-20*time.Millisecond {
			t.Errorf("two events %v apart", d)
		}
	}
	if got[len(got)-1].Before(last) {
		t.Error("the last write was not told")
	}
}
