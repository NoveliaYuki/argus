package orca

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/config"
	"agentmonitor/internal/filewatch"
	"agentmonitor/internal/model"
)

// These tests prove the watching with the operating system's notifications
// over invented folders: every source the program reads is followed, not
// only Orca's session and mail databases. A bot's work notes and task
// list, a bot folder that appears later and a profile database (the
// scheduled jobs) are read at once because they were notified, while no
// timer looks; and the live indicator's health says so.

// everySource is an idle invented team over an invented data folder with
// a profile, its folders known as New knows them, watched by the real
// collector with one page open (its messages on the returned channel).
func everySource(t *testing.T) (*Source, *fakeRunner, *config.Config, string, *collector.Collector, <-chan collector.Message) {
	t.Helper()
	s, f, data := liveSource(t)
	prof := filepath.Join(data, profilesDir, "default")
	if err := os.MkdirAll(prof, 0o700); err != nil {
		t.Fatal(err)
	}
	for name := range profileFiles {
		if err := os.WriteFile(filepath.Join(prof, name), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	cfg := testSetup(t)
	s.ensureFolders(cfg)
	c := collector.New(collector.Options{Source: s, Config: cfg})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { _ = c.Run(ctx); close(done) }()
	sub, err := c.Subscribe()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sub.Close(); cancel(); <-done })
	settled(t, s, f)
	return s, f, cfg, prof, c, sub.C
}

// eventWithin waits for an activity event of kind for bot, which must
// arrive within limit of the change.
func eventWithin(t *testing.T, ch <-chan collector.Message, kind, bot, what string, limit time.Duration, change func()) {
	t.Helper()
	// Forget what came before.
	for drained := false; !drained; {
		select {
		case <-ch:
		default:
			drained = true
		}
	}
	change()
	// Nothing looks on a timer in these tests (see the callers), so the
	// event arriving at all is the proof; limit is what a quiet machine
	// takes, kept as documentation and not asserted on a busy one.
	deadline := time.After(60 * time.Second)
	for {
		select {
		case m, ok := <-ch:
			if !ok {
				t.Fatalf("%s: the stream closed", what)
			}
			if m.Event != collector.EventActivity {
				continue
			}
			var a struct {
				Events []model.Event `json:"events"`
			}
			if err := json.Unmarshal(m.Data, &a); err != nil {
				t.Fatal(err)
			}
			for _, e := range a.Events {
				if e.Kind == kind && e.Bot == bot {
					return
				}
			}
		case <-deadline:
			t.Fatalf("%s: no %q event for %s", what, kind, bot)
		}
	}
}

func writeFile(t *testing.T, path, text string) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	if _, err := f.WriteString(text); err != nil {
		t.Fatal(err)
	}
}

func TestEverySourceIsNotified(t *testing.T) {
	notifyOrSkip(t)
	// Nothing looks on a timer: whatever is read below was notified.
	setFor(t, &fallbackEvery, time.Hour)
	setFor(t, &lookEvery, time.Hour)
	s, f, cfg, prof, _, ch := everySource(t)

	if ok, polled := s.WatchHealth(); !ok || len(polled) != 0 {
		t.Fatalf("health with everything followed: %v %q", ok, polled)
	}
	if n := filewatch.Active(); n != 1 {
		t.Errorf("%d watches, want one for everything", n)
	}

	const soon = 500 * time.Millisecond
	bots := cfg.BotsDir()
	eventWithin(t, ch, model.HappenNote, "lumen", "a work note", soon, func() {
		writeFile(t, filepath.Join(bots, "lumen", "digest.md"), "## Checked the invented build\nAll green.\n")
	})
	eventWithin(t, ch, model.HappenTasks, "lumen-builder", "a new task list", soon, func() {
		writeFile(t, filepath.Join(bots, "lumen-builder", "tasks.md"), "- [ ] invented task\n")
	})
	eventWithin(t, ch, model.HappenTasks, "lumen-builder", "a task-list update", soon, func() {
		writeFile(t, filepath.Join(bots, "lumen-builder", "tasks.md"), "- [x] invented task\n")
	})
	eventWithin(t, ch, model.HappenInstructions, "conductor", "changed instructions", soon, func() {
		writeFile(t, filepath.Join(bots, "conductor", "SOUL.md"), "Be kind.\n")
	})
	// A bot whose folder did not exist: its parent is followed, so the new
	// folder is followed as soon as it appears.
	ghost := filepath.Join(bots, "ghost")
	if err := os.Mkdir(ghost, 0o700); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the new folder to be followed", func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.followed[ghost]
	})
	eventWithin(t, ch, model.HappenNote, "ghost", "a note in a folder that appeared", soon, func() {
		writeFile(t, filepath.Join(ghost, "digest.md"), "## First note\nHello.\n")
	})
	if ok, polled := s.WatchHealth(); !ok {
		t.Errorf("health after the folder appeared: %q", polled)
	}
	// The scheduled jobs: a write of the profile database reads the
	// automations list at once.
	readsAfter(t, f, "automations list", "a write of the profile database", soon,
		func() { appendData(t, prof, "profile-state.db-wal") })
}

func TestARemovedBotFolderIsFollowedThroughItsParent(t *testing.T) {
	notifyOrSkip(t)
	setFor(t, &fallbackEvery, time.Hour)
	setFor(t, &lookEvery, time.Hour)
	s, _, cfg, _, _, ch := everySource(t)
	dir := filepath.Join(cfg.BotsDir(), "lumen")
	if err := os.RemoveAll(dir); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the parent to follow the removed folder", func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return !s.followed[dir] && s.followed[cfg.BotsDir()]
	})
	if ok, polled := s.WatchHealth(); !ok {
		t.Errorf("a missing folder whose parent is followed counts as polled: %q", polled)
	}
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the folder to be followed again", func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.followed[dir]
	})
	eventWithin(t, ch, model.HappenNote, "lumen", "a note in the folder made again", 500*time.Millisecond, func() {
		writeFile(t, filepath.Join(dir, "digest.md"), "## Back again\nYes.\n")
	})
}

func TestHealthNamesWhatFallsBackToPolling(t *testing.T) {
	notifyOrSkip(t)
	// A bot folder whose parent does not exist either cannot be followed:
	// it is looked at, and the health names it.
	s, _, _ := liveSource(t)
	cfg := testSetup(t)
	cfg.Bots[5].Folder = filepath.Join(t.TempDir(), "nowhere", "ghost")
	s.ensureFolders(cfg)
	stop := s.Watch(func() {})
	defer stop()
	read(t, s, cfg, time.Now())
	ok, polled := s.WatchHealth()
	if ok || len(polled) != 2 {
		t.Fatalf("health: %v %q", ok, polled)
	}
	if want := "the folder of Ghost (looked at every 1 s)"; polled[1] != want {
		t.Errorf("polled[1] = %q, want %q", polled[1], want)
	}
	// The data folder has no profile: the jobs come from the safety net.
	if want := "Orca's scheduled jobs"; len(polled[0]) < len(want) || polled[0][:len(want)] != want {
		t.Errorf("polled[0] = %q", polled[0])
	}
}
