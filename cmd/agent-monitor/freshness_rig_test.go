package main

import (
	"bufio"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// streamEvent is one event read from /api/stream with its arrival time.
type streamEvent struct {
	name, data string
	at         time.Time
}

// rig is a running server on temporary folders with one stream subscriber.
type rig struct {
	t      *testing.T
	dir    string
	events chan streamEvent
	stop   func()
	base   string // the server's address
}

// asysScript is a stand-in for the agent system's program: it prints the
// file named after its first argument (pipeline -> pipeline.json).
const asysScript = "#!/bin/sh\ncat \"$(dirname \"$0\")/$1.json\" 2>/dev/null || echo '{\"schema\":1}'\n"

func putFile(t *testing.T, path, text string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

// newRig starts the server (live setup: a work file, a stand-in asys
// program and watched files for memory, usage and system) and subscribes.
func newRig(t *testing.T) *rig { return newRigOn(t, "api/stream") }

// newRigOn is newRig for another stream address (for example with entities=1).
func newRigOn(t *testing.T, stream string) *rig {
	t.Helper()
	dir := isolate(t)
	r := &rig{t: t, dir: dir, events: make(chan streamEvent, 256)}
	for _, n := range []string{"work.json", "memory.txt", "usage.txt", "system.txt"} {
		putFile(t, filepath.Join(dir, n), `{"schema":1,"generated_at":"2026-12-22T10:00:00Z","n":0}`)
	}
	putFile(t, filepath.Join(dir, "pipeline.json"), `{"schema":1,"n":0}`)
	// A task board folder and a test queue folder, for their events.
	must(t, os.MkdirAll(filepath.Join(dir, "board", "pond"), 0o755))
	must(t, os.MkdirAll(filepath.Join(dir, "queue"), 0o755))
	putFile(t, filepath.Join(dir, "board", "pond", "PND-1.md"), cardText("todo"))
	putFile(t, filepath.Join(dir, "queue", "queue.json"), queueText(0))
	asys := filepath.Join(dir, "asys")
	putFile(t, asys, asysScript)
	must(t, os.Chmod(asys, 0o755))
	slash := filepath.ToSlash
	cfg := filepath.Join(dir, "live.json")
	putFile(t, cfg, `{"version":1,"source":{"orcaCommand":"`+slash(filepath.Join(dir, "no-such-orca"))+`","botsDir":"`+slash(filepath.Join(dir, "bots"))+`"},`+
		`"bots":[{"id":"a","name":"A"}],"board":{"dir":"`+slash(filepath.Join(dir, "board"))+`"},"suites":{"dir":"`+slash(filepath.Join(dir, "queue"))+`"},"work":{"file":"`+slash(filepath.Join(dir, "work.json"))+`","interval":30,`+
		`"asys":{"bin":"`+slash(asys)+`","watch":{"memory":["`+slash(filepath.Join(dir, "memory.txt"))+`"],"usage":["`+
		slash(filepath.Join(dir, "usage.txt"))+`"],"system":["`+slash(filepath.Join(dir, "system.txt"))+`"]}}}}`)
	base, stop := startWith(t, "-config", cfg)
	r.stop, r.base = stop, base
	resp, err := http.Get(base + stream)
	if err != nil {
		stop()
		t.Fatal(err)
	}
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 0, 64<<10), 4<<20) // a part of an entities delta is about 256 KiB
	go r.read(sc, resp)
	t.Cleanup(func() { resp.Body.Close(); stop() })
	// A page that shows the pipeline: it asks again and again, which keeps
	// the question open.
	gone := make(chan struct{})
	t.Cleanup(func() { close(gone) })
	go func() {
		for {
			r.ask("api/v3/pipeline")
			select {
			case <-gone:
				return
			case <-time.After(time.Second):
			}
		}
	}()
	return r
}

// ask reads an address as a page does.
func (r *rig) ask(path string) {
	resp, err := http.Get(r.base + path)
	if err != nil {
		return
	}
	defer resp.Body.Close()
	if _, err := io.Copy(io.Discard, resp.Body); err != nil {
		return // cut short as the server stops: a page just asks again
	}
}

func (r *rig) read(sc *bufio.Scanner, resp *http.Response) {
	var name string
	for sc.Scan() {
		line := sc.Text()
		switch {
		case strings.HasPrefix(line, "event: "):
			name = strings.TrimPrefix(line, "event: ")
		case strings.HasPrefix(line, "data: "):
			select {
			case r.events <- streamEvent{name, strings.TrimPrefix(line, "data: "), time.Now()}:
			default:
			}
		}
	}
}

// settle waits until the stream has been quiet for quiet (first readings
// and the work feed's first read are over) and drops what came.
func (r *rig) settle(quiet time.Duration) {
	for {
		select {
		case <-r.events:
		case <-time.After(quiet):
			return
		}
	}
}

// await returns how long after start the event name arrived (not before
// start), or fails after limit.
func (r *rig) await(name string, start time.Time, limit time.Duration) time.Duration {
	return r.awaitAny(strings.Split(name, "|"), start, limit)
}

func (r *rig) awaitAny(names []string, start time.Time, limit time.Duration) time.Duration {
	r.t.Helper()
	e := r.awaitEvent(names, start, limit)
	return e.at.Sub(start)
}

// awaitEvent returns the first event named in names that arrived at or after
// start, or fails after limit.
func (r *rig) awaitEvent(names []string, start time.Time, limit time.Duration) streamEvent {
	r.t.Helper()
	deadline := time.After(limit)
	for {
		select {
		case e := <-r.events:
			if slices.Contains(names, e.name) && !e.at.Before(start) {
				return e
			}
		case <-deadline:
			r.t.Fatalf("no %q event within %s", names, limit)
			return streamEvent{}
		}
	}
}

// cardText is a board card in the given status.
func cardText(status string) string {
	return "---\nid: PND-1\nproject: pond\ntitle: A card\nstatus: " + status + "\npriority: 1\norder: 1\n---\n"
}

// queueText is a test queue with n waiting entries.
func queueText(n int) string {
	var w []string
	for i := 0; i < n; i++ {
		w = append(w, fmt.Sprintf(`{"id":"w%d","project":"p","commit":"abc1234","reason":"manual","queued":"2026-12-22T10:00:00Z"}`, i))
	}
	return `{"version":1,"waiting":[` + strings.Join(w, ",") + `]}`
}

// appendMove adds one move of the card to the board's log, as of now: it
// becomes a line of the activity.
func appendMove(t *testing.T, path string, seq int) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { must(t, f.Close()) }()
	from, to := "todo", "in-progress"
	if seq%2 == 0 {
		from, to = to, from
	}
	line := fmt.Sprintf(`{"time":%q,"card":"PND-1","project":"pond","from":%q,"to":%q,"who":"a","seq":%d}`+"\n",
		time.Now().UTC().Format(time.RFC3339), from, to, seq)
	if _, err := f.WriteString(line); err != nil {
		t.Fatal(err)
	}
}

// pipelineText is a pipeline of one lane with n tasks of one step each; the
// title of each is about kb KiB and carries round, so every round changes
// every record.
func pipelineText(round, n, kb int) string {
	title := fmt.Sprintf("round %d %s", round, strings.Repeat("x", kb<<10))
	var ts []string
	for i := 0; i < n; i++ {
		ts = append(ts, fmt.Sprintf(`{"task":"T-%d","title":%q,"steps":[{"job":"J-%d","state":"done"}]}`, i+1, title, i+1))
	}
	return `{"schema":1,"lanes":[{"name":"main","tasks":[` + strings.Join(ts, ",") + `]}]}`
}

// changeText writes a file under the rig's folder (a path with slashes) and
// returns the moment before the write, from a quiet moment.
func (r *rig) changeText(rel, text string) time.Time {
	r.settle(100 * time.Millisecond)
	start := time.Now()
	putFile(r.t, filepath.Join(r.dir, filepath.FromSlash(rel)), text)
	return start
}

func (r *rig) change(file string, n int) time.Time {
	// The stream writes at most every 50 ms: start from a quiet moment, as
	// a change that follows a long pause does.
	r.settle(100 * time.Millisecond)
	start := time.Now()
	putFile(r.t, filepath.Join(r.dir, file), fmt.Sprintf(`{"schema":1,"generated_at":"2026-12-22T10:00:00Z","n":%d}`, n))
	return start
}
