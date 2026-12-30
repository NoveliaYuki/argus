// Package orca is the live data source: it reads the Orca desktop app
// through a short, fixed allowlist of read-only orca commands and watches
// a few files in the bots' folders cheaply.
//
// It never writes anything, never runs a shell and never starts timers.
// Its only goroutines are the file-change watch of Orca's data files, its
// profile databases and the bots' folders, which runs only between Watch
// and its stop (while a page watches), and the
// commands of one reading running side by side inside Read, which the
// collector calls only while a browser watches. Slow secondary commands
// (chats, automations) run on their own slower schedule, decided from the
// reading's clock, and keep their last good answer when they fail.
// docs/DATA-SOURCES.md describes the commands, their output and how it is
// mapped.
package orca

import (
	"context"
	"errors"
	"sync"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/filewatch"
	"agentmonitor/internal/model"
	"agentmonitor/internal/source"
)

func init() {
	source.Register(config.SourceOrca, func(c *config.Config) (source.Source, error) {
		return New(c), nil
	})
}

// Settings of the readings.
const (
	// Since is the "worktree ps --since" window of the full (wide) reading.
	// It covers the collector's 24-hour mail memory so that mail senders
	// can be resolved.
	Since = "2d"
	// InboxLimit is how many recent messages a full mail reading takes:
	// at the start, after a pause, in the safety net, and after a small
	// reading that may have missed some.
	InboxLimit = 60
	// InboxFew is how many a reading on a change of the mail database
	// takes: the newest few, merged into the ones known.
	InboxFew = 10
	// CommandTimeout bounds every single orca command.
	CommandTimeout = 8 * time.Second

	rosterEvery      = 5 * time.Minute // bot list, when worktree ps does not list the bots
	automationsEvery = 2 * time.Minute // automations list
	chatsEvery       = time.Hour       // bot chats, per bot (also after each run of its job)
	chatsSoon        = 1 * time.Minute // bot chats once when a new mail handle is unknown
	maxChatsPerRead  = 3
	maxRunsPerRead   = 2
	retryFirst       = 30 * time.Second
	retryMax         = 10 * time.Minute
	sessionMemory    = 7 * 24 * time.Hour
	maxSessions      = 20000
	mailMemory       = 48 * time.Hour
	maxMailbox       = 2000 // messages kept (see mergeInbox)

	// chatsAtOnce: the chats of the bots not read yet since the start
	// (an idle bot's "since" comes from them) are read side by side, this
	// many at a time, in the first reading (see readUnread).
	chatsAtOnce = 4
	// chatsFirstFor: such a reading starts no further chats command after
	// this long, so that a slow orca cannot hold up the first picture for
	// long; the bots left are read by the next reading, at once.
	chatsFirstFor = 4 * time.Second
)

// unreadRetry is the first wait before the chats of a bot that never
// answered since the start are asked again (doubling, as for every failed
// command, up to retryMax): until they answer, the bot's "since" is not
// known. Tests change it.
var unreadRetry = 5 * time.Second

// Source reads Orca. Create it with New.
type Source struct {
	mu sync.Mutex

	program string
	runner  Runner
	timeout time.Duration

	folders  map[string]*folderWatch // by configured bot id
	sessions map[string]seenBot      // orca session id -> bot
	// suggestions are the session ids of Orca's own suggestion runs (see
	// isSuggestion): their chats never count as the bot's activity.
	suggestions map[string]time.Time
	mailFrom    map[string]seenBot   // message id -> sender bot
	sched       map[string]*schedule // secondary commands

	roster      []rosterEntry // last good "bot list"
	haveRoster  bool
	chats       map[string]*chatInfo // by orca bot name (lower case)
	autos       *automationsResult   // last good "automations list"
	runs        map[string]*runInfo  // by automation id
	wantChats   bool                 // a new mail handle could not be resolved
	chatsNow    map[string]bool      // bot ids whose chats are read at the next chance (their job ran)
	jobRunSeen  map[string]time.Time // automation id -> lastRunAt at the last look
	triedHandle map[string]time.Time // unresolved handles that already caused a chats round
	health      map[string]*outcome  // last outcome per command (see health.go)

	// Change-triggered reading (see watch.go and Due).
	data         *dataWatch
	pend         map[string]bool // parts whose files changed since they were read
	lane         [numLanes]laneState
	laneMu       [numLanes]sync.Mutex // the slow lane: one reading at a time (held without mu)
	nextLook     time.Time            // the next look at the bots' folders no notification follows
	ps           *psResult            // the status so far: the last full reading with narrow ones on top
	inbox        inboxResult          // the mail known so far, newest first (see mergeInbox)
	mailbox      map[string]inboxMessage
	haveInbox    bool
	inboxGap     bool          // a small inbox reading found only new mail: read the newest InboxLimit
	busy         bool          // a bot session or helper ran at the last reading
	chatsMissing bool          // a known bot's chats never answered since the start
	startupWait  time.Time     // see startupDue
	chatBots     []chatBot     // the known bots whose chats can be read
	runsWanted   time.Time     // since when a job's run history is wanted (zero: none)
	lastSlot     time.Time     // the safety net's last slot
	refresh      time.Duration // the safety net's slot: source.refreshSeconds (see SetRefresh)
	// A change of the scheduled jobs' data (the profile databases): read
	// from scheduleSettle on, within its own budget; then the run
	// histories at once (runsNow) and the chats of the bots whose job ran.
	scheduleSettle time.Time
	scheduleBudget bucket
	runsNow        bool
	filesSettle    time.Time         // a notified change of a bot's folder is scanned from then on
	botNames       map[string]string // bot id -> display name (for WatchHealth)
	lastRead       time.Time
	lastWide       time.Time
	lastStatus     time.Time
	lastInbox      time.Time

	// The operating system's notifications of the data files while a page
	// watches (see watch.go). noted and noteLost are set by the watch's
	// goroutine, under noteMu only.
	watching       bool
	notify         *filewatch.Watch
	nudge          func()
	followed       map[string]bool // folders the notifications follow
	watchedFolders map[string]bool // the bot folders the watch was planned for
	rewatch        bool            // a followed folder went away or a missing one appeared
	unsupported    bool            // this system has no notifications
	notifyFailed   bool            // notifications (or some folder of them) could not be set up, or failed
	retryNotify    time.Time       // when to try notifications again
	noteMu         sync.Mutex
	noted          uint32 // note* bits: what the notifications named
	noteLost       error

	// Running sessions and helpers as last reported, and those that the
	// status readings since have not listed (see holdVanished).
	lastRun map[string][]model.Session // by bot id
	missing map[string]missed          // by session (and helper) key
}

// missed is a running session or helper that the latest status readings
// did not list: how many in a row, and since when.
type missed struct {
	times int
	since time.Time
}

type chatBot struct{ id, name string }

type seenBot struct {
	bot  string
	seen time.Time
}

type schedule struct {
	next     time.Time
	failures int
}

type chatInfo struct {
	lastActive time.Time
	lastSaid   string
	lastSaidAt time.Time
	read       time.Time // the reading that read them
}

// New makes the source for a configuration. It never fails: a missing orca
// command shows up as a calm notice when reading.
func New(c *config.Config) *Source {
	s := newSource(c.OrcaCommand(), execRunner{})
	s.data = newDataWatch(c.DataDir())
	s.refresh = c.Refresh()
	s.ensureFolders(c) // the bots' folders, so that the first watch follows them
	return s
}

// SetRefresh implements source.Refresher: the safety net's slot
// (source.refreshSeconds), applied at once, also on a reload of the
// configuration.
func (s *Source) SetRefresh(d time.Duration) {
	if d <= 0 {
		d = SafetyEvery
	}
	s.mu.Lock()
	s.refresh = d
	s.mu.Unlock()
}

func newSource(program string, r Runner) *Source {
	return &Source{
		data:        newDataWatch(""),
		pend:        map[string]bool{},
		program:     program,
		runner:      r,
		timeout:     CommandTimeout,
		folders:     map[string]*folderWatch{},
		sessions:    map[string]seenBot{},
		suggestions: map[string]time.Time{},
		mailFrom:    map[string]seenBot{},
		sched:       map[string]*schedule{},
		chats:       map[string]*chatInfo{},
		runs:        map[string]*runInfo{},
		triedHandle: map[string]time.Time{},
		chatsNow:    map[string]bool{},
		jobRunSeen:  map[string]time.Time{},
		lastRun:     map[string][]model.Session{},
		missing:     map[string]missed{},
		mailbox:     map[string]inboxMessage{},
		refresh:     SafetyEvery,
		botNames:    map[string]string{},
	}
}

// Name implements source.Source.
func (s *Source) Name() string { return "orca" }

// Read implements source.Source. A reading decides what to run (plan),
// runs the essential commands of its lanes side by side, outside the
// source's lock and outside the collector's order (source.Request.Outside)
// so that a reading of another lane can run meanwhile, keeps their
// answers, then runs its slow commands (in readings of their own, or after
// the essential ones in the first reading and the first after a pause),
// and puts the observation together.
func (s *Source) Read(ctx context.Context, req source.Request) (*model.Observation, error) {
	cfg, now := req.Config, req.Now
	if cfg == nil {
		return nil, errors.New("no configuration")
	}

	// Who is who: bot.json of every configured bot (re-read only when it
	// changed).
	s.mu.Lock()
	idents := s.identities(cfg)
	s.lastRead = now
	p := s.plan(now, req.Resume)
	essential := p.lanes()
	for _, l := range essential {
		s.lane[l].busy++
	}
	if p.slow {
		s.lane[laneSlow].busy++
	}
	s.mu.Unlock()

	var got fetched
	if len(essential) > 0 {
		req.RunOutside(func() { got = s.fetch(ctx, p) })
	}

	s.mu.Lock()
	for _, l := range essential {
		s.lane[l].busy--
	}
	// The two essential readings: without them there is no picture. A
	// failed one fails this reading and every reading after it until it
	// was read again (after the collector's back-off), so that one part's
	// success never hides another's failure.
	p = s.keep(p, &got, now) // an older answer than one kept is dropped
	if p.slow {
		if s.failure() == nil && s.ps != nil {
			// The slow commands, with what is known now about who is who.
			ix, known, orcaName := s.whoIsWho(cfg, idents)
			s.noteChatBots(cfg, known, orcaName)
			// The sessions seen so far, so that the chats know which
			// are Orca's own suggestion runs (and which bot a chat id
			// belongs to).
			s.sessionsFrom(s.ps.Worktrees, ix, now)
			p.roster = s.needRoster() && s.due("bot list", now)
			s.mu.Unlock()
			req.RunOutside(func() {
				s.laneMu[laneSlow].Lock()
				defer s.laneMu[laneSlow].Unlock()
				s.fetchSlow(ctx, p, ix, cfg, idents, now)
			})
			s.mu.Lock()
		}
		s.lane[laneSlow].busy--
	}
	defer s.mu.Unlock()
	if err := s.failure(); err != nil {
		return nil, err
	}
	if s.ps == nil || !s.haveInbox {
		return nil, errors.New("orca has not answered yet")
	}
	return s.observe(cfg, idents, p.status, req.Resume, now), nil
}
