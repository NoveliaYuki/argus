//go:build !windows

package memory

import (
	"context"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

func TestAGraphFromBeforeAChangeIsNeverServedAfterIt(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "asys")
	script := `#!/bin/sh
D='` + dir + `'
v=$(cat "$D/value"); if [ ! -f "$D/release" ]; then : > "$D/started"; while [ ! -f "$D/release" ]; do sleep 0.01; done; fi
echo "{\"schema\":1,\"nodes\":[{\"id\":\"20261220-rule-3f2a\",\"title\":\"$v\"}],\"edges\":[]}"
`
	if err := os.WriteFile(bin, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	s := New(Options{Bin: bin, Timeout: 10 * time.Second})
	title := regexp.MustCompile(`"title":"([a-z]*)"`)
	gate(t, dir, s.Invalidate, func() string {
		b, err := s.Graph(context.Background())
		if err != nil {
			return err.Error()
		}
		if m := title.FindSubmatch(b); m != nil {
			return string(m[1])
		}
		return string(b)
	})
}

// A change made while the graph's command rests is seen by that command.
func TestAChangeDuringTheRestCostsNoSecondGraphRun(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "asys")
	script := `#!/bin/sh
echo run >> '` + dir + `/runs'
echo '{"schema":1,"nodes":[],"edges":[]}'
`
	if err := os.WriteFile(bin, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	s := New(Options{Bin: bin, Timeout: 10 * time.Second})
	done := make(chan error, 2)
	ask := func() { _, err := s.Graph(context.Background()); done <- err }
	ask()
	s.Invalidate()
	go ask()
	time.Sleep(50 * time.Millisecond) // it rests
	s.Invalidate()
	go ask()
	for range 3 {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	runs, err := os.ReadFile(filepath.Join(dir, "runs"))
	if err != nil {
		t.Fatal(err)
	}
	if n := strings.Count(string(runs), "run"); n != 2 {
		t.Errorf("%d runs, want 2", n)
	}
}

// gate waits for the slow run to start, changes the value, drops what is kept,
// asks again and only then lets both runs end.
func gate(t *testing.T, dir string, invalidate func(), ask func() string) {
	t.Helper()
	put := func(n, s string) {
		if err := os.WriteFile(filepath.Join(dir, n), []byte(s), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	put("value", "old")
	first, second := make(chan string, 1), make(chan string, 1)
	go func() { first <- ask() }()
	for end := time.Now().Add(5 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		if _, err := os.Stat(filepath.Join(dir, "started")); err == nil {
			break
		}
		if time.Now().After(end) {
			t.Fatal("the run did not start")
		}
	}
	put("value", "new")
	dropped := make(chan struct{})
	go func() { invalidate(); close(dropped) }()
	select {
	case <-dropped:
	case <-time.After(300 * time.Millisecond):
		t.Error("dropping what is kept waited for the run")
	}
	go func() { second <- ask() }()
	time.Sleep(200 * time.Millisecond)
	put("release", "")
	<-first
	<-dropped
	if got := <-second; got != "new" {
		t.Errorf("a request made after the change got %q", got)
	}
	if got := ask(); got != "new" {
		t.Errorf("the run that began before the change was cached: %q", got)
	}
}
