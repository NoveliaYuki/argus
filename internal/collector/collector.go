// Package collector reads the data source while browsers are connected,
// decides every bot's status, turns changes into activity events, keeps the
// bounded history and pushes updates to subscribers (the SSE streams).
//
// Nothing is read while nobody is subscribed: the loop then blocks without
// any timer until a subscriber arrives (or a single snapshot is requested).
package collector

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"agentmonitor/internal/activity"
	"agentmonitor/internal/board"
	"agentmonitor/internal/config"
	"agentmonitor/internal/entities"
	"agentmonitor/internal/filewatch"
	"agentmonitor/internal/model"
	"agentmonitor/internal/redact"
	"agentmonitor/internal/source"
	"agentmonitor/internal/suites"
	"agentmonitor/internal/theme"
)

// Stream event names.
const (
	EventSnapshot = "snapshot"
	EventState    = "state"
	EventActivity = "activity"
	EventBoard    = "board"
	// EventSuites carries the whole test queue whenever it changed.
	EventSuites = "suites"
	// EventBoardAct carries the writes and reads of the board that just
	// happened; no page draws them.
	EventBoardAct  = "boardact"
	EventHeartbeat = "heartbeat"
	// The data pushed to the pages (docs/ARCHITECTURE.md). The first five
	// carry the work feed, or only a stamp that tells the client to fetch
	// the endpoint again; a newer one replaces an older one that waits.
	EventWork     = "work"
	EventPipeline = "pipeline"
	EventMemory   = "memory"
	EventUsage    = "usage"
	EventSystem   = "system"
	EventExpenses = "expenses"
	EventJob      = "job"    // the document of a job that was read
	EventPushes   = "pushes" // which of the five above the server follows
)

// Defaults.
const (
	DefaultInterval       = 3 * time.Second
	DefaultHeartbeat      = 5 * time.Second
	DefaultReadTimeout    = 20 * time.Second
	DefaultMaxBackoff     = 60 * time.Second
	DefaultMaxSubscribers = 64
	subscriberBuffer      = 32
	maxLinks              = 200
)

// BackfillGap is how many intervals may pass: a reading more than that after
// the previous good one follows a pause (see tick). A source.Trigger source reads at
// least once per interval while watched, so for it the limit is two
// intervals.
const BackfillGap = 5

// How a reading is folded in (see tick).
type readMode int

const (
	// modeLive: a reading while a page watches, shortly after the
	// previous one. Its changes become events, sent as "activity".
	modeLive readMode = iota
	// modeFirst: the very first reading after the program started. It is
	// the starting picture, not news: no state events, no burst.
	modeFirst
	// modeResume: the first reading after a pause (nobody watched, or no
	// reading succeeded for a while). Everything that changed since the
	// previous good reading becomes events dated by the source's own
	// times, in time order, and the page gets them in a fresh snapshot
	// instead of a burst of animations.
	modeResume
)

// ErrTooManySubscribers is returned by Subscribe when the limit is reached.
var ErrTooManySubscribers = errors.New("too many open live connections")

// Options configure a Collector.
type Options struct {
	Source  source.Source
	Config  *config.Config
	Origin  config.Origin
	Watcher *config.Watcher // nil: no live reload (built-in example)
	// Theme holds the theme pack in use. The collector tells it when the
	// configuration chooses another pack and asks it to look for changes
	// only while a page is open (where it looks at the configuration
	// file). nil: no theme (bots wear only their own items).
	Theme   *theme.Manager
	Version string
	// Build identifies this build of the program (snapshot app.build); an
	// open page reloads itself once when it changes.
	Build string
	// ContainersOff reflects the -no-containers flag. It is kept apart from
	// the configuration so that reloads compare against the file itself.
	ContainersOff bool

	Interval       time.Duration // between readings while watched; 0: the source's own (asked each time), else 3s
	Heartbeat      time.Duration // 0: 5s
	ReadTimeout    time.Duration // 0: 20s
	MaxBackoff     time.Duration // 0: 60s
	MaxSubscribers int           // 0: 64
	Epoch          string        // id of this run; "": a random one (tests set it)
	Keep           int           // history size; 0: default
	KeepPerTeam    int           // per-team history size; 0: default
	Now            func() time.Time
	Log            *log.Logger // nil: discard
	// Weather is the optional weather mood (nil: off). It is poked on
	// readings taken while a page watches, never otherwise.
	Weather WeatherSource
	// Record is the history file (nil: none):
	// every line that enters the history is appended to it.
	Record *activity.Record
	// Restored are the lines the record gave back at start (oldest
	// first); they fill the history before the first reading. Lines of
	// bots the configuration does not name are left out.
	Restored []model.Event
	// Board is the task board (nil: none). The collector configures it
	// with the bots and the configuration's board settings (also on a
	// reload), starts and stops its watching with the pages, and turns
	// its moves into lines of the history.
	Board *board.Service
	// Suites is the test queue (nil: none). The collector configures it
	// with the configuration's suites settings and starts and stops its
	// watching with the pages.
	Suites *suites.Service
}

// WeatherSource is the weather mood as the collector uses it.
type WeatherSource interface {
	Poke(ctx context.Context)
	Current() *model.Weather
}

// Message is one pre-encoded stream message.
type Message struct {
	Event string
	Data  []byte
	// Rev counts the messages of this server (and its snapshot answers), in
	// the order they were made; At is the time of that moment. The stream
	// writes both into the data (see Stamp).
	Rev uint64
	At  time.Time
	// only says who gets the message (all, the clients of the whole "state",
	// or the clients of "entities").
	only audience
}

// Collector is the heart of the program. Create it with New and start Run.
type Collector struct {
	opts Options

	tickMu     sync.Mutex        // one reading at a time
	liveNames  map[string]string // bot id -> current name in the data source
	boardMu    sync.Mutex        // the board's watching follows the subscribers (syncBoard)
	rev        atomic.Uint64     // the newest message's number (Rev)
	watchMu    sync.Mutex        // the watchers' start and stop (syncWatchers)
	watchers   []Watcher
	pushes     func() []string // the kinds that are followed (SetPushes)
	pushesSent string          // the list last sent, under mu
	stops      []func()
	watching   bool
	cfgDirty   atomic.Bool // the configuration files changed since they were last looked at
	cfgLost    atomic.Bool // the file-change watch of the configuration stopped working
	cfgWatch   *filewatch.Watch
	cfgFolders string // what cfgWatch follows (folderKey)

	mu            sync.Mutex
	onReload      func(*config.Config)
	startCfg      *config.Config
	cfg           *config.Config
	views         []model.BotView
	teams         []config.TeamInfo
	boxes         []config.BoxInfo
	status        map[string]model.BotStatus
	notices       map[string]model.Notice
	history       *activity.History
	mails         *mailStore
	haps          map[string]time.Time
	runSeen       map[string]bool      // finished and failed rounds the source reported
	offered       map[string]time.Time // the newest version of each changing line offered to the history
	changed       []model.Event        // lines that changed in a live reading, to send with its new lines
	removed       []string             // ids of lines that went in a live reading
	orcaOldest    time.Time            // the oldest activity the source knows of
	lastCheck     time.Time            // the newest round skipped with nothing to do
	primed        bool
	snapDue       bool
	updatedAt     time.Time
	lastAttempt   time.Time
	delayed       bool
	failures      int
	sources       []model.SourceStatus // health of the source's parts (see noteSourcesLocked)
	readFailSince time.Time            // start of the current run of failed readings
	lastMeta      []byte               // the state without its bots and clocks, as last published
	bots          map[string]*botCache
	botSeq        uint64
	items         map[entities.Key]entities.Item
	statusBuf     map[string]model.BotStatus
	ledger        *entities.Ledger
	epoch         string                    // this run's id: the revs only mean something inside one epoch
	reader        func(ctx context.Context) // reads the pipeline into the ledger (SetEntityReader)
	dropped       uint64                    // subscribers dropped for being too slow (under mu)
	subSeq        uint64
	lastBeat      time.Time
	subs          map[*Subscription]struct{}
	wake          chan struct{}
	reads         int
	resuming      bool      // a page came while nobody watched: the picture is old until the next good reading
	unwatched     bool      // the last subscriber left since the last good reading
	changedAt     time.Time // the picture last changed
	pictureSum    string    // the state without its clocks and live fields
	themeInfo     theme.Info
	pulseMu       sync.Mutex // the registered sources of the freshness table
	pulses        []*Pulse
	runAt         time.Time // the last change that was no mail (a run, a note, a state)
}

// New makes a collector.
func New(o Options) *Collector {
	if o.Heartbeat <= 0 {
		o.Heartbeat = DefaultHeartbeat
	}
	if o.ReadTimeout <= 0 {
		o.ReadTimeout = DefaultReadTimeout
	}
	if o.MaxBackoff <= 0 {
		o.MaxBackoff = DefaultMaxBackoff
	}
	if o.MaxSubscribers <= 0 {
		o.MaxSubscribers = DefaultMaxSubscribers
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Log == nil {
		o.Log = log.New(io.Discard, "", 0)
	}
	c := &Collector{
		opts:     o,
		startCfg: o.Config,
		status:   map[string]model.BotStatus{},
		notices:  map[string]model.Notice{},
		history:  activity.NewHistory(o.Keep, o.KeepPerTeam),
		mails:    newMailStore(),
		haps:     map[string]time.Time{},
		subs:     map[*Subscription]struct{}{},
		ledger:   entities.NewLedger(),
		epoch:    o.Epoch,
		wake:     make(chan struct{}, 1),
	}
	if c.epoch == "" {
		c.epoch = newEpoch()
	}
	if o.Board != nil {
		o.Board.SetOnChange(c.boardChanged)
	}
	if o.Suites != nil {
		o.Suites.SetOnChange(c.suitesChanged)
	}
	c.setConfig(o.Config)
	c.restore(o.Restored)
	c.opts.Restored = nil // the history holds what it keeps
	if level, text := o.Record.Notice(); text != "" {
		c.notices["record"] = model.Notice{ID: "record", Level: level, Text: text}
	}
	c.noteRosterLocked(o.Origin.Roster.Note)
	switch {
	case o.Origin.Demo:
		c.notices["demo"] = model.Notice{ID: "demo", Level: "info", Text: "Demo mode: there is no configuration file yet, so this shows an invented team."}
	case o.Config.SourceKind() == config.SourceDemo:
		c.notices["demo"] = model.Notice{ID: "demo", Level: "info", Text: "Demo data: the team and its activity are invented."}
	}
	return c
}

// restore puts the record's lines into the history: redacted again, with
// the teams of today's configuration, only those whose bots it names.
func (c *Collector) restore(lines []model.Event) {
	if len(lines) == 0 {
		return
	}
	known := botOrder(c.cfg)
	teams := make(map[string]string, len(c.cfg.Bots))
	for _, b := range c.cfg.Bots {
		teams[b.ID] = config.TeamOf(b)
	}
	n := 0
	for _, e := range lines {
		e, ok := c.shownLine(e, known, teams)
		if !ok {
			continue
		}
		if c.history.Add(e) {
			n++
		}
	}
	c.opts.Log.Printf("history file: lines restored: %d", n)
}

func (c *Collector) setConfig(cfg *config.Config) {
	c.cfg = cfg
	// The record's limits apply at once (also on a reload).
	c.opts.Record.SetLimits(cfg.ActivityLogDays(), int64(cfg.ActivityLogMaxMB())<<20)
	if r, ok := c.opts.Source.(source.Refresher); ok {
		// The safety net's interval applies at once (also on a reload).
		r.SetRefresh(cfg.Refresh())
	}
	if c.opts.Theme != nil {
		// Another pack is loaded by the next look (checkSettings).
		c.opts.Theme.SetSource(cfg.ThemeSource())
	}
	c.views = botViews(cfg, c.themeLocked(), c.liveNames)
	c.configureBoard(cfg)
	c.configureSuites(cfg)
	c.noteThemeLocked()
	c.teams = cfg.EffectiveTeams()
	c.boxes = cfg.EffectiveBoxes()
	keys := make([]string, len(c.teams))
	for i, t := range c.teams {
		keys[i] = t.Key
	}
	c.history.Retain(keys)
}

// noteNamesLocked takes the bots' current names from a reading.
// A name that changed (or came) is used from now on by every line made
// after it, by the bots' views and by the board's bot list; lines already
// written keep the name they had. An open page gets a fresh snapshot.
func (c *Collector) noteNamesLocked(cfg *config.Config, obs *model.Observation) {
	live := make(map[string]string, len(cfg.Bots))
	for _, b := range cfg.Bots {
		if n := redact.Line(obs.Bots[b.ID].Name, 64); n != "" {
			live[b.ID] = n
		}
	}
	same := len(live) == len(c.liveNames)
	for id, n := range live {
		same = same && c.liveNames[id] == n
	}
	if same {
		return
	}
	c.liveNames = live
	c.views = botViews(cfg, c.themeLocked(), live)
	c.configureBoard(cfg)
	c.configureSuites(cfg)
	c.snapDue = true
}

// themeLocked is the theme in use, or nil without one.
func (c *Collector) themeLocked() *theme.Theme {
	if c.opts.Theme == nil {
		return nil
	}
	return c.opts.Theme.Current().Theme
}

// noteThemeLocked remembers the pack in use and words its notices: the
// chosen pack's problem (the last good pack stays in use) and the designs
// the configuration names that the pack does not have (a pack that
// stopped having them: those bots wear nothing for them).
func (c *Collector) noteThemeLocked() {
	if c.opts.Theme == nil {
		return
	}
	c.themeInfo = c.opts.Theme.Info()
	if n := c.opts.Theme.Notice(); n != "" {
		c.notices["theme"] = model.Notice{ID: "theme", Level: "warn", Text: redact.Line(n, 300)}
	} else {
		delete(c.notices, "theme")
	}
	if ps := config.CheckDesigns(c.cfg, c.themeLocked()); len(ps) > 0 {
		text := "The configuration names a design the theme does not have, so those bots wear nothing for it: " + ps[0].String()
		if len(ps) > 1 {
			text += fmt.Sprintf(" (and %d more; run 'agent-monitor check' to see all)", len(ps)-1)
		}
		c.notices["designs"] = model.Notice{ID: "designs", Level: "warn", Text: redact.Line(text, 300)}
	} else {
		delete(c.notices, "designs")
	}
}

// SetOnConfigReload registers a function called outside the collector lock
// after a configuration reload succeeds.
func (c *Collector) SetOnConfigReload(fn func(*config.Config)) {
	c.mu.Lock()
	c.onReload = fn
	c.mu.Unlock()
}

// checkSettings applies a changed configuration file and a changed theme
// pack. It runs only where a page watches (or asked for a snapshot), so
// nothing is looked at while nobody watches. The pack is loaded outside
// the lock.
func (c *Collector) checkSettings() {
	if c.configDue() {
		c.mu.Lock()
		reloaded := c.checkConfigLocked()
		onReload := c.onReload
		c.mu.Unlock()
		if reloaded != nil && onReload != nil {
			onReload(reloaded)
		}
		c.refollowConfig()
	}
	if c.opts.Theme == nil {
		return
	}
	c.opts.Theme.Check()
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.opts.Theme.Info() == c.themeInfo {
		return
	}
	// Another pack (or its problem): the looks may change, and an open
	// page fetches the new bundle when it sees app.theme change in a fresh
	// snapshot.
	c.views = botViews(c.cfg, c.themeLocked(), c.liveNames)
	c.noteThemeLocked()
	c.snapDue = true
}

// UITheme returns the page's default appearance from the configuration
// (ui.theme: "dark", "light" or "system"). A page asks for it as it loads,
// so a changed configuration file is looked at first: a page that opens
// after a change gets the new default before its first paint.
func (c *Collector) UITheme() string {
	c.mu.Lock()
	reloaded := c.checkConfigLocked()
	onReload := c.onReload
	theme := c.cfg.UITheme()
	c.mu.Unlock()
	if reloaded != nil && onReload != nil {
		onReload(reloaded)
	}
	return theme
}

// Interval returns the time between readings while watched: the one given
// in the options, else the source's own (asked each time, as it may change
// on a reload), else DefaultInterval.
func (c *Collector) Interval() time.Duration {
	if c.opts.Interval > 0 {
		return c.opts.Interval
	}
	if iv, ok := c.opts.Source.(source.Interval); ok {
		if d := iv.Interval(); d > 0 {
			return d
		}
	}
	return DefaultInterval
}

// Reads returns how many readings were taken (for tests and diagnostics).
func (c *Collector) Reads() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.reads
}

// Subscription is one live connection.
type Subscription struct {
	// C delivers messages. It is closed when the subscriber is too slow (the
	// browser then reconnects and gets a fresh snapshot) or after Close.
	C <-chan Message
	// Snapshot is the full picture at subscription time (a "snapshot"
	// message to send first).
	Snapshot Message

	ch   chan Message
	c    *Collector
	once sync.Once
	lean bool   // wants "entities" instead of "state"
	id   uint64 // for the log line of a drop
}

// Close ends the subscription. The reading loop hears of it at once, so
// that it stops watching when this was the last one.
func (s *Subscription) Close() {
	s.once.Do(func() {
		s.c.mu.Lock()
		if _, ok := s.c.subs[s]; ok {
			delete(s.c.subs, s)
			close(s.ch)
			if len(s.c.subs) == 0 {
				s.c.unwatched = true
			}
		}
		s.c.mu.Unlock()
		s.c.syncBoard()
		s.c.syncSuites()
		s.c.syncWatchers()
		s.c.poke()
	})
}

// poke wakes the reading loop.
func (c *Collector) poke() {
	select {
	case c.wake <- struct{}{}:
	default:
	}
}

// Subscribe registers a live connection and wakes the reading loop.
func (c *Collector) Subscribe() (*Subscription, error) { return c.subscribe(false) }

// SubscribeEntities is Subscribe for a client that follows the entity table:
// it gets "entities" events instead of "state" (docs/ARCHITECTURE.md).
func (c *Collector) SubscribeEntities() (*Subscription, error) { return c.subscribe(true) }

func (c *Collector) subscribe(lean bool) (*Subscription, error) {
	c.freshBoard()
	c.freshSuites()
	c.mu.Lock()
	if len(c.subs) >= c.opts.MaxSubscribers {
		c.mu.Unlock()
		return nil, ErrTooManySubscribers
	}
	ch := make(chan Message, subscriberBuffer)
	c.subSeq++
	s := &Subscription{C: ch, ch: ch, c: c, lean: lean, id: c.subSeq}
	if len(c.subs) == 0 {
		c.resuming = true
	}
	_, leans := c.audienceLocked()
	first := lean && leans == 0 && c.reader != nil
	s.Snapshot = c.encode(EventSnapshot, c.snapshotLocked())
	c.subs[s] = struct{}{}
	reader := c.reader
	c.mu.Unlock()
	if first {
		// The pipeline was not read while no client followed entities: read
		// it now, so the table the client asks for has it.
		go reader(context.Background())
	}
	c.syncBoard()
	c.syncSuites()
	c.syncWatchers()
	// The watchers run now, so what they follow is known.
	c.mu.Lock()
	if _, ok := c.subs[s]; ok {
		c.pushesLocked(s)
	}
	c.mu.Unlock()
	c.poke()
	return s, nil
}

// Subscribers returns the number of live connections.
func (c *Collector) Subscribers() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.subs)
}

// Snapshot returns the current picture. When nobody is watching and the
// data is older than one interval, it takes one reading first.
func (c *Collector) Snapshot(ctx context.Context) model.Snapshot {
	c.freshBoard()
	c.freshSuites()
	c.mu.Lock()
	stale := len(c.subs) == 0 && c.opts.Now().Sub(c.lastAttempt) >= c.Interval()
	c.mu.Unlock()
	if stale {
		c.tick(ctx)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.snapshotLocked()
}

// Peek returns the picture as it is now, never taking a reading: what the
// page's first response embeds, so that the first render needs
// no round trip. It is the picture a stream's first message would carry.
func (c *Collector) Peek() model.Snapshot {
	c.freshBoard()
	c.freshSuites()
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.snapshotLocked()
}

// checkConfigLocked applies a changed configuration file and returns the
// merged configuration when a reload succeeded.
func (c *Collector) checkConfigLocked() *config.Config {
	w := c.opts.Watcher
	if w == nil {
		return nil
	}
	nc, changed, err := w.Check()
	if !changed {
		return nil
	}
	var (
		merged  *config.Config
		restart []string
	)
	if err == nil {
		merged, restart = config.Merge(c.startCfg, nc)
		// Every design it names must be one the pack it chooses has, else
		// the last good settings stay in use.
		if ps := c.designProblemsLocked(merged); len(ps) > 0 {
			err = ps
		}
	}
	if err != nil {
		msg := err.Error()
		var ps config.Problems
		if errors.As(err, &ps) && len(ps) > 0 {
			msg = ps[0].String()
			if len(ps) > 1 {
				msg += fmt.Sprintf(" (and %d more; run 'agent-monitor check' to see all)", len(ps)-1)
			}
		}
		c.notices["config"] = model.Notice{ID: "config", Level: "warn", Text: redact.Line("The configuration file has a problem, so the last good settings stay in use: "+msg, 300)}
		c.opts.Log.Printf("configuration not reloaded: %s", redact.Line(msg, 300))
		return nil
	}
	delete(c.notices, "config")
	c.noteRosterLocked(w.RosterNote())
	c.setConfig(merged)
	c.snapDue = true
	if len(restart) > 0 {
		c.notices["restart"] = model.Notice{ID: "restart", Level: "info", Text: "Changes to " + strings.Join(restart, ", ") + " take effect after a restart."}
	} else {
		delete(c.notices, "restart")
	}
	c.opts.Log.Printf("configuration reloaded from %s", w.Path())
	return merged
}

// noteRosterLocked shows (or, with "", clears) the notice about a problem
// with the roster file; the bots the roster could not give are simply
// missing, so the page says why.
func (c *Collector) noteRosterLocked(note string) {
	if note == "" {
		delete(c.notices, "roster")
		return
	}
	c.notices["roster"] = model.Notice{ID: "roster", Level: "warn", Text: redact.Line(strings.ToUpper(note[:1])+note[1:]+".", 300)}
}

// designProblemsLocked checks the designs a new configuration names
// against the pack it chooses as that pack is now (read again, so a pack
// changed together with the configuration is judged as changed). When it
// cannot be read, the pack in use is the judge if it is that pack (the
// theme's own notice says why the last good version stays); another pack
// that cannot be read is not judged here.
func (c *Collector) designProblemsLocked(cfg *config.Config) config.Problems {
	if c.opts.Theme == nil {
		return nil
	}
	src := cfg.ThemeSource()
	p, err := theme.LoadSource(src)
	if err == nil {
		return config.CheckDesigns(cfg, p.Theme)
	}
	if c.opts.Theme.Uses(src) {
		return config.CheckDesigns(cfg, c.themeLocked())
	}
	return nil
}

// Heartbeat is the payload of the "heartbeat" stream event.
type Heartbeat struct {
	ServerTime time.Time  `json:"serverTime"`
	UpdatedAt  *time.Time `json:"updatedAt"`
	Delayed    bool       `json:"delayed"`
	// ChangedAt is when the picture last changed (State.Live.ChangedAt).
	ChangedAt *time.Time `json:"changedAt"`
	// Sources is the freshness table: per source, how often it is
	// checked, when it was last checked and when it last changed.
	Sources []FreshSource `json:"sources"`
}

func (c *Collector) heartbeatLocked(now time.Time) Heartbeat {
	return Heartbeat{ServerTime: now.UTC(), UpdatedAt: tptr(c.updatedAt), Delayed: c.delayed, ChangedAt: tptr(c.changedAt), Sources: c.freshLocked()}
}

func (c *Collector) broadcastLocked(m Message) {
	for s := range c.subs {
		if (m.only == toLegacy && s.lean) || (m.only == toLean && !s.lean) {
			continue
		}
		select {
		case s.ch <- m:
		default:
			// Too slow: drop it; the browser reconnects and starts fresh.
			// Each client is dropped once, so it is counted and logged once.
			c.dropped++
			c.opts.Log.Printf("subscriber %d dropped: too slow (%d dropped so far, %d left)", s.id, c.dropped, len(c.subs)-1)
			delete(c.subs, s)
			close(s.ch)
			if len(c.subs) == 0 {
				c.unwatched = true
				go c.syncWatchers() // not under mu: it takes mu itself
			}
		}
	}
}

func (c *Collector) encode(event string, v any) Message {
	b, err := json.Marshal(v)
	if err != nil {
		c.opts.Log.Printf("cannot encode %s: %v", event, err)
		b = []byte("{}")
	}
	return Message{Event: event, Data: b, Rev: c.rev.Add(1), At: c.opts.Now()}
}

// Rev is the number of the newest message made so far. A snapshot answer
// that reads it before it is built carries a number no newer than its data.
func (c *Collector) Rev() uint64 { return c.rev.Load() }

// Now is the collector's clock (the injected one in tests): the time of a
// snapshot answer is read from it, like the time of every stream message.
func (c *Collector) Now() time.Time { return c.opts.Now() }

// Publish sends one extra event (work, pipeline, memory, usage, system) to
// every subscriber. v is encoded as JSON; nil makes a stamp (the envelope's
// rev and server_time only). With nobody subscribed it does nothing.
func (c *Collector) Publish(event string, v any) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.subs) == 0 {
		return
	}
	if v == nil {
		v = struct{}{}
	}
	c.broadcastLocked(c.encode(event, v))
}

// Stamp writes rev, epoch (when there is one) and server_time into a JSON
// object (the first keys). Data that is not an object is returned as it is.
func Stamp(data []byte, epoch string, rev uint64, at time.Time) []byte {
	if len(data) < 2 || data[0] != '{' {
		return data
	}
	head := fmt.Sprintf(`{"rev":%d,"server_time":%q`, rev, at.UTC().Format(time.RFC3339Nano))
	if epoch != "" {
		head = fmt.Sprintf(`{"rev":%d,"epoch":%q,"server_time":%q`, rev, epoch, at.UTC().Format(time.RFC3339Nano))
	}
	out := make([]byte, 0, len(data)+len(head))
	out = append(out, head...)
	if data[1] != '}' {
		out = append(out, ',')
	}
	return append(out, data[1:]...)
}

func (c *Collector) stateLocked(now time.Time) model.State {
	return c.buildStateLocked(now, make(map[string]model.BotStatus, len(c.cfg.Bots)))
}

// buildStateLocked is stateLocked with the map for the bots given: a publish
// reuses one (it uses the state before it returns and keeps nothing of it).
func (c *Collector) buildStateLocked(now time.Time, status map[string]model.BotStatus) model.State {
	notices := make([]model.Notice, 0, len(c.notices))
	for _, id := range []string{"delayed", "config", "roster", "theme", "designs", "record", "restart", "demo"} {
		if n, ok := c.notices[id]; ok {
			notices = append(notices, n)
		}
	}
	for _, b := range c.cfg.Bots {
		st, ok := c.status[b.ID]
		if !ok {
			st = model.BotStatus{State: model.StateUnknown, WaitingFor: []string{}, HelperInfo: []string{}, HelperList: []model.HelperView{}, Notes: []string{}, Jobs: []model.JobView{}}
		}
		status[b.ID] = st
	}
	// Links follow the history the page receives, never the longer mail
	// memory, so no connection stands without lines that explain it.
	links := linksOf(c.history.List(), botOrder(c.cfg))
	if len(links) > maxLinks {
		links = links[:maxLinks]
	}
	var weather *model.Weather
	if c.opts.Weather != nil {
		weather = c.opts.Weather.Current()
	}
	return model.State{
		ServerTime: now.UTC(),
		UpdatedAt:  tptr(c.updatedAt),
		Delayed:    c.delayed,
		Resuming:   c.resuming,
		Notices:    notices,
		Status:     status,
		Counts:     countStates(status),
		Links:      links,
		Sources:    append([]model.SourceStatus{}, c.sources...),
		Weather:    weather,
		Live:       c.liveLocked(),
	}
}

// liveLocked says how the picture is kept current: the source's watch
// health (a source without change notifications is read on a timer) and
// the safety net's interval.
func (c *Collector) liveLocked() model.Live {
	live := model.Live{Polled: []string{}, ChangedAt: tptr(c.changedAt), Fresh: c.freshLocked()}
	if w, ok := c.opts.Source.(source.WatchReporter); ok {
		notified, polled := w.WatchHealth()
		live.Notified = notified
		for _, p := range polled {
			live.Polled = append(live.Polled, redact.Line(p, 200))
		}
	}
	if _, ok := c.opts.Source.(source.Refresher); ok {
		live.RefreshSeconds = c.cfg.RefreshSeconds()
	}
	return live
}

// noteSourcesLocked records the health of the data source after a reading:
// the parts a source.Reporter reports, plus an entry for the reading as a
// whole when it failed for a reason no part explains (a slow reading, a
// panic) or when the source reports no parts at all.
func (c *Collector) noteSourcesLocked(err error, now time.Time) {
	var list []model.SourceStatus
	if r, ok := c.opts.Source.(source.Reporter); ok {
		list = r.Status()
	}
	failing := false
	for i := range list {
		s := &list[i]
		s.Name = redact.Line(s.Name, 80)
		s.Command = redact.Line(s.Command, 80)
		s.Affects = redact.Line(s.Affects, 160)
		s.Reason = redact.Line(s.Reason, 200)
		if s.OK {
			s.FailingSince, s.LastGood, s.Reason = nil, nil, ""
		} else {
			failing = true
		}
	}
	if err != nil {
		if c.readFailSince.IsZero() {
			c.readFailSince = now
		}
	} else {
		c.readFailSince = time.Time{}
	}
	if len(list) == 0 || (err != nil && !failing) {
		name := "Reading the data"
		if len(list) == 0 && c.cfg.SourceKind() == config.SourceDemo {
			name = "Demo data"
		}
		whole := model.SourceStatus{ID: "reading", Name: name, Affects: "the whole picture", OK: err == nil}
		if err != nil {
			whole.FailingSince = tptr(c.readFailSince)
			whole.LastGood = tptr(c.updatedAt)
			whole.Reason = redact.Line(readReason(err, c.opts.ReadTimeout), 200)
		}
		list = append(list, whole)
	}
	c.sources = list
}

// readReason words a failed reading for the popover.
func readReason(err error, timeout time.Duration) string {
	switch {
	case errors.Is(err, context.DeadlineExceeded):
		return fmt.Sprintf("no answer within %d s", int(timeout/time.Second))
	case errors.Is(err, context.Canceled):
		return "the reading was cancelled"
	}
	return plainError(err)
}

func (c *Collector) snapshotLocked() model.Snapshot {
	now := c.opts.Now()
	cfg := c.cfg
	events := c.history.List()
	return model.Snapshot{
		App: model.AppInfo{
			Name:    "agent-monitor",
			Version: c.opts.Version,
			Source:  cfg.SourceKind(),
			Demo:    cfg.SourceKind() == config.SourceDemo,
			Example: c.opts.Origin.Example,
			Build:   c.opts.Build,
			TimeZone: func() string {
				if cfg.Weather.Enabled {
					return cfg.Weather.TimeZone
				}
				return ""
			}(),
			Features: model.Features{
				Containers:  cfg.ContainersEnabled() && !c.opts.ContainersOff,
				PRDrafts:    cfg.PRDrafts.Dir != "",
				Weather:     cfg.Weather.Enabled,
				PowerMode:   c.opts.Suites != nil && cfg.SuitesDir() != "" && cfg.SuitesCommand() != "",
				LogoOutfits: cfg.Logo.Outfits,
			},
			Theme: model.ThemeInfo{
				ID:        c.themeInfo.ID,
				Name:      c.themeInfo.Name,
				Builtin:   c.themeInfo.Builtin,
				HasSlimes: c.themeInfo.HasSlimes,
				Problem:   redact.Line(c.themeInfo.Problem, 300),
			},
			UI: model.UIInfo{Theme: cfg.UITheme()},
		},
		ServerTime: now.UTC(),
		Teams:      append([]config.TeamInfo{}, c.teams...),
		Boxes:      append([]config.BoxInfo{}, c.boxes...),
		Bots:       append([]model.BotView{}, c.views...),
		State:      c.stateLocked(now),
		Events:     events,
		Record:     c.recordInfoLocked(now),
		Board:      c.boardViewLocked(),
		Suites:     c.suitesViewLocked(),
	}
}

// recordInfoLocked tells the page about the history file, or nil
// without one: since when it has kept lines, the page
// of older lines before the history's newest window, whether the source
// knows of activity from before the record started, and the newest round
// skipped with nothing to do.
func (c *Collector) recordInfoLocked(now time.Time) *model.RecordInfo {
	rec := c.opts.Record
	if rec == nil {
		return nil
	}
	info := &model.RecordInfo{Started: tptr(rec.Started()), LastCheck: tptr(c.lastCheck)}
	before := c.history.Oldest()
	if before.IsZero() {
		before = now
	}
	info.Older = rec.Range(before)
	info.OlderRemoved = !c.orcaOldest.IsZero() && info.Started != nil && c.orcaOldest.Before(*info.Started)
	return info
}

// Older returns the page of the record's lines before the time before,
// newest first, the way the history shows lines: only lines
// of bots the configuration names, with today's teams, redacted again.
func (c *Collector) Older(before time.Time) model.OlderPage {
	rec := c.opts.Record
	page := rec.Older(before)
	if page.Events == nil {
		page.Events = []model.Event{}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	known := botOrder(c.cfg)
	teams := make(map[string]string, len(c.cfg.Bots))
	for _, b := range c.cfg.Bots {
		teams[b.ID] = config.TeamOf(b)
	}
	out := page.Events[:0]
	for _, e := range page.Events {
		if e, ok := c.shownLine(e, known, teams); ok {
			out = append(out, e)
		}
	}
	page.Events = out
	page.Start = tptr(rec.Started())
	return page
}

// shownLine makes a line of the record a line of the log: only when the
// configuration names its bots; today's teams; redacted again.
func (c *Collector) shownLine(e model.Event, known map[string]int, teams map[string]string) (model.Event, bool) {
	if _, ok := known[e.Bot]; !ok {
		return e, false
	}
	for _, o := range e.To {
		if _, ok := known[o]; !ok {
			return e, false
		}
	}
	e.Time = e.Time.UTC()
	e.To = append([]string{}, e.To...)
	e.Teams = teamsOf(teams, e.Bot, e.To)
	e.Text = redact.Line(e.Text, 400)
	e.Subject = redact.Line(e.Subject, activity.SubjectMax)
	return e, true
}
