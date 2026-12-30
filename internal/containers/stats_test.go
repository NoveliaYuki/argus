package containers

import (
	"encoding/json"
	"math"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"agentmonitor/internal/server"
)

func TestStatsInTheView(t *testing.T) {
	h := newHarness(t, true)
	s := openSSE(t, h.url("/api/containers/stream"))
	web, queue, db := viewWithCPU(t, s)
	checkStatsNumbers(t, web, queue, db)
	for _, r := range h.f.seen("GET /containers/") {
		if strings.HasSuffix(r, "/stats") && strings.Contains(r, strings.Repeat("b2", 32)) {
			t.Errorf("stats asked of a stopped container: %s", r)
		}
	}

	// Stats stop with the last watcher, like everything else.
	s.close()
	waitFor(t, "the watcher to leave", func() bool { return h.svc.Watchers() == 0 })
	time.Sleep(20 * time.Millisecond)
	before := len(h.f.seen("GET /containers/"))
	time.Sleep(250 * time.Millisecond)
	if after := len(h.f.seen("GET /containers/")); after != before {
		t.Errorf("stats still read after the last watcher left: %d -> %d", before, after)
	}
}

// viewWithCPU reads views until web and queue have their CPU use.
func viewWithCPU(t *testing.T, s *sseReader) (web, queue, db Container) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		var v View
		must(t, json.Unmarshal([]byte(s.next(t, EventContainers, 3*time.Second)), &v))
		for _, c := range v.Containers {
			switch c.Name {
			case "web":
				web = c
			case "queue":
				queue = c
			case "db":
				db = c
			}
		}
		if web.CPU != nil && queue.CPU != nil {
			break
		}
	}
	return web, queue, db
}

// checkStatsNumbers checks what the fake's samples make.
func checkStatsNumbers(t *testing.T, web, queue, db Container) {
	t.Helper()
	if web.CPU == nil || *web.CPU != 25 {
		t.Fatalf("web CPU = %v, want exactly 25%% (two samples of the fake)", web.CPU)
	}
	if web.Memory == nil || *web.Memory != 48<<20 || web.MemoryLimit == nil || *web.MemoryLimit != 512<<20 {
		t.Errorf("web memory = %v / %v, want 48 MiB (page cache left out) of 512 MiB", web.Memory, web.MemoryLimit)
	}
	if queue.CPU == nil || *queue.CPU != 25 || queue.MemoryLimit != nil {
		t.Errorf("queue: CPU %v, limit %v (no limit should stay unknown)", queue.CPU, queue.MemoryLimit)
	}
	if db.CPU != nil || db.Memory != nil {
		t.Errorf("a stopped container has CPU %v and memory %v", db.CPU, db.Memory)
	}
}

func TestSlowStatsNeverHoldUpTheList(t *testing.T) {
	h := newHarness(t, true)
	h.f.mu.Lock()
	// A stats answer takes a minute (or until the client goes): the first
	// round is still waiting for the whole test, so whatever the list does
	// meanwhile does not depend on it, however busy the machine is.
	h.f.statsDelay = time.Minute
	h.f.mu.Unlock()
	s := openSSE(t, h.url("/api/containers/stream"))
	s.next(t, EventContainers, 3*time.Second)
	// Let the first (slow) round start, then wait for list readings while it waits.
	waitFor(t, "a stats request", func() bool { return len(h.f.seen("GET /containers/"+strings.Repeat("a1", 32)+"/stats")) > 0 })
	lists := len(h.f.seen("GET /containers/json"))
	waitFor(t, "five list readings while the stats round waits", func() bool { return len(h.f.seen("GET /containers/json"))-lists >= 5 })
	// An action's result shows at once, not after the stats round.
	ok := map[string]string{"Origin": h.own, "Sec-Fetch-Site": "same-origin", server.TokenHeader: h.srv.Token()}
	if code, _ := h.do(t, "POST", "/api/containers/"+strings.Repeat("a1", 6)+"/stop", ok); code != http.StatusOK {
		t.Fatalf("stop: %d", code)
	}
	for {
		var v View
		must(t, json.Unmarshal([]byte(s.next(t, EventContainers, 3*time.Second)), &v))
		stopped := false
		for _, c := range v.Containers {
			if c.Name == "web" && c.State == "stopped" {
				stopped = true
			}
		}
		if stopped {
			break
		}
	}
	// (The stopped container showed while the stats round, which takes a
	// minute, was still waiting: it did not wait for it.)
	// One round at a time: with answers that never come, queue's stats
	// were asked at most once.
	time.Sleep(time.Second)
	if n := len(h.f.seen("GET /containers/" + strings.Repeat("c3", 32) + "/stats")); n > 1 {
		t.Errorf("%d stats requests for one container while its first answer was still pending", n)
	}
}

func TestFailingStatsStayAtTheirPace(t *testing.T) {
	h := newHarness(t, true)
	h.svc.opts.StatsInterval = 300 * time.Millisecond // before any watcher, so before the loop starts
	h.f.mu.Lock()
	h.f.statsFail = true
	h.f.mu.Unlock()
	s := openSSE(t, h.url("/api/containers/stream"))
	s.next(t, EventContainers, 3*time.Second)
	// Lists are read every 30 ms and stats rounds every 300 ms: count in
	// readings, not seconds. Wait for 60 lists and at least two stats
	// requests, then the stats must have stayed at their own, slower pace.
	waitFor(t, "readings", func() bool {
		return len(h.f.seen("GET /containers/json")) >= 60 && len(h.f.seen("GET /containers/"+strings.Repeat("a1", 32)+"/stats")) >= 2
	})
	n := len(h.f.seen("GET /containers/" + strings.Repeat("a1", 32) + "/stats"))
	lists := len(h.f.seen("GET /containers/json"))
	if n*3 > lists {
		t.Errorf("%d failing stats requests against %d list readings: not at their own pace", n, lists)
	}
	var v View
	h.svc.mu.Lock()
	v, _ = viewFor(h.svc.world, "")
	h.svc.mu.Unlock()
	for _, c := range v.Containers {
		if c.CPU != nil || c.Memory != nil {
			t.Errorf("%s shows %v / %v from failing stats", c.Name, c.CPU, c.Memory)
		}
	}
}

func TestSampleFrom(t *testing.T) {
	at := time.Date(2026, 12, 7, 8, 0, 0, 0, time.UTC)
	var raw apiStats
	raw.CPU.Usage.Total = 3e9
	raw.CPU.System = 100e9
	raw.CPU.Online = 4
	raw.PreCPU.Usage.Total = 1e9
	raw.PreCPU.System = 90e9
	got := sampleFrom(raw, statSample{}, false, "s", at)
	if got.cpu == nil || *got.cpu != 80 {
		t.Errorf("runtime's own previous sample: %v, want 80", got.cpu)
	}

	// No system CPU time: the time that passed counts.
	raw = apiStats{}
	raw.CPU.Usage.Total = 2e9
	prev := statSample{started: "s", at: at, cpuTotal: 1e9}
	got = sampleFrom(raw, prev, true, "s", at.Add(4*time.Second))
	if got.cpu == nil || *got.cpu != 25 {
		t.Errorf("by wall time: %v, want 25", got.cpu)
	}

	// Nonsense never becomes a figure: counters going back, NaN, huge.
	raw = apiStats{}
	raw.CPU.Usage.Total = 1e9
	raw.CPU.System = 50e9
	prev = statSample{started: "s", at: at, cpuTotal: 5e9, sysTotal: 40e9}
	got = sampleFrom(raw, prev, true, "s", at.Add(time.Second))
	if got.cpu == nil || *got.cpu != 0 {
		t.Errorf("counter went back: %v, want 0", got.cpu)
	}
	raw.CPU.Usage.Total = 1e30
	got = sampleFrom(raw, prev, true, "s", at.Add(time.Second))
	if got.cpu == nil || *got.cpu != 100 {
		t.Errorf("huge: %v, want clamped to one core", got.cpu)
	}
	got = sampleFrom(apiStats{}, statSample{}, false, "s", at)
	if got.cpu != nil || got.mem != nil || got.limit != nil {
		t.Errorf("empty answer gave %+v", got)
	}
	raw = apiStats{}
	raw.Memory.Usage = math.Inf(1)
	raw.Memory.Limit = math.NaN()
	if got = sampleFrom(raw, statSample{}, false, "s", at); got.mem != nil || got.limit != nil {
		t.Errorf("infinite memory gave %v / %v", got.mem, got.limit)
	}
}

func TestStatsOfOddAnswers(t *testing.T) {
	// A field of an unexpected type spoils only that field.
	var out apiStats
	err := json.Unmarshal([]byte(`{"cpu_stats":{"cpu_usage":{"total_usage":"lots"},"online_cpus":2},"memory_stats":{"usage":1048576}}`), &out)
	if err == nil {
		t.Fatal("expected a type error from the odd field")
	}
	if out.Memory.Usage != 1<<20 || out.CPU.Online != 2 {
		t.Errorf("the rest was not read: %+v", out)
	}
}

func TestOneActionAtATime(t *testing.T) {
	h := newHarness(t, true)
	h.f.mu.Lock()
	h.f.actDelay = 300 * time.Millisecond
	h.f.mu.Unlock()
	ok := map[string]string{"Origin": h.own, "Sec-Fetch-Site": "same-origin", server.TokenHeader: h.srv.Token()}
	path := "/api/containers/" + strings.Repeat("a1", 6)
	var wg sync.WaitGroup
	codes := make([]int, 2)
	for i, verb := range []string{"/restart", "/stop"} {
		wg.Add(1)
		go func(i int, verb string) {
			defer wg.Done()
			if i == 1 {
				time.Sleep(100 * time.Millisecond)
			}
			codes[i], _ = h.do(t, "POST", path+verb, ok)
		}(i, verb)
	}
	wg.Wait()
	if codes[0] != http.StatusOK || codes[1] != http.StatusConflict {
		t.Errorf("codes = %v, want the first to run and the second to be refused (409)", codes)
	}
	if got := h.f.seen("POST "); len(got) != 1 {
		t.Errorf("runtime saw %v", got)
	}
	// Once it finished, the next one runs.
	if code, _ := h.do(t, "POST", path+"/stop", ok); code != http.StatusOK {
		t.Errorf("after the first finished: %d", code)
	}
}
