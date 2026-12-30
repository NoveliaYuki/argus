//go:build !windows

package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The System page is told when the feed's state changes: here a reading on
// the safety timer fails, and no watched file is touched.
func TestAChangeOfTheFeedsStateReachesTheSystemPage(t *testing.T) {
	r := newHomeRig(t)
	broken := filepath.Join(r.dir, "broken") // outside the watched home
	putFile(t, filepath.Join(r.dir, "asys"), `#!/bin/sh
if [ "$1" = status ] && [ -f "$(dirname "$0")/broken" ]; then exit 1; fi
printf '{"schema":1}'
`)
	r.ask("api/work")
	r.settle(1500 * time.Millisecond) // past the first reading
	start := time.Now()
	putFile(t, broken, "")
	r.await("system", start, 12*time.Second)
	if got := r.body("api/work"); !strings.Contains(got, "exited with code 1") {
		t.Errorf("the feed holds no error: %s", got)
	}
}

// The work feed and the System page ask the same command in the same
// environment: after a change one run of "status --json" answers both.
func TestTheFeedAndTheSystemPageShareOneStatusRun(t *testing.T) {
	r := newHomeRig(t)
	putFile(t, filepath.Join(r.dir, "asys"), `#!/bin/sh
d="$(dirname "$0")"
if [ "$1 $2" = "status --json" ]; then echo run >> "$d/runs"; sleep 1; fi
printf '{"schema":1}'
`)
	runs := func() int {
		b, _ := os.ReadFile(filepath.Join(r.dir, "runs"))
		return strings.Count(string(b), "run")
	}
	r.ask("api/work")
	r.settle(1500 * time.Millisecond) // past the first run and its rest
	before := runs()
	start := r.touch("state/quota.json", "changed") // both read it
	r.await("system", start, 2*time.Second)
	for end := time.Now().Add(5 * time.Second); runs() == before; time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("the feed did not read after the change")
		}
	}
	r.ask("api/v3/system")            // while the feed's run is going
	r.settle(1500 * time.Millisecond) // the System page reads behind its answer
	if n := runs() - before; n != 1 {
		t.Errorf("%d runs of status --json for one change, want 1", n)
	}
}
