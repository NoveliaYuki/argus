//go:build !windows

package v3

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/config"
)

func TestARunFromBeforeAChangeIsNeverServedAfterIt(t *testing.T) {
	dir := t.TempDir()
	bin, _, _ := fakeAsys(t, `D='`+dir+`'
v=$(cat "$D/value"); if [ ! -f "$D/release" ]; then : > "$D/started"; while [ ! -f "$D/release" ]; do sleep 0.01; done; fi
echo "{\"schema\":1,\"n\":\"$v\"}"`)
	s := New(Options{Asys: config.Asys{Bin: bin, Timeout: 10}})
	gate(t, dir, s.Invalidate, func() string {
		body, _, err := s.query(context.Background(), time.Hour, "pipeline", "--json")
		if err != nil {
			return err.Error()
		}
		return strings.Trim(string(body["n"]), `"`)
	})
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
