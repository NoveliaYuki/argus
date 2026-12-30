package growth

import (
	"testing"
	"time"
)

// The times here are stated, not slept, so the machine's load is no part of
// these tests.

// run is one of the two sizes, n units long, of a reader that takes each(n)
// times 10 ms, slower by late in its first slowed runs.
type run struct {
	n      int
	each   func(n int) int
	late   time.Duration
	slowed int
	runs   int
}

func (r *run) took() time.Duration {
	r.runs++
	d := time.Duration(r.each(r.n)) * 10 * time.Millisecond
	if r.slowed > 0 {
		r.slowed--
		d += r.late
	}
	return d
}

func linear(n int) int    { return n }
func quadratic(n int) int { return n * n }

func TestALinearReaderPassesOnABusySpell(t *testing.T) {
	short := &run{n: 1, each: linear}
	long := &run{n: 4, each: linear, late: 300 * time.Millisecond, slowed: 12}
	s, l := Fastest(10, short.took, long.took, InStep)
	if !InStep(s, l) || l != 40*time.Millisecond {
		t.Errorf("%v then %v", s, l)
	}
	// The long one is left alone once the two are in step.
	if short.runs != 13 || long.runs != 13 {
		t.Errorf("%d short runs and %d long ones, want 13 of each", short.runs, long.runs)
	}
}

func TestTheLongRunIsSkippedOnceTheTwoAreInStep(t *testing.T) {
	short := &run{n: 1, each: linear}
	long := &run{n: 4, each: linear}
	Fastest(10, short.took, long.took, InStep)
	if short.runs != 10 || long.runs != 1 {
		t.Errorf("%d short runs and %d long ones, want 10 and 1", short.runs, long.runs)
	}
}

// Slow short runs make the two look in step for a while.
func TestAQuadraticReaderFailsAfterSlowShortRuns(t *testing.T) {
	short := &run{n: 1, each: quadratic, late: 80 * time.Millisecond, slowed: 4}
	long := &run{n: 4, each: quadratic}
	if s, l := Fastest(10, short.took, long.took, InStep); InStep(s, l) {
		t.Errorf("a quadratic reader passed: %v then %v", s, l)
	}
	if short.runs != 50 {
		t.Errorf("%d short runs, want 50", short.runs)
	}
}

func TestNoMoreRunsAfterAHang(t *testing.T) {
	short := &run{n: 1, each: linear}
	long := &run{n: 1, each: linear, late: Hang, slowed: 50}
	Fastest(10, short.took, long.took, InStep)
	if long.runs != 1 {
		t.Errorf("%d long runs, want 1", long.runs)
	}
}

func TestTimedRunsWhatItTimes(t *testing.T) {
	runs := 0
	timed := Timed(func() { runs++ })
	if d := timed(); d < 0 || timed() < 0 || runs != 2 {
		t.Errorf("%d runs, the first %v", runs, d)
	}
}
