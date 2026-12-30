package work

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"agentmonitor/internal/push"
	"agentmonitor/internal/runlimit"
)

// reader is the page's side of the feed, as store.js follows it: a pushed feed
// is taken, a stamp is answered by a request, and the answer of a request is
// dropped when a push came meanwhile. A new stream makes it ask.
type reader struct {
	mu            sync.Mutex
	value, pushes int
}

func number(v View) int {
	n, _ := strconv.Atoi(string(v["n"]))
	return n
}

func (r *reader) ask(s *Service) {
	r.mu.Lock()
	before := r.pushes
	r.mu.Unlock()
	n := number(s.View(context.Background()))
	r.mu.Lock()
	defer r.mu.Unlock()
	if before == r.pushes {
		r.value = n
	}
}

func (r *reader) emit(s *Service) func(string, any) {
	return func(_ string, v any) {
		raw, ok := v.(json.RawMessage)
		if !ok {
			r.ask(s)
			return
		}
		var view View
		_ = json.Unmarshal(raw, &view) // a bad one reads as no number, which the test sees
		r.mu.Lock()
		defer r.mu.Unlock()
		r.pushes++
		r.value = number(view)
	}
}

func (r *reader) has() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.value
}

// Changes at random moments, a reading of random length and streams that come
// and go, with the file watch, the pacing and another asker of the same
// question as the program has them: in the end the reader has the last value, after at most the reading
// that was going and the one that follows.
func TestTheLastChangeReachesThePage(t *testing.T) {
	for round := range 9 {
		t.Run(fmt.Sprint(round), func(t *testing.T) {
			t.Parallel()
			seed := rand.Uint64()
			rnd := rand.New(rand.NewPCG(seed, 1))
			var value, late atomic.Int64
			var lastMade atomic.Bool
			s := New(Options{Command: []string{"stand-in"}, Interval: time.Hour})
			// The stand-in takes the place of the command: what it prints is
			// the value at its start.
			s.command = func(context.Context) ([]byte, error) {
				if lastMade.Load() {
					late.Add(1)
				}
				n := value.Load()
				time.Sleep(time.Duration(rand.IntN(15)) * time.Millisecond)
				return fmt.Appendf(nil, `{"schema":1,"n":%d}`, n), nil
			}
			key := []string{"random", fmt.Sprint(seed)}
			s.ShareKey(key)
			file := filepath.Join(t.TempDir(), "state")
			if err := os.WriteFile(file, nil, 0o600); err != nil {
				t.Fatal(err)
			}
			watch := &push.Files{Paths: []string{file}}
			watch.Before = func() { s.Changed(watch.Noticed()) }
			var unwatch func()
			ctx, cancel := context.WithCancel(context.Background())
			done := make(chan struct{})
			go func() { s.Run(ctx); close(done) }()
			defer func() { cancel(); <-done }()

			page := &reader{}
			var stop func()
			var asks sync.WaitGroup
			toggle := func() {
				if stop != nil {
					unwatch()
					stop()
					stop = nil
					return
				}
				unwatch = watch.Start(func(string, any) {})
				stop = s.Start(page.emit(s))
				asks.Add(1)
				go func() { defer asks.Done(); page.ask(s) }()
			}
			change := func() {
				n := value.Add(1) // the watch is what tells of it
				if err := os.WriteFile(file, fmt.Append(nil, n), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			// The other asker starts runs the feed may join.
			other := func() {
				asks.Add(1)
				go func() {
					defer asks.Done()
					_, _ = runlimit.Do(context.Background(), runlimit.Key(s.o.Env, key...), 0, func() ([]byte, error) {
						return s.command(context.Background())
					})
				}()
			}
			toggle()
			for range 30 {
				time.Sleep(time.Duration(rnd.IntN(8)) * time.Millisecond)
				switch rnd.IntN(5) {
				case 0:
					toggle()
				case 1:
					other()
				default:
					change()
				}
			}
			// The last change comes with a stream held or before one opens.
			change()
			lastMade.Store(true)
			if stop == nil {
				toggle()
			}
			defer func() { unwatch(); stop() }()
			want := int(value.Load())
			if !eventually(10*time.Second, func() bool { return page.has() == want }) {
				t.Fatalf("seed %d: the page has %d, the last value is %d", seed, page.has(), want)
			}
			asks.Wait()
			time.Sleep(50 * time.Millisecond)
			if got := page.has(); got != want {
				t.Fatalf("seed %d: the page went back to %d from %d", seed, got, want)
			}
			if n := late.Load(); n > 2 {
				t.Errorf("seed %d: %d readings began after the last change", seed, n)
			}
		})
	}
}

// A change told late with an earlier time does not move the last change back.
func TestTheLastChangeNeverMovesBack(t *testing.T) {
	s := New(Options{Demo: true})
	late := time.Now()
	s.Changed(late)
	s.Changed(late.Add(-time.Second))
	if got := s.changedAt.Load(); got != late.UnixNano() {
		t.Errorf("moved back by %v", late.Sub(time.Unix(0, got)))
	}
}

// Under changes that keep coming every one is on its way to the page within the
// running run, a rest as long, one run and 100 ms, whatever else is asked.
func TestSteadyChangesReachThePageInTwoRunsAndARest(t *testing.T) {
	for _, took := range []time.Duration{200 * time.Millisecond, 800 * time.Millisecond} {
		t.Run(took.String(), func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			var others sync.WaitGroup
			defer others.Wait()
			defer cancel()
			for i := range 3 { // other costly questions, asked without end
				others.Add(1)
				go func() {
					defer others.Done()
					for ctx.Err() == nil {
						_, _ = runlimit.Do(ctx, []string{"other", took.String(), fmt.Sprint(i)}, 0, func() ([]byte, error) {
							time.Sleep(100 * time.Millisecond)
							return nil, nil
						})
					}
				}()
			}
			time.Sleep(500 * time.Millisecond)

			var value atomic.Int64
			s := New(Options{Command: []string{"stand-in"}, Interval: time.Hour})
			s.ShareKey([]string{"steady", took.String()})
			s.command = func(context.Context) ([]byte, error) {
				n := value.Load()
				time.Sleep(took)
				return fmt.Appendf(nil, `{"schema":1,"n":%d}`, n), nil
			}
			done := make(chan struct{})
			go func() { s.Run(ctx); close(done) }()
			defer func() { cancel(); <-done }()
			page := &reader{}
			stop := s.Start(page.emit(s))
			defer stop()

			bound := took + max(took, runlimit.Floor) + took + 100*time.Millisecond
			var made []time.Time // the change n was made at made[n-1]
			var worst time.Duration
			seen := 0
			look := func() {
				for has := page.has(); seen < has; seen++ {
					worst = max(worst, time.Since(made[seen]))
				}
			}
			end := time.Now().Add(5 * took)
			for next := time.Now(); time.Now().Before(end) || seen < len(made); time.Sleep(5 * time.Millisecond) {
				if now := time.Now(); now.Before(end) && !now.Before(next) {
					next = now.Add(70 * time.Millisecond)
					made = append(made, now)
					value.Add(1)
					s.Changed(now)
				}
				look()
				if seen < len(made) && time.Since(made[seen]) > 10*time.Second {
					t.Fatalf("change %d never reached the page", seen+1)
				}
			}
			t.Logf("latest of %d changes after %v (bound %v)", len(made), worst, bound)
			if worst > bound {
				t.Errorf("a change took %v to reach the page, at most %v", worst, bound)
			}
		})
	}
}
