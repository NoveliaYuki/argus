// Package growth tells tests whether a reader's time grows in step with its
// input, in a way a busy machine does not upset: a short and a long input are
// read by turns and the fastest run of each counts. Load only ever adds time,
// and the shorter a run the likelier that one of them is not interrupted.
package growth

import "time"

const (
	// Hang ends a measurement early: no more runs are made once even the
	// fastest long run has taken longer.
	Hang = 2 * time.Minute
	// more is how many times the asked turns are made before two runs that
	// are out of bounds are believed.
	more = 5
	// slack is for readings so short that their times are all noise.
	slack = 100 * time.Microsecond
	never = time.Duration(1<<63 - 1)
)

// InStep says that an input 4 times as long took at most 10 times as long:
// reading once is 4 times, reading again for every unit 16.
func InStep(short, long time.Duration) bool { return long <= 10*(short+slack) }

// Timed returns a run that says how long f took.
func Timed(f func()) func() time.Duration {
	return func() time.Duration {
		start := time.Now()
		f()
		return time.Since(start)
	}
}

// Fastest runs short and long by turns and returns the fastest run of each.
// It makes at least the given turns, and up to five times as many while within
// refuses the two. The short one runs in every turn, since a few slow runs of
// it alone would let a quadratic reader pass; the long one, at least once,
// only while the two are out of bounds.
func Fastest(turns int, short, long func() time.Duration, within func(short, long time.Duration) bool) (s, l time.Duration) {
	s, l = never, never
	for i := 0; i < turns || i < more*turns && !within(s, l); i++ {
		s = min(s, short())
		if !within(s, l) {
			l = min(l, long())
		}
		if l != never && l > Hang {
			break
		}
	}
	return s, l
}
