package entities

import (
	"encoding/json"
	"sort"
	"sync"
)

// Limits of the kept history: a client further behind than this gets the
// whole table.
const (
	maxDeltas  = 256
	maxRecords = 8192 // records in the kept deltas
)

type held struct {
	rec Record
	fp  uint64
}

// Ledger holds the current records and the last deltas that made them.
// It is safe for concurrent use.
type Ledger struct {
	mu    sync.Mutex
	recs  map[Key]held
	rev   uint64
	log   []Delta // newest last; each carries its rev
	floor uint64  // deltas newer than this are all in log
	count int     // records in log
}

// NewLedger makes an empty ledger.
func NewLedger() *Ledger { return &Ledger{recs: map[Key]held{}} }

// Rev is the rev of the newest change.
func (l *Ledger) Rev() uint64 {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.rev
}

// Len is the number of records held.
func (l *Ledger) Len() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.recs)
}

// Update compares a new reading of the given kinds with the records held:
// a new or changed item becomes an upsert (its Make runs), a held record of
// one of the kinds that is missing becomes a remove. It returns the delta
// at rev; an empty delta changes nothing and keeps the ledger's rev.
func (l *Ledger) Update(kinds []string, next map[Key]Item, rev uint64) Delta {
	l.mu.Lock()
	defer l.mu.Unlock()
	d := Delta{Rev: rev, Prev: l.rev, Upsert: []Record{}, Remove: []Key{}}
	for k, it := range next {
		if old, ok := l.recs[k]; ok && old.fp == it.FP {
			continue
		}
		data := it.Data
		if it.Make != nil {
			data = it.Make()
		}
		if data == nil {
			data = json.RawMessage("null")
		}
		d.Upsert = append(d.Upsert, Record{Kind: k.Kind, ID: k.ID, Rev: rev, Data: data})
	}
	for k := range l.recs {
		if _, ok := next[k]; !ok && has(kinds, k.Kind) {
			d.Remove = append(d.Remove, k)
		}
	}
	if d.Empty() {
		return d
	}
	sort.Slice(d.Upsert, func(i, j int) bool { return less(d.Upsert[i].Key(), d.Upsert[j].Key()) })
	sort.Slice(d.Remove, func(i, j int) bool { return less(d.Remove[i], d.Remove[j]) })
	for _, r := range d.Upsert {
		l.recs[r.Key()] = held{r, next[r.Key()].FP}
	}
	for _, k := range d.Remove {
		delete(l.recs, k)
	}
	l.rev = rev
	l.log = append(l.log, d)
	l.count += len(d.Upsert) + len(d.Remove)
	for len(l.log) > maxDeltas || (l.count > maxRecords && len(l.log) > 1) {
		old := l.log[0]
		l.floor = old.Rev
		l.count -= len(old.Upsert) + len(old.Remove)
		l.log = l.log[1:]
	}
	return d
}

func has(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

func less(a, b Key) bool { return a.Kind < b.Kind || (a.Kind == b.Kind && a.ID < b.ID) }

// Since answers what changed after rev since: the merged deltas, or the
// whole table (Full) when since is 0, newer than the ledger, or older than
// the kept history. Its Rev is the ledger's.
func (l *Ledger) Since(since uint64) Delta {
	l.mu.Lock()
	defer l.mu.Unlock()
	if since == 0 || since > l.rev || since < l.floor {
		all := make(Table, len(l.recs))
		for k, h := range l.recs {
			all[k] = h.rec
		}
		return Delta{Rev: l.rev, Full: true, Upsert: all.Sorted(), Remove: []Key{}}
	}
	out := Delta{Rev: l.rev, Prev: since, Upsert: []Record{}, Remove: []Key{}}
	for _, d := range l.log {
		if d.Rev > since {
			out = Merge(out, d)
		}
	}
	out.Rev = l.rev
	return out
}
