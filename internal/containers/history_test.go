package containers

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestHistoryRing(t *testing.T) {
	var h histStore
	t0 := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	step, window := 30*time.Second, time.Hour
	// A point every 10 s: only every third is kept (the step is 30 s).
	for i := 0; i < 30; i++ {
		h.add("k", histPoint{t0.Add(time.Duration(i) * 10 * time.Second), float64(i), 5}, step, window)
	}
	cpu, mem := h.get("k", t0.Add(290*time.Second), window)
	if len(cpu) != 10 || len(mem) != 10 || cpu[0] != 0 || cpu[1] != 3 || cpu[9] != 27 {
		t.Fatalf("kept %v, want every third sample (10 points)", cpu)
	}
	// Bounded: a long run keeps at most maxHistPoints points inside the window.
	for i := 0; i < 500; i++ {
		h.add("j", histPoint{t0.Add(time.Duration(i) * step), 1, 1}, step, window)
	}
	end := t0.Add(500 * step)
	cpu, _ = h.get("j", end, window)
	if len(cpu) > maxHistPoints || len(cpu) < 100 {
		t.Fatalf("%d points, want at most %d", len(cpu), maxHistPoints)
	}
	// Older than the window is not sent.
	if cpu, _ = h.get("j", end.Add(3*time.Hour), window); len(cpu) != 0 {
		t.Errorf("points older than the window were sent: %d", len(cpu))
	}
	h.keep(map[string]bool{})
	if cpu, _ = h.get("j", end, window); len(cpu) != 0 {
		t.Errorf("a container that is gone kept its history")
	}
}

func TestHistoryInTheView(t *testing.T) {
	st := &statsState{samples: map[string]statSample{}, hist: &histStore{}}
	now := time.Now()
	start := now.Add(-time.Minute)
	c := Container{rt: "r", full: "f1", RawState: "running", State: "running", StartedAt: &start}
	raw := func(total, sys float64) apiStats {
		var s apiStats
		s.CPU.Usage.Total, s.CPU.System, s.CPU.Online = total, sys, 1
		s.Memory.Usage = 10 << 20
		return s
	}
	for i := 0; i < 4; i++ {
		at := now.Add(time.Duration(i) * 30 * time.Second)
		mergeStats(st, []statsResult{{c, raw(float64(i+1)*1e8*float64(i+1), float64(i+1)*1e9), at}}, 30*time.Second, time.Hour)
	}
	w := world{ok: true, lists: map[string][]Container{"r": {c}}}
	applyStats(&w, st, now.Add(2*time.Minute), time.Hour)
	got := w.lists["r"][0]
	if len(got.CPUHistory) < 2 || len(got.CPUHistory) != len(got.MemHistory) || got.MemHistory[0] != 10 {
		t.Fatalf("history cpu %v mem %v", got.CPUHistory, got.MemHistory)
	}
	b, _ := json.Marshal(got)
	if !strings.Contains(string(b), `"cpuHistory":[`) || !strings.Contains(string(b), `"memHistory":[`) {
		t.Errorf("not in the JSON: %s", b)
	}
	// A stopped container: no history, and its ring is dropped.
	c.RawState, c.State = "exited", "stopped"
	w = world{ok: true, lists: map[string][]Container{"r": {c}}}
	applyStats(&w, st, now, time.Hour)
	if len(w.lists["r"][0].CPUHistory) != 0 {
		t.Errorf("a stopped container has history")
	}
	if cpu, _ := st.hist.get("r/f1", now.Add(time.Minute), time.Hour); len(cpu) != 0 {
		t.Errorf("ring kept after the container stopped")
	}
}
