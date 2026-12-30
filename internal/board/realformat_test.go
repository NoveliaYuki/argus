package board

import (
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// The log as the board tool writes it today: "ts" for the time, and from
// and to as objects with a status and a stage, a "detail" for the text.
var realBots = []BotRef{
	{ID: "hub", Name: "Hub", Project: "pond", Role: "orchestrator"},
	{ID: "ferret", Name: "Ferret", Project: "pond", Role: "builder"},
	{ID: "heron", Name: "Heron", Project: "pond", Role: "reviewer"},
}

func realLine(seq int, ts, card, action, who, role, from, fromStage, to, toStage, detail string) string {
	s := `{"seq":` + strconv.Itoa(seq) + `,"ts":"` + ts + `","card":"` + card + `","project":"pond","action":"` + action +
		`","who":"` + who + `","role":"` + role + `","from":{"status":"` + from + `","stage":"` + fromStage +
		`"},"to":{"status":"` + to + `","stage":"` + toStage + `"},"revision":1`
	if detail != "" {
		s += `,"detail":"` + detail + `"`
	}
	return s + "}"
}

// primedNow says whether the service has read the board once.
func (s *Service) primedNow() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.primed
}

// realCase is one line as the real board writes it and what it must become.
type realCase struct {
	name   string
	line   string
	prev   string // the stage the card was in before
	action string
	from   string
	to     string
	stage  string
	who    string
	text   string // the log line; "" for bookkeeping
	bot    string
	change string
}

func TestRealLinesAreMoves(t *testing.T) {
	const at = "2026-12-11T21:00:00Z"
	when := time.Date(2026, 12, 11, 21, 0, 0, 0, time.UTC)
	cases := []realCase{
		{"create", realLine(458, at, "PND-007", "create", "hub", "orchestrator", "", "", "todo", "", "Make the lily pads greener"),
			"", "create", "", "todo", "", "hub", "Hub created PND-007", "hub", "Make the lily pads greener"},
		{"pick", realLine(459, at, "PND-007", "pick", "ferret", "builder", "todo", "", "in-progress", "planning", ""),
			"", "pick", "todo", "in-progress", "planning", "ferret", "Ferret picked PND-007", "ferret", ""},
		{"edit", realLine(460, at, "PND-007", "edit", "hub", "orchestrator", "todo", "", "todo", "", "title"),
			"", "edit", "todo", "todo", "", "hub", "Hub edited PND-007", "hub", "title"},
		{"stage", realLine(461, at, "PND-007", "stage", "ferret", "builder", "in-progress", "building", "in-progress", "checking", ""),
			"building", "stage", "in-progress", "in-progress", "checking", "ferret", "Ferret moved PND-007 to checking", "ferret", ""},
		{"approve", realLine(462, at, "PND-007", "review-approve", "heron", "reviewer", "in-progress", "in-review", "in-progress", "approved", "looks right"),
			"in-review", "review-approve", "in-progress", "in-progress", "approved", "heron", "Heron approved PND-007", "heron", "looks right"},
		{"reject", realLine(463, at, "PND-007", "review-reject", "heron", "reviewer", "in-progress", "in-review", "in-progress", "changes-requested", "the pads are still blue"),
			"in-review", "review-reject", "in-progress", "in-progress", "changes-requested", "heron", "Heron sent PND-007 back", "heron", "the pads are still blue"},
		{"subagent-add", realLine(464, at, "PND-007", "subagent-add", "ferret", "builder", "in-progress", "building", "in-progress", "building", "scout"),
			"building", "subagent-add", "in-progress", "in-progress", "building", "ferret", "", "ferret", "scout"},
		{"subagent-done", realLine(465, at, "PND-007", "subagent-done", "ferret", "builder", "in-progress", "building", "in-progress", "building", "scout"),
			"building", "subagent-done", "in-progress", "in-progress", "building", "ferret", "", "ferret", "scout"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := checkRealEvent(t, c, when)
			checkRealAct(t, c, e, when)
		})
	}
}

// checkRealEvent reads the case's line and checks every field of the event.
func checkRealEvent(t *testing.T, c realCase, when time.Time) Event {
	e, ok := parseEvent([]byte(c.line))
	if !ok {
		t.Fatalf("the line is dropped: %s", c.line)
	}
	if !e.Time.Equal(when) || e.Card != "PND-007" || e.Project != "pond" || e.Action != c.action ||
		e.From != c.from || e.To != c.to || e.Stage != c.stage || e.Who != c.who || e.Revision != 1 || e.Changed != c.change {
		t.Fatalf("event: %+v", e)
	}
	return e
}

// checkRealAct checks what the event makes the bot do and the line it writes.
func checkRealAct(t *testing.T, c realCase, e Event, when time.Time) {
	acts := actsOf([]Event{e}, realBots)
	if len(acts) != 1 || acts[0].Bot != c.bot || acts[0].Action != c.action || acts[0].Card != "PND-007" || !acts[0].Time.Equal(when) {
		t.Fatalf("acts: %+v", acts)
	}
	m, ok := moveOf(e, c.prev, Card{ID: "PND-007", Title: "Lily pads"}, realBots)
	if c.text == "" {
		if ok {
			t.Fatalf("bookkeeping made a line: %+v", m)
		}
		return
	}
	if !ok || m.Text != c.text || m.Bot != c.bot {
		t.Fatalf("move: %+v %v", m, ok)
	}
}

func TestTimeAsSecondsOrMilliseconds(t *testing.T) {
	want := time.Date(2026, 12, 11, 21, 0, 0, 0, time.UTC)
	for _, ts := range []string{`"2026-12-11T21:00:00Z"`, `1797022800`, `1797022800000`} {
		e, ok := parseEvent([]byte(`{"ts":` + ts + `,"card":"PND-007","action":"pick","who":"ferret"}`))
		if !ok || !e.Time.Equal(want) {
			t.Errorf("ts %s: %+v %v", ts, e, ok)
		}
	}
	// "time" wins over "ts" when both are there.
	e, ok := parseEvent([]byte(`{"time":"2026-12-11T21:00:00Z","ts":"2026-12-11T22:00:00Z","card":"PND-007"}`))
	if !ok || !e.Time.Equal(want) {
		t.Errorf("both: %+v %v", e, ok)
	}
	if _, ok := parseEvent([]byte(`{"card":"PND-007","action":"pick"}`)); ok {
		t.Error("a line without a time is no move")
	}
}

func TestDocumentedLineStillParses(t *testing.T) {
	line := `{"seq": 7, "time": "2026-12-11T21:52:00Z", "card": "PND-042", "project": "pond", "from": "todo", "to": "in-progress", "stage": "planning", "who": "Ferret", "role": "coordinator", "action": "pick", "revision": 2, "changed": "stage"}`
	e, ok := parseEvent([]byte(line))
	if !ok {
		t.Fatal("dropped")
	}
	if e.Seq != 7 || !e.Time.Equal(time.Date(2026, 12, 11, 21, 52, 0, 0, time.UTC)) || e.Card != "PND-042" || e.From != "todo" || e.To != "in-progress" ||
		e.Stage != "planning" || e.Who != "Ferret" || e.Role != "coordinator" || e.Action != "pick" || e.Revision != 2 || e.Changed != "stage" {
		t.Fatalf("%+v", e)
	}
	m, ok := moveOf(e, "", Card{}, realBots)
	if !ok || m.Text != "Ferret picked PND-042" {
		t.Fatalf("%+v", m)
	}
}

func TestRealLineKeepsTheTextBounded(t *testing.T) {
	line := realLine(1, "2026-12-11T21:00:00Z", "PND-007", "note", "hub", "orchestrator", "todo", "", "todo", "", "token=sk-abcdefghijklmnopqrstuvwxyz123456 "+strings.Repeat("long ", 80))
	e, ok := parseEvent([]byte(line))
	if !ok || strings.Contains(e.Changed, "sk-abcdefgh") || len(e.Changed) > 200 {
		t.Fatalf("%+v", e)
	}
}

// A line the board appends is a blue line: the service follows the log with
// file notifications and hands the write on. The delay is measured on the
// wall clock by make freshness; here the wait ends before the safety net's
// five seconds, so only a notification can have brought the line.
func TestRealLineIsAnAct(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, EventsFile)
	old := time.Now().Add(-48 * time.Hour).UTC().Format(time.RFC3339)
	appendFile(t, path, realLine(457, old, "PND-006", "create", "hub", "orchestrator", "", "", "todo", "", "")+"\n")
	got := make(chan Change, 16)
	s := New(nil, nil, func(c Change) { got <- c })
	s.Configure(Settings{Kind: KindFolder, Dir: dir, Bots: realBots})
	s.SetWatched(true)
	defer s.Close()
	// Let the first look pass: what was there is history.
	deadline := time.Now().Add(5 * time.Second)
	for !s.primedNow() && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if !s.primedNow() {
		t.Fatal("the board was not read")
	}
	for len(got) > 0 {
		<-got
	}
	appendFile(t, path, realLine(458, time.Now().UTC().Format(time.RFC3339), "PND-007", "create", "hub", "orchestrator", "", "", "todo", "", "Make the lily pads greener")+"\n")
	for {
		select {
		case c := <-got:
			for _, a := range c.Acts {
				if a.Bot == "hub" && a.Action == "create" && a.Card == "PND-007" {
					return
				}
			}
		case <-time.After(safetyNet - time.Second):
			t.Fatal("no write before the safety net could have read it")
		}
	}
}
