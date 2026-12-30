package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/entities"
)

func entRev(c *collector.Collector) uint64 {
	d, _ := c.Entities(context.Background(), 0, "")
	return d.Rev
}

func since(c *collector.Collector, rev uint64) string {
	return fmt.Sprintf("?since=%d&epoch=%s", rev, c.Epoch())
}

type epochAnswer struct {
	Epoch string `json:"epoch"`
	Live  bool   `json:"live"`
	Prev  uint64 `json:"prev"`
	Full  bool   `json:"full"`
	Rev   uint64 `json:"rev"`
}

func TestStateRefusesAHostileSince(t *testing.T) {
	s, _, _ := newServer(t)
	for _, hostile := range []string{"-1", "1e9", "99999999999999999999", strings.Repeat("9", 5000), "%3Cscript%3E", "1%00"} {
		w := req(s, "GET", "/api/state?since="+hostile, nil)
		if w.Code != http.StatusBadRequest || strings.Contains(w.Body.String(), "<script>") {
			t.Fatalf("since=%.20s: %d %.80s", hostile, w.Code, w.Body)
		}
	}
}

func TestStateAnswerCarriesEpochAndLive(t *testing.T) {
	s, coll, _ := newServer(t)
	w := req(s, "GET", "/api/state", nil)
	var a epochAnswer
	if err := json.Unmarshal(w.Body.Bytes(), &a); err != nil {
		t.Fatal(err)
	}
	if a.Epoch == "" || a.Epoch != coll.Epoch() || !a.Full {
		t.Fatalf("answer: %+v", a)
	}
	if a.Live {
		t.Fatal("no entities stream is open: the answer must say it is not live")
	}
	if !strings.Contains(w.Body.String(), `"live":false`) {
		t.Fatalf("live is missing: %.200s", w.Body.String())
	}
}

func TestStateWithNoStreamIsReadFresh(t *testing.T) {
	s, _, _ := newServer(t)
	w := req(s, "GET", "/api/state", nil)
	var d stateAnswer
	if err := json.Unmarshal(w.Body.Bytes(), &d); err != nil {
		t.Fatal(err)
	}
	bots, meta := 0, 0
	for _, r := range d.Upsert {
		switch r.Kind {
		case entities.KindBot:
			bots++
		case entities.KindMeta:
			meta++
		}
	}
	if bots == 0 || meta != 1 {
		t.Fatalf("a cold answer holds %d bots and %d meta records, the table must be read before it is answered", bots, meta)
	}
}

func TestStateOfAnotherEpochIsFull(t *testing.T) {
	s, coll, _ := newServer(t)
	var first epochAnswer
	if err := json.Unmarshal(req(s, "GET", "/api/state", nil).Body.Bytes(), &first); err != nil {
		t.Fatal(err)
	}
	var same epochAnswer
	if err := json.Unmarshal(req(s, "GET", "/api/state"+since(coll, first.Rev), nil).Body.Bytes(), &same); err != nil {
		t.Fatal(err)
	}
	if same.Full {
		t.Fatalf("the same epoch and the current rev must give a delta: %+v", same)
	}
	var other epochAnswer
	q := fmt.Sprintf("?since=%d&epoch=another", first.Rev)
	if err := json.Unmarshal(req(s, "GET", "/api/state"+q, nil).Body.Bytes(), &other); err != nil {
		t.Fatal(err)
	}
	if !other.Full || other.Epoch != coll.Epoch() {
		t.Fatalf("another epoch must get the whole table of this one: %+v", other)
	}
	var none epochAnswer
	q = fmt.Sprintf("?since=%d", first.Rev)
	if err := json.Unmarshal(req(s, "GET", "/api/state"+q, nil).Body.Bytes(), &none); err != nil {
		t.Fatal(err)
	}
	if !none.Full {
		t.Fatalf("a since without an epoch cannot be trusted: %+v", none)
	}
}

func TestSnapshotKeepsWaitingEntities(t *testing.T) {
	msg := func(event string, rev uint64) collector.Message {
		return collector.Message{Event: event, Data: []byte(`{"upsert":[],"remove":[]}`), Rev: rev}
	}
	var c coalescer
	c.add(msg(collector.EventEntities, 5))
	c.add(msg(collector.EventActivity, 6))
	c.add(msg(collector.EventSnapshot, 7))
	got := c.take()
	if len(got) != 2 || got[0].Event != collector.EventEntities || got[1].Event != collector.EventSnapshot {
		t.Fatalf("the delta must go out before the snapshot: %+v", got)
	}
}

func TestMergedEntitiesKeepTheFirstPrev(t *testing.T) {
	a := entities.Delta{Rev: 5, Prev: 3, Upsert: []entities.Record{}, Remove: []entities.Key{}}
	b := entities.Delta{Rev: 9, Prev: 5, Upsert: []entities.Record{}, Remove: []entities.Key{}}
	if m := entities.Merge(a, b); m.Prev != 3 || m.Rev != 9 {
		t.Fatalf("merged: %+v", m)
	}
}
