package server

import (
	"strings"
	"testing"
	"time"
)

var t0 = time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)

func names(ms []string) string { return "[" + strings.Join(ms, " ") + "]" }

func eventsOf(b *batcher, now time.Time) []string {
	var out []string
	for _, m := range b.flush(now) {
		out = append(out, m.Event)
	}
	return out
}

// The first message after a quiet moment is written after the gather only.
func TestBatcherFirstMessageWaitsOnlyTheGather(t *testing.T) {
	var b batcher
	due, changed := b.add(msg("state", `{}`), t0)
	if !changed || !due.Equal(t0.Add(coalesceGather)) {
		t.Fatalf("due %v changed %v, want the gather after the message", due.Sub(t0), changed)
	}
}

// A stamp after another kind's write is due after the gather, not after the
// spacing of that write: the clock is moved by hand, no wall time is read.
func TestStampAfterAnotherKindIsNotHeldBack(t *testing.T) {
	var b batcher
	b.add(msg("pipeline", `{}`), t0)
	flushAt := t0.Add(coalesceGather)
	if got := eventsOf(&b, flushAt); names(got) != "[pipeline]" {
		t.Fatalf("first write %v", got)
	}
	// Well inside the spacing of that write.
	at := flushAt.Add(25 * time.Millisecond)
	due, changed := b.add(msg("work", `{}`), at)
	if !changed || !due.Equal(at.Add(coalesceGather)) {
		t.Fatalf("work due %v after it was published, want the gather %v (spacing %v)", due.Sub(at), coalesceGather, coalesceWindow)
	}
	if got := eventsOf(&b, due); names(got) != "[work]" {
		t.Errorf("second write %v", got)
	}
}

// A message that is no stamp waits for the spacing of the last write.
func TestBatcherOtherKindWaitsForTheSpacing(t *testing.T) {
	var b batcher
	b.add(msg("state", `{}`), t0)
	flushAt := t0.Add(coalesceGather)
	b.flush(flushAt)
	at := flushAt.Add(20 * time.Millisecond)
	due, changed := b.add(msg("state", `{}`), at)
	if !changed || !due.Equal(flushAt.Add(coalesceWindow)) {
		t.Fatalf("state due %v, want %v after the last write", due.Sub(flushAt), coalesceWindow)
	}
	// A second one joins the same write: the time does not move.
	due2, changed := b.add(msg("heartbeat", `{}`), at.Add(10*time.Millisecond))
	if changed || !due2.Equal(due) {
		t.Errorf("second message moved the write: %v changed %v", due2.Sub(flushAt), changed)
	}
}

// A stamp that comes while a spaced write waits pulls the whole write forward
// to the gather; the other kinds go out with it.
func TestBatcherStampPullsAWaitingWriteForward(t *testing.T) {
	var b batcher
	b.add(msg("state", `{}`), t0)
	flushAt := t0.Add(coalesceGather)
	b.flush(flushAt)
	at := flushAt.Add(20 * time.Millisecond)
	b.add(msg("board", `{}`), at)
	due, changed := b.add(msg("usage", `{}`), at.Add(time.Millisecond))
	want := at.Add(time.Millisecond + coalesceGather)
	if !changed || !due.Equal(want) {
		t.Fatalf("due %v changed %v, want the gather after the stamp", due, changed)
	}
	if got := eventsOf(&b, due); names(got) != "[board usage]" {
		t.Errorf("write %v, want both kinds in one", got)
	}
}

// Every pushed kind that arrives within the gather goes out in one write.
func TestEveryPushedKindGoesOutTogether(t *testing.T) {
	var b batcher
	var last time.Time
	for i, ev := range []string{"memory", "usage", "system", "work", "pipeline"} {
		now := t0.Add(time.Duration(i) * 100 * time.Microsecond)
		due, changed := b.add(msg(ev, `{}`), now)
		if i == 0 && !changed {
			t.Fatal("first stamp did not schedule a write")
		}
		if i > 0 && (changed || !due.Equal(last)) {
			t.Fatalf("%s moved the write to %v", ev, due.Sub(t0))
		}
		last = due
	}
	if got := eventsOf(&b, last); len(got) != 5 {
		t.Errorf("one write carried %v, want one frame per kind", got)
	}
}

// After a flush with nothing waiting a later message starts again from the gather
// or the spacing, never from a stale schedule.
func TestBatcherFlushResetsTheSchedule(t *testing.T) {
	var b batcher
	b.add(msg("work", `{}`), t0)
	b.flush(t0.Add(coalesceGather))
	if !b.due.IsZero() || b.quick {
		t.Fatalf("schedule left behind: %v %v", b.due, b.quick)
	}
	later := t0.Add(time.Hour)
	due, changed := b.add(msg("state", `{}`), later)
	if !changed || !due.Equal(later.Add(coalesceGather)) {
		t.Errorf("after a quiet hour due %v, want the gather", due.Sub(later))
	}
}
