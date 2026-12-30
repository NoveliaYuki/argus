package collector

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/entities"
	"agentmonitor/internal/model"
)

func ledgerRev(c *Collector) uint64 { return c.ledger.Rev() }

// follow is a client of entities: a table and the rev it holds.
type follow struct {
	t     *testing.T
	table entities.Table
	rev   uint64
}

// take applies the entities events of msgs. The delta must follow the one
// before it (its prev is the rev the client holds) and carry a newer rev.
func (f *follow) take(msgs []Message) {
	f.t.Helper()
	for _, m := range msgs {
		if m.Event != EventEntities {
			continue
		}
		var d entities.Delta
		if err := json.Unmarshal(m.Data, &d); err != nil {
			f.t.Fatal(err)
		}
		if d.Prev != f.rev {
			f.t.Fatalf("a delta follows rev %d, the client holds %d: a change was missed", d.Prev, f.rev)
		}
		if m.Rev <= d.Prev {
			f.t.Fatalf("rev %d does not move past prev %d", m.Rev, d.Prev)
		}
		d.Rev = m.Rev
		f.table.Apply(d)
		f.rev = m.Rev
	}
}

// state rebuilds the state document from the bot and meta records.
func (f *follow) state() model.State {
	f.t.Helper()
	var st model.State
	st.Status = map[string]model.BotStatus{}
	for k, r := range f.table {
		switch k.Kind {
		case entities.KindBot:
			var b model.BotStatus
			if err := json.Unmarshal(r.Data, &b); err != nil {
				f.t.Fatal(err)
			}
			st.Status[k.ID] = b
		case entities.KindMeta:
			var m metaDoc
			if err := json.Unmarshal(r.Data, &m); err != nil {
				f.t.Fatal(err)
			}
			st.Delayed, st.Resuming, st.Notices, st.Counts, st.Links, st.Sources, st.Weather =
				m.Delayed, m.Resuming, m.Notices, m.Counts, m.Links, m.Sources, m.Weather
			st.Live = model.Live{Notified: m.Live.Notified, Polled: m.Live.Polled, RefreshSeconds: m.Live.RefreshSeconds}
		}
	}
	return st
}

// withoutClocks drops what the state carries in clocks: the entity table
// leaves them to the heartbeat.
func withoutClocks(st model.State) string {
	st.ServerTime, st.UpdatedAt = time.Time{}, nil
	st.Live.ChangedAt, st.Live.Fresh = nil, nil
	return string(mustJSON(st))
}

// TestEntityDeltasRebuildTheState: with the real bot and meta records, a
// table that follows the stream's deltas gives back the state document
// after every publish, across random changes, bots that leave and return,
// notices, source health and snapshots in the middle of the stream.
func TestEntityDeltasRebuildTheState(t *testing.T) {
	for seed := int64(1); seed <= 6; seed++ {
		t.Run(fmt.Sprint("seed", seed), func(t *testing.T) {
			rnd := rand.New(rand.NewSource(seed))
			c := bigCollector(t, 12, nil)
			sub, err := c.SubscribeEntities()
			if err != nil {
				t.Fatal(err)
			}
			defer sub.Close()
			f := &follow{t: t, table: entities.Table{}}
			c.mu.Lock()
			all := append([]config.Bot(nil), c.cfg.Bots...)
			c.mu.Unlock()
			states := []string{model.StateWorking, model.StateWaiting, model.StateSleeping}
			for step := 0; step < 80; step++ {
				c.mu.Lock()
				switch rnd.Intn(7) {
				case 0, 1: // a bot says something new
					id := all[rnd.Intn(len(all))].ID
					if st, ok := c.status[id]; ok {
						st.Activity = fmt.Sprint("step ", step)
						c.status[id] = st
					}
				case 2: // a bot changes state
					id := all[rnd.Intn(len(all))].ID
					if st, ok := c.status[id]; ok {
						st.State = states[rnd.Intn(len(states))]
						c.status[id] = st
					}
				case 3: // the roster shrinks or grows
					n := 1 + rnd.Intn(len(all))
					c.cfg.Bots = append([]config.Bot(nil), all[:n]...)
				case 4: // a notice comes or goes
					if _, ok := c.notices["config"]; ok {
						delete(c.notices, "config")
					} else {
						c.notices["config"] = model.Notice{ID: "config", Level: "warn", Text: fmt.Sprint("notice ", step)}
					}
				case 5: // a source fails or recovers
					c.sources = []model.SourceStatus{{ID: "reading", Name: "Reading", OK: rnd.Intn(2) == 0}}
				case 6: // a snapshot in the middle of the stream
					c.snapDue = true
				}
				c.publishLocked(c.opts.Now(), nil)
				want := withoutClocks(c.stateLocked(c.opts.Now()))
				c.mu.Unlock()
				f.take(drain(sub))
				if got := withoutClocks(f.state()); got != want {
					t.Fatalf("step %d: the table does not rebuild the state\n got %.400s\nwant %.400s", step, got, want)
				}
			}
		})
	}
}

// TestSnapshotPublishKeepsEntitiesClientsRight: a publish that sends a
// snapshot sends the record changes first.
func TestSnapshotPublishKeepsEntitiesClientsRight(t *testing.T) {
	c := bigCollector(t, 4, nil)
	lean, _ := c.SubscribeEntities()
	defer lean.Close()
	old, _ := c.Subscribe()
	defer old.Close()
	f := &follow{t: t, table: entities.Table{}}
	publish(c)
	f.take(drain(lean))
	drain(old)
	c.mu.Lock()
	st := c.status["bot0002"]
	st.Activity = "Changed with a snapshot"
	c.status["bot0002"] = st
	c.snapDue = true
	c.publishLocked(c.opts.Now(), nil)
	c.mu.Unlock()
	msgs := drain(lean)
	if len(msgs) < 2 || msgs[0].Event != EventEntities || msgs[1].Event != EventSnapshot {
		t.Fatalf("the delta must come first, then the snapshot: %+v", events2(msgs))
	}
	f.take(msgs)
	if got := string(f.table[entities.Key{Kind: entities.KindBot, ID: "bot0002"}].Data); !strings.Contains(got, "Changed with a snapshot") {
		t.Fatalf("the change of the snapshot publish is missing from the table: %s", got)
	}
	for _, m := range drain(old) {
		if m.Event == EventEntities {
			t.Fatal("an old client got entities")
		}
	}
}

func events2(ms []Message) []string {
	var out []string
	for _, m := range ms {
		out = append(out, m.Event)
	}
	return out
}

// TestEpochAndRevGap: a since from another run of the server gets the whole
// table, a delta names the rev it follows (the revs of other messages sit
// between), and the epoch differs between runs.
func TestEpochAndRevGap(t *testing.T) {
	a, b := bigCollector(t, 2, nil), bigCollector(t, 2, nil)
	if a.Epoch() == "" || a.Epoch() == b.Epoch() {
		t.Fatalf("epochs %q and %q must be set and differ", a.Epoch(), b.Epoch())
	}
	pinned := New(Options{Source: &fakeSource{obs: idleObs(start)}, Config: &config.Config{Version: 1}, Epoch: "run-1"})
	if pinned.Epoch() != "run-1" {
		t.Fatalf("epoch %q", pinned.Epoch())
	}
	lean, _ := a.SubscribeEntities()
	defer lean.Close()
	publish(a)
	first := drain(lean)
	a.mu.Lock()
	st := a.status["bot0001"]
	st.Activity = "later"
	a.status["bot0001"] = st
	a.mu.Unlock()
	a.Publish("work", nil) // a message of another kind moves the shared rev
	publish(a)
	var last Message
	for _, m := range drain(lean) {
		if m.Event == EventEntities {
			last = m
		}
	}
	var d entities.Delta
	if err := json.Unmarshal(last.Data, &d); err != nil {
		t.Fatal(err)
	}
	var held uint64
	for _, m := range first {
		if m.Event == EventEntities {
			held = m.Rev
		}
	}
	if d.Prev != held || last.Rev <= held+1 {
		t.Fatalf("prev %d, held %d, rev %d: the gap must show", d.Prev, held, last.Rev)
	}
	ctx := context.Background()
	if full, _ := a.Entities(ctx, held, "another"); !full.Full {
		t.Fatal("a since of another epoch must get the whole table")
	}
	if part, _ := a.Entities(ctx, held, a.Epoch()); part.Full || part.Prev != held || part.Rev != last.Rev {
		t.Fatalf("a since of this epoch: %+v", part)
	}
}

// TestEntitiesReaderRunsForTheFirstClientAndColdAnswers: the pipeline is
// read when the first client of entities arrives and when a table is asked
// for with no such client, not for clients of the whole state.
func TestEntitiesReaderRunsForTheFirstClientAndColdAnswers(t *testing.T) {
	c := bigCollector(t, 2, nil)
	var reads atomic.Int32
	done := make(chan struct{}, 8)
	c.SetEntityReader(func(context.Context) { reads.Add(1); done <- struct{}{} })
	if c.WantsEntities() {
		t.Fatal("nobody follows entities yet")
	}
	old, _ := c.Subscribe()
	defer old.Close()
	if reads.Load() != 0 {
		t.Fatal("a client of the whole state must not make the pipeline be read")
	}
	if _, live := c.Entities(context.Background(), 0, ""); live || reads.Load() != 1 {
		t.Fatalf("a cold answer reads the pipeline once and is not live (reads %d)", reads.Load())
	}
	lean, _ := c.SubscribeEntities()
	defer lean.Close()
	<-done // the reader of the first client runs on its own goroutine
	<-done
	if !c.WantsEntities() || reads.Load() != 2 {
		t.Fatalf("the first client of entities reads the pipeline (reads %d)", reads.Load())
	}
	lean2, _ := c.SubscribeEntities()
	defer lean2.Close()
	if _, live := c.Entities(context.Background(), 0, ""); !live || reads.Load() != 2 {
		t.Fatalf("with a client following, the table is live and not read again (reads %d)", reads.Load())
	}
}
