package server

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"time"

	"agentmonitor/internal/redact"
	"agentmonitor/internal/runlimit"
)

// refreshTimeout bounds one POST /api/refresh.
const refreshTimeout = 60 * time.Second

// ErrNotSetUp is what a source's reading returns while the configuration
// does not set the source up: POST /api/refresh then leaves it out.
var ErrNotSetUp = errors.New("not set up")

// refresher holds the sources of POST /api/refresh and the run in progress.
type refresher struct {
	mu      sync.Mutex
	sources []refreshSource
	running *refreshRun
}

type refreshSource struct {
	name string
	read func(context.Context) error
}

// refreshRun is one reading of every source; answer is set when done closes.
type refreshRun struct {
	done   chan struct{}
	answer refreshAnswer
}

type refreshResult struct {
	Name  string `json:"name"`
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
}

type refreshAnswer struct {
	OK      bool            `json:"ok"`
	Sources []refreshResult `json:"sources"`
	Failed  []string        `json:"failed"`
	// The rev of the last message published before the answer: a page that
	// reads after the answer has what every message up to it tells of.
	Epoch string `json:"epoch,omitempty"`
	Rev   uint64 `json:"rev"`
}

// AddRefresh adds a source POST /api/refresh reads again. read drops what is
// kept of the source, reads it, sends the result to the open streams and
// reports why it failed.
func (s *Server) AddRefresh(name string, read func(context.Context) error) {
	s.refresh.mu.Lock()
	defer s.refresh.mu.Unlock()
	s.refresh.sources = append(s.refresh.sources, refreshSource{name, read})
}

// handleRefresh answers POST /api/refresh: every source is read at once and
// the answer comes when all are read. A call while one runs waits for that
// one and gets its answer.
func (s *Server) handleRefresh(w http.ResponseWriter, r *http.Request) {
	f := &s.refresh
	f.mu.Lock()
	run := f.running
	if run == nil {
		run = &refreshRun{done: make(chan struct{})}
		f.running = run
		runlimit.Hurry() // asked by hand: no rest between runs
		sources := append([]refreshSource(nil), f.sources...)
		// Not the caller's context: one who leaves does not stop the
		// reading others wait for.
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), refreshTimeout)
		go func() {
			defer cancel()
			run.answer = readAll(ctx, sources)
			run.answer.Epoch, run.answer.Rev = s.opts.Collector.Epoch(), s.opts.Collector.Rev()
			f.mu.Lock()
			f.running = nil
			f.mu.Unlock()
			close(run.done)
		}()
	}
	f.mu.Unlock()
	select {
	case <-run.done:
		writeJSON(w, http.StatusOK, run.answer)
	case <-r.Context().Done():
	}
}

// readAll reads the sources at the same time and lists them in their order.
func readAll(ctx context.Context, sources []refreshSource) refreshAnswer {
	a := refreshAnswer{OK: true, Sources: make([]refreshResult, len(sources)), Failed: []string{}}
	left := make([]bool, len(sources))
	var wg sync.WaitGroup
	for i, src := range sources {
		wg.Add(1)
		go func() {
			defer wg.Done()
			got := make(chan error, 1)
			go func() { got <- src.read(ctx) }()
			var err error
			select {
			case err = <-got:
			case <-ctx.Done():
				err = errors.New("not read in time")
			}
			left[i] = errors.Is(err, ErrNotSetUp)
			res := refreshResult{Name: src.name, OK: err == nil}
			if err != nil {
				res.Error = redact.Line(err.Error(), 300)
			}
			a.Sources[i] = res
		}()
	}
	wg.Wait()
	listed := a.Sources[:0]
	for i, res := range a.Sources {
		if left[i] {
			continue
		}
		listed = append(listed, res)
		if !res.OK {
			a.OK = false
			a.Failed = append(a.Failed, res.Name)
		}
	}
	a.Sources = listed
	return a
}
