package entities

import (
	"encoding/json"
	"fmt"
	"math/rand"
	"reflect"
	"testing"
)

var testKinds = []string{KindBot, KindLane, KindTask, KindJob}

// world is a random set of entities: the "document" the delta must follow.
type world map[Key]int

func randomWorld(r *rand.Rand, prev world) world {
	next := world{}
	for k, v := range prev {
		switch r.Intn(10) {
		case 0:
		case 1, 2:
			next[k] = v + 1
		default:
			next[k] = v
		}
	}
	for n := r.Intn(6); n > 0; n-- {
		next[Key{testKinds[r.Intn(len(testKinds))], fmt.Sprintf("x%d", r.Intn(40))}] = r.Intn(5)
	}
	return next
}

func items(w world, made *int) map[Key]Item {
	out := map[Key]Item{}
	for k, v := range w {
		k, v := k, v
		out[k] = Item{FP: uint64(v & 0x7fffffff), Make: func() json.RawMessage {
			*made++
			return json.RawMessage(fmt.Sprintf(`{"v":%d}`, v))
		}}
	}
	return out
}

func docOf(w world, rev uint64) Table {
	t := Table{}
	for k, v := range w {
		t[k] = Record{Kind: k.Kind, ID: k.ID, Rev: rev, Data: json.RawMessage(fmt.Sprintf(`{"v":%d}`, v))}
	}
	return t
}

// same compares tables by content (records keep the rev of their last change).
func same(a, b Table) bool {
	if len(a) != len(b) {
		return false
	}
	for k, r := range a {
		o, ok := b[k]
		if !ok || string(o.Data) != string(r.Data) {
			return false
		}
	}
	return true
}

// A delta applied to the previous picture equals the next full document,
// also when several deltas are merged and when the client asks since a rev.
func TestDeltaAppliedEqualsNextDocument(t *testing.T) {
	for seed := int64(1); seed <= 200; seed++ {
		r := rand.New(rand.NewSource(seed))
		l := NewLedger()
		cur := world{}
		client := Table{}
		var rev uint64
		var behind Table // a client that asks only now and then
		behindRev := uint64(0)
		for step := 0; step < 30; step++ {
			cur = randomWorld(r, cur)
			rev++
			made := 0
			d := l.Update(testKinds, items(cur, &made), rev)
			client.Apply(d)
			if !same(client, docOf(cur, rev)) {
				t.Fatalf("seed %d step %d: delta applied differs from the document", seed, step)
			}
			if got := l.Len(); got != len(cur) {
				t.Fatalf("seed %d: ledger holds %d, want %d", seed, got, len(cur))
			}
			if step%7 == 6 {
				if behind == nil {
					behind = Table{}
				}
				behind.Apply(l.Since(behindRev))
				behindRev = l.Rev()
				if !same(behind, docOf(cur, rev)) {
					t.Fatalf("seed %d step %d: since answer differs from the document", seed, step)
				}
			}
		}
		full := Table{}
		full.Apply(l.Since(0))
		if !same(full, docOf(cur, rev)) {
			t.Fatalf("seed %d: full answer differs", seed)
		}
	}
}

func TestUnchangedEntitiesCostNothing(t *testing.T) {
	l := NewLedger()
	w := world{{KindBot, "a"}: 1, {KindBot, "b"}: 1, {KindJob, "J-1"}: 1}
	made := 0
	l.Update(testKinds, items(w, &made), 1)
	if made != 3 {
		t.Fatalf("first reading made %d records, want 3", made)
	}
	made = 0
	if d := l.Update(testKinds, items(w, &made), 2); !d.Empty() || made != 0 || l.Rev() != 1 {
		t.Fatalf("unchanged reading: delta %+v, made %d, rev %d", d, made, l.Rev())
	}
	w[Key{KindBot, "b"}] = 2
	d := l.Update(testKinds, items(w, &made), 3)
	if made != 1 || len(d.Upsert) != 1 || d.Upsert[0].Rev != 3 || l.Rev() != 3 {
		t.Fatalf("one change: delta %+v, made %d", d, made)
	}
}

func TestOtherKindsAreLeftAlone(t *testing.T) {
	l := NewLedger()
	made := 0
	l.Update([]string{KindBot}, items(world{{KindBot, "a"}: 1}, &made), 1)
	l.Update([]string{KindJob}, items(world{{KindJob, "J-1"}: 1}, &made), 2)
	if l.Len() != 2 {
		t.Fatalf("a reading of one kind removed the other: %d records", l.Len())
	}
	d := l.Update([]string{KindJob}, items(world{}, &made), 3)
	if len(d.Remove) != 1 || d.Remove[0] != (Key{KindJob, "J-1"}) || l.Len() != 1 {
		t.Fatalf("job not removed alone: %+v", d)
	}
}

func TestSinceTooOldGivesFullAndFutureToo(t *testing.T) {
	l := NewLedger()
	made := 0
	for rev := uint64(1); rev <= maxDeltas+10; rev++ {
		l.Update(testKinds, items(world{{KindBot, "a"}: int(rev)}, &made), rev)
	}
	if d := l.Since(2); !d.Full || len(d.Upsert) != 1 {
		t.Fatalf("too old: %+v", d)
	}
	if d := l.Since(l.Rev() - 1); d.Full || len(d.Upsert) != 1 {
		t.Fatalf("recent: %+v", d)
	}
	if d := l.Since(l.Rev()); d.Full || !d.Empty() {
		t.Fatalf("same rev: %+v", d)
	}
	if d := l.Since(l.Rev() + 5); !d.Full {
		t.Fatalf("future rev (server restarted) must give the full table: %+v", d)
	}
}

func TestMergeDropsWhatLaterDeltaRemovesAndKeepsFull(t *testing.T) {
	k := Key{KindTask, "T-1"}
	a := Delta{Rev: 1, Upsert: []Record{{Kind: k.Kind, ID: k.ID, Rev: 1, Data: json.RawMessage(`1`)}}, Remove: []Key{}}
	b := Delta{Rev: 2, Upsert: []Record{}, Remove: []Key{k}}
	m := Merge(a, b)
	if len(m.Upsert) != 0 || !reflect.DeepEqual(m.Remove, []Key{k}) || m.Rev != 2 {
		t.Fatalf("upsert then remove: %+v", m)
	}
	full := Delta{Rev: 3, Full: true, Upsert: a.Upsert, Remove: []Key{}}
	if m := Merge(full, b); !m.Full || len(m.Upsert) != 0 || len(m.Remove) != 0 {
		t.Fatalf("full then remove: %+v", m)
	}
	if m := Merge(a, full); !m.Full || m.Rev != 3 {
		t.Fatalf("anything then full: %+v", m)
	}
}

func TestApplyKeepsNewerRecord(t *testing.T) {
	k := Key{KindBot, "a"}
	tb := Table{k: {Kind: k.Kind, ID: k.ID, Rev: 9, Data: json.RawMessage(`9`)}}
	tb.Apply(Delta{Upsert: []Record{{Kind: k.Kind, ID: k.ID, Rev: 4, Data: json.RawMessage(`4`)}}})
	if string(tb[k].Data) != "9" {
		t.Fatalf("an older upsert replaced a newer record: %s", tb[k].Data)
	}
}
