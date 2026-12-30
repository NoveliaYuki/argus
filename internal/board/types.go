// Package board reads the task board: a folder of markdown cards (one file
// per card) and an append-only log of the moves (events.jsonl), written by a
// board tool and only read here. It also runs what the owner may ask for
// (reorder a card in To do, put a card on hold or take it off hold, move it
// to another column, reject it with a reason) through the configured board
// tool, with a fixed list of arguments and never through a shell. The format
// is described in docs/BOARD.md; the code works from that description alone.
//
// Everything that leaves this package for the browser is redacted and
// bounded; a card that cannot be read is listed with a reason and never
// stops the others.
package board

import "time"

// The columns (a card's status).
const (
	StatusTodo       = "todo"
	StatusInProgress = "in-progress"
	StatusOnHold     = "on-hold"
	StatusDone       = "done"
	StatusCanceled   = "canceled" // leaves the columns, stays in the history
)

// StatusBacklog is not a column: it is the word of a move into the backlog
// (a card of To do whose status stays To do).
const StatusBacklog = "backlog"

// StageInReview is the stage that means a card waits for its reviewer.
const StageInReview = "in-review"

// Bounds. The board is a view of a few hundred cards; these keep a
// runaway folder from filling the program's memory.
const (
	MaxCards        = 2000
	MaxCardBytes    = 256 << 10
	MaxProjects     = 64
	MaxEvents       = 4000     // events kept in memory
	MaxEventLine    = 16 << 10 // longer lines are skipped
	MaxEventRead    = 4 << 20  // bytes of events.jsonl read per scan
	FirstEventRead  = 2 << 20  // bytes read from the end at the first scan
	MaxListItems    = 200      // items of a list section
	MaxTextRunes    = 4000     // runes of one item or one quote
	MaxSectionRunes = 8000     // runes of one optional section (a log excerpt may be long)
	MaxTitleRunes   = 200
	MaxNameRunes    = 80
	QuietDays       = 7   // the first scan turns this many days of moves into log lines
	QuietMax        = 200 // ... at most this many
	MaxMalformed    = 100 // malformed cards listed
	MaxStageRunes   = 32
	MaxHoldRunes    = 500
)

// BotRef is a configured bot as the board needs to know it: to find the
// bot that holds a card.
type BotRef struct {
	ID      string
	Name    string
	Folder  string
	Project string
	Role    string
}

// Card is one card of the board (no sections).
type Card struct {
	ID       string  `json:"id"`
	Project  string  `json:"project"`
	Title    string  `json:"title"`
	Status   string  `json:"status"`
	Stage    string  `json:"stage"`
	Priority int     `json:"priority"`
	Order    float64 `json:"order"`
	// Lead is who holds the card as the card names it (empty while
	// nobody does); Bot is the configured bot that is, or "" when the
	// name matches none.
	Lead string `json:"lead"`
	Bot  string `json:"bot"`
	// Reviewer is the configured bot that reviews the card while it waits
	// for its review ("" when none is known).
	Reviewer  string   `json:"reviewer"`
	Subagents []string `json:"subagents"`
	Area      []string `json:"area"`
	DependsOn []string `json:"dependsOn"`
	Revision  int      `json:"revision"`
	// Changed: the owner amended the card after it was picked.
	Changed    bool   `json:"changed"`
	HoldReason string `json:"holdReason"`
	Origin     string `json:"origin"`
	// RaisedBy says who raised the card (raised_by, else origin, else an old
	// "not from the owner: raised by X" line); "owner" or empty means the owner
	// asked for it. RaisedByBot is the configured bot it names, when it names one.
	RaisedBy    string `json:"raisedBy"`
	RaisedByBot string `json:"raisedByBot"`
	// Auto says the card was raised by something automated (a sentinel, a bot,
	// the test suites), not asked for by the owner (directly or through the
	// orchestrator). OriginName names who raised it ("Sentinel", "Tests"...) and
	// OriginKind is "owner", "bot" or "suites".
	Auto       bool       `json:"auto"`
	OriginName string     `json:"originName"`
	OriginKind string     `json:"originKind"`
	Created    *time.Time `json:"created"`
	Updated    *time.Time `json:"updated"`
	// Entered is when the card came to its column (from the moves, else
	// its last update).
	Entered  *time.Time `json:"entered"`
	Criteria Criteria   `json:"criteria"`
	// CodeRed is the owner's highest priority: the front matter says
	// code_red: true (absent, false or anything else: not code red). The card
	// keeps its priority (1 to 3) underneath and sorts above every other card
	// of its column.
	CodeRed bool `json:"codeRed"`
	// Backlog says the card waits in its project's backlog: nice to have, not
	// picked for work. The front matter
	// says backlog: true; only the word true counts, and only on a card in To
	// do that is not code red (code red is always in To do and never waits).
	// Absent, false, any other value, or another status: not in the backlog.
	Backlog bool `json:"backlog"`
}

// Criteria counts a card's acceptance criteria.
type Criteria struct {
	Done  int `json:"done"`
	Total int `json:"total"`
}

// Malformed is a card file that could not be read, with the reason.
type Malformed struct {
	File   string `json:"file"`
	Reason string `json:"reason"`
}

// View is the whole board as the server sends it.
type View struct {
	// Kind is "folder" (board.dir), "demo" (the invented board) or ""
	// (none).
	Kind string `json:"kind"`
	// Name is the board folder's own name (never its path).
	Name string `json:"name"`
	// WatchOnly: there is no board command, so the owner cannot reorder,
	// hold, move or reject.
	WatchOnly bool `json:"watchOnly"`
	// Problem says in plain words why a configured board cannot be read.
	Problem string `json:"problem"`
	Notice  string `json:"notice"`
	// Rev counts the changes of what the view shows. Its JSON key is
	// "viewRev": "rev" is the stream envelope's.
	Rev       int64       `json:"viewRev"`
	Cards     []Card      `json:"cards"`
	Malformed []Malformed `json:"malformed"`
	// Moves counts the moves the log holds.
	Moves int `json:"moves"`
}

// Event is one move of the board's log (one line of events.jsonl).
type Event struct {
	Seq      int64     `json:"seq"`
	Time     time.Time `json:"time"`
	Card     string    `json:"card"`
	Project  string    `json:"project"`
	From     string    `json:"from"`
	To       string    `json:"to"`
	Stage    string    `json:"stage"`
	Who      string    `json:"who"`
	Target   string    `json:"target"`
	Role     string    `json:"role"`
	Action   string    `json:"action"`
	Revision int       `json:"revision"`
	// Changed says in a few words what the move changed (when the log
	// says).
	Changed string `json:"changed"`
}

// Words is one entry of a card's owner's-words section.
type Words struct {
	Time *time.Time `json:"time"`
	Hash string     `json:"hash"`
	Text string     `json:"text"`
}

// Section is an optional section of a card.
type Section struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Text  string `json:"text"`
}

// Criterion is one acceptance criterion with its check state: "open",
// "pass", "replaced" or "fail".
type Criterion struct {
	ID    string `json:"id"`
	State string `json:"state"`
	Rev   int    `json:"rev"`
	Text  string `json:"text"`
}

// Detail is one card whole, as GET /api/board/card answers it.
type Detail struct {
	Card Card `json:"card"`
	// Words are the owner's requirements, verbatim (empty when the owner did
	// not ask for the card).
	Words []Words `json:"words"`
	// Sections are the optional sections between the summary and the
	// criteria (first step, where it ran, failures, commits since last
	// green, log excerpt, context) that have text.
	Sections   []Section   `json:"sections"`
	Summary    string      `json:"summary"`
	Criteria   []Criterion `json:"criteria"`
	OutOfScope []string    `json:"outOfScope"`
	Notes      []string    `json:"notes"`
	Proof      []string    `json:"proof"`
	Review     []string    `json:"review"`
	History    []string    `json:"history"`
	// Moves are the card's moves from the board's log, oldest first.
	Moves []Event `json:"moves"`
}

// Move is a move turned into a line of the history. The collector
// makes the log line of it (adding the teams).
type Move struct {
	ID      string
	Time    time.Time
	Bot     string // the configured bot that acted, or "" (the owner, an unknown name)
	Lead    string // the card's holding bot, for a line with no actor bot
	Project string
	Text    string // "Ferret picked PND-042"
	Subject string // the card's title
	Owner   bool   // the owner made the move
}

// Change is what a scan found that differs from the one before.
type Change struct {
	View View
	// Moves are the new moves, oldest first.
	Moves []Move
	// Quiet: the moves are history (the first scan of a board), not news.
	Quiet bool
	// ViewChanged: the view (or a move) differs from the one before; false
	// when only writes or reads came.
	ViewChanged bool
	// Acts are the writes to the board that just happened, Reads the reads:
	// never of history.
	Acts  []Act
	Reads []Read
}
