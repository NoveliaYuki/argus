// Package source defines how the monitor reads data. A Source turns the
// outside world (Orca, or the clock for the demo) into a model.Observation.
//
// The collector decides when to read: only while at least one browser is
// connected (plus single reads for the snapshot endpoint). Sources must not
// start timers or goroutines of their own that read or watch anything while
// nobody is watching (a Trigger's watch runs only between Watch and its
// stop), must never write anything, and must return quickly or honour the
// context's deadline.
//
// Implementations register a constructor under their kind ("demo", "orca")
// with Register, usually from an init function, and the program picks one
// with Open according to the configuration.
package source

import (
	"context"
	"fmt"
	"sort"
	"sync"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
)

// Request is the input of one reading.
type Request struct {
	// Now is the time of the reading.
	Now time.Time
	// Config is the current configuration. Bots may change between readings
	// when the file is reloaded.
	Config *config.Config
	// Resume marks the first reading after a pause: nobody watched since
	// the previous reading (or no reading succeeded for a while), so the
	// changes in between were not followed. A source that reads only the
	// parts it saw change (a Trigger) reads all of them now, so that this
	// one reading finds everything that happened meanwhile.
	Resume bool
	// Outside, when set, runs f without holding up other readings. A
	// source whose readings consist of independent parts calls it (on the
	// reading's own goroutine) around the slow part of a reading, running
	// its commands, so that a reading of one part never waits for a
	// reading of another; whatever the source does before and after it,
	// and the collector's use of the result, happens one reading at a
	// time, so observations are applied in the order they were put
	// together. Nil: the source runs f itself.
	Outside func(f func())
}

// RunOutside runs f through req.Outside, or directly when it is nil.
func (req Request) RunOutside(f func()) {
	if req.Outside != nil {
		req.Outside(f)
		return
	}
	f()
}

// Source reads one observation.
type Source interface {
	// Name is a short name for logs ("demo", "orca").
	Name() string
	// Read takes one reading. On error the collector keeps the last good
	// picture, shows a notice and retries with back-off.
	Read(ctx context.Context, req Request) (*model.Observation, error)
}

// Interval is optionally implemented by a source that wants a particular
// time between readings while browsers are connected.
type Interval interface {
	Interval() time.Duration
}

// Trigger is optionally implemented by a source that learns by itself when
// its data changed and can tell cheaply whether a reading is worth taking.
// While a page watches, the collector reads it only when it says so,
// instead of on a fixed timer; the source's own Read decides which of its
// parts to refresh, and readings of different parts may run at the same
// time (see Request.Outside).
//
// Watch starts following the source's data when the first page arrives
// (for example with the operating system's file-change notifications);
// from then on the source calls changed, quickly and from any goroutine,
// whenever something may have changed, and the collector asks Due at once.
// The collector calls stop when the last page leaves; afterwards nothing is
// followed, and stop does not return before that is so.
//
// Due reports whether a reading is worth taking now (something changed, or
// one of the source's slow safety-net readings is due by the clock passed
// in), and next, the latest time at which Due should be asked again when
// nothing is notified meanwhile (zero: only on a notification or when a
// reading ends). Due must be cheap and must not block for long; neither it
// nor Watch is called while nobody watches.
type Trigger interface {
	Watch(changed func()) (stop func())
	Due(now time.Time) (due bool, next time.Time)
}

// Refresher is optionally implemented by a source that re-reads
// everything on an interval as a safety net besides its change
// notifications (source.refreshSeconds). The collector calls SetRefresh
// at start and after every reload of the configuration; it applies at
// once.
type Refresher interface {
	SetRefresh(d time.Duration)
}

// WatchReporter is optionally implemented by a Trigger that can tell how it
// follows its data: whether everything it reads is followed with change
// notifications right now, and, in plain words, what is looked at on a
// timer instead. It must be cheap and must not read anything.
type WatchReporter interface {
	WatchHealth() (notified bool, polled []string)
}

// Reporter is optionally implemented by a source made of several parts
// (for example several commands) that can fail on their own. The collector
// asks it after every reading, successful or not, and shows the parts that
// fail in the bar's popover. Status must be cheap and must not read
// anything; texts may be raw (the collector redacts them).
type Reporter interface {
	Status() []model.SourceStatus
}

// Closer is optionally implemented by a source that holds resources.
type Closer interface {
	Close() error
}

// Constructor builds a source from the configuration at start.
type Constructor func(c *config.Config) (Source, error)

var (
	mu       sync.Mutex
	registry = map[string]Constructor{}
)

// Register makes a source kind available. It panics on a duplicate kind.
func Register(kind string, ctor Constructor) {
	mu.Lock()
	defer mu.Unlock()
	if _, dup := registry[kind]; dup {
		panic("source: kind registered twice: " + kind)
	}
	registry[kind] = ctor
}

// Kinds lists the registered kinds.
func Kinds() []string {
	mu.Lock()
	defer mu.Unlock()
	out := make([]string, 0, len(registry))
	for k := range registry {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// Open builds the source the configuration asks for.
func Open(c *config.Config) (Source, error) {
	kind := c.SourceKind()
	mu.Lock()
	ctor, ok := registry[kind]
	mu.Unlock()
	if !ok {
		if kind == config.SourceOrca {
			return nil, fmt.Errorf("this build cannot read live data from orca yet; set \"source\": {\"kind\": \"demo\"} in the configuration, or start with -example small")
		}
		return nil, fmt.Errorf("unknown data source %q", kind)
	}
	return ctor(c)
}
