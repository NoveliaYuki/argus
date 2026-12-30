package v3

import (
	"encoding/json"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"agentmonitor/internal/entities"
)

func TestPipelineIsNotReadWhileNobodyFollowsEntities(t *testing.T) {
	s := New(Options{Demo: true, Now: time.Now})
	var tables atomic.Int32
	var wanted atomic.Bool
	w := s.Pipeline().Every(5 * time.Millisecond).
		OnEntities(func([]string, map[entities.Key]entities.Item) { tables.Add(1) }).
		Wanted(wanted.Load)
	stop := w.Start(func(string, any) {})
	defer stop()
	time.Sleep(100 * time.Millisecond) // many timer rounds, none may read
	if n := tables.Load(); n != 0 {
		t.Fatalf("the pipeline was cut %d times with no client of entities", n)
	}
	w.Read(t.Context()) // on demand, whoever follows
	if tables.Load() != 1 {
		t.Fatalf("Read must hand the table on once, got %d", tables.Load())
	}
	wanted.Store(true)
	deadline := time.Now().Add(20 * time.Second)
	for tables.Load() < 2 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if tables.Load() < 2 {
		t.Fatal("with a client following, a reading must be handed on")
	}
}

// bigPipeline is n lanes of tasks with steps, as the pipeline answers.
func bigPipeline(n int) []byte {
	var b strings.Builder
	b.WriteString(`{"generated_at":"2026-12-20T10:00:00Z","lanes":[`)
	for l := 0; l < n; l++ {
		if l > 0 {
			b.WriteByte(',')
		}
		fmt.Fprintf(&b, `{"name":"L%d","kind":"worker","tasks":[`, l)
		for k := 0; k < 10; k++ {
			if k > 0 {
				b.WriteByte(',')
			}
			fmt.Fprintf(&b, `{"task":"T-%d-%d","title":"task %d","age_s":%d,"steps":[{"job":"J-%d-%d-a","status":"running","beat_age_s":3},{"job":"J-%d-%d-b","status":"done"}]}`,
				l, k, k, k, l, k, l, k)
		}
		b.WriteString(`]}`)
	}
	b.WriteString(`]}`)
	return []byte(b.String())
}

// An unchanged reading encodes nothing: Make never runs for it, and the
// cut costs no more than a bounded number of allocations per record.
func TestUnchangedPipelineReadingEncodesNothing(t *testing.T) {
	doc := bigPipeline(10) // 10 lanes, 100 tasks, 200 jobs
	first, err := pipelineItems(doc)
	if err != nil {
		t.Fatal(err)
	}
	var made int
	led := entities.NewLedger()
	led.Update(PipelineKinds, first, 1)
	again, _ := pipelineItems(doc)
	for k, it := range again {
		inner := it.Make
		it.Make = func() json.RawMessage { made++; return inner() }
		again[k] = it
	}
	if d := led.Update(PipelineKinds, again, 2); !d.Empty() || made != 0 {
		t.Fatalf("an unchanged reading gave %d upserts and made %d records", len(d.Upsert), made)
	}
}

func BenchmarkPipelineItems310Records(b *testing.B) {
	doc := bigPipeline(10)
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		if _, err := pipelineItems(doc); err != nil {
			b.Fatal(err)
		}
	}
}

// The cut of 310 records stays under a budget (measured about 0.5 ms; the
// budget leaves room for a slow machine, not for a second encode of every
// record).
func TestPipelineItemsBudget(t *testing.T) {
	if testing.Short() {
		t.Skip("budget run")
	}
	doc := bigPipeline(10)
	r := testing.Benchmark(func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			_, _ = pipelineItems(doc) // the decoding is checked above; this run only counts
		}
	})
	t.Logf("%.2f ms, %d KB, %d allocs per reading", float64(r.NsPerOp())/1e6, r.AllocedBytesPerOp()>>10, r.AllocsPerOp())
	if r.AllocsPerOp() > 14000 {
		t.Errorf("%d allocations per reading are over the budget", r.AllocsPerOp())
	}
}
