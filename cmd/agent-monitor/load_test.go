//go:build !windows

package main

import (
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// follower reads one address as the page does: one request at a time, and one
// more when something changed meanwhile.
func follower(r *homeRig, path string, wg *sync.WaitGroup) func() {
	due := make(chan struct{}, 1)
	wg.Add(1)
	go func() {
		defer wg.Done()
		for range due {
			r.ask(path)
		}
	}()
	r.t.Cleanup(func() { close(due) })
	return func() {
		select {
		case due <- struct{}{}:
		default:
		}
	}
}

// One change a second with a command of 0.8 s: the commands of an open page
// keep less than 0.7 of a processor busy (the work feed half, resting as long
// as it runs, and a fifth for each other question), and from quiet a change is pushed in
// the time of the command and no more than 100 ms. AGENT_MONITOR_LOAD is the
// number of seconds, AGENT_MONITOR_LOAD_DOC an open document's address.
func TestLoadOfChangesThatKeepComing(t *testing.T) {
	secs, _ := strconv.Atoi(os.Getenv("AGENT_MONITOR_LOAD"))
	if secs == 0 {
		secs = 12
	}
	doc := os.Getenv("AGENT_MONITOR_LOAD_DOC")
	r := newHomeRig(t)
	putFile(t, filepath.Join(r.dir, "asys"), `#!/bin/sh
d="$(dirname "$0")"
echo "$1 $2" >> "$d/runs"
n="$(cat "$d/home/state/agentsys.db")"
sleep 0.8
printf '{"schema":1,"n":"%s"}' "$n"
`)
	var wg sync.WaitGroup
	work := follower(r, "api/work", &wg)
	pipeline := follower(r, "api/v3/pipeline", &wg)
	document := func() {}
	if doc != "" {
		document = follower(r, doc, &wg)
	}
	db := filepath.Join(r.home, "state", "agentsys.db")

	checkPushFromQuiet(t, r, db)

	runs := func() []string {
		b, _ := os.ReadFile(filepath.Join(r.dir, "runs"))
		return strings.Split(strings.TrimSpace(string(b)), "\n")
	}
	before := len(runs())
	n := keepChanging(t, r, db, secs, work, pipeline, document)
	by := map[string]int{}
	for _, line := range runs()[before:] {
		by[line]++
	}
	total := len(runs()) - before
	busy := float64(total) * 0.8 / float64(secs)
	t.Logf("%d s, %d changes: %d commands %v, %.1f processor seconds, %.2f of a processor", secs, n, total, by, float64(total)*0.8, busy)
	// That share over the time, and one run for each of the two or three
	// questions, whose first answer comes at once.
	questions := 2.0
	if doc != "" {
		questions = 3
	}
	if limit := (0.5+0.2*(questions-1))*float64(secs) + questions*0.8; float64(total)*0.8 > limit {
		t.Errorf("%.1f processor seconds, at most %.1f", float64(total)*0.8, limit)
	}
	awaitLastAnswer(t, r, n)
}

// checkPushFromQuiet times the push of one change when nothing else runs.
func checkPushFromQuiet(t *testing.T, r *homeRig, db string) {
	t.Helper()
	r.ask("api/work")
	time.Sleep(4 * time.Second) // past the rest of that run
	r.settle(100 * time.Millisecond)
	start := time.Now()
	putFile(t, db, "quiet")
	e := r.awaitEvent([]string{"work"}, start, 5*time.Second)
	if !strings.Contains(e.data, `"quiet"`) {
		t.Errorf("the push from quiet does not carry the answer: %.200s", e.data)
	}
	if d := e.at.Sub(start); d > 800*time.Millisecond+100*time.Millisecond {
		tooSlow(t, "from quiet the push took %v with a command of 800 ms", d)
	} else {
		t.Logf("from quiet: change to push %v (command 800 ms)", d)
	}
	r.settle(5 * time.Second)
}

// keepChanging writes one change a second for secs seconds, the page asking
// again on every push, and returns the number of changes.
func keepChanging(t *testing.T, r *homeRig, db string, secs int, work, pipeline, document func()) int {
	t.Helper()
	work()
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	end := time.After(time.Duration(secs) * time.Second)
	n := 0
loop:
	for {
		select {
		case <-tick.C:
			n++
			putFile(t, db, "v"+strconv.Itoa(n))
		case ev := <-r.events:
			switch {
			case ev.name == "work" && !strings.Contains(ev.data, `"source"`):
				work()
			case ev.name == "pipeline":
				pipeline()
				document()
			}
		case <-end:
			break loop
		}
	}
	return n
}

func awaitLastAnswer(t *testing.T, r *homeRig, n int) {
	t.Helper()
	last := `"v` + strconv.Itoa(n) + `"`
	deadline := time.After(20 * time.Second)
	for {
		if strings.Contains(r.body("api/v3/pipeline"), last) {
			return
		}
		select {
		case <-deadline:
			t.Fatal("the last change was never answered")
		case <-time.After(200 * time.Millisecond):
		}
	}
}

func (r *rig) body(path string) string {
	resp, err := http.Get(r.base + path)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return string(b)
}
