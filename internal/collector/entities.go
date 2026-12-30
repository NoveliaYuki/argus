package collector

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"hash/fnv"
	"reflect"
	"sort"

	"agentmonitor/internal/entities"
	"agentmonitor/internal/model"
)

// EventEntities carries the records that changed (docs/ARCHITECTURE.md): the
// delta of the entity table, for the clients that asked for it
// (SubscribeEntities). Old clients keep the whole "state".
const EventEntities = "entities"

// audience says who gets a message; the zero value is everybody.
type audience int8

const (
	toAll audience = iota
	toLegacy
	toLean
)

// botCache is what is kept of one bot between publishes: the status it was
// last compared with, its JSON, its key as a JSON string and a counter that
// moves when the JSON changes (the entity fingerprint).
type botCache struct {
	status model.BotStatus
	key    []byte
	data   json.RawMessage
	gen    uint64
}

// followBotsLocked compares the bots' statuses with the last publish and
// reports whether any changed. An unchanged bot costs one reflect.DeepEqual
// and nothing is encoded for it; a bot that differs is encoded once, and
// counts as changed only when its JSON differs.
func (c *Collector) followBotsLocked(status map[string]model.BotStatus) bool {
	if c.bots == nil {
		c.bots = map[string]*botCache{}
	}
	changed := false
	cur := new(model.BotStatus) // one value for the comparisons: no boxing per bot
	for id, st := range status {
		bc := c.bots[id]
		*cur = st
		if bc != nil && reflect.DeepEqual(&bc.status, cur) {
			continue
		}
		data := mustJSON(st)
		if bc == nil {
			bc = &botCache{key: mustJSON(id)}
			c.bots[id] = bc
		} else if bytes.Equal(bc.data, data) {
			bc.status = st
			continue
		}
		bc.status, bc.data = st, data
		c.botSeq++
		bc.gen = c.botSeq
		changed = true
	}
	for id := range c.bots {
		if _, ok := status[id]; !ok {
			delete(c.bots, id)
			changed = true
		}
	}
	return changed
}

func mustJSON(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		return []byte("null")
	}
	return b
}

// metaDoc is the state without the bots and without its clocks: the one
// "meta" record, and the fingerprint that tells a changed picture from a
// clock that only moved.
type metaDoc struct {
	Delayed  bool                 `json:"delayed"`
	Resuming bool                 `json:"resuming,omitempty"`
	Notices  []model.Notice       `json:"notices"`
	Counts   model.Counts         `json:"counts"`
	Links    []model.Link         `json:"links"`
	Sources  []model.SourceStatus `json:"sources"`
	Weather  *model.Weather       `json:"weather,omitempty"`
	Live     metaLive             `json:"live"`
}

type metaLive struct {
	Notified       bool     `json:"notified"`
	Polled         []string `json:"polled"`
	RefreshSeconds int      `json:"refreshSeconds"`
}

func metaBytes(st model.State) []byte {
	return mustJSON(metaDoc{st.Delayed, st.Resuming, st.Notices, st.Counts, st.Links, st.Sources, st.Weather,
		metaLive{st.Live.Notified, st.Live.Polled, st.Live.RefreshSeconds}})
}

// pictureSum fingerprints what the picture shows apart from the bots (which
// followBotsLocked compares) and from the notices, sources and live fields.
func pictureSum(st model.State) string {
	b := mustJSON(struct {
		Resuming bool
		Counts   model.Counts
		Links    []model.Link
		Weather  *model.Weather
	}{st.Resuming, st.Counts, st.Links, st.Weather})
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

// stateBytes is json.Marshal(st) without encoding the bots again: the state
// is marshalled with an empty status and the cached JSON of every bot is put
// where it goes (sorted by id, as the encoder sorts map keys).
func (c *Collector) stateBytes(st model.State) []byte {
	status := st.Status
	st.Status = nil
	b := mustJSON(st)
	mark := []byte(`"status":null`)
	i := bytes.Index(b, mark)
	if i < 0 {
		st.Status = status
		return mustJSON(st)
	}
	ids := make([]string, 0, len(status))
	size := 2
	for id := range status {
		ids = append(ids, id)
		size += len(c.bots[id].key) + len(c.bots[id].data) + 2
	}
	sort.Strings(ids)
	out := make([]byte, 0, len(b)+size)
	out = append(out, b[:i]...)
	out = append(out, `"status":{`...)
	for n, id := range ids {
		if n > 0 {
			out = append(out, ',')
		}
		bc := c.bots[id]
		out = append(out, bc.key...)
		out = append(out, ':')
		out = append(out, bc.data...)
	}
	out = append(out, '}')
	return append(out, b[i+len(mark):]...)
}

// entityItemsLocked lists the bots and the meta record of a state.
func (c *Collector) entityItemsLocked(meta []byte) map[entities.Key]entities.Item {
	if c.items == nil {
		c.items = make(map[entities.Key]entities.Item, len(c.bots)+1)
	}
	items := c.items // reused: the ledger does not keep it
	clear(items)
	for id, bc := range c.bots {
		items[entities.Key{Kind: entities.KindBot, ID: id}] = entities.Item{FP: bc.gen, Data: bc.data}
	}
	h := fnv.New64a()
	h.Write(meta)
	items[entities.Key{Kind: entities.KindMeta, ID: "state"}] = entities.Item{FP: h.Sum64(), Data: meta}
	return items
}
