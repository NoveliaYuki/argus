package v3

import (
	"crypto/sha256"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"sort"
	"strings"
	"testing"
	"time"
)

var updateGolden = flag.Bool("update", false, "write the golden answers anew")

var goldenNow = time.Date(2031, 3, 14, 15, 9, 26, 0, time.UTC)

// demoAnswers lists a hash of every demo answer of the pipeline, task and job
// endpoints at one time, as the page would be sent it.
func demoAnswers(t testing.TB) string {
	var out strings.Builder
	add := func(name string, v any) {
		b, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		fmt.Fprintf(&out, "%s %x\n", name, sha256.Sum256(b))
	}
	s := &Service{since: goldenNow}
	for _, scale := range []int{0, 1, 7, MaxScale} {
		d := s.demoData(goldenNow, scale)
		add(fmt.Sprintf("pipeline scale=%d", scale), d.pipelineJSON())
		if scale == 1 || scale == 7 {
			continue
		}
		demoDocuments(d, fmt.Sprintf("scale=%d", scale), add)
	}
	d := s.demoData(goldenNow, 0)
	d.apply(func(string) bool { return true })
	add("answered pipeline", d.pipelineJSON())
	demoDocuments(d, "answered", add)
	return out.String()
}

func demoDocuments(d *demoData, set string, add func(string, any)) {
	for _, lt := range d.tasks {
		add(set+" task "+lt.id, d.taskShow(lt))
	}
	jobs := make([]string, 0, len(d.byJob))
	for id := range d.byJob {
		jobs = append(jobs, id)
	}
	sort.Strings(jobs)
	for _, id := range jobs {
		add(set+" job "+id, d.jobShow(d.byJob[id], d.jobTask[id]))
	}
}

func checkGolden(t *testing.T, path, got string) {
	t.Helper()
	if *updateGolden {
		if err := os.WriteFile(path, []byte(got), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	g, w := strings.Split(got, "\n"), strings.Split(string(want), "\n")
	if len(g) != len(w) {
		t.Errorf("%d lines, the golden file has %d", len(g), len(w))
	}
	for i := range min(len(g), len(w)) {
		if g[i] != w[i] {
			t.Fatalf("line %d: got %q, want %q", i+1, g[i], w[i])
		}
	}
}

func TestDemoAnswersGolden(t *testing.T) {
	checkGolden(t, "testdata/demo_answers.golden", demoAnswers(t))
}

func BenchmarkDemoPipeline(b *testing.B) {
	s := &Service{since: goldenNow}
	for b.Loop() {
		if _, err := json.Marshal(s.demoData(goldenNow, 0).pipelineJSON()); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkDemoTaskShow(b *testing.B) {
	s := &Service{since: goldenNow}
	d := s.demoData(goldenNow, 0)
	for b.Loop() {
		for _, lt := range d.tasks {
			d.taskShow(lt)
		}
	}
}
