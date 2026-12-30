package main

import (
	"bufio"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/push"
)

// homeRig is a server whose work-system home (an invented one in a temporary
// folder) is found from ASYS_HOME: no watch paths are configured, so every
// path comes from the layout of the home.
type homeRig struct {
	*rig
	home string
}

func newHomeRig(t *testing.T) *homeRig { return newHomeRigWith(t, "status") }

// newHomeRigWith picks the work command: "status" is the status command of
// the stand-in asys reading the watched home, "elsewhere" the same while the
// command reads another home, "workcmd" a command of someone else.
func newHomeRigWith(t *testing.T, kind string) *homeRig {
	t.Helper()
	dir := isolate(t)
	home := filepath.Join(dir, "home")
	read := home
	if kind == "elsewhere" {
		read = t.TempDir()
	}
	t.Setenv("ASYS_HOME", read)
	for _, d := range []string{"tasks", "state", "memory/store/topics", "runs/T-1/J-1", "receipts", "vault/passes"} {
		if err := os.MkdirAll(filepath.Join(home, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for _, f := range []string{"tasks/T-1.md", "state/agentsys.db", "state/usage.sqlite", "state/quota.json", "state/cadences.json",
		"memory/index.sqlite", "memory/store/topics/n-1.md", "runs/T-1/J-1/log.txt", "receipts/r-1.json", "state/unrelated.txt"} {
		putFile(t, filepath.Join(home, f), "0")
	}
	r := &rig{t: t, dir: dir, events: make(chan streamEvent, 256)}
	putFile(t, filepath.Join(dir, "status.json"), `{"schema":1,"n":0}`)
	asys := filepath.Join(dir, "asys")
	putFile(t, asys, asysScript)
	must(t, os.Chmod(asys, 0o755))
	cmd := filepath.Join(dir, "workcmd")
	putFile(t, cmd, "#!/bin/sh\ncat '"+filepath.Join(dir, "status.json")+"'\n")
	must(t, os.Chmod(cmd, 0o755))
	slash := filepath.ToSlash
	command := `"` + slash(asys) + `","status","--json"`
	if kind == "workcmd" {
		command = `"` + slash(cmd) + `"`
	}
	cfg := filepath.Join(dir, "live.json")
	putFile(t, cfg, `{"version":1,"source":{"orcaCommand":"`+slash(filepath.Join(dir, "no-such-orca"))+`","botsDir":"`+slash(filepath.Join(dir, "bots"))+`"},`+
		`"bots":[{"id":"a","name":"A"}],"work":{"command":[`+command+`],"interval":30,`+
		`"asys":{"bin":"`+slash(asys)+`","env":{"ASYS_HOME":"`+slash(home)+`"}}}}`)
	base, stop := startWith(t, "-config", cfg)
	r.stop, r.base = stop, base
	resp, err := http.Get(base + "api/stream")
	if err != nil {
		stop()
		t.Fatal(err)
	}
	go r.read(bufio.NewScanner(resp.Body), resp)
	t.Cleanup(func() { resp.Body.Close(); stop() })
	return &homeRig{r, home}
}

// touch rewrites a file of the home (relative path) with text and returns
// the moment before the write.
func (h *homeRig) touch(rel, text string) time.Time {
	h.settle(350 * time.Millisecond)
	start := time.Now()
	putFile(h.t, filepath.Join(h.home, rel), text)
	return start
}

// homeKinds: a change of the file raises the event (the mapping of the
// layout of the home to the stream), each within maxDelay.
var homeKinds = []struct{ file, event string }{
	{"memory/index.sqlite", "memory"},
	{"memory/index.sqlite-wal", "memory"},
	{"memory/store/topics/n-1.md", "memory"},
	{"tasks/T-1.md", "pipeline"},
	{"state/agentsys.db", "pipeline"},
	{"state/agentsys.db-wal", "pipeline"},
	{"state/agentsys.db", "work"},
	{"state/usage.sqlite", "usage"},
	{"receipts/r-1.json", "usage"},
	{"state/agentsys.db", "system"},
	{"state/cadences.json", "system"},
}

func TestHomeFilesRaiseTheirEvents(t *testing.T) {
	r := newHomeRig(t)
	r.settle(700 * time.Millisecond)
	for i, k := range homeKinds {
		d := r.change(i, k.file, k.event)
		t.Logf("%-28s -> %-8s after %v", k.file, k.event, d)
		if d > maxDelay {
			tooSlow(t, "%s: %q came after %v (limit %v)", k.file, k.event, d, maxDelay)
		}
	}
}

// change writes the file of the home and returns the wait for the event. For
// work the feed reads again at the file change and sends its payload because
// what it reads differs now; the same write also raises "pipeline", which does
// not hold the feed back.
func (h *homeRig) change(i int, file, event string) time.Duration {
	var start time.Time
	if event == "work" {
		h.ask("api/work") // a page shows the feed
		h.settle(350 * time.Millisecond)
		start = time.Now()
		putFile(h.t, filepath.Join(h.dir, "status.json"), `{"schema":1,"n":`+strconv.Itoa(i+1)+`}`)
		putFile(h.t, filepath.Join(h.home, file), "w")
	} else {
		start = h.touch(file, strings.Repeat("x", i+1))
	}
	return h.await(event, start, 2*time.Second)
}

// TestFreshnessMedianHome is part of `make freshness`: the same, through the
// files of a home (the production path of work, pipeline, memory, usage and
// system), repeated; the median stays under 100 ms. The numbers go to the
// file named by AGENT_MONITOR_FRESHNESS with ".home" added.
func TestFreshnessMedianHome(t *testing.T) {
	out := os.Getenv("AGENT_MONITOR_FRESHNESS")
	if out == "" {
		t.Skip("run by make freshness")
	}
	r := newHomeRig(t)
	r.settle(700 * time.Millisecond)
	var report strings.Builder
	var all []time.Duration
	n := 0
	for round := 0; round < 5; round++ {
		for _, k := range homeKinds {
			n++
			d := r.change(n, k.file, k.event)
			all = append(all, d)
			fmt.Fprintf(&report, "home %s\t%s\t%.1f ms\n", k.file, k.event, float64(d.Microseconds())/1000)
		}
	}
	sort.Slice(all, func(i, j int) bool { return all[i] < all[j] })
	median := all[len(all)/2]
	fmt.Fprintf(&report, "median\t%.1f ms\tmax %.1f ms\t(limit 100 ms, max %v)\n", float64(median.Microseconds())/1000, float64(all[len(all)-1].Microseconds())/1000, maxDelay)
	must(t, os.WriteFile(out+".home", []byte(reportHead()+report.String()), 0o644))
	t.Log("\n" + report.String())
	if median > 100*time.Millisecond {
		t.Errorf("the median delay is %v, over 100 ms", median)
	}
	if all[len(all)-1] > maxDelay {
		t.Errorf("the slowest change took %v (limit %v)", all[len(all)-1], maxDelay)
	}
}

// TestHomeIsFoundFromTheEnvironment: without ASYS_HOME in work.asys.env the
// program's own ASYS_HOME names the home.
func TestHomeIsFoundFromTheEnvironment(t *testing.T) {
	home := t.TempDir()
	got := push.FindHome(nil, func(string) string { return home }, nil)
	if got != home {
		t.Fatalf("home %q, want %q", got, home)
	}
}

func TestNoteCreatedLaterIsFollowed(t *testing.T) {
	r := newHomeRig(t)
	r.settle(700 * time.Millisecond)
	// A new note: the index changes with it, and the list is read again.
	start := r.touch("memory/store/topics/n-2.md", "new")
	r.touch("memory/index.sqlite", "1")
	r.await("memory", start, 2*time.Second)
	start = r.touch("memory/store/topics/n-2.md", "new body")
	if d := r.await("memory", start, 2*time.Second); d > maxDelay {
		tooSlow(t, "an edit of a note created after the start came after %v", d)
	}
}

func TestOtherFilesOfTheHomeRaiseNothing(t *testing.T) {
	r := newHomeRig(t)
	r.settle(1500 * time.Millisecond)
	for _, f := range []string{"state/unrelated.txt", "runs/T-1/J-1/log.txt"} {
		r.touch(f, "more")
	}
	end := time.After(1500 * time.Millisecond)
	for {
		select {
		case e := <-r.events:
			if e.name != "heartbeat" {
				t.Fatalf("an event %q for a file nobody reads: %s", e.name, e.data)
			}
		case <-end:
			return
		}
	}
}

func TestPipelineHasNoTimerWhileTheHomeIsWatched(t *testing.T) {
	r := newHomeRig(t)
	r.settle(700 * time.Millisecond)
	// The answer changes but no file does: the 2 s timer is only the
	// fallback, so no event comes.
	putFile(t, filepath.Join(r.dir, "pipeline.json"), `{"schema":1,"n":5}`)
	end := time.After(3 * time.Second)
	for {
		select {
		case e := <-r.events:
			if e.name == "pipeline" {
				t.Fatalf("a pipeline event without a file change: %s", e.data)
			}
		case <-end:
			return
		}
	}
}

// With thousands of task files and their locks the home is still watched: no
// fallback timer, and a task written by rename raises its event at once.
func TestThousandsOfTasksKeepTheHomeWatched(t *testing.T) {
	r := newHomeRig(t)
	tasks := filepath.Join(r.home, "tasks")
	for i := 0; i < 2000; i++ {
		putFile(t, filepath.Join(tasks, fmt.Sprintf("T-%04d.md", i+10)), "0")
		putFile(t, filepath.Join(tasks, fmt.Sprintf(".T-%04d.lock", i+10)), "")
	}
	r.settle(1500 * time.Millisecond)
	putFile(t, filepath.Join(r.dir, "pipeline.json"), `{"schema":1,"n":5}`)
	end := time.After(3 * time.Second)
	for quiet := false; !quiet; {
		select {
		case e := <-r.events:
			if e.name == "pipeline" {
				t.Fatalf("a pipeline event without a file change: %s", e.data)
			}
		case <-end:
			quiet = true
		}
	}
	tmp := filepath.Join(tasks, ".T-0010.md.tmp")
	putFile(t, tmp, "changed")
	start := time.Now()
	if err := os.Rename(tmp, filepath.Join(tasks, "T-0010.md")); err != nil {
		t.Fatal(err)
	}
	d := r.await("pipeline", start, 2*time.Second)
	t.Logf("a task among 2000 -> pipeline after %v", d)
	if d > maxDelay {
		tooSlow(t, "a task among 2000 came after %v", d)
	}
}
