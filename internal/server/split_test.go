package server

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/entities"
)

func bigDelta(n, size int) entities.Delta {
	d := entities.Delta{Upsert: []entities.Record{}, Remove: []entities.Key{}}
	text := fmt.Sprintf("%q", strings.Repeat("x", size))
	for i := 0; i < n; i++ {
		d.Upsert = append(d.Upsert, entities.Record{Kind: entities.KindBot, ID: fmt.Sprintf("b%04d", i), Rev: 9, Data: json.RawMessage(text)})
	}
	d.Remove = append(d.Remove, entities.Key{Kind: entities.KindTask, ID: "T-1"}, entities.Key{Kind: entities.KindJob, ID: "J-1"})
	return d
}

func entitiesMsg(rev uint32, d entities.Delta) collector.Message {
	b, _ := json.Marshal(d)
	return collector.Message{Event: collector.EventEntities, Data: b, Rev: uint64(rev), At: time.Unix(int64(rev), 0)}
}

func TestSplitEntitiesLeavesSmallBatchesAlone(t *testing.T) {
	ms := []collector.Message{
		{Event: collector.EventHeartbeat, Data: []byte(`{}`), Rev: 3},
		entitiesMsg(4, bigDelta(3, 100)),
	}
	got := splitEntities(ms)
	if len(got) != 2 || string(got[1].Data) != string(ms[1].Data) {
		t.Fatalf("a batch under the limit must go out as it is: %d messages", len(got))
	}
	if strings.Contains(string(got[1].Data), `"part"`) {
		t.Fatalf("a single event carries no part fields: %s", got[1].Data)
	}
}

func TestSplitEntitiesCutsABigBatchIntoParts(t *testing.T) {
	whole := bigDelta(40, 20<<10) // about 800 KB
	hb := collector.Message{Event: collector.EventHeartbeat, Data: []byte(`{}`), Rev: 11}
	big := entitiesMsg(12, whole)
	got := splitEntities([]collector.Message{hb, big})
	if got[0].Event != collector.EventHeartbeat {
		t.Fatalf("other messages keep their place: %+v", got[0])
	}
	parts := got[1:]
	if len(parts) < 3 {
		t.Fatalf("800 KB must make several parts, got %d", len(parts))
	}
	held := entities.Table{}
	var applied entities.Delta
	for i, m := range parts {
		if m.Event != collector.EventEntities || m.Rev != 12 || !m.At.Equal(big.At) {
			t.Fatalf("part %d must keep event, rev and time: %+v", i+1, m)
		}
		if len(m.Data) > maxEntitiesBody+256 {
			t.Fatalf("part %d is %d bytes, over the limit", i+1, len(m.Data))
		}
		var p entitiesPart
		if err := json.Unmarshal(m.Data, &p); err != nil {
			t.Fatalf("part %d: %v", i+1, err)
		}
		if p.Part != i+1 || p.Parts != len(parts) {
			t.Fatalf("part %d of %d, wants %d of %d", p.Part, p.Parts, i+1, len(parts))
		}
		if p.Upsert == nil || p.Remove == nil {
			t.Fatalf("part %d must carry both lists: %s", i+1, m.Data[:80])
		}
		applied = entities.Merge(applied, p.Delta)
	}
	held.Apply(applied)
	if len(held) != 40 {
		t.Fatalf("the parts together must hold every record once: %d", len(held))
	}
	first := parts[0].Data
	if !strings.Contains(string(first), `"remove":[{"kind":"task","id":"T-1"},{"kind":"job","id":"J-1"}]`) {
		t.Fatalf("removes go in the first part: %.200s", first)
	}
}

func TestSplitEntitiesKeepsFullOnTheFirstPartAndUnparsedAsIs(t *testing.T) {
	d := bigDelta(30, 20<<10)
	d.Full = true
	got := splitEntities([]collector.Message{entitiesMsg(2, d)})
	if len(got) < 2 {
		t.Fatalf("not split: %d", len(got))
	}
	for i, m := range got {
		if has := strings.Contains(string(m.Data), `"full":true`); has != (i == 0) {
			t.Fatalf("part %d: full=%v", i+1, has)
		}
	}
	junk := collector.Message{Event: collector.EventEntities, Data: []byte(strings.Repeat("z", maxEntitiesBody+1)), Rev: 5}
	if out := splitEntities([]collector.Message{junk}); len(out) != 1 || len(out[0].Data) != len(junk.Data) {
		t.Fatalf("a payload that does not parse is kept as it is")
	}
	lone := bigDelta(1, maxEntitiesBody+10)
	lone.Remove = []entities.Key{}
	one := entitiesMsg(6, lone)
	if out := splitEntities([]collector.Message{one}); len(out) != 1 {
		t.Fatalf("one record above the limit has nothing to split: %d", len(out))
	}
}
