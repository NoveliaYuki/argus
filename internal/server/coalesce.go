package server

import (
	"encoding/json"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/entities"
)

// Stream batching. A busy team makes the collector publish many
// small messages a second; the page does the same work for ten messages
// as for a hundred merged into ten, so each stream connection merges what
// piles up before it writes:
//
//   - the first message after a quiet moment is written at once (a mail's
//     star still starts in the same instant), after a gather of a few
//     milliseconds so that the messages of one reading go out together;
//   - while the last write is less than coalesceWindow old, whatever
//     arrives waits and is merged: "state", "board", "suites" and "heartbeat" keep
//     only the newest (each is the whole picture), "activity" and
//     "boardact" join their lists (events keep their order and are all
//     delivered), and a "snapshot" replaces what it holds itself: the
//     "entities" deltas and the pushed kinds, which it does not carry, go
//     out before it;
//   - a merged message carries the newest rev of the messages it joins, so it
//     moves to the end of the queue: the queue stays in rev order and a newer
//     rev is never written ahead of an older rev of another kind.
//
// So a stream carries at most about twenty messages a second whatever the
// team does, and nothing the page shows is lost.
const (
	coalesceWindow = 50 * time.Millisecond
	coalesceGather = 3 * time.Millisecond
)

// coalescer holds the messages that wait for the next write, in the order
// they will be written.
type coalescer struct {
	pending []collector.Message
}

// add folds m into what waits.
func (c *coalescer) add(m collector.Message) {
	switch m.Event {
	case collector.EventSnapshot:
		// Waiting record changes and pushed kinds stay, ahead of it: the
		// table of an entities client is only kept right by every delta in a
		// row, and the snapshot says nothing of the pushed kinds.
		keep := c.pending[:0]
		for _, w := range c.pending {
			if w.Event == collector.EventEntities || pushed(w.Event) {
				keep = append(keep, w)
			}
		}
		c.pending = append(keep, m)
	case collector.EventState, collector.EventBoard, collector.EventSuites, collector.EventHeartbeat,
		collector.EventWork, collector.EventPipeline, collector.EventMemory, collector.EventUsage, collector.EventSystem,
		collector.EventExpenses, collector.EventPushes, collector.EventJob:
		// The newest wins and goes last (it was made after the others).
		c.drop(m.Event)
		c.pending = append(c.pending, m)
	case collector.EventActivity:
		if c.join(m, mergeActivity) {
			return
		}
		c.pending = append(c.pending, m)
	case collector.EventBoardAct:
		if c.join(m, mergeBoardActs) {
			return
		}
		c.pending = append(c.pending, m)
	case collector.EventEntities:
		// Deltas join into one: the newest record of each entity wins.
		if c.join(m, mergeEntities) {
			return
		}
		c.pending = append(c.pending, m)
	default:
		c.pending = append(c.pending, m)
	}
	// A heartbeat that waits next to a state or a snapshot is not needed:
	// both refresh what it would.
	if c.find(collector.EventState) >= 0 || c.find(collector.EventSnapshot) >= 0 {
		c.drop(collector.EventHeartbeat)
	}
}

// pushed tells whether a snapshot holds nothing of what a message of this
// kind says.
func pushed(event string) bool {
	switch event {
	case collector.EventWork, collector.EventPipeline, collector.EventMemory, collector.EventUsage,
		collector.EventSystem, collector.EventExpenses, collector.EventPushes, collector.EventJob:
		return true
	}
	return false
}

// join merges m into the waiting message of its kind, when there is one and
// the two payloads can be merged. The merged message carries the newest rev,
// so it moves to the end of the queue: staying where the older one stood
// would write a newer rev ahead of an older rev of another kind. The queue
// is therefore always in rev order (messages arrive in rev order).
func (c *coalescer) join(m collector.Message, merge func(a, b []byte) ([]byte, bool)) bool {
	i := c.find(m.Event)
	if i < 0 {
		return false
	}
	merged, ok := merge(c.pending[i].Data, m.Data)
	if !ok {
		return false
	}
	m.Data = merged
	c.pending = append(c.pending[:i], c.pending[i+1:]...)
	c.pending = append(c.pending, m)
	return true
}

// hasStamp tells whether a pushed stamp (an event that names an endpoint to
// fetch again) waits.
func (c *coalescer) hasStamp() bool {
	for _, m := range c.pending {
		switch m.Event {
		case collector.EventWork, collector.EventPipeline, collector.EventMemory, collector.EventUsage, collector.EventSystem, collector.EventExpenses, collector.EventJob:
			return true
		}
	}
	return false
}

func (c *coalescer) find(event string) int {
	for i, m := range c.pending {
		if m.Event == event {
			return i
		}
	}
	return -1
}

func (c *coalescer) drop(event string) {
	out := c.pending[:0]
	for _, m := range c.pending {
		if m.Event != event {
			out = append(out, m)
		}
	}
	c.pending = out
}

// take returns the waiting messages and empties the coalescer.
func (c *coalescer) take() []collector.Message {
	out := append([]collector.Message(nil), c.pending...)
	c.pending = c.pending[:0]
	return out
}

type activityBody struct {
	Events   []json.RawMessage `json:"events"`
	Replaced []json.RawMessage `json:"replaced,omitempty"`
	Removed  []string          `json:"removed,omitempty"`
}

func idOf(raw json.RawMessage) string {
	var v struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(raw, &v)
	return v.ID
}

// mergeActivity joins two "activity" payloads as if the page had received
// them one after the other: a line the second one replaces or removes is
// changed or taken out of the first one's lists instead of being sent twice.
func mergeActivity(a, b []byte) ([]byte, bool) {
	var x, y activityBody
	if json.Unmarshal(a, &x) != nil || json.Unmarshal(b, &y) != nil {
		return nil, false
	}
	if len(y.Removed) > 0 {
		gone := map[string]bool{}
		for _, id := range y.Removed {
			gone[id] = true
		}
		x.Events = without(x.Events, gone)
		x.Replaced = without(x.Replaced, gone)
	}
	x.Removed = append(x.Removed, y.Removed...)
	for _, r := range y.Replaced {
		id := idOf(r)
		if swap(x.Events, id, r) || swap(x.Replaced, id, r) {
			continue
		}
		x.Replaced = append(x.Replaced, r)
	}
	x.Events = append(x.Events, y.Events...)
	if x.Events == nil {
		x.Events = []json.RawMessage{}
	}
	out, err := json.Marshal(x)
	if err != nil {
		return nil, false
	}
	return out, true
}

func without(list []json.RawMessage, ids map[string]bool) []json.RawMessage {
	out := list[:0]
	for _, r := range list {
		if !ids[idOf(r)] {
			out = append(out, r)
		}
	}
	return out
}

func swap(list []json.RawMessage, id string, with json.RawMessage) bool {
	if id == "" {
		return false
	}
	for i, r := range list {
		if idOf(r) == id {
			list[i] = with
			return true
		}
	}
	return false
}

// mergeEntities joins two "entities" payloads as if the client had applied
// them one after the other (entities.Merge).
func mergeEntities(a, b []byte) ([]byte, bool) {
	var x, y entities.Delta
	if json.Unmarshal(a, &x) != nil || json.Unmarshal(b, &y) != nil {
		return nil, false
	}
	out, err := json.Marshal(entities.Merge(x, y))
	if err != nil {
		return nil, false
	}
	return out, true
}

type boardActsBody struct {
	Writes []json.RawMessage `json:"writes"`
	Reads  []json.RawMessage `json:"reads"`
}

// mergeBoardActs joins two "boardact" payloads (every write and read stays).
func mergeBoardActs(a, b []byte) ([]byte, bool) {
	var x, y boardActsBody
	if json.Unmarshal(a, &x) != nil || json.Unmarshal(b, &y) != nil {
		return nil, false
	}
	x.Writes = append(x.Writes, y.Writes...)
	x.Reads = append(x.Reads, y.Reads...)
	out, err := json.Marshal(x)
	if err != nil {
		return nil, false
	}
	return out, true
}
