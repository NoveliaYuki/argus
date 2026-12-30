package v3

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"time"

	"agentmonitor/internal/entities"
	"agentmonitor/internal/latest"
	"agentmonitor/internal/push"
	"agentmonitor/internal/work"
)

// PipelineSum fingerprints the pipeline as the page would get it, without
// the fields that only follow the clock (generated_at, fresh_s, ages). It is
// what the stream's "pipeline" event compares: the same sum twice means the
// page has nothing new to fetch.
func (s *Service) PipelineSum(ctx context.Context) (string, error) {
	var doc any
	if s.o.Demo {
		b, err := json.Marshal(s.demoData(s.o.Now(), 0).pipelineJSON())
		if err != nil {
			return "", err
		}
		if err := json.Unmarshal(b, &doc); err != nil {
			return "", err
		}
	} else {
		if s.o.Asys.Bin == "" {
			return "off", nil
		}
		body, _, err := s.query(ctx, pipelineTTL, "pipeline", "--json")
		if err != nil {
			return "", err
		}
		raw, _ := json.Marshal(body)
		if err := json.Unmarshal(raw, &doc); err != nil {
			return "", err
		}
	}
	b, _ := json.Marshal(work.DropClocks(doc))
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:]), nil
}

// Pipeline polls the sum every pipelineWatchEvery while somebody is
// subscribed to the stream and calls emit("pipeline", nil) (a stamp) when it
// changed. It is the collector's Watcher: asys has no file to follow, so one
// run of the program per interval is the whole cost, whatever the number of
// subscribers.
func (s *Service) Pipeline() *PipelineWatcher {
	return &PipelineWatcher{s: s, every: pipelineWatchEvery}
}

const pipelineWatchEvery = 2 * time.Second

// Invalidate drops the answers kept for a few seconds, so that the next
// request runs the program again (a watched file changed). A run that is
// going now began before the change: it is neither kept nor shared with a
// request made from here on.
func (s *Service) Invalidate() {
	s.mu.Lock()
	s.cache = map[string]cached{}
	s.gen++
	s.mu.Unlock()
}

// PipelineWatcher is the timer behind the "pipeline" event.
type PipelineWatcher struct {
	s     *Service
	every time.Duration
	files *push.Files

	onItems func(kinds []string, items map[entities.Key]entities.Item)
	wanted  func() bool
	order   latest.Order
}

// OnEntities sets where the pipeline's records go after a change: the
// lanes, tasks and jobs, cut by pipelineItems (Collector.PublishEntities).
func (p *PipelineWatcher) OnEntities(f func(kinds []string, items map[entities.Key]entities.Item)) *PipelineWatcher {
	p.onItems = f
	return p
}

// Wanted sets the question the watcher asks before it reads the pipeline for
// entities: while nobody follows them (it returns false), nothing is read or
// cut. Read does it on demand.
func (p *PipelineWatcher) Wanted(f func() bool) *PipelineWatcher {
	p.wanted = f
	return p
}

// Read reads the pipeline as entities now and hands them on, whether or not
// anyone follows (a client that arrives, or asks for the table).
func (p *PipelineWatcher) Read(ctx context.Context) { p.read(ctx) }

// push reads the pipeline as entities and hands them on, when somebody
// follows entities.
func (p *PipelineWatcher) push(ctx context.Context) {
	if p.wanted != nil && !p.wanted() {
		return
	}
	p.read(ctx)
}

func (p *PipelineWatcher) read(ctx context.Context) {
	if p.onItems == nil {
		return
	}
	n := p.order.Begin()
	if items, err := p.s.PipelineItems(ctx); err == nil {
		p.order.Keep(n, func() { p.onItems(PipelineKinds, items) })
	}
}

// openFor is how long after a request the pipeline counts as asked for.
const openFor = 10 * time.Second

// open says whether the timer may run the program: somebody follows the
// entities, or asked for the pipeline just now. Invented data costs nothing.
func (p *PipelineWatcher) open() bool {
	return p.s.o.Demo || p.wanted != nil && p.wanted() ||
		time.Since(time.Unix(0, p.s.askedAt.Load())) < openFor
}

// Every sets the interval (tests).
func (p *PipelineWatcher) Every(d time.Duration) *PipelineWatcher { p.every = d; return p }

// Files makes the watcher follow files: a change of one of them sends the
// event at once (after the settle time of f), and the timer runs only when
// the files cannot be followed (f.Live() is false). f.Event is "pipeline".
func (p *PipelineWatcher) Files(f *push.Files) *PipelineWatcher {
	f.Event = "pipeline"
	prev := f.Before
	f.Before = func() {
		p.s.Invalidate()
		if prev != nil {
			prev()
		}
	}
	p.files = f
	return p
}

// Start runs the timer; the function it returns stops it and waits.
func (p *PipelineWatcher) Start(emit func(string, any)) func() {
	stopFiles := func() {}
	if p.files != nil {
		var live bool
		if stopFiles, live = p.follow(emit); live {
			return stopFiles // the changes follow the files
		}
	}
	stopTimer := p.poll(emit)
	return func() {
		stopTimer()
		stopFiles()
	}
}

// follow watches the files. live says that they can be followed, so that no
// timer is needed.
func (p *PipelineWatcher) follow(emit func(string, any)) (stop func(), live bool) {
	// The records are read beside the watch, so that a slow reading never
	// holds the next event back.
	reading, stopReading := context.WithCancel(context.Background())
	due, read := make(chan struct{}, 1), make(chan struct{})
	again := func() {
		select {
		case due <- struct{}{}:
		default: // one is waiting already
		}
	}
	go func() {
		defer close(read)
		for range due {
			p.push(reading)
		}
	}()
	stopWatch := p.files.Start(func(ev string, v any) {
		emit(ev, v)
		if ev == "pipeline" {
			again()
		}
	})
	if live = p.files.Live(); live {
		again() // the first table
	}
	return func() {
		stopWatch()
		stopReading()
		close(due)
		<-read
	}, live
}

// poll looks at the pipeline's sum on a timer while the gate is open.
func (p *PipelineWatcher) poll(emit func(string, any)) (stop func()) {
	ctx, cancel := context.WithCancel(context.Background())
	ended := make(chan struct{})
	go func() {
		defer close(ended)
		t := time.NewTicker(p.every)
		defer t.Stop()
		// The last sum read is kept while the gate is closed, so that a change
		// made meanwhile is still told when it opens again.
		last, have, shut := "", false, false
		for {
			if !p.open() {
				shut = true
			} else if sum, err := p.s.PipelineSum(ctx); err == nil {
				if have && sum != last {
					emit("pipeline", nil)
				}
				if !have || shut || sum != last {
					p.push(ctx)
				}
				last, have, shut = sum, true, false
			}
			select {
			case <-ctx.Done():
				return
			case <-t.C:
			}
		}
	}()
	return func() {
		cancel()
		<-ended
	}
}
