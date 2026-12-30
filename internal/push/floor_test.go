package push

import (
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

// From quiet a change is told at once; within a burst two events are the floor
// apart, and the last change is told at the latest a floor after the event
// before it.
func TestTheFloorBetweenTwoEvents(t *testing.T) {
	const slack = 70 * time.Millisecond
	file := filepath.Join(t.TempDir(), "a")
	must(t, os.WriteFile(file, []byte("0"), 0o644))
	got := make(chan time.Time, 64) // the moment of each send
	stop := (&Files{Event: "work", Paths: []string{file}}).Start(func(string, any) { got <- time.Now() })
	defer stop()
	n := 0
	write := func() time.Time {
		n++
		at := time.Now()
		must(t, os.WriteFile(file, []byte(strconv.Itoa(1000+n)), 0o644))
		return at
	}
	next := func() time.Time {
		t.Helper()
		select {
		case at := <-got:
			return at
		case <-time.After(time.Second):
			t.Fatal("no event")
			return time.Time{}
		}
	}
	start := write()
	first := next()
	if d := first.Sub(start); d > 100*time.Millisecond {
		t.Errorf("from quiet the event took %v", d)
	}
	write() // at once after an event: it waits for the floor to end
	second := next()
	if d := second.Sub(first); d < Floor-slack || d > Floor+slack {
		t.Errorf("the change after an event was told %v after it, want %v", d, Floor)
	}
	for end := time.Now().Add(3 * Floor / 2); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		write()
	}
	last := write()
	before, at := second, next()
	for at.Before(last) {
		before, at = at, next()
	}
	if d := at.Sub(before); d > Floor+slack {
		t.Errorf("the last change of a burst was told %v after the event before, want at most %v", d, Floor)
	}
}
