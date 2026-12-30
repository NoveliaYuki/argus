package main

import (
	"testing"
	"time"
)

// TestRefreshReachesTheStream: the Refresh button sends the stamps to an
// open stream although no file changed, and reads the board and the queue.
func TestRefreshReachesTheStream(t *testing.T) {
	r := newRig(t)
	r.settle(500 * time.Millisecond)
	for _, name := range []string{"memory", "usage", "system", "pipeline"} {
		start := time.Now()
		got := pressRefresh(t, r.base)
		r.await(name, start, 10*time.Second)
		for _, want := range []string{"bots", "board", "suites", "work"} {
			if _, ok := got.errorOf(want); !ok {
				t.Fatalf("refresh read no %s: %+v", want, got)
			}
		}
		r.settle(500 * time.Millisecond)
	}
}
