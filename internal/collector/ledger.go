package collector

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"time"

	"agentmonitor/internal/entities"
)

// audienceLocked counts the subscribers of the whole state and of entities.
func (c *Collector) audienceLocked() (legacy, lean int) {
	for s := range c.subs {
		if s.lean {
			lean++
		} else {
			legacy++
		}
	}
	return legacy, lean
}

// updateLedgerLocked puts the bots and the meta record in the ledger and
// returns the delta, at the next rev when it is not empty.
func (c *Collector) updateLedgerLocked(meta []byte) entities.Delta {
	return c.updateKindsLocked([]string{entities.KindBot, entities.KindMeta}, c.entityItemsLocked(meta))
}

func (c *Collector) updateKindsLocked(kinds []string, next map[entities.Key]entities.Item) entities.Delta {
	rev := c.rev.Load() + 1
	d := c.ledger.Update(kinds, next, rev)
	if !d.Empty() {
		c.rev.Store(rev)
	}
	return d
}

func (c *Collector) broadcastEntitiesLocked(d entities.Delta) {
	if d.Empty() {
		return
	}
	c.broadcastLocked(Message{Event: EventEntities, Data: mustJSON(d), Rev: d.Rev, At: c.opts.Now(), only: toLean})
}

// PublishEntities puts a new reading of some kinds (lanes, tasks and jobs of
// the pipeline) in the ledger and sends the delta to the clients that follow
// entities. Unchanged records cost one comparison.
func (c *Collector) PublishEntities(kinds []string, next map[entities.Key]entities.Item) {
	c.mu.Lock()
	defer c.mu.Unlock()
	d := c.updateKindsLocked(kinds, next)
	if len(c.subs) > 0 {
		c.broadcastEntitiesLocked(d)
	}
}

// Epoch is the id of this run of the server. Every stream message and every
// answer carries it; revs of another epoch mean nothing here.
func (c *Collector) Epoch() string { return c.epoch }

func newEpoch() string {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("%x", time.Now().UnixNano())
	}
	return hex.EncodeToString(b[:])
}

// SetEntityReader sets the function that reads the pipeline into the table
// (PublishEntities). It runs when the first client of entities arrives and
// before an answer made while no such client follows the table.
func (c *Collector) SetEntityReader(f func(ctx context.Context)) {
	c.mu.Lock()
	c.reader = f
	c.mu.Unlock()
}

// WantsEntities tells whether a client follows the entity table: the
// pipeline is only read and cut while one does.
func (c *Collector) WantsEntities() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	_, lean := c.audienceLocked()
	return lean > 0
}

// Entities answers GET /api/state?since=<rev>&epoch=<id>: what changed after
// rev, or the whole table. The delta's Rev is the ledger's. A since without
// the epoch of this run is answered with the whole table (the rev may come
// from another run of the server). Live tells whether a client of entities
// keeps the table current; when none does, the answer is read fresh first
// (the state of the sources, as Snapshot does, and the pipeline).
func (c *Collector) Entities(ctx context.Context, since uint64, epoch string) (d entities.Delta, live bool) {
	live = c.WantsEntities()
	if !live {
		c.Snapshot(ctx) // reads when the last reading is older than the interval and nobody watches
		c.mu.Lock()
		reader := c.reader
		c.mu.Unlock()
		if reader != nil {
			reader(ctx)
		}
	}
	if since > 0 && epoch != c.epoch {
		since = 0
	}
	return c.ledger.Since(since), live
}

// Dropped is the number of subscribers dropped for being too slow.
func (c *Collector) Dropped() uint64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.dropped
}

// encodeBytes is encode for data that is already JSON.
func (c *Collector) encodeBytes(event string, b []byte) Message {
	m := c.encode(event, struct{}{})
	m.Data = b
	return m
}
