package usagesys

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"agentmonitor/internal/runlimit"
)

func TestAReadingFromBeforeAChangeIsNeverServedAfterIt(t *testing.T) {
	dir := t.TempDir()
	var c cached[string]
	read := func(started func(time.Time)) string {
		started(time.Now())
		v, _ := os.ReadFile(filepath.Join(dir, "value"))
		if _, err := os.Stat(filepath.Join(dir, "release")); err != nil {
			if err := os.WriteFile(filepath.Join(dir, "started"), nil, 0o600); err != nil {
				t.Error(err)
			}
			for ; err != nil; _, err = os.Stat(filepath.Join(dir, "release")) {
				time.Sleep(5 * time.Millisecond)
			}
		}
		return string(v)
	}
	now := time.Now()
	gate(t, dir, c.drop, func() string { return c.get(now, time.Hour, read) })
}

// A change made while a reading's command rests is seen by that command: the
// request after the change shares it instead of running another.
func TestAChangeDuringTheRestCostsNoSecondRun(t *testing.T) {
	var c cached[int]
	var runs atomic.Int64
	key := []string{"rest", fmt.Sprint(time.Now().UnixNano())}
	ask := func() {
		c.get(time.Now(), time.Hour, func(started func(time.Time)) int {
			_, _ = runlimit.Do(runlimit.OnStart(context.Background(), started), key, 0, func() ([]byte, error) {
				runs.Add(1)
				return nil, nil
			})
			return 0
		})
	}
	ask()
	c.drop()
	done := make(chan struct{}, 2)
	go func() { ask(); done <- struct{}{} }()
	time.Sleep(50 * time.Millisecond) // it rests
	c.drop()
	go func() { ask(); done <- struct{}{} }()
	<-done
	<-done
	ask()
	if n := runs.Load(); n != 2 {
		t.Errorf("%d runs, want 2", n)
	}
}

// A request can join a command that another question started, and so has no
// start of its own: a change made after that start still needs a new run.
func TestAJoinedRunFromBeforeAChangeIsNotKept(t *testing.T) {
	var c cached[int]
	var value atomic.Int64
	key := []string{"joined", fmt.Sprint(time.Now().UnixNano())}
	started, release := make(chan struct{}), make(chan struct{})
	var once atomic.Bool
	run := func() ([]byte, error) {
		n := value.Load()
		if once.CompareAndSwap(false, true) {
			close(started)
			<-release
		}
		return []byte{byte(n & 0xff)}, nil
	}
	var changed atomic.Int64
	changed.Store(time.Now().UnixNano())
	time.Sleep(time.Millisecond)
	go func() { _, _ = runlimit.Do(context.Background(), key, 0, run) }() // the other question
	<-started
	ask := func() int {
		return c.get(time.Now(), time.Hour, func(mark func(time.Time)) int {
			ctx := runlimit.Since(context.Background(), time.Unix(0, changed.Load()))
			b, _ := runlimit.Do(runlimit.OnStart(ctx, mark), key, 0, run)
			return int(b[0])
		})
	}
	first, second := make(chan int), make(chan int)
	go func() { first <- ask() }()
	time.Sleep(50 * time.Millisecond)
	value.Store(1)
	at := time.Now()
	changed.Store(at.UnixNano())
	c.dropAt(at)
	go func() { second <- ask() }()
	time.Sleep(50 * time.Millisecond)
	close(release)
	<-first
	if got := <-second; got != 1 {
		t.Errorf("a request made after the change got %d", got)
	}
}

// A reading whose command turned out to be from before the last change takes
// no further requests: one made then reads for itself.
func TestARequestDoesNotJoinAReadingMarkedStale(t *testing.T) {
	var c cached[string]
	before := time.Now()
	c.dropAt(before.Add(time.Second))
	marked, release := make(chan struct{}), make(chan struct{})
	first, second := make(chan string, 1), make(chan string, 1)
	go func() {
		first <- c.get(time.Now(), time.Hour, func(started func(time.Time)) string {
			started(before) // a command that another question had begun
			close(marked)
			<-release
			return "old"
		})
	}()
	<-marked
	c.mu.Lock()
	stale := c.flight
	c.mu.Unlock()
	go func() {
		second <- c.get(time.Now(), time.Hour, func(started func(time.Time)) string {
			started(before.Add(2 * time.Second))
			return "new"
		})
	}()
	for end := time.Now().Add(time.Second); time.Now().Before(end); time.Sleep(time.Millisecond) {
		c.mu.Lock()
		queued := c.flight != stale
		c.mu.Unlock()
		if queued {
			break
		}
	}
	close(release)
	<-first
	if got := <-second; got != "new" {
		t.Errorf("the request got %q from a stale reading", got)
	}
}

// A change told late with an earlier time does not move the last change back.
func TestTheLastSystemChangeNeverMovesBack(t *testing.T) {
	s := New(Options{Demo: true})
	late := time.Now()
	s.InvalidateSystemAt(late)
	s.InvalidateSystemAt(late.Add(-time.Second))
	if got := s.changed.Load(); got != late.UnixNano() {
		t.Errorf("moved back by %v", late.Sub(time.Unix(0, got)))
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
