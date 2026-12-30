// Package suites reads the machine-wide queue of full test suites for the
// server: one file, queue.json, written by a queue
// tool and only read here. It also runs the three changes the owner may ask
// for (reorder a waiting entry, cancel an entry, set the power mode)
// through the configured queue tool, with a fixed list of arguments and
// never through a shell. The format is described in docs/SUITES.md; the
// code works from that description alone.
//
// Everything that leaves this package for the browser is redacted and
// bounded; a queue that cannot be read is reported with a reason and never
// stops anything.
package suites

import (
	"encoding/json"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// QueueFile is the file in the queue folder that holds the queue, and
// ModeFile the one beside it that holds the power mode.
const (
	QueueFile = "queue.json"
	ModeFile  = "mode.json"
	// MaxModeBytes bounds the bytes of mode.json read.
	MaxModeBytes = 16 << 10
)

// Bounds. The queue is a short list; these keep a runaway file from
// filling the program's memory.
const (
	MaxQueueBytes     = 4 << 20 // bytes of queue.json read
	MaxRunning        = 64
	MaxWaiting        = 500
	MaxHistoryRead    = 500 // history entries read (the newest by finish time)
	HistoryShown      = 200 // history entries shown
	HistoryPerProject = 50  // ... at most this many of one project
	MaxLogBytes       = 32 << 10
	MaxLogFileSize    = 1 << 30 // a log file bigger than this is not tailed
	MaxFieldRunes     = 120
	MaxMaxParallel    = 64
)

// The reasons a suite was queued, and the results of a finished one.
var (
	reasons = map[string]bool{"publish": true, "dependency": true, "idle": true, "count": true, "manual": true}
	results = map[string]bool{"green": true, "red": true, "cancelled": true}
)

var idRe = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`)

// Entry is one suite in the queue.
type Entry struct {
	ID      string `json:"id"`
	Project string `json:"project"`
	// Commit is the commit as the queue names it: a hex SHA is kept whole
	// (lower case, never redacted), any other
	// text is redacted and bounded.
	Commit string `json:"commit"`
	// Subject is the commit's subject line, read from the project's clone
	// when one is known (redacted); empty when unknown.
	Subject string `json:"subject,omitempty"`
	// Note is what the queue says the run is for (a publish run's draft id).
	Note string `json:"note,omitempty"`
	// Card is the board card a red run created.
	Card string `json:"card,omitempty"`
	// Why says why the run ran, when the queue says (see Why); without it
	// Reason and Note say it.
	Why *Why `json:"why,omitempty"`
	// Reason is publish, dependency, idle, count or manual ("" when the
	// queue names none of them).
	Reason   string    `json:"reason"`
	Queued   time.Time `json:"queued,omitzero"`
	Started  time.Time `json:"started,omitzero"`
	Finished time.Time `json:"finished,omitzero"`
	// Result is green, red or cancelled for a finished entry.
	Result string `json:"result,omitempty"`
	// HasLog says that the entry has a log whose tail can be opened
	// (/api/suites/log); its path never leaves the program.
	HasLog bool `json:"hasLog"`
	// Seconds is how long a finished entry ran.
	Seconds int `json:"seconds,omitempty"`
}

// View is the queue as the server sends it.
type View struct {
	// Kind is "folder" when a queue folder is set up, "" for none.
	Kind string `json:"kind"`
	Name string `json:"name"`
	// WatchOnly is true without a queue tool: no reorder, no cancel and no
	// change of the power mode.
	WatchOnly   bool    `json:"watchOnly"`
	MaxParallel int     `json:"maxParallel"`
	Running     []Entry `json:"running"`
	Waiting     []Entry `json:"waiting"`
	History     []Entry `json:"history"`
	// Red lists the projects whose latest finished run is red, until a
	// later green run of that project.
	Red []string `json:"red"`
	// Projects lists the projects that have a full suite configured
	// (queue.json "projects") and every project with a run, sorted.
	Projects []string `json:"projects"`
	// Reds says for each red project which run it is (the banner's words).
	Reds []Red `json:"reds"`
	// Power is the power mode (always set while a queue folder is).
	Power Power `json:"power"`
	// Problem says in words why the queue cannot be shown ("" when it can).
	Problem string `json:"problem,omitempty"`
	// Rev changes whenever anything shown changed. Its JSON key is
	// "viewRev": "rev" is the stream envelope's.
	Rev int `json:"viewRev"`
}

// The kinds of why a run ran.
var whyKinds = map[string]bool{"publish": true, "dependency": true, "count": true, "idle": true, "manual": true, "env-retry": true, "flaky-rerun": true}

// Why is what the queue says about why a run ran: a kind, a sentence, and
// what it points to (a PR draft, a board card, the run it came after or is a
// rerun of, the merged commits that made it).
type Why struct {
	Kind   string  `json:"kind"`
	Text   string  `json:"text"`
	Draft  string  `json:"draft,omitempty"`
	Card   string  `json:"card,omitempty"`
	After  string  `json:"after,omitempty"`
	Of     string  `json:"of,omitempty"`
	Merges []Merge `json:"merges,omitempty"`
}

// Merge is one commit that a run covers.
type Merge struct {
	SHA     string `json:"sha"`
	Subject string `json:"subject,omitempty"`
	Card    string `json:"card,omitempty"`
}

// Red is a project whose latest finished run is red.
type Red struct {
	Project string `json:"project"`
	ID      string `json:"id"`
	Commit  string `json:"commit"`
	Subject string `json:"subject,omitempty"`
	Card    string `json:"card,omitempty"`
}

// Action is one of the owner's two kinds of change to the queue.
type Action struct {
	// Action is "reorder" or "cancel".
	Action string `json:"action"`
	ID     string `json:"id"`
	// Reorder: exactly one of Before, After (another waiting entry), Top or
	// Bottom.
	Before string `json:"before"`
	After  string `json:"after"`
	Top    bool   `json:"top"`
	Bottom bool   `json:"bottom"`
}

// Result is the answer to an action: the queue tool's own
// answer, in plain words.
type Result struct {
	OK      bool   `json:"ok"`
	Message string `json:"message"`
}

// flexTime reads a time as RFC 3339 text or as Unix seconds or
// milliseconds.
type flexTime struct{ time.Time }

func (t *flexTime) UnmarshalJSON(b []byte) error {
	s := strings.TrimSpace(string(b))
	if s == "null" || s == `""` {
		return nil
	}
	if strings.HasPrefix(s, `"`) {
		var str string
		if err := json.Unmarshal(b, &str); err != nil {
			return nil
		}
		if p, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(str)); err == nil {
			t.Time = p.UTC()
			return nil
		}
		s = strings.TrimSpace(str)
	}
	if f, err := strconv.ParseFloat(s, 64); err == nil && f > 0 {
		switch {
		case f > 1e11:
			t.Time = time.UnixMilli(int64(f)).UTC()
		default:
			t.Time = time.Unix(int64(f), 0).UTC()
		}
	}
	return nil // a time that cannot be read is left out, never fatal
}

// rawEntry is an entry of queue.json as written.
type rawEntry struct {
	ID       string   `json:"id"`
	Project  string   `json:"project"`
	Commit   string   `json:"commit"`
	Reason   string   `json:"reason"`
	Queued   flexTime `json:"queued"`
	Started  flexTime `json:"started"`
	Finished flexTime `json:"finished"`
	Result   string   `json:"result"`
	Log      string   `json:"log"`
	Note     string   `json:"note"`
	Card     string   `json:"card"`
	Why      *rawWhy  `json:"why"`
	// Kind is "power" for a power switch recorded in the history (time,
	// from, to, reason): not a run, so it is left out of the runs.
	Kind string `json:"kind"`
}

type rawWhy struct {
	Kind   string `json:"kind"`
	Text   string `json:"text"`
	Draft  string `json:"draft"`
	Card   string `json:"card"`
	After  string `json:"after"`
	Of     string `json:"of"`
	Merges []struct {
		SHA     string `json:"sha"`
		Subject string `json:"subject"`
		Card    string `json:"card"`
	} `json:"merges"`
}

type rawQueue struct {
	Projects    []string   `json:"projects"`
	Version     int        `json:"version"`
	MaxParallel int        `json:"max_parallel"`
	Running     []rawEntry `json:"running"`
	Waiting     []rawEntry `json:"waiting"`
	History     []rawEntry `json:"history"`
}

// Power is the power mode as mode.json says: "normal" (full performance),
// "saver" (battery saver: no full suites start, fewer helpers, quick checks
// keep running, publishing waits) or "auto" (the queue tool decides from
// the power source). Effective is what applies now, "normal" or "saver".
// A missing file means normal, and is marked Absent, as is a folder not read
// yet: a page keeps what it does then, as that says nothing.
type Power struct {
	Mode      string    `json:"mode"`
	Effective string    `json:"effective"`
	Since     time.Time `json:"since,omitzero"`
	By        string    `json:"by,omitempty"`
	Reason    string    `json:"reason,omitempty"`
	// Problem says why mode.json could not be used ("" when it could).
	Problem string `json:"problem,omitempty"`
	// Absent says mode.json, or the folder, was not found.
	Absent bool `json:"absent,omitempty"`
}

// ModeResult is what the page gets after asking for a power mode: the
// queue tool's refusal in plain words, or the mode it printed.
type ModeResult struct {
	OK      bool   `json:"ok"`
	Message string `json:"message,omitempty"`
	Power   *Power `json:"power,omitempty"`
}
