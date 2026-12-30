package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// partOf reads the part fields of an entities body (zero when it has none).
func partOf(t *testing.T, e streamEvent) (part, parts int) {
	t.Helper()
	var b struct {
		Part  int `json:"part"`
		Parts int `json:"parts"`
	}
	if err := json.Unmarshal([]byte(e.data), &b); err != nil {
		t.Fatalf("%s: %v", e.name, err)
	}
	return b.Part, b.Parts
}

// A pipeline far over the body limit makes an entities delta that is cut into
// parts. The parts of one delta share one rev, carry part 1..n and parts n,
// go out back to back, and nothing with an older rev follows them. A stream
// without entities=1 gets no entities event at all, and its revs still rise.
func TestSplitEntitiesPartsGoOutTogetherOnTheWire(t *testing.T) {
	for _, stream := range []string{"api/stream", "api/stream?entities=1"} {
		withEntities := strings.Contains(stream, "entities=1")
		r := newRigOn(t, stream)
		collectFor(r, nil, 700*time.Millisecond) // the start-up burst
		var got []streamEvent
		for round := 1; round <= 2; round++ {
			changeEverything(t, r, round)
			got = awaitRound(t, r, stream, round, got)
			got = collectFor(r, got, 400*time.Millisecond)
		}

		revs := checkRevKeys(t, stream, got)
		groups := checkOrder(t, stream, got, revs)
		if withEntities && groups == 0 {
			t.Errorf("%s: no entities delta was split into parts (%d events)", stream, len(got))
		}
		if !withEntities && len(got) < 3 {
			t.Errorf("%s: only %d events came", stream, len(got))
		}
	}
}

// changeEverything rewrites the pipeline, with its neighbours, for a round.
func changeEverything(t *testing.T, r *rig, round int) {
	t.Helper()
	// About 800 KB of tasks: several parts of about 256 KiB. Other
	// changes follow at once, so the stream has neighbours to order.
	// Written whole (the server reads it on a timer, never half a file).
	putFile(t, filepath.Join(r.dir, "pipeline.tmp"), pipelineText(round, 8, 100))
	if err := os.Rename(filepath.Join(r.dir, "pipeline.tmp"), filepath.Join(r.dir, "pipeline.json")); err != nil {
		t.Fatal(err)
	}
	putFile(t, filepath.Join(r.dir, "queue", "queue.json"), queueText(round))
	putFile(t, filepath.Join(r.dir, "work.json"), `{"schema":1,"generated_at":"2026-12-22T10:00:00Z","n":`+strconv.Itoa(round)+`}`)
	appendMove(t, filepath.Join(r.dir, "board", "events.jsonl"), round)
}

// awaitRound adds the events of a round to got, until the pipeline of the
// round is there.
func awaitRound(t *testing.T, r *rig, stream string, round int, got []streamEvent) []streamEvent {
	t.Helper()
	withEntities := strings.Contains(stream, "entities=1")
	// The pipeline is read on a 2 s timer behind a 2 s cache: wait for
	// the condition (its stamp, and with entities its last part).
	deadline := time.After(60 * time.Second)
wait:
	for {
		select {
		case e := <-r.events:
			got = append(got, e)
			part, parts := 0, 0
			if e.name == "entities" {
				part, parts = partOf(t, e)
			}
			if (withEntities && part > 0 && part == parts) || (!withEntities && e.name == "pipeline") {
				break wait
			}
		case <-deadline:
			t.Fatalf("%s: the pipeline of round %d never reached the stream (%d events)", stream, round, len(got))
		}
	}
	return got
}

// checkRevKeys returns each event's rev; each carries one.
func checkRevKeys(t *testing.T, stream string, got []streamEvent) []float64 {
	t.Helper()
	revs := make([]float64, len(got))
	for i, e := range got {
		revs[i] = stampRev(t, e)
		if n := revKeys(t, e); n != 1 {
			t.Errorf("%s: %s has %d \"rev\" keys", stream, e.name, n)
		}
	}
	return revs
}

// checkOrder checks that the revs rise along got, the parts of one delta
// counting as one message, and returns how many deltas came in parts.
func checkOrder(t *testing.T, stream string, got []streamEvent, revs []float64) int {
	t.Helper()
	withEntities := strings.Contains(stream, "entities=1")
	groups := 0
	for i := 0; i < len(got); i++ {
		part, parts := 0, 0
		if got[i].name == "entities" {
			part, parts = partOf(t, got[i])
		}
		if !withEntities && got[i].name == "entities" {
			t.Fatalf("%s: an entities event came without entities=1", stream)
		}
		if part == 0 {
			// Not a part: strictly newer than the message before.
			if i > 0 && revs[i] <= revs[i-1] {
				t.Errorf("%s: %s with rev %v after rev %v", stream, got[i].name, revs[i], revs[i-1])
			}
			continue
		}
		// The first part of a delta: the parts follow back to back.
		groups++
		if part != 1 || parts < 2 {
			t.Fatalf("%s: a run of parts starts with part %d of %d", stream, part, parts)
		}
		if i > 0 && revs[i] <= revs[i-1] {
			t.Errorf("%s: parts with rev %v after rev %v", stream, revs[i], revs[i-1])
		}
		i = checkPartRun(t, stream, got, revs, i, parts)
	}
	return groups
}

// checkPartRun checks the run of parts that starts at got[i] and returns the
// index of its last message.
func checkPartRun(t *testing.T, stream string, got []streamEvent, revs []float64, i, parts int) int {
	t.Helper()
	for k := 0; k < parts; k++ {
		if i+k >= len(got) {
			t.Fatalf("%s: the stream ended after %d of %d parts", stream, k, parts)
		}
		e := got[i+k]
		p, n := 0, 0
		if e.name == "entities" {
			p, n = partOf(t, e)
		}
		if e.name != "entities" || p != k+1 || n != parts || revs[i+k] != revs[i] {
			t.Fatalf("%s: message %d of the run is %s part %d of %d rev %v, wants part %d of %d rev %v (another message between the parts, or a wrong rev)",
				stream, k+1, e.name, p, n, revs[i+k], k+1, parts, revs[i])
		}
	}
	last := i + parts - 1
	if last+1 < len(got) && revs[last+1] <= revs[last] {
		t.Errorf("%s: %s with rev %v follows the parts of rev %v", stream, got[last+1].name, revs[last+1], revs[last])
	}
	return last
}

// collectFor adds the events that come to got, until the stream is quiet.
func collectFor(r *rig, got []streamEvent, quiet time.Duration) []streamEvent {
	for {
		select {
		case e := <-r.events:
			got = append(got, e)
		case <-time.After(quiet):
			return got
		}
	}
}
