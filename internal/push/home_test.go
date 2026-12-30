package push

import (
	"os"
	"path/filepath"
	"slices"
	"sync/atomic"
	"testing"
	"time"
)

func mk(t *testing.T, root string, rels ...string) {
	t.Helper()
	for _, r := range rels {
		p := filepath.Join(root, r)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("0"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func TestFindHome(t *testing.T) {
	home := t.TempDir()
	none := func(string) string { return "" }
	if got := FindHome(map[string]string{"ASYS_HOME": home}, none, nil); got != home {
		t.Errorf("config env: %q", got)
	}
	if got := FindHome(nil, func(string) string { return home }, nil); got != home {
		t.Errorf("process env: %q", got)
	}
	missing := map[string]string{"ASYS_HOME": filepath.Join(home, "missing")}
	if got := FindHome(missing, func(string) string { return home }, nil); got != "" {
		t.Errorf("a named home that is missing is not replaced: %q", got)
	}
	if got := FindHome(map[string]string{"ASYS_HOME": "~/h"}, none, func(s string) string { return home }); got != home {
		t.Errorf("expanded: %q", got)
	}
}

// With no variable set, nothing is probed: a hidden folder in the user's home
// is never looked at, whatever its name.
func TestFindHomeHasNoDefaultFolder(t *testing.T) {
	user := t.TempDir()
	t.Setenv("HOME", user)
	for _, d := range []string{".work-home", ".home", "work"} {
		mk(t, user, d+"/x")
	}
	asked := []string{}
	getenv := func(k string) string {
		asked = append(asked, k)
		return ""
	}
	if got := FindHome(nil, getenv, nil); got != "" {
		t.Errorf("home %q", got)
	}
	if got := FindHome(map[string]string{"ASYS_HOME": "  "}, getenv, nil); got != "" {
		t.Errorf("blank value: %q", got)
	}
	for _, k := range asked {
		if k != "ASYS_HOME" {
			t.Errorf("asked for %s", k)
		}
	}
	if homeWatch("") != nil {
		t.Error("no home, nothing watched")
	}
}

func TestHomePathsOfEveryEvent(t *testing.T) {
	if homeWatch("") != nil || HomePaths("", "memory") != nil {
		t.Fatal("no home, no paths")
	}
	home := t.TempDir()
	mk(t, home, "memory/store/topics/a.md", "memory/store/.git/x.md", "memory/store/b.txt")
	m := homeWatch(home)
	for _, ev := range HomeEvents {
		if len(m[ev]) == 0 {
			t.Errorf("no path for %s", ev)
		}
	}
	checkMemoryPaths(t, home, m["memory"])
	checkOtherPaths(t, home, m)
}

// checkMemoryPaths checks that memory follows the index and the store's
// folders, never its .git.
func checkMemoryPaths(t *testing.T, home string, mem []string) {
	t.Helper()
	for _, want := range []string{"memory/index.sqlite", "memory/index.sqlite-wal", "memory/store", "memory/store/topics"} {
		if !slices.Contains(mem, filepath.Join(home, want)) {
			t.Errorf("memory lacks %s: %v", want, mem)
		}
	}
	for _, p := range mem {
		if filepath.Base(p) == ".git" {
			t.Errorf("memory follows %s", p)
		}
	}
}

// checkOtherPaths checks what the other events follow.
func checkOtherPaths(t *testing.T, home string, m map[string][]string) {
	t.Helper()
	if !slices.Contains(m["pipeline"], filepath.Join(home, "tasks")) || !slices.Contains(m["pipeline"], filepath.Join(home, "state", "agentsys.db-wal")) {
		t.Errorf("pipeline: %v", m["pipeline"])
	}
	if !slices.Contains(m["usage"], filepath.Join(home, "state", "usage.sqlite")) || !slices.Contains(m["usage"], filepath.Join(home, "receipts")) {
		t.Errorf("usage: %v", m["usage"])
	}
	if !slices.Contains(m["system"], filepath.Join(home, "state", "cadences.json")) {
		t.Errorf("system: %v", m["system"])
	}
	// The work feed shows more than the tasks: every file of the status
	// command is listed, receipts folder by folder.
	mk(t, home, "receipts/T-1/R-1.json")
	for _, want := range []string{"state/usage.sqlite", "state/quota.json", "memory/index.sqlite", "config.json", "org.json",
		"state/roster-state.json", "receipts/T-1", "keys/review.key", "state/agentsys.db"} {
		if p := filepath.Join(home, filepath.FromSlash(want)); !slices.Contains(HomePaths(home, "work"), p) {
			t.Errorf("work does not follow %s", want)
		}
	}
	if !slices.Contains(HomePaths(home, "system"), filepath.Join(home, "state", "notifications.log")) {
		t.Error("system does not follow the notification log")
	}
	if HomePaths(home, "nothing") != nil {
		t.Error("an unknown event has paths")
	}
}

// A note that appears after the start is followed from the next event on
// (the list is read again), Before runs before the event, and Live is true
// while notices follow the files.
func TestSourceIsReadAgainAndBeforeRuns(t *testing.T) {
	root := t.TempDir()
	mk(t, root, "store/a.md", "index")
	list := func() []string {
		return append([]string{filepath.Join(root, "index")}, noteFolders(filepath.Join(root, "store"))...)
	}
	var before atomic.Int64
	f := &Files{Event: "memory", Source: list, Before: func() { before.Add(1) }}
	got, stop := collect(f)
	defer stop()
	if !f.Live() {
		t.Skip("no file-change notices here")
	}
	mk(t, root, "store/b.md")
	// The index moves with a new note.
	must(t, os.WriteFile(filepath.Join(root, "index"), []byte("1"), 0o644))
	waitEvent(t, got)
	must(t, os.WriteFile(filepath.Join(root, "store", "b.md"), []byte("body"), 0o644))
	waitEvent(t, got)
	if before.Load() < 2 {
		t.Errorf("Before ran %d times", before.Load())
	}
	stop()
	if f.Live() {
		t.Error("Live after stop")
	}
}

func waitEvent(t *testing.T, got <-chan string) {
	t.Helper()
	select {
	case <-got:
	case <-time.After(2 * time.Second):
		t.Fatal("no event")
	}
}

// homeWatch is HomePaths of every event of HomeEvents.
func homeWatch(home string) map[string][]string {
	if home == "" {
		return nil
	}
	out := map[string][]string{}
	for _, ev := range HomeEvents {
		out[ev] = HomePaths(home, ev)
	}
	return out
}
