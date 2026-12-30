package usagesys

import (
	"context"
	"fmt"
	"math/rand/v2"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"agentmonitor/internal/runlimit"
)

// A question answered on request: changes at random moments stamp it, during a
// reading and during a rest too, streams come and go, and the page that asks on
// each stamp, one request at a time, ends with the last value. No reading is
// made without a request.
func TestTheLastStampIsAlwaysAnswered(t *testing.T) {
	for round := range 6 {
		t.Run(fmt.Sprint(round), func(t *testing.T) {
			t.Parallel()
			seed := rand.Uint64()
			rnd := rand.New(rand.NewPCG(seed, 1))
			key := []string{"random", fmt.Sprint(seed)}
			var kept cached[int]
			var value, changed, asks, runs atomic.Int64
			ask := func() int {
				asks.Add(1)
				return kept.get(time.Now(), time.Hour, func(started func(time.Time)) int {
					shared := runlimit.Since(context.Background(), time.Unix(0, changed.Load()))
					b, _ := runlimit.Do(runlimit.OnStart(shared, started), key, 0, func() ([]byte, error) {
						runs.Add(1)
						n := value.Load()
						time.Sleep(time.Duration(rand.IntN(15)) * time.Millisecond)
						return []byte(strconv.FormatInt(n, 10)), nil
					})
					n, _ := strconv.Atoi(string(b))
					return n
				})
			}
			var page atomic.Int64
			stamp := make(chan struct{}, 1) // one more request after the one going
			var wg sync.WaitGroup
			wg.Add(1)
			go func() {
				defer wg.Done()
				for range stamp {
					page.Store(int64(ask()))
				}
			}()
			say := func() {
				select {
				case stamp <- struct{}{}:
				default:
				}
			}
			open := false
			change := func() {
				value.Add(1)
				if open { // the files are watched only while a stream is held
					changed.Store(time.Now().UnixNano())
					kept.drop()
					say()
				}
			}
			toggle := func() {
				if open = !open; open {
					// What changed meanwhile is unknown: a new stream asks, and
					// the kept answer is not older than its own time to live.
					changed.Store(time.Now().UnixNano())
					kept.drop()
					say()
				}
			}
			toggle()
			for range 40 {
				time.Sleep(time.Duration(rnd.IntN(20)) * time.Millisecond)
				if rnd.IntN(5) == 0 {
					toggle()
				} else {
					change()
				}
			}
			change()
			if !open {
				toggle()
			}
			want := value.Load()
			for end := time.Now().Add(10 * time.Second); page.Load() != want && time.Now().Before(end); {
				time.Sleep(5 * time.Millisecond)
			}
			close(stamp)
			wg.Wait()
			if got := page.Load(); got != want {
				t.Fatalf("seed %d: the page has %d, the last value is %d", seed, got, want)
			}
			if runs.Load() > asks.Load() {
				t.Errorf("seed %d: %d readings for %d requests", seed, runs.Load(), asks.Load())
			}
		})
	}
}
