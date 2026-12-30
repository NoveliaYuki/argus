package main

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// The server reads the System page's data by itself: at start, and at a change
// of a watched file while a page follows. A command that still runs ends with
// the server.
func TestTheServerReadsTheSystemByItself(t *testing.T) {
	dir := isolate(t)
	calls, pids, hang := filepath.Join(dir, "calls"), filepath.Join(dir, "pids"), filepath.Join(dir, "hang")
	tool, watched := filepath.Join(dir, "asys"), filepath.Join(dir, "watched")
	// The stand-in asys; told to hang, it is the process that sleeps.
	must(t, os.WriteFile(tool, []byte("#!/bin/sh\necho \"$*\" >> '"+calls+"'\n"+
		"if [ -f '"+hang+"' ]; then echo $$ >> '"+pids+"'; exec sleep 60; fi\necho '{\"schema\":1}'\n"), 0o755))
	must(t, os.WriteFile(watched, []byte("0"), 0o600))
	cfg := filepath.Join(dir, "live.json")
	must(t, os.WriteFile(cfg, []byte(`{"version":1,"source":{"orcaCommand":"`+filepath.Join(dir, "no-such-orca")+`","botsDir":"`+filepath.Join(dir, "bots")+
		`"},"bots":[{"id":"a","name":"A"}],"work":{"asys":{"bin":"`+tool+`","watch":{"system":["`+watched+`"]}}}}`), 0o600))
	base, stop := startWith(t, "-config", cfg)
	stopped := false
	defer func() {
		if !stopped {
			stop()
		}
	}()

	ran := func(command string) int {
		b, _ := os.ReadFile(calls)
		return strings.Count("\n"+string(b), "\n"+command+"\n")
	}
	// wait repeats step until done, for ten seconds.
	wait := func(what string, step func(), done func() bool) {
		t.Helper()
		for end := time.Now().Add(10 * time.Second); !done(); time.Sleep(100 * time.Millisecond) {
			if time.Now().After(end) {
				t.Fatal(what)
			}
			step()
		}
	}
	nothing := func() {}
	wait("no first reading at start", nothing, func() bool {
		return ran("status --json") > 0 && ran("auto status --json") > 0 && ran("report failures --json") > 0
	})

	getJSON(t, base+"api/v3/system") // a page follows
	stream := openStream(t, base+"api/stream")
	defer stream.resp.Body.Close()
	n, content := ran("status --json"), 0
	change := func() {
		content++
		must(t, os.WriteFile(watched, []byte(strings.Repeat("x", content)), 0o600))
	}
	wait("a watched change was not read before a page asked", change, func() bool { return ran("status --json") > n })

	must(t, os.WriteFile(hang, nil, 0o600))
	started := func() []string {
		b, _ := os.ReadFile(pids)
		return strings.Fields(string(b))
	}
	wait("no reading hangs", change, func() bool { return len(started()) > 0 })
	stream.resp.Body.Close()
	stopped = true
	stop()
	for _, id := range started() {
		pid, err := strconv.Atoi(id)
		must(t, err)
		if p, err := os.FindProcess(pid); err == nil && p.Signal(syscall.Signal(0)) == nil {
			t.Errorf("command %s outlives the server", id)
		}
	}
}
