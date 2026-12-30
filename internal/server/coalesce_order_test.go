package server

import (
	"encoding/json"
	"fmt"
	"math/rand"
	"sort"
	"testing"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/entities"
)

// kindBody is a payload every merge function accepts, for each kind.
func kindBody(event string, n uint64) string {
	switch event {
	case collector.EventActivity:
		return fmt.Sprintf(`{"events":[{"id":"e%d"}]}`, n)
	case collector.EventBoardAct:
		return fmt.Sprintf(`{"writes":[{"n":%d}],"reads":[]}`, n)
	case collector.EventEntities:
		// One upsert and one remove per step, with ids of their own, so a merge
		// joins real records and none of them cancels another.
		return fmt.Sprintf(`{"prev":%d,"upsert":[{"kind":"job","id":"J-%d","rev":%d,"data":{"job":"J-%d"}}],`+
			`"remove":[{"kind":"task","id":"T-%d"}]}`, n-1, n, n, n, n)
	}
	return fmt.Sprintf(`{"n":%d}`, n)
}

var everyKind = []string{
	collector.EventSnapshot, collector.EventState, collector.EventBoard, collector.EventSuites,
	collector.EventHeartbeat, collector.EventWork, collector.EventPipeline, collector.EventMemory,
	collector.EventUsage, collector.EventSystem, collector.EventActivity, collector.EventBoardAct,
	collector.EventEntities,
}

func revMsg(event string, rev uint64) collector.Message {
	return collector.Message{Event: event, Data: []byte(kindBody(event, rev)), Rev: rev}
}

func strictlyIncreasing(t *testing.T, ms []collector.Message, after uint64) uint64 {
	t.Helper()
	for _, m := range ms {
		if m.Rev <= after {
			t.Fatalf("rev %d (%s) written after rev %d: %v", m.Rev, m.Event, after, events(t, ms))
		}
		after = m.Rev
	}
	return after
}

// A merged message takes the newest rev, so it must not stay ahead of an
// older message of another kind.
func TestCoalesceMergedMessageDoesNotPassAnOlderRev(t *testing.T) {
	for _, kind := range []string{collector.EventActivity, collector.EventBoardAct, collector.EventEntities} {
		var c coalescer
		c.add(revMsg(kind, 1))
		c.add(revMsg(collector.EventState, 2))
		c.add(revMsg(kind, 3))
		got := c.take()
		strictlyIncreasing(t, got, 0)
		if len(got) != 2 || got[1].Event != kind || got[1].Rev != 3 {
			t.Fatalf("%s: merged message should come last with rev 3: %v", kind, events(t, got))
		}
	}
}

// Two entities deltas around another message merge into one at the end: it
// keeps the newest rev and every upsert and remove of both.
func TestCoalesceMergedEntitiesKeepTheNewestRevAndAllRecords(t *testing.T) {
	var c coalescer
	c.add(revMsg(collector.EventEntities, 1))
	c.add(revMsg(collector.EventState, 2))
	c.add(revMsg(collector.EventEntities, 3))
	c.add(revMsg(collector.EventEntities, 4))
	got := c.take()
	strictlyIncreasing(t, got, 0)
	if len(got) != 2 || got[0].Event != collector.EventState || got[1].Event != collector.EventEntities {
		t.Fatalf("got %v", events(t, got))
	}
	if got[1].Rev != 4 {
		t.Fatalf("merged rev = %d, want 4", got[1].Rev)
	}
	var d entities.Delta
	if err := json.Unmarshal(got[1].Data, &d); err != nil {
		t.Fatal(err)
	}
	if d.Prev != 0 {
		t.Fatalf("merged prev = %d, want that of the first (0)", d.Prev)
	}
	var up, gone []string
	for _, r := range d.Upsert {
		up = append(up, r.ID)
	}
	for _, k := range d.Remove {
		gone = append(gone, k.ID)
	}
	sort.Strings(gone)
	if fmt.Sprint(up) != "[J-1 J-3 J-4]" || fmt.Sprint(gone) != "[T-1 T-3 T-4]" {
		t.Fatalf("records after the merge: upsert %v remove %v", up, gone)
	}
}

// The entities deltas that wait ahead of a snapshot are older than it; a
// delta that arrives after it joins them and goes behind it.
func TestCoalesceEntitiesAfterSnapshotGoBehindIt(t *testing.T) {
	var c coalescer
	c.add(revMsg(collector.EventEntities, 1))
	c.add(revMsg(collector.EventSnapshot, 2))
	c.add(revMsg(collector.EventEntities, 3))
	got := c.take()
	strictlyIncreasing(t, got, 0)
	if len(got) != 2 || got[0].Event != collector.EventSnapshot || got[1].Event != collector.EventEntities {
		t.Fatalf("got %v", events(t, got))
	}
}

// Bursts that interleave every kind and merge again and again: whatever
// leaves in a write is in rev order, across writes too, and the last state of
// each kind arrives.
func TestCoalesceBurstsKeepRevsIncreasingOnTheWire(t *testing.T) {
	for seed := int64(1); seed <= 40; seed++ {
		rng := rand.New(rand.NewSource(seed))
		var bt batcher
		now := time.Unix(1_700_000_000, 0)
		var rev, wire uint64
		lastRev := map[string]uint64{}
		sent := map[string]uint64{}
		flush := func() {
			now = now.Add(coalesceWindow)
			ms := bt.flush(now)
			wire = strictlyIncreasing(t, ms, wire)
			for _, m := range ms {
				sent[m.Event] = m.Rev
			}
		}
		for step := 0; step < 400; step++ {
			rev++
			kind := everyKind[rng.Intn(len(everyKind))]
			bt.add(revMsg(kind, rev), now)
			lastRev[kind] = rev
			now = now.Add(time.Duration(rng.Intn(4)) * time.Millisecond)
			if rng.Intn(9) == 0 {
				flush()
			}
		}
		flush()
		for kind, r := range lastRev {
			if kind == collector.EventHeartbeat {
				continue // dropped when a state or a snapshot refreshes what it says
			}
			if kind != collector.EventEntities && !pushed(kind) && kind != collector.EventSnapshot && lastRev[collector.EventSnapshot] > r {
				continue // a later snapshot is the whole picture
			}
			if sent[kind] != r {
				t.Fatalf("seed %d: last %s reached the wire as rev %d, want %d", seed, kind, sent[kind], r)
			}
		}
	}
}
