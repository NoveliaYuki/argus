// Package entities is the record table behind the stream's "entities" event
// and GET /api/state?since=<rev>: every bot, lane, task and job (and the
// state's remaining parts) is one record with the server rev of its last
// change, so a client that holds the table at one rev can follow it with
// small deltas instead of whole documents.
package entities

import (
	"encoding/json"
	"sort"
)

// Kinds of records.
const (
	KindBot  = "bot"
	KindLane = "lane"
	KindTask = "task"
	KindJob  = "job"
	// KindMeta holds the parts of the state that are not about one bot
	// (notices, counts, links, sources, weather, live); its id is "state".
	KindMeta = "meta"
	// KindPipeline holds the pipeline's own parts (counts, edges, source,
	// schema) and the lane names in the server's order; its id is PipelineID.
	KindPipeline = "pipeline"
)

// PipelineID is the id of the one pipeline record.
const PipelineID = "pipeline"

// Key names one record.
type Key struct {
	Kind string `json:"kind"`
	ID   string `json:"id"`
}

// Record is one entity at the rev of its last change.
type Record struct {
	Kind string          `json:"kind"`
	ID   string          `json:"id"`
	Rev  uint64          `json:"rev"`
	Data json.RawMessage `json:"data"`
}

// Key is the record's key.
func (r Record) Key() Key { return Key{r.Kind, r.ID} }

// Delta is what changed between two revs. Rev is the server rev of the
// change (the stream and the HTTP answer carry it as "rev" through the
// stamp, so it is not a field of the JSON body). Full marks a delta that
// replaces the whole table: a client drops what it holds first.
//
// Prev is the rev of the table this delta applies to: the rev of the
// delta before it. Revs of the stream are shared with other messages, so two
// deltas are consecutive when the Prev of the second is the Rev of the first,
// and a client that holds a lower rev than Prev has missed one. A full delta
// has Prev 0.
type Delta struct {
	Rev    uint64   `json:"-"`
	Prev   uint64   `json:"prev"`
	Full   bool     `json:"full,omitempty"`
	Upsert []Record `json:"upsert"`
	Remove []Key    `json:"remove"`
}

// Empty tells whether the delta changes nothing.
func (d Delta) Empty() bool { return !d.Full && len(d.Upsert) == 0 && len(d.Remove) == 0 }

// Item is one entity of a new reading. FP changes whenever the record
// changes (a counter or a hash that leaves out the clocks); Make builds the
// JSON of the data and runs only for a changed record, so an unchanged
// entity costs one comparison. A reading that already holds the JSON sets
// Data instead of Make.
type Item struct {
	FP   uint64
	Data json.RawMessage
	Make func() json.RawMessage
}

// Table is a client's picture: the records it holds.
type Table map[Key]Record

// Apply puts a delta on the table. An upsert older than the held record is
// skipped (a client that got the same change twice stays right).
func (t Table) Apply(d Delta) {
	if d.Full {
		for k := range t {
			delete(t, k)
		}
	}
	for _, k := range d.Remove {
		delete(t, k)
	}
	for _, r := range d.Upsert {
		if old, ok := t[r.Key()]; ok && old.Rev > r.Rev {
			continue
		}
		t[r.Key()] = r
	}
}

// Sorted lists the records in a fixed order (kind, then id).
func (t Table) Sorted() []Record {
	out := make([]Record, 0, len(t))
	for _, r := range t {
		out = append(out, r)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Kind != out[j].Kind {
			return out[i].Kind < out[j].Kind
		}
		return out[i].ID < out[j].ID
	})
	return out
}

// Merge joins two deltas as if a client had applied a, then b: the result
// carries b's rev. It is how the stream coalesces what piles up.
func Merge(a, b Delta) Delta {
	if b.Full {
		return b
	}
	up := map[Key]Record{}
	gone := map[Key]bool{}
	for _, k := range a.Remove {
		gone[k] = true
	}
	for _, r := range a.Upsert {
		up[r.Key()] = r
	}
	for _, k := range b.Remove {
		delete(up, k)
		gone[k] = true
	}
	for _, r := range b.Upsert {
		up[r.Key()] = r
		delete(gone, r.Key())
	}
	out := Delta{Rev: b.Rev, Prev: a.Prev, Full: a.Full, Upsert: []Record{}, Remove: []Key{}}
	for _, r := range Table(up).Sorted() {
		out.Upsert = append(out.Upsert, r)
	}
	for k := range gone {
		if !a.Full { // a full delta already starts from an empty table
			out.Remove = append(out.Remove, k)
		}
	}
	sort.Slice(out.Remove, func(i, j int) bool {
		x, y := out.Remove[i], out.Remove[j]
		return x.Kind < y.Kind || (x.Kind == y.Kind && x.ID < y.ID)
	})
	return out
}
