package runlimit

import (
	"context"
	"errors"
	"testing"
	"time"
)

// stopped says whether ctx ends within d.
func stopped(ctx context.Context, d time.Duration) bool {
	select {
	case <-ctx.Done():
		return true
	case <-time.After(d):
		return false
	}
}

// A run that only a gone caller waits for is stopped at once.
func TestARunOnlyAGoneCallerWaitsForIsStopped(t *testing.T) {
	started, seen := make(chan struct{}), make(chan context.Context, 1)
	ctx, cancel := context.WithCancel(context.Background())
	left := make(chan error, 1)
	go func() {
		_, err := DoContext(ctx, []string{"gone", "alone"}, 0, func(rctx context.Context) ([]byte, error) {
			seen <- rctx
			close(started)
			<-rctx.Done()
			return nil, rctx.Err()
		})
		left <- err
	}()
	<-started
	rctx := <-seen
	if stopped(rctx, 100*time.Millisecond) {
		t.Fatal("the run stopped while its caller waited")
	}
	cancel()
	if !stopped(rctx, time.Second) {
		t.Error("the run goes on a second after its only caller left")
	}
	if err := <-left; !errors.Is(err, context.Canceled) {
		t.Errorf("the caller that left got %v", err)
	}
}

// A run that another caller waits for too goes on when one leaves, serves the
// one who stays, and stops when that one leaves.
func TestASharedRunGoesOnUntilItsLastCallerLeaves(t *testing.T) {
	key := []string{"gone", "shared"}
	started, release := make(chan struct{}), make(chan struct{})
	seen := make(chan context.Context, 1)
	run := func(rctx context.Context) ([]byte, error) {
		seen <- rctx
		close(started)
		select {
		case <-release:
			return []byte("answer"), nil
		case <-rctx.Done():
			return nil, rctx.Err()
		}
	}
	first, cancelFirst := context.WithCancel(context.Background())
	firstLeft := make(chan error, 1)
	go func() { _, err := DoContext(first, key, 0, run); firstLeft <- err }()
	<-started
	rctx := <-seen
	// The second caller joins the run that goes on: it started after t.
	second, cancelSecond := context.WithCancel(Since(context.Background(), time.Now().Add(-time.Hour)))
	defer cancelSecond()
	type result struct {
		out []byte
		err error
	}
	secondGot := make(chan result, 1)
	go func() { out, err := DoContext(second, key, 0, run); secondGot <- result{out, err} }()
	time.Sleep(100 * time.Millisecond) // it has joined
	cancelFirst()
	if err := <-firstLeft; !errors.Is(err, context.Canceled) {
		t.Errorf("the first caller got %v", err)
	}
	if stopped(rctx, 200*time.Millisecond) {
		t.Fatal("the run stopped though the second caller waits for it")
	}
	close(release)
	if r := <-secondGot; r.err != nil || string(r.out) != "answer" {
		t.Errorf("the second caller got %q, %v", r.out, r.err)
	}
}

// Nobody is left for a run that waits for its turn: it does not start.
func TestARunNobodyWaitsForAnyMoreDoesNotStart(t *testing.T) {
	key := []string{"gone", "late"}
	hold := make(chan struct{})
	busy := make(chan struct{})
	go func() { // the first run of the key: the second one has to wait for it
		_, _ = DoContext(context.Background(), key, 0, func(context.Context) ([]byte, error) {
			close(busy)
			<-hold
			return nil, nil
		})
	}()
	<-busy
	ctx, cancel := context.WithCancel(context.Background())
	ran := make(chan struct{}, 1)
	left := make(chan error, 1)
	go func() {
		_, err := DoContext(ctx, key, 0, func(context.Context) ([]byte, error) { ran <- struct{}{}; return nil, nil })
		left <- err
	}()
	time.Sleep(100 * time.Millisecond)
	cancel()
	_ = <-left
	close(hold)
	select {
	case <-ran:
		t.Error("a run that nobody waited for started")
	case <-time.After(500 * time.Millisecond):
	}
}
