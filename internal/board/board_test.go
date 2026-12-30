package board

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

var testBots = []BotRef{
	{ID: "ferret", Name: "Ferret", Project: "pond", Role: "builder"},
	{ID: "heron", Name: "Heron", Project: "pond", Role: "reviewer"},
	{ID: "mole", Name: "Mole", Project: "burrow", Role: "builder"},
}

const goodCard = `---
id: PND-001
project: pond
title: Make the lily pads greener   # a comment
status: in-progress    # todo | in-progress
stage: in-review
priority: 1
order: 10
coordinator: Ferret
subagents: ["scout one", scout-two]
area: ["pads/", "water.css"]
depends_on: []
revision: 2
hold_reason:
created: 2026-12-11T21:40:00Z
updated: 2026-12-11T21:52:00Z
---

## Owner's words (verbatim, never edited)
### 2026-12-11T21:40:00Z | sha256:3f1c9ab2aa11bb22
> make the pads blue
### 2026-12-11T21:51:00Z | sha256:9ab2
> wait, green

## What it means (the coordinator's summary, not the owner's words)
Pads become green.

## Acceptance criteria (each needs proof)
- [~] C1 (rev 1): Pads are blue. (replaced in rev 2 by C3)
- [x] C2 (rev 1): Nothing else changes.
- [ ] C3 (rev 2): Pads are green in both looks.

## Proof
- (appended by the coordinator)
- C2: diff shows one file, token=sk-abcdefghijklmnopqrstuvwxyz123456

## History
- created
`

func writeFile(t testing.TB, path, text string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestParseCard(t *testing.T) {
	p, err := parseCard(goodCard)
	if err != nil {
		t.Fatal(err)
	}
	c, err := buildCard(p, "pond", "PND-001", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if c.Title != "Make the lily pads greener" || c.Status != StatusInProgress || c.Stage != "in-review" || c.Priority != 1 || c.Revision != 2 {
		t.Fatalf("card: %+v", c)
	}
	if c.Lead != "Ferret" {
		t.Fatalf("the plan's coordinator field is the holder: %q", c.Lead)
	}
	if len(c.Subagents) != 2 || c.Subagents[0] != "scout one" || len(c.Area) != 2 {
		t.Fatalf("lists: %+v", c)
	}
	if c.Criteria.Total != 2 || c.Criteria.Done != 1 {
		t.Fatalf("criteria: %+v", c.Criteria)
	}
	checkParsedParts(t, p)
}

// checkParsedParts checks what is read from the card's sections.
func checkParsedParts(t *testing.T, p *parsed) {
	w := p.words()
	if len(w) != 2 || w[1].Text != "wait, green" || w[0].Hash != "3f1c9ab2aa11" {
		t.Fatalf("words: %+v", w)
	}
	if len(p.items("proof")) != 1 || strings.Contains(p.items("proof")[0], "sk-abc") {
		t.Fatalf("proof must skip placeholders and redact: %v", p.items("proof"))
	}
	if p.summary() != "Pads become green." {
		t.Fatalf("summary: %q", p.summary())
	}
}

func TestMalformed(t *testing.T) {
	for name, text := range map[string]string{
		"nofront":   "just text",
		"unclosed":  "---\nid: X-1\n",
		"notitle":   "---\nid: PND-002\nstatus: todo\n---\n",
		"badstatus": "---\nid: PND-002\ntitle: T\nstatus: flying\n---\n",
		"badid":     "---\nid: OTHER-9\ntitle: T\nstatus: todo\n---\n",
	} {
		p, err := parseCard(text)
		if err == nil {
			_, err = buildCard(p, "pond", "PND-002", time.Now())
		}
		if err == nil {
			t.Errorf("%s: want an error", name)
		}
	}
}

func TestScanFolder(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, filepath.Join(dir, "pond", "PND-001.md"), goodCard)
	writeFile(t, filepath.Join(dir, "pond", "PND-002.md"), "---\nid: PND-002\ntitle: Todo one\nstatus: todo\npriority: 2\norder: 5\n---\n")
	writeFile(t, filepath.Join(dir, "pond", "PND-003.md"), "garbage")
	writeFile(t, filepath.Join(dir, "pond", "notes.txt"), "ignored")
	writeFile(t, filepath.Join(dir, ".hidden", "X-1.md"), "---\nid: X-1\n---\n")
	big := "---\nid: PND-004\ntitle: big\nstatus: todo\n---\n" + strings.Repeat("x", MaxCardBytes)
	writeFile(t, filepath.Join(dir, "pond", "PND-004.md"), big)
	ev := `{"time":"2026-12-11T21:00:00Z","card":"PND-001","project":"pond","from":"todo","to":"in-progress","who":"Ferret","action":"pick","revision":1,"seq":1}` + "\n" +
		`not json` + "\n" +
		`{"time":"2026-12-11T21:30:00Z","card":"PND-001","project":"pond","from":"in-progress","to":"in-progress","stage":"in-review","who":"Ferret","revision":2,"seq":2}` + "\n" +
		`{"time":"2026-12-11T21:45:00Z","card":"PND-001","action":"amend","who":"owner","seq":3}` + "\n"
	writeFile(t, filepath.Join(dir, EventsFile), ev)
	s := newScanner(dir)
	v, events := s.scan(testBots)
	if len(v.Cards) != 2 || len(v.Malformed) != 2 {
		t.Fatalf("cards %d malformed %v", len(v.Cards), v.Malformed)
	}
	if len(events) != 3 || s.evBad != 1 {
		t.Fatalf("events %d bad %d", len(events), s.evBad)
	}
	var c1 Card
	for _, c := range v.Cards {
		if c.ID == "PND-001" {
			c1 = c
		}
	}
	if c1.Bot != "ferret" || c1.Reviewer != "heron" || !c1.Changed || c1.Entered == nil || !c1.Entered.Equal(time.Date(2026, 12, 11, 21, 0, 0, 0, time.UTC)) {
		t.Fatalf("decorated card: %+v", c1)
	}
	checkFolderMoves(t, dir, s, v, events, c1)
}

// checkFolderMoves checks the log lines of the events and that the next look reads only new lines.
func checkFolderMoves(t *testing.T, dir string, s *scanner, v View, events []Event, c1 Card) {
	moves := s.movesOf(events, map[string]Card{"PND-001": c1}, testBots)
	var texts []string
	for _, m := range moves {
		texts = append(texts, m.Text)
	}
	want := []string{"Ferret picked PND-001", "Ferret sent PND-001 to review", "The owner amended PND-001"}
	if strings.Join(texts, "|") != strings.Join(want, "|") {
		t.Fatalf("moves: %v", texts)
	}
	// Only what was appended is read at the next look.
	appendFile(t, filepath.Join(dir, EventsFile), `{"time":"2026-12-11T22:00:00Z","card":"PND-002","from":"todo","to":"on-hold","who":"owner","seq":4}`+"\n")
	v2, ev2 := s.scan(testBots)
	if len(ev2) != 1 || v2.Rev != v.Rev && len(v2.Cards) != 2 {
		t.Fatalf("second scan: %d events", len(ev2))
	}
	// A move seen twice, here by a second scanner of the folder, has the same
	// log id.
	_, again := newScanner(dir).scan(testBots)
	if len(again) == 0 || moveID(again[0]) != moveID(events[0]) || moveID(events[0]) == moveID(events[1]) {
		t.Fatal("move ids")
	}
}

func TestMissingFolder(t *testing.T) {
	s := newScanner(filepath.Join(t.TempDir(), "nothing"))
	v, _ := s.scan(testBots)
	if v.Problem == "" || len(v.Cards) != 0 {
		t.Fatalf("view: %+v", v)
	}
}

func TestResolveBot(t *testing.T) {
	if resolveBot("Ferret", testBots, "pond") != "ferret" || resolveBot("  HERON ", testBots, "") != "heron" {
		t.Fatal("by name")
	}
	if resolveBot("nobody", testBots, "pond") != "" || resolveBot("", testBots, "pond") != "" {
		t.Fatal("never a guess")
	}
}

func TestArgsFixed(t *testing.T) {
	got := Args("/b", Action{Action: "hold", Card: "PND-002", Reason: "--force; rm -rf $HOME"})
	want := []string{"--board", "/b", "--as", "owner", "--json", "hold", "PND-002", "--reason=--force; rm -rf $HOME"}
	if strings.Join(got, "\x00") != strings.Join(want, "\x00") {
		t.Fatalf("%q", got)
	}
	got = Args("/b", Action{Action: "reorder", Card: "A-1", Before: "A-2"})
	if strings.Join(got, " ") != "--board /b --as owner --json reorder A-1 --before A-2" {
		t.Fatalf("%q", got)
	}
}

// The test binary is the invented board tool: it prints what it was given.
func TestMain(m *testing.M) {
	// Started by a test as the board tool (its first arguments are the
	// fixed ones, and it keeps its mode and its answer file in its folder).
	if len(os.Args) > 5 && os.Args[1] == "--board" && os.Args[3] == "--as" {
		toolMain()
		return
	}
	os.Exit(m.Run())
}

func toolMain() {
	out := ".out"
	args := os.Args[1:]
	mode, _ := os.ReadFile(".mode")
	if out != "" {
		b, _ := json.Marshal(map[string]any{"args": args, "env": len(os.Environ()), "secret": os.Getenv("BOARD_TEST_SECRET")})
		if err := os.WriteFile(out, b, 0o644); err != nil {
			os.Exit(3)
		}
	}
	switch string(mode) {
	case "refuse":
		say(`{"ok": false, "error": "a card on hold needs a reason from someone else"}`)
		os.Exit(1)
	case "garbled":
		say("{{{ " + strings.Repeat("x", 4<<10))
		os.Exit(2)
	case "plain":
		say("held, all is well")
		os.Exit(0)
	case "sleep":
		time.Sleep(time.Minute)
	case "flood":
		say(strings.Repeat("x", 10<<20))
	}
	say(`{"ok": true, "message": "held"}`)
	os.Exit(0)
}

func toolService(t *testing.T, mode string) (*Service, string) {
	t.Helper()
	if IsWindows {
		t.Skip("the invented tool is the test binary run by path; skipped on Windows")
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	writeFile(t, filepath.Join(dir, "pond", "PND-002.md"), "---\nid: PND-002\ntitle: Todo one\nstatus: todo\n---\n")
	writeFile(t, filepath.Join(dir, "pond", "PND-003.md"), "---\nid: PND-003\ntitle: Todo two\nstatus: todo\n---\n")
	out := filepath.Join(dir, ".out")
	writeFile(t, filepath.Join(dir, ".mode"), mode)
	t.Setenv("BOARD_TEST_SECRET", "must-not-pass")
	s := New(nil, nil, nil)
	s.Configure(Settings{Kind: KindFolder, Dir: dir, Command: exe, Bots: testBots})
	s.scanNow(false)
	return s, out
}

// addCard puts a card in the invented board and reads the board again.
func addCard(t *testing.T, s *Service, id, status string) {
	t.Helper()
	writeFile(t, filepath.Join(s.set.Dir, "pond", id+".md"), "---\nid: "+id+"\ntitle: Card "+id+"\nstatus: "+status+"\n---\n")
	s.scanNow(false)
}

func TestRunHoldAndNoShell(t *testing.T) {
	s, out := toolService(t, "")
	addCard(t, s, "PND-004", "in-progress")
	res, code := s.Run(context.Background(), Action{Action: "hold", Project: "pond", Card: "PND-004", Reason: "wait; $(touch /tmp/x) `id`\nnow"})
	if code != 200 || !res.OK || res.Message != "held" {
		t.Fatalf("%d %+v", code, res)
	}
	b, _ := os.ReadFile(out)
	var got struct {
		Args   []string
		Secret string
	}
	unmarshal(t, b, &got)
	if got.Args[2] != "--as" || got.Args[3] != "owner" || got.Args[4] != "--json" || got.Args[5] != "hold" || got.Args[7] != "--reason=wait; $(touch /tmp/x) `id` now" {
		t.Fatalf("args %q", got.Args)
	}
	if got.Secret != "" {
		t.Fatal("the tool's environment is small: a secret variable passed")
	}
}

func TestRunRefusalShown(t *testing.T) {
	s, _ := toolService(t, "refuse")
	res, code := s.Run(context.Background(), Action{Action: "reorder", Project: "pond", Card: "PND-002", After: "PND-003"})
	if code != 200 || res.OK || !strings.Contains(res.Message, "needs a reason") {
		t.Fatalf("%d %+v", code, res)
	}
}

// With exit code 0 an answer that is no JSON is a done action, in the page's
// own word: the tool's text is not shown.
func TestPlainToolAnswerIsDoneByItsExitCode(t *testing.T) {
	s, _ := toolService(t, "plain")
	res, code := s.Run(context.Background(), Action{Action: "reorder", Project: "pond", Card: "PND-002", After: "PND-003"})
	if code != 200 || !res.OK || res.Message != "Done." {
		t.Fatalf("%d %+v", code, res)
	}
}

func TestRunChecksBeforeRunning(t *testing.T) {
	s, out := toolService(t, "")
	for _, a := range []Action{
		{Action: "hold", Card: "PND-002"},                       // no reason
		{Action: "hold", Card: "NOPE-1", Reason: "x"},           // unknown card
		{Action: "release", Card: "PND-002"},                    // not on hold
		{Action: "reorder", Card: "PND-002"},                    // no place
		{Action: "reorder", Card: "PND-002", Before: "PND-002"}, // itself
		{Action: "reorder", Card: "PND-002", Before: "--x"},     // not an id
		{Action: "delete", Card: "PND-002"},                     // not an owner's action
		{Action: "hold", Card: "../../etc/passwd", Reason: "x"}, // not an id
	} {
		res, code := s.Run(context.Background(), a)
		if code == 200 || res.OK {
			t.Errorf("%+v was run: %d %+v", a, code, res)
		}
	}
	if _, err := os.Stat(out); err == nil {
		t.Fatal("the tool was started for a refused request")
	}
}

func TestWatchOnlyWithoutCommand(t *testing.T) {
	s := New(nil, nil, nil)
	s.Configure(Settings{Kind: KindFolder, Dir: t.TempDir(), Bots: testBots})
	if _, code := s.Run(context.Background(), Action{Action: "release", Card: "A-1"}); code != 409 {
		t.Fatalf("code %d", code)
	}
	if !s.View().WatchOnly {
		t.Fatal("watch only")
	}
}

func TestRunTimeoutAndOutputCap(t *testing.T) {
	s, _ := toolService(t, "flood")
	addCard(t, s, "PND-004", "in-progress")
	res, code := s.Run(context.Background(), Action{Action: "hold", Project: "pond", Card: "PND-004", Reason: "x"})
	if code != 200 || len(res.Message) > 500 {
		t.Fatalf("answer not bounded: %d", len(res.Message))
	}
	var c capped
	if _, err := c.Write(make([]byte, OutputMax*2)); err != nil {
		t.Fatal(err)
	}
	if len(c.Bytes()) != OutputMax {
		t.Fatal("output cap")
	}
	exe, _ := os.Executable()
	dir := t.TempDir()
	writeFile(t, filepath.Join(dir, ".mode"), "sleep")
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	start := time.Now()
	r := runTool(ctx, exe, dir, []string{"--board", dir, "--as", "owner", "--json", "hold"})
	// The tool sleeps a minute: returning before 45 s proves the timeout
	// stopped it, however busy the machine is.
	if r.OK || time.Since(start) > 45*time.Second {
		t.Fatalf("timeout: %+v after %v", r, time.Since(start))
	}
}

// The invented board counts its cards from the service's clock, so two servers
// that read one moment number them alike, whenever each was started.
func TestDemoCardsAreNumberedByTheServicesClock(t *testing.T) {
	at := time.Date(2030, 1, 2, 3, 4, 5, 0, time.UTC)
	s := New(nil, func() time.Time { return at }, nil)
	defer s.Close()
	s.Configure(Settings{Kind: KindDemo, Bots: testBots})
	var ids []string
	for _, c := range s.Fresh().Cards {
		if c.ID == "PON-101" {
			return
		}
		ids = append(ids, c.ID)
	}
	t.Errorf("no first card PON-101 among %v", ids)
}

func TestDemoBoard(t *testing.T) {
	d := newDemo(time.Now())
	now := time.Now()
	v, _ := d.scan(now, testBots)
	if len(v.Cards) == 0 {
		t.Fatal("no demo cards")
	}
	_, moves := d.scan(now.Add(3*demoStep*time.Second), testBots)
	if len(moves) == 0 {
		t.Fatal("the demo board moves with the clock")
	}
	if _, err := d.detail(now, v.Cards[0].Project, v.Cards[0].ID, testBots); err != nil {
		t.Fatal(err)
	}
}

func TestReviewerRolesAreConfigurable(t *testing.T) {
	bots := []BotRef{{ID: "a", Name: "A", Project: "p", Role: "builder"}, {ID: "b", Name: "B", Project: "p", Role: "checker"}, {ID: "c", Name: "C", Project: "p", Role: "builder"}}
	s := newScanner(t.TempDir())
	c := &Card{ID: "X-1", Project: "p", Bot: "a"}
	if got := s.reviewerOf(c, bots); got != "" {
		t.Fatalf("by default only the reviewer role counts, and two other bots are no single reviewer: %q", got)
	}
	s.roles = []string{"checker"}
	if got := s.reviewerOf(c, bots); got != "b" {
		t.Fatalf("a configured role word: %q", got)
	}
}

// say answers as the stand-in board tool does. The service may stop reading
// a flood, so a failed write is of no account.
func say(text string) { _, _ = os.Stdout.WriteString(text) }

// unmarshal decodes what the code under test wrote.
func unmarshal(t testing.TB, data []byte, v any) {
	t.Helper()
	if err := json.Unmarshal(data, v); err != nil {
		t.Fatal(err)
	}
}

// A link in the board folder could lead to any file of the machine: neither a
// linked card nor a linked project folder is read.
func TestLinksOutOfTheBoardAreNotRead(t *testing.T) {
	outside, dir := t.TempDir(), t.TempDir()
	writeFile(t, filepath.Join(outside, "PND-009.md"), "---\nid: PND-009\ntitle: Not of the board\nstatus: todo\n---\n")
	writeFile(t, filepath.Join(dir, "pond", "PND-001.md"), goodCard)
	if err := os.Symlink(filepath.Join(outside, "PND-009.md"), filepath.Join(dir, "pond", "PND-009.md")); err != nil {
		t.Skipf("no links here: %v", err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "lake")); err != nil {
		t.Fatal(err)
	}
	v, _ := newScanner(dir).scan(testBots)
	if len(v.Cards) != 1 || v.Cards[0].ID != "PND-001" || len(v.Malformed) != 0 {
		t.Fatalf("cards %+v malformed %+v", v.Cards, v.Malformed)
	}
}

// A line longer than any the board writes is left out, of the log of moves and
// of the read records alike, and the lines after it are read.
func TestOverlongBoardLinesAreRefused(t *testing.T) {
	dir := t.TempDir()
	long := strings.Repeat("x", MaxEventLine)
	writeFile(t, filepath.Join(dir, ReadsFile), "")
	s := newScanner(dir)
	s.scan(testBots)
	s.readReads(testBots)
	appendFile(t, filepath.Join(dir, EventsFile),
		`{"time":"2026-12-11T21:00:00Z","card":"PND-001","who":"Ferret","action":"pick","detail":"`+long+`"}`+"\n"+
			`{"time":"2026-12-11T21:01:00Z","card":"PND-002","who":"Ferret","action":"pick"}`+"\n")
	appendFile(t, filepath.Join(dir, ReadsFile),
		`{"ts":"2026-12-12T09:00:00Z","who":"Ferret","cmd":"show","spec":"`+long+`"}`+"\n"+
			`{"ts":"2026-12-12T09:00:01Z","who":"Heron","cmd":"list"}`+"\n")
	if _, events := s.scan(testBots); len(events) != 1 || events[0].Card != "PND-002" {
		t.Errorf("moves: %+v", events)
	}
	if reads := s.readReads(testBots); len(reads) != 1 || reads[0].Bot != "heron" {
		t.Errorf("reads: %+v", reads)
	}
}

// An answer of the board tool that is no JSON is not believed beyond its exit
// code: a failing tool has refused, and what is shown of it is bounded.
func TestGarbledToolAnswerIsARefusal(t *testing.T) {
	s, _ := toolService(t, "garbled")
	res, code := s.Run(context.Background(), Action{Action: "reorder", Project: "pond", Card: "PND-002", After: "PND-003"})
	if code != 200 || res.OK || res.Message == "" || len(res.Message) > 500 {
		t.Fatalf("%d %+v", code, res)
	}
}
