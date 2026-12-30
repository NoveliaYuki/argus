package orca

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/model"
)

// These tests run the source inside the real collector: nothing is read
// while nobody watches, the status model comes out right, and a slow orca
// keeps the last good picture.

func startCollector(t *testing.T, s *Source, readTimeout time.Duration) (*collector.Collector, context.CancelFunc) {
	t.Helper()
	cfg := testSetup(t)
	started := time.Now()
	c := collector.New(collector.Options{
		Source:      s,
		Config:      cfg,
		Interval:    40 * time.Millisecond,
		ReadTimeout: readTimeout,
		MaxBackoff:  80 * time.Millisecond,
		Now:         func() time.Time { return base.Add(time.Since(started)) },
	})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { _ = c.Run(ctx); close(done) }()
	t.Cleanup(func() { cancel(); <-done })
	return c, cancel
}

// waitFor polls cond for up to three seconds.
func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// checkFirstPicture checks what the page shows from the recorded answers.
func checkFirstPicture(t *testing.T, st model.State) {
	t.Helper()
	if got := st.Status["lumen"]; got.Helpers != 2 || got.Activity != "Bash: go test ./..." {
		t.Errorf("lumen = %+v", got)
	}
	if got := st.Status["lumen-builder"]; got.State != model.StateSleeping || !got.Stale {
		t.Errorf("stale worker = %+v", got)
	}
	if got := st.Status["tide"]; got.State != model.StateWaiting || len(got.WaitingFor) != 1 || got.WaitingFor[0] != "conductor" {
		t.Errorf("tide = %+v", got)
	}
	if got := st.Status["conductor"]; got.State != model.StateSleeping {
		t.Errorf("conductor = %+v (its task was answered)", got)
	}
	if got := st.Status["ghost"]; got.State != model.StateUnknown {
		t.Errorf("ghost = %+v", got)
	}
	if got := st.Status["lumen"].Jobs; len(got) != 1 || got[0].Schedule != "daily at 12:30" {
		t.Errorf("lumen jobs = %+v", got)
	}
	if got := st.Status["tide"].Jobs; len(got) != 1 || got[0].Schedule != "Mondays, Wednesdays and Fridays at 09:15" {
		t.Errorf("tide jobs = %+v", got)
	}
}

func TestNothingRunsWithoutBrowser(t *testing.T) {
	f := newFake(t)
	s := newSource("orca", f)
	s.timeout = 100 * time.Millisecond
	c, _ := startCollector(t, s, 2*time.Second)
	time.Sleep(300 * time.Millisecond)
	if n := len(f.Calls()); n != 0 {
		t.Fatalf("%d orca commands ran while nobody watched", n)
	}
	sub, err := c.Subscribe()
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "a reading", func() bool { return f.count("worktree ps") > 0 })
	waitFor(t, "lumen working", func() bool {
		return c.Snapshot(context.Background()).State.Status["lumen"].State == model.StateWorking
	})
	st := c.Snapshot(context.Background()).State
	checkFirstPicture(t, st)

	// Gone again: the readings stop.
	sub.Close()
	time.Sleep(100 * time.Millisecond)
	n := len(f.Calls())
	time.Sleep(300 * time.Millisecond)
	if m := len(f.Calls()); m != n {
		t.Errorf("%d more commands ran after the last browser left", m-n)
	}
}

func TestSlowOrcaKeepsLastPicture(t *testing.T) {
	f := newFake(t)
	s := newSource("orca", f)
	s.timeout = 50 * time.Millisecond
	c, _ := startCollector(t, s, 300*time.Millisecond)
	sub, err := c.Subscribe()
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Close()
	waitFor(t, "lumen working", func() bool {
		return c.Snapshot(context.Background()).State.Status["lumen"].State == model.StateWorking
	})
	f.set(func(f *fakeRunner) { f.block = true })
	waitFor(t, "delayed", func() bool { return c.Snapshot(context.Background()).State.Delayed })
	st := c.Snapshot(context.Background()).State
	if st.Status["lumen"].State != model.StateWorking {
		t.Errorf("the last good picture was lost: %+v", st.Status["lumen"])
	}
	if len(st.Notices) == 0 || st.Notices[0].ID != "delayed" {
		t.Errorf("notices = %+v", st.Notices)
	}
	f.set(func(f *fakeRunner) { f.block = false })
	waitFor(t, "recovery", func() bool { return !c.Snapshot(context.Background()).State.Delayed })
}

func TestLatestNotesAtOnce(t *testing.T) {
	// Notes written before the monitor started show in the first picture,
	// redacted, and do not become events.
	f := newFake(t)
	s := newSource("orca", f)
	cfg := testSetup(t)
	digest := "# Work notes\n## 2026-03-01 08:00 Checked the board\n" +
		"## 2026-03-01 09:00\n- Rotated key sk-abcdefghijklmnop1234567890ABCD for the job\n" +
		"## Deleted `old-branch`\n"
	if err := os.WriteFile(filepath.Join(cfg.Source.BotsDir, "lumen", fileDigest), []byte(digest), 0o600); err != nil {
		t.Fatal(err)
	}
	started := time.Now()
	c := collector.New(collector.Options{
		Source: s, Config: cfg, Interval: time.Hour, ReadTimeout: 2 * time.Second,
		Now: func() time.Time { return base.Add(time.Since(started)) },
	})
	snap := c.Snapshot(context.Background())
	notes := snap.State.Status["lumen"].Notes
	if len(notes) != 3 || notes[0] != "Deleted `old-branch`" || notes[2] != "Checked the board" {
		t.Fatalf("notes = %q", notes)
	}
	if strings.Contains(notes[1], "sk-abc") || !strings.Contains(notes[1], "[redacted]") {
		t.Errorf("note not redacted: %q", notes[1])
	}
	for _, e := range snap.Events {
		if e.Kind == model.KindNote || e.Kind == model.KindDeleted {
			t.Errorf("old note became an event: %+v", e)
		}
	}
}
