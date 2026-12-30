package runlimit

import (
	"context"
	"errors"
	"slices"
	"sync"
	"testing"
	"time"
)

type log struct {
	mu            sync.Mutex
	starts, stops []time.Time
}

func (l *log) run(d time.Duration) func() ([]byte, error) {
	return func() ([]byte, error) {
		l.mu.Lock()
		l.starts = append(l.starts, time.Now())
		l.mu.Unlock()
		time.Sleep(d)
		l.mu.Lock()
		l.stops = append(l.stops, time.Now())
		l.mu.Unlock()
		return []byte("x"), nil
	}
}

func ask(key string, l *log, d time.Duration) {
	_, _ = Do(context.Background(), []string{key}, 0, l.run(d))
}

func TestFromQuietAtOnceThenRestsFourTimesTheRun(t *testing.T) {
	var l log
	start := time.Now()
	ask("paced", &l, 100*time.Millisecond)
	if d := l.starts[0].Sub(start); d > 50*time.Millisecond {
		t.Errorf("from quiet the run started after %v", d)
	}
	ask("paced", &l, 100*time.Millisecond)
	if d := l.starts[1].Sub(l.stops[0]); d < 400*time.Millisecond {
		t.Errorf("rest of %v after a run of 100 ms", d)
	}
	var fast log
	ask("fast", &fast, 0)
	ask("fast", &fast, 0)
	if d := fast.starts[1].Sub(fast.stops[0]); d < Floor {
		t.Errorf("rest of %v after a fast run", d)
	}
}

// Those who ask while a run rests share the next one, which is always made.
func TestAsksBeforeTheStartShareOneRun(t *testing.T) {
	var l log
	ask("shared", &l, 0)
	var wg sync.WaitGroup
	for range 10 {
		wg.Add(1)
		go func() { defer wg.Done(); ask("shared", &l, 0) }()
	}
	wg.Wait()
	if len(l.starts) != 2 {
		t.Errorf("%d runs, want 2", len(l.starts))
	}
}

func TestARunThatIsGoingIsJoinedOnlyWhenItSawTheChange(t *testing.T) {
	var l log
	before := time.Now()
	done := make(chan struct{})
	go func() { defer close(done); ask("going", &l, 200*time.Millisecond) }()
	time.Sleep(50 * time.Millisecond)
	_, _ = Do(Since(context.Background(), before), []string{"going"}, 0, l.run(0))
	if len(l.starts) != 1 {
		t.Fatalf("%d runs, want the one that was going", len(l.starts))
	}
	<-done
	done = make(chan struct{})
	go func() { defer close(done); ask("going", &l, 200*time.Millisecond) }()
	for { // until it has started
		l.mu.Lock()
		n := len(l.starts)
		l.mu.Unlock()
		if n == 2 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	_, _ = Do(Since(context.Background(), time.Now()), []string{"going"}, 0, l.run(0))
	<-done
	if len(l.starts) != 3 {
		t.Errorf("%d runs: a change after the start needs a run of its own", len(l.starts))
	}
}

func TestNobodyLeftNothingRunsAndHurryEndsTheRest(t *testing.T) {
	var l log
	ask("left", &l, 100*time.Millisecond)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	_, _ = Do(ctx, []string{"left"}, 0, l.run(0))
	time.Sleep(600 * time.Millisecond)
	l.mu.Lock()
	n := len(l.starts)
	l.mu.Unlock()
	if n != 1 {
		t.Errorf("%d runs, want 1: nobody waited for the second", n)
	}
	ask("hurried", &l, 200*time.Millisecond)
	start := time.Now()
	go func() { time.Sleep(20 * time.Millisecond); Hurry() }()
	ask("hurried", &l, 0)
	if d := time.Since(start); d > 300*time.Millisecond {
		t.Errorf("after Hurry the run still took %v", d)
	}
}

func TestARunIsSharedOnlyInTheSameEnvironment(t *testing.T) {
	a := Key([]string{"HOME=/h", "ASYS_HOME=/a"}, "asys", "status")
	if !slices.Equal(a, Key([]string{"ASYS_HOME=/a", "HOME=/h"}, "asys", "status")) {
		t.Error("the order of the environment counts")
	}
	for _, env := range [][]string{{"HOME=/h", "ASYS_HOME=/b"}, {"HOME=/i", "ASYS_HOME=/a"}, {"HOME=/h"}} {
		if slices.Equal(a, Key(env, "asys", "status")) {
			t.Errorf("%v shares the run", env)
		}
	}
}

// hold takes every place, the kept one by a click, until release is closed.
func hold(name string, release <-chan struct{}, wg *sync.WaitGroup) {
	for i := range Most {
		key := []string{name, "abcdefghij"[i : i+1]}
		if i == Most-1 {
			Click(key)
		}
		started := make(chan struct{})
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = Do(context.Background(), key, 0, func() ([]byte, error) {
				close(started)
				<-release
				return nil, nil
			})
		}()
		<-started
	}
}

func TestNoPlaceWithinTheWaitIsBusy(t *testing.T) {
	release := make(chan struct{})
	var wg sync.WaitGroup
	hold("holds", release, &wg)
	_, err := Do(context.Background(), []string{"waits"}, 50*time.Millisecond, func() ([]byte, error) {
		t.Error("ran without a place")
		return nil, nil
	})
	close(release)
	wg.Wait()
	if !errors.Is(err, ErrBusy) {
		t.Errorf("error %v, want ErrBusy", err)
	}
}

// With four costly questions repeating each rests eight times its run.
func TestMoreThanTwoRepeatingQuestionsRestLonger(t *testing.T) {
	mu.Lock()
	asked = map[string]*question{}
	mu.Unlock()
	var l, others log
	for _, k := range []string{"one", "two", "three"} {
		ask(k, &others, 60*time.Millisecond)
	}
	ask("fourth", &l, 100*time.Millisecond)
	ask("fourth", &l, 0)
	if d := l.starts[1].Sub(l.stops[0]); d < 800*time.Millisecond {
		t.Errorf("rest of %v after a run of 100 ms among four", d)
	}
}

func TestHurryEndsTheRestAfterARunThatIsGoing(t *testing.T) {
	started := make(chan struct{})
	done := make(chan struct{})
	go func() {
		defer close(done)
		_, _ = Do(context.Background(), []string{"going on"}, 0, func() ([]byte, error) {
			close(started)
			time.Sleep(200 * time.Millisecond)
			return nil, nil
		})
	}()
	<-started
	Hurry()
	<-done
	start := time.Now()
	var l log
	ask("going on", &l, 0)
	if d := time.Since(start); d > 200*time.Millisecond {
		t.Errorf("the next run waited %v", d)
	}
}

// The first question runs while the others hold every place, also when its run
// was waiting for one before it was asked as the first.
func TestTheFirstQuestionWaitsForNoPlace(t *testing.T) {
	release := make(chan struct{})
	var wg sync.WaitGroup
	hold("full", release, &wg)
	defer wg.Wait()
	defer close(release)
	var l log
	wg.Add(1)
	go func() { defer wg.Done(); ask("feed", &l, 0) }()
	time.Sleep(50 * time.Millisecond)
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if _, err := Do(First(ctx), []string{"feed"}, 0, l.run(0)); err != nil {
		t.Errorf("the first question waited: %v", err)
	}
}
