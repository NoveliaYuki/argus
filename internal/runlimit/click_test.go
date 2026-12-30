package runlimit

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"
)

// gauge counts the runs at once.
type gauge struct {
	mu        sync.Mutex
	now, most int
}

func (g *gauge) run(d time.Duration, hold <-chan struct{}) func() ([]byte, error) {
	return func() ([]byte, error) {
		g.mu.Lock()
		g.now++
		g.most = max(g.most, g.now)
		g.mu.Unlock()
		if hold != nil {
			<-hold
		}
		time.Sleep(d)
		g.mu.Lock()
		g.now--
		g.mu.Unlock()
		return nil, nil
	}
}

func (g *gauge) running() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.now
}

// slowBackground asks more slow questions than there are places, and returns
// once as many run as ever will before release is closed.
func slowBackground(t *testing.T, g *gauge, name string, release <-chan struct{}) *sync.WaitGroup {
	t.Helper()
	var wg sync.WaitGroup
	for i := range Most + 2 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = Do(context.Background(), []string{name, fmt.Sprint(i)}, 0, g.run(0, release))
		}()
	}
	for deadline := time.Now().Add(2 * time.Second); g.running() < Most-1; time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("%d background runs, want %d", g.running(), Most-1)
		}
	}
	time.Sleep(50 * time.Millisecond) // one more would have started by now
	return &wg
}

// The background holds all it may; what the reader clicked starts at once,
// and the background runs that waited run once the slow ones end.
func TestAClickStartsWhileSlowBackgroundRunsHoldTheirPlaces(t *testing.T) {
	var g gauge
	release := make(chan struct{})
	wg := slowBackground(t, &g, "slow", release)
	if n := g.running(); n != Most-1 {
		t.Errorf("%d background runs at once, want %d", n, Most-1)
	}
	key := []string{"clicked while full"}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	Click(key)
	start := time.Now()
	var began time.Duration
	_, err := Do(ctx, key, 0, func() ([]byte, error) {
		began = time.Since(start)
		return g.run(0, nil)()
	})
	if err != nil || began > 200*time.Millisecond {
		t.Errorf("the clicked run started after %v, %v", began, err)
	}
	close(release)
	wg.Wait() // every background question had its turn
	if g.most != Most {
		t.Errorf("%d runs at once, want %d", g.most, Most)
	}
}

// A run that waits already for a place is moved up by a click.
func TestAClickMovesAWaitingQuestionUp(t *testing.T) {
	var g gauge
	release := make(chan struct{})
	wg := slowBackground(t, &g, "held", release)
	key := []string{"waiting already"}
	ran := make(chan struct{})
	wg.Add(1)
	go func() {
		defer wg.Done()
		_, _ = Do(context.Background(), key, 0, func() ([]byte, error) {
			close(ran)
			return g.run(0, nil)()
		})
	}()
	select {
	case <-ran:
		t.Error("ran without a place")
	case <-time.After(50 * time.Millisecond):
	}
	Click(key)
	select {
	case <-ran:
	case <-time.After(time.Second):
		t.Error("the clicked question still waits")
	}
	close(release)
	wg.Wait()
}

// The rest of a clicked question does not grow with what else is asked, and a
// run that nobody clicked for rests as before.
func TestAClickedQuestionRestsOnlyFloor(t *testing.T) {
	mu.Lock()
	asked = map[string]*question{}
	mu.Unlock()
	var l, around log
	for _, k := range []string{"a", "b", "c", "d", "e"} {
		ask(k, &around, 60*time.Millisecond)
	}
	ask("again", &l, 150*time.Millisecond)
	Click([]string{"again"})
	ask("again", &l, 0)
	if d := l.starts[1].Sub(l.stops[0]); d < Floor || d > Floor+200*time.Millisecond {
		t.Errorf("a clicked question rested %v, want about %v", d, Floor)
	}
	ask("again", &l, 100*time.Millisecond)
	ask("again", &l, 0)
	if d := l.starts[3].Sub(l.stops[2]); d < time.Second {
		t.Errorf("the next run nobody clicked for rested only %v", d)
	}
}

// Many clicks and background questions together: never more than Most at
// once, and each of both has its run.
func TestClicksAndBackgroundStayWithinMost(t *testing.T) {
	var g gauge
	var wg sync.WaitGroup
	for i := range 12 {
		for _, kind := range []string{"behind", "reader"} {
			key := []string{"mixed", kind, fmt.Sprint(i)}
			if kind == "reader" {
				Click(key)
			}
			wg.Add(1)
			go func() {
				defer wg.Done()
				if _, err := Do(context.Background(), key, 5*time.Second, g.run(10*time.Millisecond, nil)); err != nil {
					t.Errorf("%v: %v", key, err)
				}
			}()
		}
	}
	wg.Wait()
	if g.most > Most {
		t.Errorf("%d runs at once, want at most %d", g.most, Most)
	}
}

// When a clicked run waiting for its turn is abandoned before it starts, the
// click flag is cleared so the entry can be forgotten and a later background
// run does not inherit it.
func TestAnAbandonedClickedFlightClearsClicked(t *testing.T) {
	key := []string{"clicked", "abandoned"}
	k := key[0] + "\x00" + key[1]
	started, hold := make(chan struct{}), make(chan struct{})
	firstDone := make(chan struct{})
	go func() {
		defer close(firstDone)
		_, _ = DoContext(context.Background(), key, 0, func(context.Context) ([]byte, error) {
			close(started)
			<-hold
			return nil, nil
		})
	}()
	<-started

	Click(key)
	ctx, cancel := context.WithCancel(context.Background())
	left := make(chan error, 1)
	go func() {
		_, err := DoContext(ctx, key, 0, func(context.Context) ([]byte, error) { return nil, nil })
		left <- err
	}()
	for deadline := time.Now().Add(time.Second); ; time.Sleep(time.Millisecond) {
		mu.Lock()
		q := asked[k]
		waiting := q != nil && q.next != nil
		mu.Unlock()
		if waiting {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("second flight never queued")
		}
	}

	cancel()
	if err := <-left; err == nil {
		t.Fatal("cancelled waiter returned nil")
	}
	close(hold)
	<-firstDone

	mu.Lock()
	stale := asked[k] != nil && asked[k].clicked
	mu.Unlock()
	if stale {
		t.Error("clicked remained set after the waiting flight was abandoned")
	}

	// A later background request for the same key must not inherit the click
	// and take the kept place while slow background runs fill their places.
	var g gauge
	release := make(chan struct{})
	wg := slowBackground(t, &g, "after-abandon", release)
	ran := make(chan struct{})
	wg.Add(1)
	go func() {
		defer wg.Done()
		_, _ = Do(context.Background(), key, 0, func() ([]byte, error) {
			close(ran)
			return g.run(0, nil)()
		})
	}()
	select {
	case <-ran:
		t.Error("background run took the kept place via a stale click")
	case <-time.After(100 * time.Millisecond):
	}
	close(release)
	wg.Wait()
}
