package collector

import (
	"agentmonitor/internal/model"
	"sync"
	"time"
)

// FreshSource is one line of the freshness table, see model.
type FreshSource = model.FreshSource

// Pulse is the freshness of one source that lives outside the collector
// (the board, the containers, the PR drafts): its owner calls Seen after
// every check. All methods are safe on a nil Pulse.
type Pulse struct {
	now     func() time.Time
	id      string
	name    string
	every   time.Duration
	active  func() bool
	idle    func() bool
	span    func() time.Duration // when set, gives every
	prompt  func()               // when set, see Prompt
	of      *Collector
	mu      sync.Mutex
	checked time.Time
	changed time.Time
	told    time.Time // the last check told at once
}

// Pulse registers a source. every is its normal checking interval; active
// says whether it is being looked at right now (a source nobody watches
// makes no checks and is left out of the table).
func (c *Collector) Pulse(id, name string, every time.Duration, active func() bool) *Pulse {
	p := &Pulse{now: c.opts.Now, id: id, name: name, every: every, active: active, of: c}
	c.pulseMu.Lock()
	c.pulses = append(c.pulses, p)
	c.pulseMu.Unlock()
	return p
}

// WhenIdle says when the source is listed but not being checked (its
// section is closed, or it is read on demand only): such a source is never
// reported stalled. It returns p.
func (p *Pulse) WhenIdle(idle func() bool) *Pulse {
	if p != nil {
		p.idle = idle
	}
	return p
}

// Paced says that the checking interval changes: f gives the one in use. It
// returns p.
func (p *Pulse) Paced(f func() time.Duration) *Pulse {
	if p != nil {
		p.span = f
	}
	return p
}

// Prompt says that the open pages are told of this source's checks at once,
// not with the next heartbeat, at most once a second. It returns p.
func (p *Pulse) Prompt() *Pulse {
	if p != nil {
		p.prompt = p.of.beatNow
	}
	return p
}

// beatNow sends one more heartbeat now. The regular ones keep their times:
// they also tell a change of the pushed kinds.
func (c *Collector) beatNow() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.subs) == 0 {
		return
	}
	c.broadcastLocked(c.encode(EventHeartbeat, c.heartbeatLocked(c.opts.Now())))
}

// Seen notes one successful check; changed says that it found something
// new.
func (p *Pulse) Seen(changed bool) {
	if p == nil {
		return
	}
	t := p.now()
	p.mu.Lock()
	p.checked = t
	if changed {
		p.changed = t
	}
	tell := p.prompt != nil && t.Sub(p.told) >= time.Second
	if tell {
		p.told = t
	}
	p.mu.Unlock()
	if tell {
		p.prompt()
	}
}

func (p *Pulse) fresh() (FreshSource, bool) {
	if p.active != nil && !p.active() {
		return FreshSource{}, false
	}
	idle := p.idle != nil && p.idle()
	every := p.every
	if p.span != nil {
		every = p.span()
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	return FreshSource{ID: p.id, Name: p.name, EverySeconds: secondsCeil(every), CheckedAt: tptr(p.checked), ChangedAt: tptr(p.changed), Idle: idle}, true
}

func secondsCeil(d time.Duration) int {
	return int((d + time.Second - 1) / time.Second)
}

// freshLocked is the heartbeat's table: the reading of the data source
// (Orca), the bots' logs and runs that the same reading brings, and every
// registered source that is being watched. Called with c.mu held.
func (c *Collector) freshLocked() []FreshSource {
	out := []FreshSource{}
	if !c.updatedAt.IsZero() {
		every := secondsCeil(c.Interval())
		name := "Orca"
		if c.opts.Source != nil {
			name = sourceTitle(c.opts.Source.Name())
		}
		out = append(out, FreshSource{ID: "orca", Name: name, EverySeconds: every, CheckedAt: tptr(c.updatedAt), ChangedAt: tptr(c.changedAt)})
		out = append(out, FreshSource{ID: "runs", Name: "Logs and runs", EverySeconds: every, CheckedAt: tptr(c.updatedAt), ChangedAt: tptr(c.runAt)})
	}
	c.pulseMu.Lock()
	ps := append([]*Pulse(nil), c.pulses...)
	c.pulseMu.Unlock()
	for _, p := range ps {
		if f, ok := p.fresh(); ok {
			out = append(out, f)
		}
	}
	return out
}

func sourceTitle(name string) string {
	if name == "" {
		return "Orca"
	}
	return name
}
