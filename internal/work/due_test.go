//go:build !windows

package work

import (
	"context"
	"io"
	"log"
	"sync"
	"testing"
	"time"

	"agentmonitor/internal/runlimit"
)

// The reading that nothing asks for is due one safety time, as it is after the
// last reading, later: not the time that held before that reading.
func TestTheNextReadingIsDueByTheLastReadingsRun(t *testing.T) {
	const slow, quick = 800 * time.Millisecond, 0 // 8 s and 5 s until the next
	for _, c := range []struct {
		name          string
		first, second time.Duration
		want          time.Duration
	}{
		{"slow then quick", slow + 700*time.Millisecond, quick, 5 * time.Second},
		{"quick then slow", quick, slow, 8 * time.Second},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			var mu sync.Mutex
			var ended []time.Time
			s := New(Options{Command: []string{"stand-in"}, Covered: func() bool { return true }, Log: log.New(io.Discard, "", 0)})
			s.ShareKey([]string{"due", c.name})
			s.command = func(context.Context) ([]byte, error) {
				mu.Lock()
				d := c.first
				if len(ended) > 0 {
					d = c.second
				}
				if len(ended) > 1 {
					d = 0
				}
				mu.Unlock()
				time.Sleep(d)
				mu.Lock()
				ended = append(ended, time.Now())
				mu.Unlock()
				return []byte(`{"schema":1}`), nil
			}
			count := func() int { mu.Lock(); defer mu.Unlock(); return len(ended) }
			ctx, cancel := context.WithCancel(context.Background())
			done := make(chan struct{})
			defer s.Start(func(string, any) {})() // held before the loop: one first reading
			go func() { s.Run(ctx); close(done) }()
			defer func() { cancel(); <-done }()
			if !eventually(5*time.Second, func() bool { return count() >= 1 }) {
				t.Fatal("no first reading")
			}
			s.Poke()
			if !eventually(5*time.Second, func() bool { return count() >= 2 }) {
				t.Fatal("no second reading")
			}
			if !eventually(c.want+2*time.Second, func() bool { return count() >= 3 }) {
				t.Fatalf("no third reading within %v of the second", c.want+2*time.Second)
			}
			mu.Lock()
			defer mu.Unlock()
			if got := ended[2].Sub(ended[1]); got < c.want-500*time.Millisecond {
				t.Errorf("the third reading %v after the second, want %v", got, c.want)
			}
		})
	}
}

// A reading answered by a run that another part of the program started (the
// System page asks the same question) counts as long as that run took.
func TestAJoinedRunSetsTheSafetyTime(t *testing.T) {
	s := New(Options{Command: []string{"stand-in"}, Covered: func() bool { return true }, Log: log.New(io.Discard, "", 0)})
	s.ShareKey([]string{"joined"})
	s.command = func(context.Context) ([]byte, error) {
		t.Error("the feed ran the command itself")
		return []byte(`{"schema":1}`), nil
	}
	s.Changed(time.Now())
	started, done := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		_, _ = runlimit.Do(context.Background(), runlimit.Key(s.o.Env, "joined"), 0, func() ([]byte, error) {
			close(started)
			time.Sleep(800 * time.Millisecond)
			return []byte(`{"schema":1}`), nil
		})
	}()
	<-started
	s.Refresh(context.Background())
	<-done
	if got := s.Every(); got < 8*time.Second || got > 10*time.Second {
		t.Errorf("after a joined run of 800 ms every %v", got)
	}
}
