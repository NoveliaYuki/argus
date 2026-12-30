// Package v3 serves the data of the v3 pages under /api/v3/, above all the
// Agents page's (Memory is served by package memory, Usage and System by
// package usagesys). In
// live mode every answer is the JSON of one fixed `asys` command (configured
// with work.asys); in demo mode it is an invented fixture. See
// docs/v3/PIPELINE-API.md.
package v3

import (
	"encoding/json"
	"io"
	"log"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"agentmonitor/internal/config"
)

// Router is what the service registers its endpoints on (the program's
// server); it is the same small interface the work feed uses.
type Router interface {
	Handle(pattern string, h http.Handler)
	HandleAction(pattern string, h http.Handler)
}

// Options configure a Service.
type Options struct {
	// Asys says how to run agent-sys (work.asys; paths already expanded).
	// Without Bin a live service answers "not configured".
	Asys config.Asys
	// Home is the work system's folder, whose work/ and runs/ hold the
	// reports a job or task names; "" opens none.
	Home string
	// Demo serves the invented fixtures instead of running anything.
	Demo bool
	// Now is the clock (default time.Now).
	Now func() time.Time
	// Log receives the problems (it should redact).
	Log *log.Logger
	// Answered tells whether the owner answered the question of a task in
	// the demo (the work feed knows); such a task is no longer waiting.
	Answered func(task string) bool
	// JobRead, when set, hears of every job whose document is read.
	JobRead func(id string)
	// JobTask, when set, hears the task such a document names.
	JobTask func(id, task string)
	// Lanes, when set, sees the lanes of each live pipeline a page is given.
	Lanes func(lanes json.RawMessage)
}

// Service is the v3 data service.
type Service struct {
	o Options

	mu     sync.Mutex
	cache  map[string]cached
	flight map[string]*call
	// results holds what the ended jobs of a task said of their reports.
	results map[string]jobResult
	// held is what the last full check of an address of a report or of a
	// list was answered from.
	held map[address]held
	// listing is the one place where the lists of reports run a command.
	listing chan struct{}
	gen     uint64 // moved by Invalidate: what began before is out of date

	since time.Time // when the service was made: the demo's questions were asked before it

	askedAt atomic.Int64 // the last request for the pipeline (unix nanoseconds)
}

// New prepares the service.
func New(o Options) *Service {
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Log == nil {
		o.Log = log.New(io.Discard, "", 0)
	}
	if o.Asys.Timeout <= 0 {
		o.Asys.Timeout = config.DefaultAsysTimeout
	}
	return &Service{o: o, since: o.Now().Truncate(time.Second), cache: map[string]cached{}, flight: map[string]*call{},
		results: map[string]jobResult{}, held: map[address]held{},
		listing: make(chan struct{}, 1)}
}

// registrars are the endpoint groups of the service; a file that adds
// endpoints appends its function in an init().
var registrars []func(s *Service, r Router)

// Register adds every endpoint group to the router.
func (s *Service) Register(r Router) {
	for _, f := range registrars {
		f(s, r)
	}
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	b, err := json.Marshal(v)
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	w.Write(b)
}
