package board

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// The board's read records: an append-only file beside the
// log of moves, one JSON object per read of the board by a bot,
//
//	{"ts": "2026-12-12T09:30:00Z", "who": "Ferret", "role": "builder", "cmd": "show", "card": "PND-042"}
//
// with the card, the project or the spec that was read (any of them, or
// none). The board tool trims the file now and then. A read is sent once as it
// happens; nothing is kept of it.

// ReadsFile is the name of the read records in the board folder.
const ReadsFile = "reads.jsonl"

// Act is one write to the board by someone: every line of the log of moves
// is a write, also the bookkeeping that is no line of the history (a note, a proof, a recorded subagent). Bot is
// the configured bot that wrote ("" for the owner or a name that is no
// bot).
type Act struct {
	ID      string    `json:"id"`
	Time    time.Time `json:"time"`
	Bot     string    `json:"bot"`
	Owner   bool      `json:"owner"`
	Card    string    `json:"card"`
	Project string    `json:"project"`
	Action  string    `json:"action"`
}

// Read is one read of the board by a configured bot.
type Read struct {
	ID      string    `json:"id"`
	Time    time.Time `json:"time"`
	Bot     string    `json:"bot"`
	Cmd     string    `json:"cmd"`
	Card    string    `json:"card,omitempty"`
	Project string    `json:"project,omitempty"`
	Spec    string    `json:"spec,omitempty"`
}

// rawRead is a line of reads.jsonl as written; fields may be left out.
type rawRead struct {
	Ts      json.RawMessage `json:"ts"`
	Who     string          `json:"who"`
	Role    string          `json:"role"`
	Cmd     string          `json:"cmd"`
	Card    string          `json:"card"`
	Project string          `json:"project"`
	Spec    string          `json:"spec"`
}

// readsState is what the scanner remembers of the read records: where it
// stopped, and the newest time it has seen (the board tool trims the file,
// and a trimmed file read again must not replay its old reads as news).
type readsState struct {
	off     int64
	tail    []byte
	started bool                // the file was read once
	primed  bool                // the first look is over (what was in the file then is history)
	high    time.Time           // the newest read seen
	atHigh  map[string]struct{} // the reads seen at exactly that time
}

// parseReadTime reads a read's time: RFC 3339 text, or a number of Unix
// seconds or milliseconds.
func parseReadTime(m json.RawMessage) time.Time {
	if len(m) == 0 {
		return time.Time{}
	}
	var s string
	if json.Unmarshal(m, &s) == nil {
		return parseTime(strings.TrimSpace(s))
	}
	var f float64
	if json.Unmarshal(m, &f) == nil && f > 0 {
		if f > 1e11 {
			return time.UnixMilli(int64(f)).UTC()
		}
		return time.Unix(int64(f), 0).UTC()
	}
	return time.Time{}
}

// parseRead reads one line of the file. A line that is no JSON object or
// has no time or no reader is no read.
func parseRead(line []byte) (rawRead, time.Time, bool) {
	if len(line) > MaxEventLine {
		return rawRead{}, time.Time{}, false
	}
	var r rawRead
	if err := json.Unmarshal(line, &r); err != nil {
		return rawRead{}, time.Time{}, false
	}
	t := parseReadTime(r.Ts)
	if t.IsZero() || strings.TrimSpace(r.Who) == "" {
		return rawRead{}, time.Time{}, false
	}
	return r, t, true
}

// readReads reads what was added to the read records since the last scan
// and returns the new reads of configured bots, oldest first: none on the
// first look (that is history), and never one that is not newer than the
// newest already seen (a file the tool trimmed is read again from its
// start).
func (s *scanner) readReads(bots []BotRef) []Read {
	rd := &s.rd
	first := !rd.primed
	rd.primed = true
	var out []Read
	for _, line := range s.newReadLines() {
		r, t, ok := parseRead(line)
		if !ok {
			continue
		}
		key := strings.Join([]string{r.Who, r.Cmd, cardKey(r.Card), r.Project, r.Spec}, "\x00")
		if !rd.news(t, key) || first {
			continue
		}
		project := clean(r.Project, 64)
		bot := resolveBot(r.Who, bots, project)
		if bot == "" {
			continue
		}
		out = append(out, Read{ID: "r" + t.UTC().Format(time.RFC3339Nano) + key, Time: t.UTC(), Bot: bot, Cmd: lowerWord(r.Cmd),
			Card: clean(r.Card, 64), Project: project, Spec: clean(r.Spec, 120)})
	}
	return out
}

func (s *scanner) newReadLines() [][]byte {
	rd := &s.rd
	path := filepath.Join(s.dir, ReadsFile)
	fi, err := os.Lstat(path)
	if err != nil || !fi.Mode().IsRegular() {
		rd.off, rd.tail = 0, nil // gone: read from its start when it comes back (its high mark stays)
		return nil
	}
	size := fi.Size()
	if size < rd.off {
		rd.off, rd.tail = 0, nil // trimmed or replaced
	}
	if size == rd.off {
		return nil
	}
	t := tail{off: rd.off, part: rd.tail, first: !rd.started}
	lines, ok := t.read(path, size)
	rd.tail = t.part
	if !ok {
		return nil
	}
	rd.off, rd.started = t.off, true
	return lines
}

// news notes a read and reports whether it is newer than all seen before.
func (rd *readsState) news(t time.Time, key string) bool {
	switch {
	case t.After(rd.high):
		rd.high, rd.atHigh = t, map[string]struct{}{key: {}}
		return true
	case t.Equal(rd.high):
		if _, seen := rd.atHigh[key]; !seen {
			rd.atHigh[key] = struct{}{}
			return true
		}
	}
	return false
}

// actsOf turns new moves of the log into writes: the bot that made one (the
// owner's are marked), the bookkeeping too. A wake is the act of the bot
// that was woken.
func actsOf(events []Event, bots []BotRef) []Act {
	var out []Act
	for _, e := range events {
		if e.Action == ActionWake {
			// The line runs from the board to the bot that was woken.
			if bot := resolveBot(e.Target, bots, e.Project); bot != "" {
				out = append(out, Act{ID: moveID(e), Time: e.Time, Bot: bot, Card: e.Card, Project: e.Project, Action: e.Action})
			}
			continue
		}
		owner := strings.EqualFold(e.Who, "owner")
		bot := ""
		if !owner {
			bot = resolveBot(e.Who, bots, e.Project)
			if bot == "" {
				continue
			}
		}
		out = append(out, Act{ID: moveID(e), Time: e.Time, Bot: bot, Owner: owner, Card: e.Card, Project: e.Project, Action: e.Action})
	}
	return out
}
