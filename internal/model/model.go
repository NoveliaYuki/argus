// Package model holds the data types shared by the data sources, the
// collector and the HTTP server.
//
// Observation and its parts are what a source reports (raw facts, not yet
// redacted). Snapshot, State, BotStatus and Event are what the browser gets
// (always redacted). docs/ARCHITECTURE.md documents the JSON.
package model

import (
	"time"

	"agentmonitor/internal/board"
	"agentmonitor/internal/config"
	"agentmonitor/internal/suites"
)

// Observation is one reading of a data source.
type Observation struct {
	// At is when the reading was taken.
	At time.Time
	// Bots by configured bot id. A configured bot missing from the map, or
	// present with Known=false, has state "unknown".
	Bots map[string]BotObservation
	// Mails between bots, in any order. Senders and receivers are already
	// resolved to configured bot ids; mail to or from anything else is left
	// out. Sources should report the recent mail on every reading; the
	// collector removes duplicates by ID.
	Mails []Mail
	// Happenings are file-level facts the source noticed since its previous
	// reading (a new work note, an updated task list, ...). The collector
	// removes duplicates by (Time, Bot, Kind, Name).
	Happenings []Happening
}

// BotObservation is what a source knows about one bot.
type BotObservation struct {
	// Known is false when the source has never heard of the bot.
	Known bool
	// Name is the bot's current name in the source (the orca source: its
	// name in Orca's bot list). Empty when the source does not know one;
	// the configured name (or the id) is then used. The demo source
	// leaves it empty.
	Name string
	// Sessions of the bot, running or recently finished.
	Sessions []Session
	// LastActive is the last time the bot really did something: the end of
	// its last real turn, its last chat activity, its last mail sent. Used
	// for "since" of an idle bot, so it must never come from bookkeeping
	// times that move without work (see Session.Ended).
	LastActive time.Time
	// LastActivePending says that LastActive is not complete yet: a source
	// it comes from has not answered since the program started (the orca
	// source: the bot's chats, whose newest one may be a scheduled run's
	// own chat that nothing else lists). The collector then shows no time
	// for an idle bot rather than one that may be wrong. False (the zero
	// value) means LastActive is all there is to know.
	LastActivePending bool
	Jobs              []Job
	// Runs are the ended runs of its scheduled jobs the source knows (as
	// far back as it could read them), in any order.
	Runs []JobRun
	// Notes are the latest work-note excerpts, newest first (raw text).
	Notes []string
	// LastSaid is the bot's last message (raw text).
	LastSaid string
}

// Session is one agent session of a bot.
type Session struct {
	ID string
	// Running says the session claims to run. The collector treats a running
	// session whose Updated time is older than the stale limit as stale.
	Running bool
	// Started is when the session's current state began: for a running
	// session, when its current turn started.
	Started time.Time
	// Updated is the session's last report. It can move without any real
	// work (a session's title or bookkeeping changed), so it only tells
	// whether a running session is still alive, never when work ended.
	Updated time.Time
	// Ended is when the session's last real turn ended (zero while it runs
	// or when unknown). An idle bot's "since" counts from the newest Ended.
	Ended time.Time
	// Activity is what the session is doing now (current tool or prompt).
	Activity string
	// LastMessage is the session's last message.
	LastMessage string
	// Helpers are subagents or helper workers started by the session.
	Helpers []Helper
}

// Helper is a subagent or helper worker.
type Helper struct {
	// ID identifies the helper within its session (a subagent id or a pane
	// key). Empty: the collector derives one from the other fields.
	ID string
	// Kind is HelperSubagent or HelperWorker ("" counts as a subagent).
	Kind string
	// Type is what the helper is ("Explore agent", "test runner"), may be "".
	Type string
	// Description is what it was asked to do (raw text, one line is shown).
	Description string
	// Started is when it started (zero when unknown).
	Started time.Time
	// Ended is when a helper that no longer runs stopped, when the source
	// can tell (zero otherwise). It dates "<Bot>'s helper finished".
	Ended   time.Time
	Running bool
}

// Helper kinds.
const (
	HelperSubagent = "subagent" // a sub-agent inside the bot's session
	HelperWorker   = "worker"   // a helper worker (its own workspace) the bot started
)

// Job is a scheduled job of a bot.
type Job struct {
	Name string
	// Schedule in plain words ("daily at 12:30") or a cron expression; the
	// collector turns cron into plain words.
	Schedule   string
	Enabled    bool
	LastRun    time.Time
	LastResult string
	NextRun    time.Time
}

// JobRun is one ended run of a scheduled job.
type JobRun struct {
	// ID is the source's own id of the run (stable).
	ID string
	// Job is the job's name.
	Job string
	// Status is RunFinished, RunFailed or RunSkipped.
	Status string
	// Time is when the run ended (or, when the source cannot tell, began).
	Time time.Time
	// Reason says why a run failed (raw text), may be "".
	Reason string
}

// Run statuses.
const (
	RunFinished = "finished" // the round ran to its end
	RunFailed   = "failed"   // it failed, timed out or was cancelled
	RunSkipped  = "skipped"  // the wake-up check found nothing to do
)

// Mail types. Only MailQuestion matters for the status model (waiting);
// the activity sentence is chosen from the subject first and falls back to
// the type only when the subject has no known kind. Other values are plain
// mail.
const (
	MailQuestion = "question" // the sender waits for an answer
	MailHandoff  = "handoff"  // the work moves on; no answer expected
	MailStatus   = "status"   // an answer
)

// Review verdicts found in a mail (sources read the body only to find
// these; bodies never leave the source).
const (
	VerdictApprove  = "approve"
	VerdictSendBack = "send_back"
)

// Mail is one message between two bots.
type Mail struct {
	ID      string
	From    string // bot id
	To      string // bot id
	Subject string // raw subject
	Type    string // for example "question"
	Time    time.Time
	ReplyTo string // ID of the mail this one answers, if any
	Verdict string // VerdictApprove, VerdictSendBack or ""
}

// Happening kinds.
const (
	HappenNote         = "note"         // a new work note
	HappenTasks        = "tasks"        // the task list changed
	HappenBugs         = "bugs"         // the bug list changed
	HappenInstructions = "instructions" // the instructions changed
	HappenDeleted      = "deleted"      // a work note says it deleted Name
)

// Happening is a file-level fact about a bot.
type Happening struct {
	Time time.Time
	Bot  string
	Kind string
	Name string // for HappenDeleted: what was deleted (a name, never a path)
}

// Bot states.
const (
	StateWorking  = "working"
	StateWaiting  = "waiting"
	StateSleeping = "sleeping"
	StateUnknown  = "unknown"
)

// Why a known bot's "since" is null (BotStatus.SinceUnknown).
const (
	// SincePending: what it comes from is still being read (after the
	// program started); the real time follows within the next readings.
	SincePending = "pending"
	// SinceNone: nothing read tells it (no turn, chat or mail of the bot
	// is known, or a running session has no start time).
	SinceNone = "none"
)

// Snapshot is the full picture sent when a browser connects.
type Snapshot struct {
	App        AppInfo           `json:"app"`
	ServerTime time.Time         `json:"serverTime"`
	Teams      []config.TeamInfo `json:"teams"`
	// Boxes are the project boxes in drawing order (empty without projects).
	Boxes  []config.BoxInfo `json:"boxes"`
	Bots   []BotView        `json:"bots"`
	State  State            `json:"state"`
	Events []Event          `json:"events"` // newest first
	// Record is the history file, when the program keeps one.
	Record *RecordInfo `json:"record,omitempty"`
	// Board is the task board (nil: none is set up).
	Board *board.View `json:"board,omitempty"`
	// Suites is the test queue (nil: none is set up).
	Suites *suites.View `json:"suites,omitempty"`
}

// AppInfo describes the running program.
type AppInfo struct {
	Name    string `json:"name"`
	Version string `json:"version"`
	Source  string `json:"source"`            // "orca" or "demo"
	Demo    bool   `json:"demo"`              // invented data (demo source)
	Example string `json:"example,omitempty"` // built-in example in use
	// Build identifies the running program build (a digest of its binary);
	// an open page reloads itself once when it sees a different one.
	Build string `json:"build"`
	// TimeZone is the weather place's time zone ("Europe/Berlin") while the
	// weather mood is on: the logo sleeps from 21:00 to 08:00 there. Empty:
	// the browser's own time.
	TimeZone string   `json:"timeZone,omitempty"`
	Features Features `json:"features"`
	// Theme names the theme pack in use; an open page fetches
	// /theme/bundle.json again when its id changes.
	Theme ThemeInfo `json:"theme"`
	// UI holds the page's defaults from the configuration.
	UI UIInfo `json:"ui"`
}

// UIInfo holds the page's defaults from the configuration (ui).
type UIInfo struct {
	// Theme is the appearance for a browser that has not chosen one:
	// "dark", "light" or "system".
	Theme string `json:"theme"`
}

// ThemeInfo names the theme pack in use.
type ThemeInfo struct {
	// ID changes with every new version of the pack.
	ID   string `json:"id"`
	Name string `json:"name"`
	// Builtin is the built-in pack's name ("default", "example"), "" for
	// a pack in a folder.
	Builtin string `json:"builtin"`
	// HasSlimes reports whether the theme pack provides slime designs.
	HasSlimes bool `json:"hasSlimes"`
	// Problem says what is wrong with the chosen pack while the last good
	// one stays in use ("" when there is nothing wrong).
	Problem string `json:"problem"`
}

// Features says which optional sections are switched on.
type Features struct {
	Containers bool `json:"containers"`
	PRDrafts   bool `json:"prDrafts"`
	Weather    bool `json:"weather"`
	// PowerMode is true only when the queue tool exists (suites.dir and
	// suites.command): the page asks for the power mode only then.
	PowerMode bool `json:"powerMode"`
	// LogoOutfits dresses the logo for the night and the weather
	// (logo.outfits in the configuration).
	LogoOutfits bool `json:"logoOutfits"`
}

// BotView is a configured bot as the interface gets it.
type BotView struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Parent      string `json:"parent"`
	Depth       int    `json:"depth"`
	Role        string `json:"role"`
	Description string `json:"description"`
	Model       string `json:"model"`
	Character   string `json:"character"`
	Item        string `json:"item"`
	// Emblem is the theme's emblem of the bot's project and Mark its role's
	// mark ("" for none).
	Emblem string `json:"emblem"`
	Mark   string `json:"mark"`
	// Team is the bot's team key: its project's key for a bot of a
	// project, else its team ("" for none).
	Team string `json:"team"`
	// Project is the bot's project key, Box the key of its project box
	// ("<project>/<part>" for a part); both "" outside projects.
	Project string `json:"project"`
	Box     string `json:"box"`
	// Side is "left" or "right" for a staff bot placed beside the top bot
	// and "" otherwise.
	Side string `json:"side"`
}

// State is the live part of the picture. It is also the payload of the
// "state" stream event.
type State struct {
	ServerTime time.Time  `json:"serverTime"`
	UpdatedAt  *time.Time `json:"updatedAt"` // last good reading; null before the first
	Delayed    bool       `json:"delayed"`
	// Resuming: nobody watched until this picture's page came, so it is the
	// picture of before the pause; a reading is under way (the page says
	// it is updating). False once a reading is in.
	Resuming bool                 `json:"resuming,omitempty"`
	Notices  []Notice             `json:"notices"`
	Status   map[string]BotStatus `json:"status"`
	Counts   Counts               `json:"counts"`
	Links    []Link               `json:"links"`
	// Sources is the health of every part of the data source. Any entry
	// that is not OK is named in the bar's popover.
	Sources []SourceStatus `json:"sources"`
	// Weather is the optional weather mood; omitted while it is off or
	// nothing is known yet.
	Weather *Weather `json:"weather,omitempty"`
	// Live says how the picture is kept current (the top bar's live text).
	Live Live `json:"live"`
}

// FreshSource is one line of the freshness table: a source of the
// picture, how often it is normally checked, when it was last checked
// successfully and when it last brought a change.
type FreshSource struct {
	ID           string     `json:"id"`
	Name         string     `json:"name"`
	EverySeconds int        `json:"everySeconds"`
	CheckedAt    *time.Time `json:"checkedAt"`
	ChangedAt    *time.Time `json:"changedAt"`
	// Idle: the source is listed but nothing is checking it right now (its
	// section is not open, or it is only read on demand), so a long
	// silence is no stall.
	Idle bool `json:"idle,omitempty"`
}

// Live says how the picture is kept current.
type Live struct {
	// Notified: everything the source reads is followed with the
	// operating system's change notifications right now, so a change
	// reaches the page at once.
	Notified bool `json:"notified"`
	// Polled names, in plain words, what is looked at on a timer instead
	// (empty while Notified).
	Polled []string `json:"polled"`
	// RefreshSeconds is the interval of the safety net's re-reading
	// (source.refreshSeconds); 0 for a source read on a fixed timer.
	RefreshSeconds int `json:"refreshSeconds"`
	// ChangedAt is when the picture last changed (null before the first
	// change since the program started).
	ChangedAt *time.Time `json:"changedAt"`
	// Fresh is the freshness table: the clocks of every source being
	// watched (never part of the picture's fingerprint).
	Fresh []FreshSource `json:"fresh"`
}

// Weather is the current weather of the configured place.
type Weather struct {
	Label     string    `json:"label"`          // the place, as configured
	Condition string    `json:"condition"`      // clear, cloudy, fog, rain, snow, storm or unknown
	Mood      string    `json:"mood"`           // "happy", "sad" or "" (calm)
	Day       bool      `json:"day"`            // daylight at the place
	Temp      *float64  `json:"temp,omitempty"` // degrees Celsius, when the service sent it
	At        time.Time `json:"at"`             // when it was fetched
}

// Notice is a calm message for the top of the page.
type Notice struct {
	ID    string `json:"id"`    // stable key: "delayed", "config", "restart", "demo"
	Level string `json:"level"` // "info" or "warn"
	Text  string `json:"text"`
}

// BotStatus is the live status of one bot.
type BotStatus struct {
	State string `json:"state"`
	// Since is when the bot entered its current state; null when that is
	// not known (then SinceUnknown says why, except for StateUnknown).
	Since *time.Time `json:"since"`
	// SinceUnknown is set only while Since is null for a known bot:
	// SincePending (what it comes from is still being read; it follows
	// within the next readings) or SinceNone (nothing read tells it).
	SinceUnknown string   `json:"sinceUnknown,omitempty"`
	WaitingFor   []string `json:"waitingFor"`
	Helpers      int      `json:"helpers"`
	HelperInfo   []string `json:"helperInfo"`
	// HelperList details the running helpers (at most MaxHelperList).
	HelperList []HelperView `json:"helperList"`
	Activity   string       `json:"activity"`
	LastSaid   string       `json:"lastSaid"`
	Notes      []string     `json:"notes"`
	Jobs       []JobView    `json:"jobs"`
	Stale      bool         `json:"stale"` // a session claims to run but is silent
}

// MaxHelperList bounds BotStatus.HelperList.
const MaxHelperList = 12

// HelperView is one running helper of a bot. All text is redacted and on
// one line.
type HelperView struct {
	ID      string     `json:"id"`      // stable while it runs, unique in the state
	Kind    string     `json:"kind"`    // "subagent" or "worker"
	What    string     `json:"what"`    // what it is ("Explore agent", "helper worker")
	Asked   string     `json:"asked"`   // what it was asked to do, may be ""
	Started *time.Time `json:"started"` // null when unknown
	State   string     `json:"state"`   // "running"
}

// SourceStatus is the health of one part of the data source (one orca
// command, or the reading as a whole), for the bar's popover.
type SourceStatus struct {
	ID      string `json:"id"`      // stable key ("workspaces", "mail", "reading", ...)
	Name    string `json:"name"`    // plain words: "Workspaces and sessions"
	Command string `json:"command"` // what is run, for example "orca worktree ps"; may be ""
	Affects string `json:"affects"` // what in the picture depends on it
	OK      bool   `json:"ok"`
	// FailingSince and LastGood are set only while it fails (so that a
	// healthy source does not change the state on every reading).
	FailingSince *time.Time `json:"failingSince"`
	LastGood     *time.Time `json:"lastGood"`
	// Reason says why it fails, in plain words with a short redacted error
	// tail ("no answer within 8 s", "exit code 2 · not signed in").
	Reason string `json:"reason"`
}

// JobView is a scheduled job of a bot.
type JobView struct {
	Name       string     `json:"name"`
	Schedule   string     `json:"schedule"`
	Enabled    bool       `json:"enabled"`
	LastRun    *time.Time `json:"lastRun"`
	LastResult string     `json:"lastResult"`
	NextRun    *time.Time `json:"nextRun"`
}

// Counts are the top bar numbers.
type Counts struct {
	Working  int `json:"working"`
	Waiting  int `json:"waiting"`
	Sleeping int `json:"sleeping"`
	Unknown  int `json:"unknown"`
	Helpers  int `json:"helpers"`
	Total    int `json:"total"`
}

// Link is a pair of bots that exchanged mail recently.
type Link struct {
	A     string    `json:"a"`
	B     string    `json:"b"`
	Last  time.Time `json:"last"`
	Count int       `json:"count"`
}

// Event kinds.
const (
	KindTask         = "task"         // TASK subject
	KindRoute        = "route"        // ROUTE subject
	KindReview       = "review"       // REVIEW subject (a review request)
	KindApprove      = "approve"      // a review reply with the verdict approve
	KindSendBack     = "sendback"     // a review reply with the verdict send back
	KindReport       = "report"       // a reply, REPORT/ANSWER subject, or a handoff or status mail without a known subject
	KindQuestion     = "question"     // QUESTION subject, or a question mail without a known subject
	KindMail         = "mail"         // any other mail (other subject phrases, unknown types)
	KindWorking      = "working"      // started working
	KindIdle         = "idle"         // went idle
	KindWaiting      = "waiting"      // is waiting for ...
	KindNote         = "note"         // wrote a work note
	KindTasks        = "tasks"        // updated its task list
	KindBugs         = "bugs"         // updated its bug list
	KindInstructions = "instructions" // updated its instructions
	KindDeleted      = "deleted"      // deleted <name>
	KindHelper       = "helper"       // started a helper
	KindHelperDone   = "helperdone"   // a helper finished
	KindRound        = "round"        // finished its scheduled round
	KindRoundFailed  = "roundfailed"  // a scheduled round failed or timed out
	KindChecks       = "checks"       // a day's summary of rounds skipped with nothing to do
	KindLastActive   = "lastactive"   // a bot's last activity known to the source
	KindBoard        = "board"        // a card of the task board moved
)

// RecordInfo tells the page about the history file:
// since when it has kept lines, the page of older lines before the
// history's newest window, whether Orca had activity before the record
// started, and the newest round skipped with nothing to do.
type RecordInfo struct {
	Started      *time.Time  `json:"started"`
	Older        *OlderRange `json:"older"`
	OlderRemoved bool        `json:"olderRemoved"`
	LastCheck    *time.Time  `json:"lastCheck"`
}

// OlderRange names a page of older lines of the record: the days (in the
// program's time zone, "2006-01-02") from the newest to the oldest, and
// the time the page's lines are before.
type OlderRange struct {
	Before time.Time `json:"before"`
	From   string    `json:"from"`
	To     string    `json:"to"`
}

// OlderPage is one page of older lines, newest first, and the next page
// (nil at the start of the record).
type OlderPage struct {
	Events []Event     `json:"events"`
	Next   *OlderRange `json:"next"`
	Start  *time.Time  `json:"start"`
}

// Event is one line of the history.
type Event struct {
	ID      string    `json:"id"`
	Time    time.Time `json:"time"`
	Kind    string    `json:"kind"`
	Bot     string    `json:"bot"`     // the actor (sender for mail)
	To      []string  `json:"to"`      // other bots involved (receiver for mail)
	Teams   []string  `json:"teams"`   // team keys involved ("" for bots without a team is left out)
	Mail    bool      `json:"mail"`    // a message travelled from Bot to To[0]
	Text    string    `json:"text"`    // the human sentence, without time
	Subject string    `json:"subject"` // short redacted subject, may be ""
	// Owner: a line of the board that the owner caused (not a bot): it is
	// no write of the bot it is filed under.
	Owner bool `json:"owner,omitempty"`
}
