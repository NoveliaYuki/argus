package server

import (
	"time"

	"agentmonitor/internal/collector"
)

// batcher decides when the messages that wait on one stream connection are
// written. It holds no timer and reads no clock: every call is given the
// current time, so the stream loop runs it with the wall clock and a test
// runs it with a time it advances by hand.
type batcher struct {
	co        coalescer
	lastFlush time.Time
	due       time.Time // when the waiting messages go out; zero: nothing is scheduled
	quick     bool      // due was set for the gather only
}

// add folds m into what waits at time now and returns when the write is due
// and whether that time changed (the caller then re-arms its timer).
//
// A pushed stamp (work, pipeline, ...) is small and rare: it never waits
// behind the spacing of another kind's write, only for the gather. Everything
// else that waits goes out in the same write.
func (b *batcher) add(m collector.Message, now time.Time) (time.Time, bool) {
	b.co.add(m)
	d := coalesceGather
	stamp := b.co.hasStamp()
	if !stamp {
		if !b.due.IsZero() {
			return b.due, false
		}
		if wait := coalesceWindow - now.Sub(b.lastFlush); wait > d {
			d = wait
		}
	} else if b.quick && !b.due.IsZero() {
		return b.due, false
	}
	b.quick = stamp
	b.due = now.Add(d)
	return b.due, true
}

// flush is called when the scheduled time has come (at time now): it returns
// what waits and starts the spacing.
func (b *batcher) flush(now time.Time) []collector.Message {
	b.due, b.quick = time.Time{}, false
	b.lastFlush = now
	return b.co.take()
}
