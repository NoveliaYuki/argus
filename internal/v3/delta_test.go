package v3

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"agentmonitor/internal/entities"
)

const pipeDoc = `{"generated_at":"2026-12-20T10:00:00Z","lanes":[
 {"name":"L1","kind":"coordinator","tasks":[
  {"task":"T-1","title":"one","age_s":5,"steps":[{"job":"J-1","status":"running","beat_age_s":3},{"job":"J-2","status":"done"}]},
  {"task":"T-2","title":"two","steps":[]}]},
 {"name":"L2","kind":"worker","tasks":[]}]}`

func TestPipelineItemsCutsLanesTasksAndJobs(t *testing.T) {
	items, err := pipelineItems([]byte(pipeDoc))
	if err != nil {
		t.Fatal(err)
	}
	want := []entities.Key{
		{Kind: entities.KindLane, ID: "L1"}, {Kind: entities.KindLane, ID: "L2"},
		{Kind: entities.KindTask, ID: "T-1"}, {Kind: entities.KindTask, ID: "T-2"},
		{Kind: entities.KindJob, ID: "J-1"}, {Kind: entities.KindJob, ID: "J-2"},
	}
	if len(items) != len(want)+1 { // and the pipeline record
		t.Fatalf("%d records, want %d", len(items), len(want)+1)
	}
	if _, ok := items[entities.Key{Kind: entities.KindPipeline, ID: entities.PipelineID}]; !ok {
		t.Fatal("no pipeline record")
	}
	for _, k := range want {
		if _, ok := items[k]; !ok {
			t.Fatalf("missing %v", k)
		}
	}
	var task, job map[string]any
	if err := json.Unmarshal(items[entities.Key{Kind: entities.KindTask, ID: "T-1"}].Make(), &task); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(items[entities.Key{Kind: entities.KindJob, ID: "J-1"}].Make(), &job); err != nil {
		t.Fatal(err)
	}
	if task["lane"] != "L1" || task["steps"] != nil || job["task"] != "T-1" {
		t.Fatalf("records are not self-contained: task %v job %v", task, job)
	}
	if _, err := pipelineItems([]byte("{")); err == nil {
		t.Fatal("a broken document was accepted")
	}
}

func TestPipelineItemsIgnoreClocksButNotChanges(t *testing.T) {
	a, _ := pipelineItems([]byte(pipeDoc))
	later := strings.NewReplacer(`"age_s":5`, `"age_s":65`, `"beat_age_s":3`, `"beat_age_s":63`, "10:00:00Z", "10:01:00Z").Replace(pipeDoc)
	b, _ := pipelineItems([]byte(later))
	for k, it := range a {
		if b[k].FP != it.FP {
			t.Errorf("%v changed with the clock only", k)
		}
	}
	changed, _ := pipelineItems([]byte(strings.Replace(pipeDoc, `"status":"running"`, `"status":"done"`, 1)))
	if changed[entities.Key{Kind: entities.KindJob, ID: "J-1"}].FP == a[entities.Key{Kind: entities.KindJob, ID: "J-1"}].FP {
		t.Error("a status change was not seen")
	}
	if changed[entities.Key{Kind: entities.KindJob, ID: "J-2"}].FP != a[entities.Key{Kind: entities.KindJob, ID: "J-2"}].FP {
		t.Error("an untouched job changed")
	}
}

func TestPipelineDeltaEqualsNextReading(t *testing.T) {
	l := entities.NewLedger()
	first, _ := pipelineItems([]byte(pipeDoc))
	l.Update(PipelineKinds, first, 1)
	client := entities.Table{}
	client.Apply(l.Since(0))
	next := strings.NewReplacer(`"status":"running"`, `"status":"done"`, `{"task":"T-2","title":"two","steps":[]}`, `{"task":"T-3","title":"three","steps":[{"job":"J-9","status":"running"}]}`).Replace(pipeDoc)
	items, _ := pipelineItems([]byte(next))
	d := l.Update(PipelineKinds, items, 2)
	if len(d.Upsert) != 4 || len(d.Remove) != 1 { // J-1, L1 (its task order), T-3 and J-9 changed or came; T-2 went
		t.Fatalf("delta: %d upserts, %d removes", len(d.Upsert), len(d.Remove))
	}
	client.Apply(d)
	full := entities.Table{}
	full.Apply(l.Since(0))
	if len(client) != len(items) || len(full) != len(items) {
		t.Fatalf("client %d, full %d, want %d", len(client), len(full), len(items))
	}
	for k, r := range full {
		if string(client[k].Data) != string(r.Data) {
			t.Fatalf("%v differs after the delta", k)
		}
	}
}

func TestPipelineItemsOfTheDemoAndOff(t *testing.T) {
	s := New(Options{Demo: true, Now: time.Now})
	items, err := s.PipelineItems(context.Background())
	if err != nil || len(items) < 20 {
		t.Fatalf("demo: %d records, %v", len(items), err)
	}
	kinds := map[string]int{}
	for k := range items {
		kinds[k.Kind]++
	}
	if kinds[entities.KindLane] == 0 || kinds[entities.KindTask] == 0 || kinds[entities.KindJob] == 0 {
		t.Fatalf("kinds: %v", kinds)
	}
	if off, err := New(Options{}).PipelineItems(context.Background()); err != nil || len(off) != 0 {
		t.Fatalf("without asys: %d %v", len(off), err)
	}
}

func TestPipelineWatcherHandsOverEntities(t *testing.T) {
	s := New(Options{Demo: true, Now: time.Now})
	var mu sync.Mutex
	var kinds []string
	var n int
	got := make(chan struct{}, 1)
	w := s.Pipeline().Every(5 * time.Millisecond).OnEntities(func(k []string, items map[entities.Key]entities.Item) {
		mu.Lock()
		kinds, n = k, len(items)
		mu.Unlock()
		select {
		case got <- struct{}{}:
		default:
		}
	})
	stop := w.Start(func(string, any) {})
	defer stop()
	select {
	case <-got:
	case <-time.After(20 * time.Second):
		t.Fatal("no first table")
	}
	mu.Lock()
	defer mu.Unlock()
	if n == 0 || strings.Join(kinds, ",") != "pipeline,lane,task,job" {
		t.Fatalf("kinds %v, %d records", kinds, n)
	}
}
