//go:build !windows

package main

import (
	"bufio"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// startWithReports serves a configuration whose work system is a stand-in that
// has the reports' commands: it logs its arguments to "runs", answers the
// failures only while there is no file "gate", and does not say in `auto
// status` that it has the reports. dir is where those files are, and the work
// system's home: without one no job is asked for reports.
func startWithReports(t *testing.T) (base, dir string, stop func()) {
	t.Helper()
	dir = isolate(t)
	tool := filepath.Join(dir, "asys")
	putFile(t, tool, `#!/bin/sh
d="$(dirname "$0")"
echo "$*" >> "$d/runs"
case "$*" in
  "report failures"*) while [ -f "$d/gate" ]; do sleep 0.02; done
    echo '{"schema":1,"total":933,"by_class":{"env":933}}' ;;
  "report weeks --json --week"*) echo '{"schema":1,"weeks":[{"week":"2026-01-05","origin":"records"}]}' ;;
  "report weeks"*) echo '{"schema":1,"weeks":[]}' ;;
  "task show T-5"*) echo '{"schema":1,"task":"T-5","steps":[{"job":"J-1","status":"succeeded"}]}' ;;
  "worker show J-1"*) echo '{"schema":1,"id":"J-1","result":null}' ;;
  *) echo '{"schema":1}' ;;
esac
`)
	if err := os.Chmod(tool, 0o755); err != nil {
		t.Fatal(err)
	}
	cfg := filepath.Join(dir, "live.json")
	putFile(t, cfg, `{"version":1,"source":{"orcaCommand":"`+filepath.Join(dir, "no-such-orca")+`","botsDir":"`+filepath.Join(dir, "bots")+`"},`+
		`"bots":[{"id":"a","name":"North","folder":"/srv/north"}],"work":{"asys":{"bin":"`+tool+`","env":{"ASYS_HOME":"`+dir+`"}}}}`)
	base, stop = startWith(t, "-config", cfg)
	return base, dir, stop
}

// The System page is answered while the failures report hangs, and is told on
// the stream when the report has come.
func TestALateFailuresReportIsPushed(t *testing.T) {
	base, dir, stop := startWithReports(t)
	defer stop()
	gate := filepath.Join(dir, "gate")
	putFile(t, gate, "")
	defer removeIfThere(t, gate) // removed below unless the test ends early

	resp, err := http.Get(base + "api/stream")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	pushed := make(chan struct{}, 8)
	go func() {
		for s := bufio.NewScanner(resp.Body); s.Scan(); {
			if s.Text() == "event: system" {
				pushed <- struct{}{}
			}
		}
	}()

	// The fastest of a few answers: a busy machine only adds to the wait.
	var d map[string]any
	fastest := time.Hour
	for range 3 {
		start := time.Now()
		d = getJSON(t, base+"api/v3/system")["deaths"].(map[string]any)
		fastest = min(fastest, time.Since(start))
	}
	if fastest > 1500*time.Millisecond || d["report"] != "unknown" || d["capped"] != false {
		t.Fatalf("after %v: %v", fastest, d)
	}
	// The server sends an event of its own at start: wait until it is quiet.
	for quiet := false; !quiet; {
		select {
		case <-pushed:
		case <-time.After(2 * time.Second):
			quiet = true
		}
	}
	if err := os.Remove(gate); err != nil {
		t.Fatal(err)
	}
	select {
	case <-pushed:
	case <-time.After(10 * time.Second):
		t.Fatal("no system event after the report came")
	}
	d = getJSON(t, base+"api/v3/system")["deaths"].(map[string]any)
	if d["total"] != float64(933) {
		t.Errorf("after the event: %v", d)
	}
}

// POST /api/refresh has every report asked again at once, also from a work
// system that would otherwise be asked once in ten minutes.
func TestRefreshAsksTheReportsAgainAtOnce(t *testing.T) {
	base, dir, stop := startWithReports(t)
	defer stop()
	paths := []string{"weeks", "weeks/2026-01-05", "failures", "checks"}
	commands := []string{"report weeks --json", "report weeks --json --week 2026-01-05", "report failures --json", "report checks --json"}
	ask := func() {
		for _, p := range paths {
			if v := getJSON(t, base+"api/v3/reports/"+p); v["state"] != "ok" {
				t.Fatalf("%s: %v", p, v)
			}
		}
	}
	want := func(times int, when string) {
		t.Helper()
		b, err := os.ReadFile(filepath.Join(dir, "runs"))
		if err != nil {
			t.Fatal(err)
		}
		for _, c := range commands {
			if n := strings.Count("\n"+string(b), "\n"+c+"\n"); n != times {
				t.Errorf("%s: %q ran %d times, want %d", when, c, n, times)
			}
		}
	}
	ask()
	ask()
	want(1, "asked twice")
	pressRefresh(t, base)
	ask()
	want(2, "after Refresh")
}

// An ended job that named no report is believed for a while; POST /api/refresh
// has the next list of its task ask for it again at once.
func TestRefreshAsksAgainForTheJobsThatNamedNoReport(t *testing.T) {
	base, dir, stop := startWithReports(t)
	defer stop()
	asked := func(times int, when string) {
		t.Helper()
		if v := getJSON(t, base+"api/v3/documents/T-5"); v["task"] != "T-5" || v["partial"] != nil {
			t.Fatalf("%s: %v", when, v)
		}
		b, err := os.ReadFile(filepath.Join(dir, "runs"))
		if err != nil {
			t.Fatal(err)
		}
		if n := strings.Count(string(b), "worker show J-1 "); n != times {
			t.Errorf("%s: the job was asked for %d times, want %d", when, n, times)
		}
	}
	asked(1, "the first list")
	asked(1, "the next list")
	// Past the second for which a command's answer is shared.
	time.Sleep(1100 * time.Millisecond)
	asked(1, "a second later")
	pressRefresh(t, base)
	asked(2, "after Refresh")
}

// removeIfThere removes a file that may be gone already.
func removeIfThere(t *testing.T, path string) {
	t.Helper()
	if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		t.Error(err)
	}
}
