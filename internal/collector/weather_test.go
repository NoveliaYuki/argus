package collector

import (
	"context"
	"sync"
	"testing"

	"agentmonitor/internal/model"
)

type fakeWeather struct {
	mu    sync.Mutex
	pokes int
}

func (f *fakeWeather) Poke(ctx context.Context) { f.mu.Lock(); f.pokes++; f.mu.Unlock() }
func (f *fakeWeather) Current() *model.Weather {
	return &model.Weather{Label: "Harbourtown", Condition: "rain", Mood: "sad", Day: true, At: start}
}
func (f *fakeWeather) Pokes() int { f.mu.Lock(); defer f.mu.Unlock(); return f.pokes }

// TestWeatherOnlyWhileWatched: the weather mood is asked only on readings
// taken while a page watches (a snapshot for nobody does not count), and
// its result travels in the state.
func TestWeatherOnlyWhileWatched(t *testing.T) {
	w := &fakeWeather{}
	c, _, _ := newTest(t, func(o *Options) { o.Weather = w })
	snap := c.Snapshot(context.Background())
	if w.Pokes() != 0 {
		t.Fatalf("weather asked without a page: %d", w.Pokes())
	}
	if snap.State.Weather == nil || snap.State.Weather.Mood != "sad" {
		t.Fatalf("state weather = %+v", snap.State.Weather)
	}
	sub, _ := c.Subscribe()
	c.tick(context.Background())
	if w.Pokes() != 1 {
		t.Fatalf("weather not asked while watched: %d", w.Pokes())
	}
	sub.Close()
	c.tick(context.Background())
	if w.Pokes() != 1 {
		t.Fatalf("weather asked after the page left: %d", w.Pokes())
	}
}

// TestNoWeatherWhenOff: with the mood off the state carries no weather.
func TestNoWeatherWhenOff(t *testing.T) {
	c, _, _ := newTest(t)
	if w := c.Snapshot(context.Background()).State.Weather; w != nil {
		t.Fatalf("weather while off: %+v", w)
	}
}
