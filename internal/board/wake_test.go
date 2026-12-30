package board

import (
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

// wakeLine is a line as the board writes it when it wakes a sleeping bot.
func wakeLine(seq int, ts, who, target, card string) string {
	s := `{"seq":` + strconv.Itoa(seq) + `,"ts":"` + ts + `","action":"wake","who":"` + who + `","target":"` + target + `"`
	if card != "" {
		s += `,"card":"` + card + `","project":"pond"`
	}
	return s + "}"
}

func TestWakeLineRunsToTheWokenBot(t *testing.T) {
	when := time.Date(2026, 12, 11, 21, 0, 0, 0, time.UTC)
	line := wakeLine(470, "2026-12-11T21:00:00Z", "board", "heron", "PND-007")
	e, ok := parseEvent([]byte(line))
	if !ok {
		t.Fatalf("the line is dropped: %s", line)
	}
	if e.Action != "wake" || e.Who != "board" || e.Target != "heron" || e.Card != "PND-007" || e.Project != "pond" || !e.Time.Equal(when) {
		t.Fatalf("event: %+v", e)
	}
	checkWakeRuns(t, e, when)
}

// checkWakeRuns checks that the wake line moves the woken bot and writes its log line.
func checkWakeRuns(t *testing.T, e Event, when time.Time) {
	acts := actsOf([]Event{e}, realBots)
	if len(acts) != 1 || acts[0].Bot != "heron" || acts[0].Action != "wake" || acts[0].Card != "PND-007" || acts[0].Owner || !acts[0].Time.Equal(when) {
		t.Fatalf("acts: %+v", acts)
	}
	m, ok := moveOf(e, "", Card{ID: "PND-007", Title: "Lily pads"}, realBots)
	if !ok || m.Text != "Heron was woken for PND-007" || m.Bot != "heron" {
		t.Fatalf("move: %+v %v", m, ok)
	}
}

func TestWakeByABotStillRunsToTheTarget(t *testing.T) {
	e, ok := parseEvent([]byte(wakeLine(471, "2026-12-11T21:00:00Z", "hub", "Ferret", "PND-007")))
	if !ok {
		t.Fatal("dropped")
	}
	acts := actsOf([]Event{e}, realBots)
	if len(acts) != 1 || acts[0].Bot != "ferret" {
		t.Fatalf("acts: %+v", acts)
	}
}

func TestWakeOfAnUnknownBotMakesNoAct(t *testing.T) {
	e, ok := parseEvent([]byte(wakeLine(472, "2026-12-11T21:00:00Z", "hub", "otter", "PND-007")))
	if !ok {
		t.Fatal("dropped")
	}
	if acts := actsOf([]Event{e}, realBots); len(acts) != 0 {
		t.Fatalf("acts: %+v", acts)
	}
}

func TestWakeWithoutACard(t *testing.T) {
	line := wakeLine(473, "2026-12-11T21:00:00Z", "board", "heron", "")
	e, ok := parseEvent([]byte(line))
	if !ok {
		t.Fatalf("the line is dropped: %s", line)
	}
	acts := actsOf([]Event{e}, realBots)
	if len(acts) != 1 || acts[0].Bot != "heron" || acts[0].Action != "wake" || acts[0].Card != "" {
		t.Fatalf("acts: %+v", acts)
	}
	m, ok := moveOf(e, "", Card{}, realBots)
	if !ok || m.Text != "Heron was woken" {
		t.Fatalf("move: %+v %v", m, ok)
	}
}

func TestWakeLeavesTheCardsHistoryAlone(t *testing.T) {
	s := newScanner(t.TempDir())
	line := `{"seq":474,"ts":"2026-12-11T21:00:00Z","action":"wake","who":"board","target":"heron","role":"reviewer","card":"PND-007","project":"pond"}`
	e, ok := parseEvent([]byte(line))
	if !ok {
		t.Fatal("dropped")
	}
	s.ingest(e)
	if len(s.reviewer) != 0 || len(s.enter) != 0 || len(s.amended) != 0 {
		t.Fatalf("a wake changed the card's history: %v %v %v", s.reviewer, s.enter, s.amended)
	}
}

// A wake the board appends is a blue line. Its delay is measured on the wall
// clock by make freshness; here the wait ends before the safety net's five
// seconds, so only the file notification can have brought it.
func TestWakeLineIsAnAct(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, EventsFile)
	old := time.Now().Add(-48 * time.Hour).UTC().Format(time.RFC3339)
	appendFile(t, path, realLine(457, old, "PND-006", "create", "hub", "orchestrator", "", "", "todo", "", "")+"\n")
	got := make(chan Change, 16)
	s := New(nil, nil, func(c Change) { got <- c })
	s.Configure(Settings{Kind: KindFolder, Dir: dir, Bots: realBots})
	s.SetWatched(true)
	defer s.Close()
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
	appendFile(t, path, wakeLine(475, time.Now().UTC().Format(time.RFC3339), "board", "heron", "PND-007")+"\n")
	for {
		select {
		case c := <-got:
			for _, a := range c.Acts {
				if a.Bot == "heron" && a.Action == "wake" && a.Card == "PND-007" {
					return
				}
			}
		case <-time.After(safetyNet - time.Second):
			t.Fatal("no wake before the safety net could have read it")
		}
	}
}
