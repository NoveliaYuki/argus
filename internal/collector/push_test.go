package collector

import (
	"context"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/filewatch"
)

// A configuration change is applied although the heartbeat is ten seconds
// away: the file-change notice, not the loop's timer, brings it.
func TestConfigReloadFollowsTheFileChangeNotice(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")
	cfg := testConfig()
	cfg.Source.Kind = config.SourceOrca
	cfg.Source.RefreshSeconds = 15
	writeConfig(t, path, cfg, 1)
	src := &refreshSource{trigSource: trigSource{fakeSource: fakeSource{obs: idleObs(start)}}}
	c := New(Options{Source: src, Config: cfg, Watcher: config.NewWatcher(path), Version: "test", Heartbeat: 10 * time.Second})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { _ = c.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()
	sub, err := c.Subscribe()
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Close()
	waitUntil(t, "the first reading", func() bool { return src.Reads() >= 1 })
	time.Sleep(100 * time.Millisecond)

	cfg2 := testConfig()
	cfg2.Source.Kind = config.SourceOrca
	cfg2.Source.RefreshSeconds = 2
	writeConfig(t, path, cfg2, 2)
	// The wait ends well before the ten-second heartbeat could fire, so only
	// the file-change notice can have brought the change. How fast that is
	// is measured on the wall clock by make freshness, not here.
	waitUntil(t, "the new interval", func() bool {
		got := src.sets()
		return got[len(got)-1] == 2*time.Second
	})
}

// Nothing is watched while nobody is subscribed, and the watchers and the
// configuration watch end with the last subscriber.
func TestWatchersFollowTheSubscribers(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")
	cfg := testConfig()
	writeConfig(t, path, cfg, 1)
	c := New(Options{Source: &fakeSource{obs: idleObs(start)}, Config: cfg, Watcher: config.NewWatcher(path), Version: "test"})
	var started, stopped atomic.Int32
	c.AddWatcher(watcherFunc(func(emit func(string, any)) func() {
		started.Add(1)
		emit(EventMemory, nil)
		return func() { stopped.Add(1) }
	}))
	before := filewatch.Active()
	if started.Load() != 0 {
		t.Fatal("a watcher started with nobody subscribed")
	}
	sub, err := c.Subscribe()
	if err != nil {
		t.Fatal(err)
	}
	if started.Load() != 1 || filewatch.Active() != before+1 {
		t.Fatalf("started %d, watches %d (was %d)", started.Load(), filewatch.Active(), before)
	}
	m := <-sub.C
	if m.Event != EventMemory || m.Rev <= sub.Snapshot.Rev || m.At.IsZero() {
		t.Errorf("the stamp is %+v after snapshot rev %d", m, sub.Snapshot.Rev)
	}
	sub.Close()
	if stopped.Load() != 1 || filewatch.Active() != before {
		t.Errorf("stopped %d, watches %d (want %d)", stopped.Load(), filewatch.Active(), before)
	}
}

type watcherFunc func(emit func(string, any)) func()

func (f watcherFunc) Start(emit func(string, any)) func() { return f(emit) }

func TestStampPutsTheEpochAfterTheRev(t *testing.T) {
	at := time.Date(2026, 12, 22, 1, 2, 3, 4, time.UTC)
	want := `{"rev":7,"epoch":"run-1","server_time":"2026-12-22T01:02:03.000000004Z","a":1}`
	if got := string(Stamp([]byte(`{"a":1}`), "run-1", 7, at)); got != want {
		t.Fatalf("got %s, want %s", got, want)
	}
}

func TestStampPutsRevAndTimeFirst(t *testing.T) {
	at := time.Date(2026, 12, 22, 1, 2, 3, 4, time.UTC)
	for in, want := range map[string]string{
		`{}`:      `{"rev":7,"server_time":"2026-12-22T01:02:03.000000004Z"}`,
		`{"a":1}`: `{"rev":7,"server_time":"2026-12-22T01:02:03.000000004Z","a":1}`,
		`[1]`:     `[1]`,
		``:        ``,
	} {
		if got := string(Stamp([]byte(in), "", 7, at)); got != want {
			t.Errorf("Stamp(%q) = %s, want %s", in, got, want)
		}
	}
}
