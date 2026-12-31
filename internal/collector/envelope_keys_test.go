package collector

import (
	"encoding/json"
	"io"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/board"
	"agentmonitor/internal/entities"
	"agentmonitor/internal/suites"
)

// topLevelKeys reads the raw tokens of a JSON object and returns the keys of
// its first level, in order. A decoder into a map hides a repeated key; this
// does not.
func topLevelKeys(t *testing.T, data []byte) []string {
	t.Helper()
	dec := json.NewDecoder(strings.NewReader(string(data)))
	if tok, err := dec.Token(); err != nil || tok != json.Delim('{') {
		t.Fatalf("not an object: %.80s (%v)", data, err)
	}
	var keys []string
	for dec.More() {
		k, err := dec.Token()
		if err != nil {
			t.Fatal(err)
		}
		keys = append(keys, k.(string))
		skipValue(t, dec)
	}
	return keys
}

// skipValue reads one whole value (scalar, object or array) from the decoder.
func skipValue(t *testing.T, dec *json.Decoder) {
	t.Helper()
	depth := 0
	for {
		tok, err := dec.Token()
		if err != nil && err != io.EOF {
			t.Fatal(err)
		}
		if d, ok := tok.(json.Delim); ok {
			if d == '{' || d == '[' {
				depth++
			} else {
				depth--
			}
		}
		if depth == 0 {
			return
		}
	}
}

// Every message of every kind, as it is written to a client (stamped), has
// exactly one "rev" key: the stamp's. The bodies of board and suites keep the
// count of their own changes under another name.
func TestEveryStreamMessageHasOneRevKey(t *testing.T) {
	c := New(Options{Source: &fakeSource{obs: idleObs(start)}, Config: testConfig(), Version: "test",
		Now: func() time.Time { return start }})
	c.mu.Lock()
	now := start
	delta := entities.Delta{Rev: 3, Prev: 2, Upsert: []entities.Record{}, Remove: []entities.Key{}}
	msgs := []Message{
		c.encode(EventSnapshot, c.snapshotLocked()),
		c.encode(EventActivity, struct {
			Events []string `json:"events"`
		}{[]string{}}),
		c.encode(EventBoard, &board.View{Kind: "folder", Rev: 4, Cards: []board.Card{}, Malformed: []board.Malformed{}}),
		c.encode(EventSuites, &suites.View{Kind: "folder", Rev: 5}),
		c.encode(EventBoardAct, &boardActs{Writes: []board.Act{}, Reads: []board.Read{}}),
		c.encode(EventHeartbeat, c.heartbeatLocked(now)),
		c.encodeBytes(EventState, mustJSON(c.stateLocked(now))),
		{Event: EventEntities, Data: mustJSON(delta), Rev: delta.Rev, At: now},
	}
	for _, ev := range []string{EventWork, EventPipeline, EventMemory, EventUsage, EventSystem, EventExpenses} {
		msgs = append(msgs, c.encode(ev, struct{}{}), c.encode(ev, map[string]int{"n": 1}))
	}
	c.mu.Unlock()
	seen := map[string]bool{}
	for _, m := range msgs {
		seen[m.Event] = true
		keys := topLevelKeys(t, Stamp(m.Data, "run-1", m.Rev, m.At))
		n := 0
		for _, k := range keys {
			if k == "rev" {
				n++
			}
		}
		if n != 1 || keys[0] != "rev" {
			t.Errorf("%s: %d \"rev\" keys in %v", m.Event, n, keys)
		}
	}
	for _, ev := range []string{EventSnapshot, EventState, EventActivity, EventBoard, EventSuites, EventBoardAct,
		EventHeartbeat, EventEntities, EventWork, EventPipeline, EventMemory, EventUsage, EventSystem, EventExpenses} {
		if !seen[ev] {
			t.Errorf("no %s message was checked", ev)
		}
	}
}

// The view of a board and of a test queue carry their own revision as
// "viewRev".
func TestBoardAndSuitesBodiesNameTheirOwnRevision(t *testing.T) {
	for name, v := range map[string]any{
		"board":  &board.View{Rev: 4, Cards: []board.Card{}},
		"suites": &suites.View{Rev: 5},
	} {
		b, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		var got map[string]any
		if err := json.Unmarshal(b, &got); err != nil {
			t.Fatal(err)
		}
		if _, ok := got["rev"]; ok {
			t.Errorf("%s: the body has a rev key", name)
		}
		if got["viewRev"] == nil || got["viewRev"].(float64) == 0 {
			t.Errorf("%s: no viewRev: %s", name, b)
		}
	}
}
