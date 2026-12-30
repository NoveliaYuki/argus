package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/entities"
)

type stateAnswer struct {
	Rev    uint64            `json:"rev"`
	Full   bool              `json:"full"`
	Upsert []entities.Record `json:"upsert"`
	Remove []entities.Key    `json:"remove"`
}

func getState(t *testing.T, s *Server, query string) (int, stateAnswer) {
	t.Helper()
	w := req(s, "GET", "/api/state"+query, nil)
	var a stateAnswer
	if w.Code == http.StatusOK {
		if err := json.Unmarshal(w.Body.Bytes(), &a); err != nil {
			t.Fatalf("answer is not JSON: %v: %s", err, w.Body.String())
		}
	}
	return w.Code, a
}

func jobItem(v string) entities.Item {
	return entities.Item{FP: uint64(len(v)), Data: json.RawMessage(fmt.Sprintf("%q", v))}
}

// checkWholeTable asks without a rev and returns the whole table, which must
// hold the key.
func checkWholeTable(t *testing.T, s *Server, coll *collector.Collector, key entities.Key) stateAnswer {
	t.Helper()
	code, full := getState(t, s, "")
	if code != 200 || !full.Full || full.Rev == 0 || full.Rev != entRev(coll) {
		t.Fatalf("whole table: %d %+v", code, full)
	}
	have := map[entities.Key]bool{}
	for _, r := range full.Upsert {
		have[r.Key()] = true
	}
	if !have[key] {
		t.Fatalf("the job is missing from the table: %+v", full.Upsert)
	}
	return full
}

func TestStateAnswersDeltasAndFullTable(t *testing.T) {
	// A steady server: a reading that lands between two steps would move the
	// revs this test compares.
	s, coll, _ := newSteadyServer(t)
	key := entities.Key{Kind: entities.KindJob, ID: "J-1"}
	coll.PublishEntities([]string{entities.KindJob}, map[entities.Key]entities.Item{key: jobItem("a")})
	full := checkWholeTable(t, s, coll, key)
	coll.PublishEntities([]string{entities.KindJob}, map[entities.Key]entities.Item{key: jobItem("bb")})
	code, d := getState(t, s, since(coll, full.Rev))
	if code != 200 || d.Full || len(d.Upsert) != 1 || d.Upsert[0].Rev <= full.Rev || d.Rev != entRev(coll) {
		t.Fatalf("one change since %d: %d %+v", full.Rev, code, d)
	}
	coll.PublishEntities([]string{entities.KindJob}, map[entities.Key]entities.Item{})
	_, gone := getState(t, s, since(coll, d.Rev))
	if len(gone.Remove) != 1 || gone.Remove[0] != key || len(gone.Upsert) != 0 {
		t.Fatalf("job removal: %+v", gone)
	}
	_, same := getState(t, s, since(coll, gone.Rev))
	if same.Full || len(same.Upsert) != 0 || len(same.Remove) != 0 {
		t.Fatalf("nothing new: %+v", same)
	}
	if _, future := getState(t, s, since(coll, gone.Rev+100)); !future.Full {
		t.Fatal("a rev from a restarted server must get the whole table")
	}
	if code, _ := getState(t, s, "?since=abc"); code != http.StatusBadRequest {
		t.Fatalf("bad since: %d", code)
	}
}

func TestHealthCountsDroppedSubscribers(t *testing.T) {
	s, _, _ := newServer(t)
	w := req(s, "GET", "/api/health", nil)
	var h map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &h); err != nil {
		t.Fatal(err)
	}
	if n, ok := h["dropped_subscribers"].(float64); !ok || n != 0 || h["ok"] != true {
		t.Fatalf("health: %v", h)
	}
}

func TestCoalescerMergesEntities(t *testing.T) {
	k := entities.Key{Kind: entities.KindBot, ID: "a"}
	msg := func(rev uint32, d entities.Delta) collector.Message {
		b, _ := json.Marshal(d)
		return collector.Message{Event: collector.EventEntities, Data: b, Rev: uint64(rev), At: time.Unix(int64(rev), 0)}
	}
	rec := func(rev uint64, v string) entities.Record {
		return entities.Record{Kind: k.Kind, ID: k.ID, Rev: rev, Data: json.RawMessage(fmt.Sprintf("%q", v))}
	}
	var c coalescer
	c.add(msg(5, entities.Delta{Upsert: []entities.Record{rec(5, "x")}, Remove: []entities.Key{}}))
	c.add(msg(6, entities.Delta{Upsert: []entities.Record{rec(6, "y")}, Remove: []entities.Key{}}))
	got := c.take()
	if len(got) != 1 || got[0].Rev != 6 {
		t.Fatalf("two deltas must become one at the newest rev: %+v", got)
	}
	var d entities.Delta
	if err := json.Unmarshal(got[0].Data, &d); err != nil || len(d.Upsert) != 1 || string(d.Upsert[0].Data) != `"y"` {
		t.Fatalf("merged: %v %s", err, got[0].Data)
	}
	c.add(msg(7, entities.Delta{Upsert: []entities.Record{}, Remove: []entities.Key{k}}))
	c.add(collector.Message{Event: collector.EventEntities, Data: []byte("not json"), Rev: 8})
	if got := c.take(); len(got) != 2 {
		t.Fatalf("a payload that does not parse is kept as it is: %d messages", len(got))
	}
}
