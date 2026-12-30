package v3

import (
	"encoding/json"
	"fmt"
	"math/rand"
	"reflect"
	"testing"
	"time"

	"agentmonitor/internal/entities"
	"agentmonitor/internal/work"
)

// rebuildPipeline puts a table of pipeline records back into the document the
// pipeline answered (without the clock fields): the lanes, tasks and steps in
// the order the records list, the counts, edges and source from the pipeline
// record.
func rebuildPipeline(t *testing.T, tab entities.Table) map[string]any {
	t.Helper()
	data := func(kind, id string) map[string]any {
		r, ok := tab[entities.Key{Kind: kind, ID: id}]
		if !ok {
			t.Fatalf("no %s %s", kind, id)
		}
		var m map[string]any
		if err := json.Unmarshal(r.Data, &m); err != nil {
			t.Fatal(err)
		}
		return m
	}
	doc := data(entities.KindPipeline, entities.PipelineID)
	lanes := []any{}
	names, _ := doc["lanes"].([]any)
	for _, n := range names {
		lane := data(entities.KindLane, n.(string))
		tasks := []any{}
		ids, _ := lane["task_order"].([]any)
		delete(lane, "task_order")
		for _, id := range ids {
			task := data(entities.KindTask, id.(string))
			steps := []any{}
			jobs, _ := task["step_order"].([]any)
			delete(task, "step_order")
			delete(task, "lane")
			for _, j := range jobs {
				step := data(entities.KindJob, j.(string))
				delete(step, "task")
				steps = append(steps, step)
			}
			task["steps"] = steps
			tasks = append(tasks, task)
		}
		lane["tasks"] = tasks
		lanes = append(lanes, lane)
	}
	doc["lanes"] = lanes
	return work.DropClocks(doc).(map[string]any)
}

// randomPipeline makes a document with lanes, tasks in a changing order,
// steps, counts and edges.
func randomPipeline(r *rand.Rand, tick int) []byte {
	lanes := []any{}
	next := 0
	for l := 0; l < 1+r.Intn(4); l++ {
		tasks := []any{}
		ids := r.Perm(6)[:r.Intn(6)]
		for _, k := range ids {
			steps := []any{}
			for _, j := range r.Perm(3)[:r.Intn(3)] {
				steps = append(steps, map[string]any{
					"job": fmt.Sprintf("J-%d-%d-%d", l, k, j), "status": []string{"running", "done", "failed"}[r.Intn(3)],
					"beat_age_s": tick,
				})
			}
			tasks = append(tasks, map[string]any{
				"task": fmt.Sprintf("T-%d", k+10*l), "title": fmt.Sprint("t", r.Intn(3)), "age_s": tick, "steps": steps,
			})
			next++
		}
		lanes = append(lanes, map[string]any{"name": fmt.Sprintf("L%d", l), "kind": "worker", "tasks": tasks})
	}
	edges := []any{}
	for e := 0; e < r.Intn(4); e++ {
		edges = append(edges, map[string]any{"from": fmt.Sprint("T-", e), "to": fmt.Sprint("T-", e+1), "type": "after"})
	}
	b, _ := json.Marshal(map[string]any{
		"schema": 1, "source": []string{"asys", "demo"}[r.Intn(2)], "generated_at": fmt.Sprint("t", tick), "fresh_s": tick,
		"counts": map[string]any{"active": r.Intn(5), "running_jobs": r.Intn(5)}, "edges": edges, "lanes": lanes,
	})
	return b
}

// Deltas applied to a snapshot give the pipeline document again, exactly:
// the counts, the edges, the source and the order of lanes, tasks and steps
// included.
func TestPipelineDeltasRebuildTheDocumentExactly(t *testing.T) {
	r := rand.New(rand.NewSource(7))
	l := entities.NewLedger()
	client := entities.Table{}
	for rev := uint64(1); rev <= 200; rev++ {
		doc := randomPipeline(r, int(rev))
		items, err := pipelineItems(doc)
		if err != nil {
			t.Fatal(err)
		}
		d := l.Update(PipelineKinds, items, rev)
		if rev == 1 {
			client.Apply(l.Since(0)) // the snapshot
		} else {
			client.Apply(d)
		}
		var want map[string]any
		if err := json.Unmarshal(doc, &want); err != nil {
			t.Error(err)
		}
		want = work.DropClocks(want).(map[string]any)
		got := rebuildPipeline(t, client)
		if !reflect.DeepEqual(want, got) {
			wb, _ := json.Marshal(want)
			gb, _ := json.Marshal(got)
			t.Fatalf("rev %d: the rebuilt document differs\nwant %s\ngot  %s", rev, wb, gb)
		}
	}
}

// The demo's pipeline (every lane kind, edges, counts, vault) is rebuilt
// exactly from its records too.
func TestDemoPipelineRebuildsExactlyFromRecords(t *testing.T) {
	s := New(Options{Demo: true, Now: time.Now})
	raw, err := json.Marshal(s.demoData(s.o.Now(), 0).pipelineJSON())
	if err != nil {
		t.Fatal(err)
	}
	items, err := pipelineItems(raw)
	if err != nil {
		t.Fatal(err)
	}
	l := entities.NewLedger()
	l.Update(PipelineKinds, items, 1)
	client := entities.Table{}
	client.Apply(l.Since(0))
	var want map[string]any
	if err := json.Unmarshal(raw, &want); err != nil {
		t.Fatal(err)
	}
	want = work.DropClocks(want).(map[string]any)
	if got := rebuildPipeline(t, client); !reflect.DeepEqual(want, got) {
		t.Fatal("the demo pipeline is not rebuilt exactly")
	}
}
