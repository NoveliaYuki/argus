package server

import (
	"encoding/json"
	"testing"

	"agentmonitor/internal/collector"
)

func msg(event, data string) collector.Message {
	return collector.Message{Event: event, Data: []byte(data)}
}

func events(t *testing.T, ms []collector.Message) []string {
	t.Helper()
	var out []string
	for _, m := range ms {
		out = append(out, m.Event)
	}
	return out
}

func TestCoalesceKeepsNewestPictureAndEveryEvent(t *testing.T) {
	var c coalescer
	c.add(msg("activity", `{"events":[{"id":"a"}]}`))
	c.add(msg("state", `{"n":1}`))
	c.add(msg("board", `{"rev":1}`))
	c.add(msg("activity", `{"events":[{"id":"b"},{"id":"c"}]}`))
	c.add(msg("state", `{"n":2}`))
	c.add(msg("board", `{"rev":2}`))
	c.add(msg("heartbeat", `{}`))
	got := c.take()
	if want := []string{"activity", "state", "board"}; len(got) != 3 || got[0].Event != want[0] || got[1].Event != want[1] || got[2].Event != want[2] {
		t.Fatalf("order %v", events(t, got))
	}
	if string(got[1].Data) != `{"n":2}` || string(got[2].Data) != `{"rev":2}` {
		t.Fatalf("newest wins: %s %s", got[1].Data, got[2].Data)
	}
	var a activityBody
	if err := json.Unmarshal(got[0].Data, &a); err != nil || len(a.Events) != 3 {
		t.Fatalf("activity merged: %s (%v)", got[0].Data, err)
	}
	if idOf(a.Events[0]) != "a" || idOf(a.Events[1]) != "b" || idOf(a.Events[2]) != "c" {
		t.Fatalf("events keep their order: %s", got[0].Data)
	}
	if len(c.take()) != 0 {
		t.Fatal("take empties the coalescer")
	}
}

func TestCoalesceSnapshotReplacesWhatWaits(t *testing.T) {
	var c coalescer
	c.add(msg("activity", `{"events":[{"id":"a"}]}`))
	c.add(msg("state", `{"n":1}`))
	c.add(msg("snapshot", `{"full":1}`))
	c.add(msg("heartbeat", `{}`))
	c.add(msg("activity", `{"events":[{"id":"b"}]}`))
	got := c.take()
	if len(got) != 2 || got[0].Event != "snapshot" || got[1].Event != "activity" {
		t.Fatalf("got %v", events(t, got))
	}
}

func TestCoalesceHeartbeatAloneStays(t *testing.T) {
	var c coalescer
	c.add(msg("heartbeat", `{"a":1}`))
	c.add(msg("heartbeat", `{"a":2}`))
	got := c.take()
	if len(got) != 1 || string(got[0].Data) != `{"a":2}` {
		t.Fatalf("got %v", got)
	}
}

func TestCoalesceActivityReplacedAndRemoved(t *testing.T) {
	var c coalescer
	c.add(msg("activity", `{"events":[{"id":"a","text":"old"}],"replaced":[{"id":"r","text":"1"}]}`))
	c.add(msg("activity", `{"events":[{"id":"b"}],"replaced":[{"id":"a","text":"new"},{"id":"r","text":"2"},{"id":"z","text":"3"}],"removed":["q"]}`))
	c.add(msg("activity", `{"events":[],"removed":["b"]}`))
	got := c.take()
	if len(got) != 1 {
		t.Fatalf("one activity: %v", events(t, got))
	}
	var a activityBody
	if err := json.Unmarshal(got[0].Data, &a); err != nil {
		t.Fatal(err)
	}
	if len(a.Events) != 1 || idOf(a.Events[0]) != "a" || string(a.Events[0]) != `{"id":"a","text":"new"}` {
		t.Fatalf("a was replaced in place, b removed: %s", got[0].Data)
	}
	if len(a.Replaced) != 2 || string(a.Replaced[0]) != `{"id":"r","text":"2"}` || idOf(a.Replaced[1]) != "z" {
		t.Fatalf("replaced: %s", got[0].Data)
	}
	if len(a.Removed) != 2 || a.Removed[0] != "q" || a.Removed[1] != "b" {
		t.Fatalf("removed: %s", got[0].Data)
	}
}

func TestCoalesceBoardActsJoin(t *testing.T) {
	var c coalescer
	c.add(msg("boardact", `{"writes":[{"n":1}],"reads":[]}`))
	c.add(msg("boardact", `{"writes":[{"n":2}],"reads":[{"r":1}]}`))
	got := c.take()
	if len(got) != 1 || string(got[0].Data) != `{"writes":[{"n":1},{"n":2}],"reads":[{"r":1}]}` {
		t.Fatalf("got %s", got[0].Data)
	}
}
