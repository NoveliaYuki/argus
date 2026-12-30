package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"
)

// maxDelay is the longest wait for an event after a file change.
const maxDelay = 200 * time.Millisecond

// tooSlow reports a wait over its limit. A wall-clock limit fails only in the
// run that measures (make freshness); elsewhere it is logged.
func tooSlow(t *testing.T, format string, args ...any) {
	t.Helper()
	if os.Getenv("AGENT_MONITOR_FRESHNESS") != "" {
		t.Errorf(format, args...)
		return
	}
	t.Logf(format, args...)
}

// kinds are the changes with their events. Each one is a file change that
// must reach the stream within maxDelay.
var kinds = []struct {
	name, file, event string
}{
	{"work file", "work.json", "work"},
	{"memory file", "memory.txt", "memory"},
	{"usage file", "usage.txt", "usage"},
	{"system file", "system.txt", "system"},
}

func TestEachChangeReachesTheStreamQuickly(t *testing.T) {
	r := newRig(t)
	r.settle(700 * time.Millisecond)
	for i, k := range kinds {
		start := r.change(k.file, i+1)
		d := r.await(k.event, start, 2*time.Second)
		t.Logf("%-12s -> %-8s after %v", k.name, k.event, d)
		if d > maxDelay {
			tooSlow(t, "%s: the %q event came after %v (limit %v)", k.name, k.event, d, maxDelay)
		}
	}
}

// TestBoardAndSuitesChangesReachTheStream: a card moving and a queue entry
// coming are pushed within maxDelay.
func TestBoardAndSuitesChangesReachTheStream(t *testing.T) {
	r := newRig(t)
	r.settle(700 * time.Millisecond)
	for _, c := range []struct{ name, file, text, event string }{
		{"board card", "board/pond/PND-1.md", cardText("in-progress"), "board"},
		{"test queue", "queue/queue.json", queueText(2), "suites"},
		{"board card back", "board/pond/PND-1.md", cardText("todo"), "board"},
		{"test queue emptied", "queue/queue.json", queueText(0), "suites"},
	} {
		start := r.changeText(c.file, c.text)
		d := r.await(c.event, start, 2*time.Second)
		t.Logf("%-20s -> %-7s after %v", c.name, c.event, d)
		if d > maxDelay {
			tooSlow(t, "%s: the %q event came after %v (limit %v)", c.name, c.event, d, maxDelay)
		}
	}
}

func TestPipelineIsPushedOnlyWhenItsAnswerChanged(t *testing.T) {
	r := newRig(t)
	r.settle(700 * time.Millisecond)
	// Same answer: nothing for three timer rounds.
	putFile(t, filepath.Join(r.dir, "pipeline.json"), `{"schema":1,"n":0,"generated_at":"2026-12-22T11:00:00Z"}`)
	end := time.After(3 * time.Second)
	for quiet := false; !quiet; {
		select {
		case e := <-r.events:
			if e.name == "pipeline" {
				t.Fatalf("a pipeline event for an answer that only moved its clock: %s", e.data)
			}
		case <-end:
			quiet = true
		}
	}
	start := time.Now()
	putFile(t, filepath.Join(r.dir, "pipeline.json"), `{"schema":1,"n":1}`)
	d := r.await("pipeline", start, 5*time.Second)
	t.Logf("pipeline answer -> pipeline after %v (timer 2s)", d)
	if d > 2500*time.Millisecond {
		t.Errorf("the pipeline event came after %v; the timer is 2 s", d)
	}
}

func TestNothingIsSentWhenNothingChanges(t *testing.T) {
	if testing.Short() {
		t.Skip("takes ten seconds")
	}
	r := newRig(t)
	r.settle(1500 * time.Millisecond)
	end := time.After(10 * time.Second)
	for {
		select {
		case e := <-r.events:
			if e.name != "heartbeat" {
				t.Fatalf("an event %q while nothing changed: %s", e.name, e.data)
			}
		case <-end:
			return
		}
	}
}

// A burst of changes of every kind, written at once and again while the
// stream is still writing, merges inside the stream; whatever it writes, the
// revs strictly increase from the first message to the last, with and without
// entities=1.
func TestRevsStrictlyIncreaseOnTheWire(t *testing.T) {
	for _, stream := range []string{"api/stream", "api/stream?entities=1"} {
		r := newRigOn(t, stream)
		var got []streamEvent
		collect := func(quiet time.Duration) {
			for {
				select {
				case e := <-r.events:
					got = append(got, e)
				case <-time.After(quiet):
					return
				}
			}
		}
		collect(700 * time.Millisecond) // the start-up burst
		for round := 1; round <= 6; round++ {
			for i, k := range kinds {
				putFile(t, filepath.Join(r.dir, k.file), fmt.Sprintf(`{"schema":1,"generated_at":"2026-12-22T10:00:00Z","n":%d}`, round*10+i))
			}
			putFile(t, filepath.Join(r.dir, "board", "pond", "PND-1.md"), cardText([]string{"todo", "in-progress"}[round%2]))
			putFile(t, filepath.Join(r.dir, "queue", "queue.json"), queueText(round))
			putFile(t, filepath.Join(r.dir, "pipeline.json"), pipelineText(round, 3, 20))
			appendMove(t, filepath.Join(r.dir, "board", "events.jsonl"), round)
			time.Sleep(time.Duration(round*7) * time.Millisecond)
		}
		collect(900 * time.Millisecond)
		last := 0.0
		seen := map[string]bool{}
		for _, e := range got {
			rev := stampRev(t, e)
			if rev <= last {
				t.Errorf("%s: %s written with rev %v after rev %v", stream, e.name, rev, last)
			}
			last = rev
			if n := revKeys(t, e); n != 1 {
				t.Errorf("%s: %s has %d \"rev\" keys: %.120s", stream, e.name, n, e.data)
			}
			seen[e.name] = true
		}
		// Kinds that merge on the wire in this burst: the card moves make
		// activity lines and the pipeline file makes entities deltas (with
		// entities=1). The "boardact" lists and the "snapshot" are covered
		// only by the coalescer tests (coalesce_order_test.go): a reading
		// that makes them needs a live source or a first board scan.
		wire := []string{"board", "suites", "activity"}
		if strings.Contains(stream, "entities=1") {
			wire = append(wire, "entities")
		}
		for _, name := range wire {
			if !seen[name] {
				t.Errorf("%s: no %s event came", stream, name)
			}
		}
		if len(got) < 10 {
			t.Errorf("%s: only %d events came", stream, len(got))
		}
	}
}

// revKeys counts the "rev" keys on the first level of an event's object, read
// from the raw tokens (a decoder into a map hides a repeated key).
func revKeys(t *testing.T, e streamEvent) int {
	t.Helper()
	dec := json.NewDecoder(strings.NewReader(e.data))
	if _, err := dec.Token(); err != nil {
		t.Fatalf("%s: %v", e.name, err)
	}
	n := 0
	for dec.More() {
		key, err := dec.Token()
		if err != nil {
			t.Fatalf("%s: %v", e.name, err)
		}
		if key == "rev" {
			n++
		}
		// Skip the value, whole.
		for depth := 0; ; {
			tok, err := dec.Token()
			if err != nil {
				t.Fatalf("%s: %v", e.name, err)
			}
			if d, ok := tok.(json.Delim); ok {
				if d == '{' || d == '[' {
					depth++
				} else {
					depth--
				}
			}
			if depth == 0 {
				break
			}
		}
	}
	return n
}

// stampRev is the rev the server stamped on an event: the first key of the
// object (no body carries another "rev" key).
func stampRev(t *testing.T, e streamEvent) float64 {
	t.Helper()
	dec := json.NewDecoder(strings.NewReader(e.data))
	var key, val json.Token
	var err error
	if _, err = dec.Token(); err == nil {
		if key, err = dec.Token(); err == nil {
			val, err = dec.Token()
		}
	}
	rev, ok := val.(float64)
	if err != nil || key != "rev" || !ok {
		t.Fatalf("%s: no rev as the first key: %.80s (%v)", e.name, e.data, err)
	}
	return rev
}

// Each event is waited for after a change made from a quiet moment, one at a
// time, with a generous ceiling: the wait is a condition (the event of this
// change). Its rev must be newer than the one before it.
func TestEveryEventCarriesRevAndServerTime(t *testing.T) {
	r := newRig(t)
	r.settle(700 * time.Millisecond)
	last := 0.0
	for i, k := range kinds[:3] {
		start := r.change(k.file, i+1)
		e := r.awaitEvent([]string{k.event}, start, 15*time.Second)
		var v map[string]any
		if err := json.Unmarshal([]byte(e.data), &v); err != nil {
			t.Fatalf("%s: %v", e.name, err)
		}
		rev := stampRev(t, e)
		if rev <= last || v["server_time"] == nil {
			t.Errorf("%s: rev %v after %v, server_time %v", e.name, rev, last, v["server_time"])
		}
		last = rev
	}
}

// One change of a usage file, while a page follows Usage, is told once, and the
// page's one question then finds the new numbers.
func TestAUsageChangeIsToldOnceWithItsNumbers(t *testing.T) {
	r := newRig(t)
	ledger := func(input int) {
		putFile(t, filepath.Join(r.dir, "usage.json"), fmt.Sprintf(`{"rows":[{"day":%q,"bot":"atlas","input":%d}]}`,
			time.Now().UTC().Format("2006-01-02"), input))
	}
	ledger(1)
	r.ask("api/v3/usage") // a page follows Usage
	r.settle(700 * time.Millisecond)

	ledger(2)
	start := time.Now()
	putFile(t, filepath.Join(r.dir, "usage.txt"), "changed")
	r.await("usage", start, 10*time.Second)
	resp, err := http.Get(r.base + "api/v3/usage")
	must(t, err)
	defer resp.Body.Close()
	var v struct {
		Rows []struct{ Input int } `json:"rows"`
	}
	must(t, json.NewDecoder(resp.Body).Decode(&v))
	if len(v.Rows) != 1 || v.Rows[0].Input != 2 {
		t.Errorf("the question after the event got %+v, want input 2", v.Rows)
	}
	for quiet := time.After(time.Second); ; {
		select {
		case e := <-r.events:
			if e.name == "usage" {
				t.Fatal("one change was told twice")
			}
		case <-quiet:
			return
		}
	}
}

// reportHead names the commit that was measured, as make freshness gives it.
func reportHead() string {
	return "commit " + os.Getenv("AGENT_MONITOR_FRESHNESS_COMMIT") + "\n"
}

// TestFreshnessMedian is `make freshness`: it repeats every change kind and
// fails when the median delay is over 100 ms. It runs only with
// AGENT_MONITOR_FRESHNESS set (the file the numbers are written to).
func TestFreshnessMedian(t *testing.T) {
	out := os.Getenv("AGENT_MONITOR_FRESHNESS")
	if out == "" {
		t.Skip("run by make freshness")
	}
	r := newRig(t)
	r.settle(700 * time.Millisecond)
	var report strings.Builder
	var all []time.Duration
	n := 0
	for round := 0; round < 9; round++ {
		for _, k := range kinds {
			n++
			d := r.await(k.event, r.change(k.file, n), 2*time.Second)
			all = append(all, d)
			fmt.Fprintf(&report, "%s\t%s\t%.1f ms\n", k.name, k.event, float64(d.Microseconds())/1000)
		}
	}
	sort.Slice(all, func(i, j int) bool { return all[i] < all[j] })
	median := all[len(all)/2]
	fmt.Fprintf(&report, "median\t%.1f ms\t(limit 100 ms)\n", float64(median.Microseconds())/1000)
	must(t, os.WriteFile(out, []byte(reportHead()+report.String()), 0o644))
	t.Log("\n" + report.String())
	if median > 100*time.Millisecond {
		t.Errorf("the median delay is %v, over 100 ms", median)
	}
}
