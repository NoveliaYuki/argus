//go:build !windows

package work

import (
	"context"
	"errors"
	"io"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"agentmonitor/internal/runlimit"
)

// With file watches on what the command reads, the interval does not run it:
// the safety timer alone does. Without them it does, and the last stream takes
// the loop with it at once.
func TestAWatchedCommandIsNotRunOnItsInterval(t *testing.T) {
	dir := t.TempDir()
	cmd := filepath.Join(dir, "feed")
	script := "#!/bin/sh\necho x >> \"$(dirname \"$0\")/runs\"\necho '{\"schema\":1}'\n"
	if err := os.WriteFile(cmd, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	runs := func() int {
		b, _ := os.ReadFile(filepath.Join(dir, "runs"))
		return strings.Count(string(b), "\n")
	}
	var covered atomic.Bool
	covered.Store(true)
	s := New(Options{Command: []string{cmd}, Interval: 100 * time.Millisecond, Covered: covered.Load, Log: log.New(io.Discard, "", 0)})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()
	stop := s.Start(func(string, any) {})
	time.Sleep(600 * time.Millisecond)
	if n := runs(); n < 1 || n > 2 {
		t.Fatalf("%d runs while watched, want the first alone", n)
	}
	covered.Store(false)
	s.Poke()
	time.Sleep(600 * time.Millisecond)
	if !eventually(5*time.Second, func() bool { return runs() >= 4 }) {
		t.Fatalf("%d runs without a watch", runs())
	}
	stop()
	time.Sleep(300 * time.Millisecond) // a run that was going ends
	before := runs()
	time.Sleep(500 * time.Millisecond)
	if n := runs() - before; n != 0 {
		t.Fatalf("%d runs after the last stream", n)
	}
}

// What no watch tells (ages, a reviewed repository) is read while a stream is
// held: after 5 s, or ten times the run of a slow command; never without one.
func TestAWatchedCommandIsReadAgainWithinTheSafetyTime(t *testing.T) {
	var runs atomic.Int64
	var took atomic.Int64
	s := New(Options{Command: []string{"stand-in"}, Interval: time.Hour, Covered: func() bool { return true }, Log: log.New(io.Discard, "", 0)})
	s.ShareKey([]string{"safety"})
	s.command = func(context.Context) ([]byte, error) {
		runs.Add(1)
		time.Sleep(time.Duration(took.Load()))
		return []byte(`{"schema":1}`), nil
	}
	s.Refresh(context.Background())
	if got := s.Every(); got != 5*time.Second {
		t.Errorf("after a quick run every %v", got)
	}
	took.Store(int64(600 * time.Millisecond))
	s.Refresh(context.Background())
	if got := s.Every(); got < 6*time.Second || got > 8*time.Second {
		t.Errorf("after a run of 600 ms every %v", got)
	}
	took.Store(0)
	s.Refresh(context.Background())
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()
	before := runs.Load()
	stop := s.Start(func(string, any) {})
	if !eventually(8*time.Second, func() bool { return runs.Load() >= before+2 }) {
		t.Errorf("%d runs with a stream held, want the first and one more", runs.Load()-before)
	}
	stop()
}

// How long a run took moves the safety time, which is no news: runs that vary
// a little and read the same tell nothing.
func TestAVaryingRunTimeAloneIsNotTold(t *testing.T) {
	var took atomic.Int64
	var told int
	s := New(Options{Command: []string{"stand-in"}, Covered: func() bool { return true }, Log: log.New(io.Discard, "", 0), OnCard: func() { told++ }})
	s.ShareKey([]string{"jitter"})
	s.command = func(context.Context) ([]byte, error) {
		time.Sleep(time.Duration(took.Load()))
		return []byte(`{"schema":1}`), nil
	}
	read := func(d time.Duration) {
		took.Store(int64(d))
		runlimit.Hurry()
		s.Refresh(context.Background())
	}
	read(800 * time.Millisecond) // the first reading is news
	told = 0
	for _, d := range []time.Duration{710, 920, 730, 900} {
		read(d * time.Millisecond)
	}
	if told != 0 {
		t.Errorf("told %d times of a feed that did not change", told)
	}
}

// The System page is told when what its card shows of the feed has changed,
// once the reading is held, and not for a reading that changed none of it.
func TestAChangeOfTheFeedsOwnStateIsTold(t *testing.T) {
	var fail atomic.Bool
	var told []string
	var s *Service
	s = New(Options{Command: []string{"stand-in"}, Log: log.New(io.Discard, "", 0), OnCard: func() {
		told = append(told, string(s.view()["error"]))
	}})
	s.ShareKey([]string{"card"})
	s.command = func(context.Context) ([]byte, error) {
		if fail.Load() {
			return nil, errors.New("broken")
		}
		return []byte(`{"schema":1}`), nil
	}
	for _, f := range []bool{false, false, true, true, false} {
		fail.Store(f)
		runlimit.Hurry()
		s.Refresh(context.Background())
	}
	if got := strings.Join(told, " "); got != `"" "broken" ""` {
		t.Errorf("told %s", got)
	}
}

// The time between readings is told in whole steps of 5 s: runs that vary
// around a step tell nothing, and a real step is told once.
func TestTheSafetyTimeIsToldInSteps(t *testing.T) {
	var took atomic.Int64
	var told []string
	var s *Service
	s = New(Options{Command: []string{"stand-in"}, Covered: func() bool { return true }, Log: log.New(io.Discard, "", 0), OnCard: func() {
		told = append(told, string(s.view()["interval_s"]))
	}})
	s.command = func(context.Context) ([]byte, error) { return []byte(`{"schema":1}`), nil }
	s.read = func(ctx context.Context) ([]byte, error) { // a run of that length, at once
		s.took.Store(took.Load())
		return s.command(ctx)
	}
	for _, ms := range []int{100, 480, 530, 470, 520, 460, 900, 880, 100} {
		took.Store(int64(time.Duration(ms) * time.Millisecond))
		s.Refresh(context.Background())
	}
	if got := strings.Join(told, " "); got != "5 10 5" {
		t.Errorf("told %s", got)
	}
}
