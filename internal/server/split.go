package server

import (
	"encoding/json"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/entities"
)

// maxEntitiesBody is the largest "entities" payload one event carries. A
// batch above it (a merge of many changes, or a burst that touches most of a
// large team) is written as several consecutive events so that no single
// event stalls the stream or the client's parser.
const maxEntitiesBody = 256 << 10

// recordOverhead is what a record adds to its data in the JSON (the
// braces, the field names, the rev and the commas), counted high.
const recordOverhead = 64

// entitiesPart is the body of one event of a split batch. Part is the
// position (1 to Parts), Parts the number of events of the batch. Every
// event of the batch carries the same rev and server_time, and the client
// applies them as one delta once the last part has arrived: removes first,
// then upserts. A batch that fits in one event has neither field.
type entitiesPart struct {
	entities.Delta
	Part  int `json:"part"`
	Parts int `json:"parts"`
}

// splitEntities writes the messages as they will go out: an "entities"
// message above maxEntitiesBody becomes several consecutive messages with the
// same rev and time, the others pass unchanged.
func splitEntities(ms []collector.Message) []collector.Message {
	big := false
	for _, m := range ms {
		if m.Event == collector.EventEntities && len(m.Data) > maxEntitiesBody {
			big = true
			break
		}
	}
	if !big {
		return ms
	}
	out := make([]collector.Message, 0, len(ms)+1)
	for _, m := range ms {
		if m.Event != collector.EventEntities || len(m.Data) <= maxEntitiesBody {
			out = append(out, m)
			continue
		}
		parts, ok := splitDelta(m.Data, maxEntitiesBody)
		if !ok {
			out = append(out, m)
			continue
		}
		for _, p := range parts {
			c := m
			c.Data = p
			out = append(out, c)
		}
	}
	return out
}

// splitDelta cuts one delta payload into bodies of about limit bytes (a
// single record above the limit is a part of its own). Removes come first, so
// applying the parts in order is the same as applying the whole delta.
func splitDelta(data []byte, limit int) ([][]byte, bool) {
	var d entities.Delta
	if json.Unmarshal(data, &d) != nil {
		return nil, false
	}
	type chunk struct {
		up []entities.Record
		rm []entities.Key
	}
	chunks := []chunk{{up: []entities.Record{}, rm: []entities.Key{}}}
	size := 0
	next := func(n int) *chunk {
		c := &chunks[len(chunks)-1]
		if size > 0 && size+n > limit {
			chunks = append(chunks, chunk{up: []entities.Record{}, rm: []entities.Key{}})
			c, size = &chunks[len(chunks)-1], 0
		}
		size += n
		return c
	}
	for _, k := range d.Remove {
		c := next(len(k.Kind) + len(k.ID) + recordOverhead)
		c.rm = append(c.rm, k)
	}
	for _, r := range d.Upsert {
		c := next(len(r.Kind) + len(r.ID) + len(r.Data) + recordOverhead)
		c.up = append(c.up, r)
	}
	if len(chunks) == 1 {
		return nil, false
	}
	out := make([][]byte, 0, len(chunks))
	for i, c := range chunks {
		p := entitiesPart{
			Delta: entities.Delta{Prev: d.Prev, Full: d.Full && i == 0, Upsert: c.up, Remove: c.rm},
			Part:  i + 1,
			Parts: len(chunks),
		}
		b, err := json.Marshal(p)
		if err != nil {
			return nil, false
		}
		out = append(out, b)
	}
	return out, true
}
