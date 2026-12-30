package collector

import (
	"bytes"
	"time"

	"agentmonitor/internal/model"
	"agentmonitor/internal/trace"
)

// publishLocked sends what changed to every subscriber. The state is built
// once and its bots are compared, not encoded, unless they changed.
func (c *Collector) publishLocked(now time.Time, events []model.Event) {
	c.pushesLocked(nil)
	trace.Mark("5 state build start")
	defer trace.Mark("6 published to the streams")
	if c.statusBuf == nil {
		c.statusBuf = make(map[string]model.BotStatus, len(c.cfg.Bots))
	}
	clear(c.statusBuf)
	st := c.buildStateLocked(now, c.statusBuf)
	botsChanged := c.followBotsLocked(st.Status)
	c.noteChangeLocked(now, append(append([]model.Event(nil), events...), c.changed...), st, botsChanged)
	// changedAt may have moved: only what follows it is made again.
	st.Live.ChangedAt, st.Live.Fresh = tptr(c.changedAt), c.freshLocked()
	changed, removed := c.changed, c.removed
	c.changed, c.removed = nil, nil
	meta := metaBytes(st)
	if c.snapDue {
		c.snapDue = false
		c.lastMeta = meta
		d := c.updateLedgerLocked(meta)
		c.lastBeat = now
		// The delta goes first, so the table of an entities client does not
		// skip a change the snapshot carries (Prev of the next delta stays
		// the Rev of this one).
		c.broadcastEntitiesLocked(d)
		c.broadcastLocked(c.encode(EventSnapshot, c.snapshotLocked()))
		return
	}
	if len(events) > 0 || len(changed) > 0 || len(removed) > 0 {
		// New lines (animated), and lines that changed or went (a
		// day's summary that counted on, a bot's last activity),
		// which the page puts in place without animation.
		c.broadcastLocked(c.encode(EventActivity, struct {
			Events   []model.Event `json:"events"`
			Replaced []model.Event `json:"replaced,omitempty"`
			Removed  []string      `json:"removed,omitempty"`
		}{events, changed, removed}))
	}
	if botsChanged || !bytes.Equal(meta, c.lastMeta) {
		c.lastMeta = meta
		c.lastBeat = now
		d := c.updateLedgerLocked(meta)
		legacy, lean := c.audienceLocked()
		if legacy > 0 {
			m := c.encodeBytes(EventState, c.stateBytes(st))
			m.only = toLegacy
			c.broadcastLocked(m)
		}
		if lean > 0 {
			c.broadcastEntitiesLocked(d)
			m := c.encode(EventHeartbeat, c.heartbeatLocked(now))
			m.only = toLean
			c.broadcastLocked(m)
		}
		return
	}
	if now.Sub(c.lastBeat) >= c.opts.Heartbeat {
		c.lastBeat = now
		c.broadcastLocked(c.encode(EventHeartbeat, c.heartbeatLocked(now)))
	}
}

// noteChangeLocked remembers when the picture last changed: new events,
// or statuses, counts, links or the weather that differ from before (not
// the clocks, notices, source health or how the picture is kept current).
// The starting picture is no change.
func (c *Collector) noteChangeLocked(now time.Time, events []model.Event, st model.State, botsChanged bool) {
	sum := pictureSum(st)
	for _, e := range events {
		if !e.Mail {
			c.runAt = now
		}
	}
	if len(events) > 0 || (c.pictureSum != "" && (botsChanged || sum != c.pictureSum)) {
		c.changedAt = now
	}
	c.pictureSum = sum
}
