package containers

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"net/url"
	"sort"
	"sync"
	"time"
)

// CPU and memory of running containers.
//
// While the section is watched, every StatsInterval the reading loop starts
// a round beside it that asks the runtime once for each running container
// (GET /containers/{id}/stats?stream=false&one-shot=true, a few at a time,
// each with a short time limit, the whole round at most roundTimeout); the
// list keeps its own pace and is published with the last known numbers
// until the round's answers arrive. CPU use is the growth of
// the container's CPU time between two samples, divided by the growth of
// the computer's CPU time (or, when the runtime does not report that, by
// the time that passed), so it does not matter whether the runtime fills
// in its own previous sample. Every number is optional: what the runtime
// does not report stays unknown (null) instead of a guess.

const (
	statsTimeout     = 3 * time.Second
	roundTimeout     = 6 * time.Second
	statsParallel    = 6
	maxStatsPerRound = 64
	maxStatsBody     = 1 << 20
)

// apiCPU is the CPU part of a stats answer. Numbers are read as float64 so
// an odd value (a runtime that writes a negative or fractional number)
// never spoils the rest.
type apiCPU struct {
	Usage struct {
		Total  float64   `json:"total_usage"`
		PerCPU []float64 `json:"percpu_usage"`
	} `json:"cpu_usage"`
	System float64 `json:"system_cpu_usage"`
	Online float64 `json:"online_cpus"`
}

// apiStats is the part of a stats answer that is used.
type apiStats struct {
	CPU    apiCPU `json:"cpu_stats"`
	PreCPU apiCPU `json:"precpu_stats"`
	Memory struct {
		Usage float64            `json:"usage"`
		Limit float64            `json:"limit"`
		Stats map[string]float64 `json:"stats"`
	} `json:"memory_stats"`
}

// stats takes one sample of a container's CPU and memory.
func (c *client) stats(ctx context.Context, id string) (apiStats, error) {
	var out apiStats
	q := url.Values{"stream": {"false"}, "one-shot": {"true"}}
	resp, err := c.do(ctx, http.MethodGet, "/containers/"+url.PathEscape(id)+"/stats", q)
	if err != nil {
		return out, err
	}
	if resp.StatusCode != http.StatusOK {
		return out, readError(resp)
	}
	defer resp.Body.Close()
	err = json.NewDecoder(io.LimitReader(resp.Body, maxStatsBody)).Decode(&out)
	var typeErr *json.UnmarshalTypeError
	if errors.As(err, &typeErr) {
		err = nil // a field of an unexpected type stays zero; the rest counts
	}
	return out, err
}

// statSample is what is kept of a container between two stats rounds.
type statSample struct {
	started  string    // the start it belongs to (a restart begins anew)
	at       time.Time // when it was taken
	cpuTotal float64   // the container's CPU time (ns)
	sysTotal float64   // the computer's CPU time (ns), 0 when not reported
	cpu      *float64
	mem      *uint64
	limit    *uint64
}

// statsState belongs to one run of the reading loop; only the loop
// touches it.
type statsState struct {
	samples map[string]statSample // runtime key/full id -> last sample
	at      time.Time             // when the last round started
	early   bool                  // the last round was an early second sample
	next    int                   // where the next round starts when not all fit in one
	hist    *histStore            // the recent CPU and memory of each container
}

// The sparkline's history: a small ring of points per container, one every
// HistoryStep (30 s) for the last HistoryWindow (60 min), at most
// maxHistPoints each. It lives in memory only, is filled from the stats the
// rounds already read (so only while a page is open), and a container that
// stops running or disappears loses its ring.
const (
	DefaultHistoryStep   = 30 * time.Second
	DefaultHistoryWindow = time.Hour
	maxHistPoints        = 120
)

type histPoint struct {
	at  time.Time
	cpu float64 // percent of one core
	mem float64 // MiB
}

type histStore struct {
	mu sync.Mutex
	m  map[string][]histPoint
}

// add keeps a point when the last one is at least step older.
func (h *histStore) add(key string, p histPoint, step, window time.Duration) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.m == nil {
		h.m = map[string][]histPoint{}
	}
	ps := h.m[key]
	if n := len(ps); n > 0 && p.at.Sub(ps[n-1].at) < step {
		return
	}
	ps = append(ps, p)
	cut := 0
	for cut < len(ps) && p.at.Sub(ps[cut].at) > window {
		cut++
	}
	if len(ps)-cut > maxHistPoints {
		cut = len(ps) - maxHistPoints
	}
	h.m[key] = append([]histPoint(nil), ps[cut:]...)
}

// get returns the points of the window as two parallel slices.
func (h *histStore) get(key string, now time.Time, window time.Duration) (cpu, mem []float64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, p := range h.m[key] {
		if now.Sub(p.at) <= window {
			cpu = append(cpu, p.cpu)
			mem = append(mem, p.mem)
		}
	}
	return cpu, mem
}

// keep drops the rings of containers that are not in live.
func (h *histStore) keep(live map[string]bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for k := range h.m {
		if !live[k] {
			delete(h.m, k)
		}
	}
}

// sampleKey names a container across runtimes.
func sampleKey(c Container) string { return c.rt + "/" + c.full }

// statsResult is one answer of a round, turned into a sample by the loop.
type statsResult struct {
	c   Container
	raw apiStats
	at  time.Time
}

// wantsStats: running containers (also paused, unhealthy and starting
// ones) have CPU and memory to show.
func wantsStats(c Container) bool {
	return c.RawState == "running" || c.RawState == "paused"
}

func startKey(c Container) string {
	if c.StartedAt == nil {
		return ""
	}
	return c.StartedAt.UTC().Format(time.RFC3339Nano)
}

// statsDue says whether a round should start now. A round is due every
// StatsInterval. A container that has one sample but no CPU figure yet (it
// needs two) gets its second sample early, at the next list reading, but
// only once: rounds that keep failing never come faster than StatsInterval.
func (s *Service) statsDue(w world, st *statsState, now time.Time) (due, early bool) {
	if !w.ok {
		return false, false
	}
	live, oneSample := 0, false
	for _, cs := range w.lists {
		for _, c := range cs {
			if !wantsStats(c) {
				continue
			}
			live++
			if p, ok := st.samples[sampleKey(c)]; ok && p.cpu == nil && p.started == startKey(c) {
				oneSample = true
			}
		}
	}
	if live == 0 {
		return false, false
	}
	gap := now.Sub(st.at)
	if st.at.IsZero() || gap >= s.opts.StatsInterval {
		return true, false
	}
	if oneSample && !st.early && gap >= s.opts.Interval {
		return true, true
	}
	return false, false
}

// pickStats chooses the containers of the next round: every running one
// of the runtimes read, in turns of maxStatsPerRound when there are more.
func pickStats(w world, st *statsState) []Container {
	var all []Container
	keys := make([]string, 0, len(w.lists))
	for k := range w.lists {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		for _, c := range w.lists[k] {
			if wantsStats(c) {
				all = append(all, c)
			}
		}
	}
	if len(all) <= maxStatsPerRound {
		st.next = 0
		return all
	}
	start := st.next % len(all)
	out := make([]Container, 0, maxStatsPerRound)
	for i := 0; i < maxStatsPerRound; i++ {
		out = append(out, all[(start+i)%len(all)])
	}
	st.next = (start + maxStatsPerRound) % len(all)
	return out
}

// applyStats drops samples of containers that no longer run and writes the
// newest known numbers into the lists.
func applyStats(w *world, st *statsState, now time.Time, window time.Duration) {
	if !w.ok {
		return
	}
	live := map[string]bool{}
	for _, cs := range w.lists {
		for i := range cs {
			c := &cs[i]
			if !wantsStats(*c) {
				continue
			}
			k := sampleKey(*c)
			live[k] = true
			p, ok := st.samples[k]
			if !ok || p.started != startKey(*c) {
				continue
			}
			c.CPU, c.Memory, c.MemoryLimit = p.cpu, p.mem, p.limit
			if st.hist != nil {
				c.CPUHistory, c.MemHistory = st.hist.get(k, now, window)
			}
			if c.RawState == "paused" && c.CPU != nil {
				zero := 0.0 // a paused container uses no CPU, whatever the counters say
				c.CPU = &zero
			}
		}
	}
	for id := range st.samples {
		if !live[id] {
			delete(st.samples, id)
		}
	}
	if st.hist != nil {
		st.hist.keep(live)
	}
}

// mergeStats turns a round's answers into samples.
func mergeStats(st *statsState, results []statsResult, step, window time.Duration) {
	for _, r := range results {
		k := sampleKey(r.c)
		prev, ok := st.samples[k]
		if ok && prev.started != startKey(r.c) {
			ok = false
		}
		smp := sampleFrom(r.raw, prev, ok, startKey(r.c), r.at)
		st.samples[k] = smp
		if st.hist != nil && smp.cpu != nil && smp.mem != nil {
			st.hist.add(k, histPoint{r.at, *smp.cpu, math.Round(float64(*smp.mem)/(1<<20)*10) / 10}, step, window)
		}
	}
}

// statsRound takes one sample of each container given, a few at a time,
// and returns the answers. It runs beside the reading loop (never inside
// a reading), so a slow or silent runtime never holds up the list or an
// action; the whole round ends after roundTimeout.
func (s *Service) statsRound(ctx context.Context, cs []Container) []statsResult {
	clients := map[string]*client{}
	s.connMu.Lock()
	for _, c := range s.conns {
		clients[c.key] = c.cl
	}
	s.connMu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, roundTimeout)
	defer cancel()
	var (
		mu      sync.Mutex
		results []statsResult
		wg      sync.WaitGroup
		slots   = make(chan struct{}, statsParallel)
	)
	for _, c := range cs {
		cl := clients[c.rt]
		if !wantsStats(c) || cl == nil {
			continue
		}
		wg.Add(1)
		go func(c Container) {
			defer wg.Done()
			select {
			case slots <- struct{}{}:
			case <-ctx.Done():
				return
			}
			defer func() { <-slots }()
			cctx, cancel := context.WithTimeout(ctx, statsTimeout)
			defer cancel()
			raw, err := cl.stats(cctx, c.full)
			if err != nil {
				return // keep the last numbers; try again next round
			}
			mu.Lock()
			results = append(results, statsResult{c, raw, s.opts.Now()})
			mu.Unlock()
		}(c)
	}
	wg.Wait()
	return results
}

// sampleFrom turns one stats answer into a sample, with the CPU use since
// the previous sample (or the runtime's own previous sample).
func sampleFrom(raw apiStats, prev statSample, havePrev bool, started string, at time.Time) statSample {
	smp := statSample{started: started, at: at, cpuTotal: raw.CPU.Usage.Total, sysTotal: raw.CPU.System}
	cores := raw.CPU.Online
	if cores <= 0 {
		cores = float64(len(raw.CPU.Usage.PerCPU))
	}
	if cores <= 0 {
		cores = 1
	}
	pct, known := cpuPercent(raw, prev, havePrev, at, cores)
	if known && !math.IsNaN(pct) && !math.IsInf(pct, 0) {
		pct = math.Max(0, math.Min(pct, cores*100))
		pct = math.Round(pct*10) / 10
		smp.cpu = &pct
	} else if havePrev {
		smp.cpu = prev.cpu // nothing new to say; keep the last figure
	}
	smp.mem = memoryInUse(raw)
	// A limit of (nearly) everything addressable means "no limit".
	if l := raw.Memory.Limit; l > 0 && l < 1<<62 {
		m := uint64(l)
		smp.limit = &m
	}
	return smp
}

// cpuPercent is the CPU use in percent of one core; known is false when the
// answer and the previous sample do not tell it.
func cpuPercent(raw apiStats, prev statSample, havePrev bool, at time.Time, cores float64) (pct float64, known bool) {
	switch {
	case raw.CPU.System > 0 && raw.PreCPU.System > 0 && raw.CPU.System > raw.PreCPU.System && raw.PreCPU.Usage.Total > 0:
		// The runtime's own previous sample.
		return (raw.CPU.Usage.Total - raw.PreCPU.Usage.Total) / (raw.CPU.System - raw.PreCPU.System) * cores * 100, true
	case havePrev && raw.CPU.System > 0 && prev.sysTotal > 0 && raw.CPU.System > prev.sysTotal:
		return (raw.CPU.Usage.Total - prev.cpuTotal) / (raw.CPU.System - prev.sysTotal) * cores * 100, true
	case havePrev && raw.CPU.Usage.Total > 0 && at.After(prev.at):
		// No system CPU time reported: use the time that passed.
		return (raw.CPU.Usage.Total - prev.cpuTotal) / float64(at.Sub(prev.at).Nanoseconds()) * 100, true
	}
	return 0, false
}

// memoryInUse is the memory in use in bytes, nil when the answer does not say.
func memoryInUse(raw apiStats) *uint64 {
	u := raw.Memory.Usage
	if u <= 0 || u >= 1<<62 {
		return nil
	}
	// Like "docker stats": leave out the page cache the kernel can take back
	// at once.
	cache := raw.Memory.Stats["inactive_file"]
	if cache == 0 {
		cache = raw.Memory.Stats["total_inactive_file"]
	}
	if cache > 0 && cache < u {
		u -= cache
	}
	m := uint64(u)
	return &m
}
