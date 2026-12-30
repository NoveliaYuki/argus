package board

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"flag"
	"fmt"
	"math/rand"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// updateGolden writes testdata/board.golden anew. The file holds what the
// board answered before its functions were cut: write it again only for a
// change of behaviour that is meant.
var updateGolden = flag.Bool("update-golden", false, "write testdata/board.golden anew")

var goldenNow = time.Date(2026, 12, 11, 22, 0, 0, 0, time.UTC)

type answers struct {
	t      *testing.T
	out    bytes.Buffer
	digest bool // keep a hash of each answer instead of its bytes
}

func (a *answers) keep(what string, v any) {
	a.t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		a.t.Fatal(err)
	}
	if a.digest {
		fmt.Fprintf(&a.out, "%s %x\n", what, sha256.Sum256(b))
		return
	}
	fmt.Fprintf(&a.out, "%s %s\n", what, b)
}

// card writes a card file with a fixed modification time.
func (a *answers) card(dir, rel, text string, after time.Duration) {
	a.t.Helper()
	path := filepath.Join(dir, filepath.FromSlash(rel))
	writeFile(a.t, path, text)
	mod := goldenNow.Add(after)
	if err := os.Chtimes(path, mod, mod); err != nil {
		a.t.Fatal(err)
	}
}

func appendTo(t *testing.T, path, text string) {
	t.Helper()
	old, err := os.ReadFile(path)
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	writeFile(t, path, string(old)+text)
}

// cardVariants are front matters of every shape the reader tells apart.
func cardVariants() []string {
	variants := []string{"", "just text", "---\nid: X\n", "---\n- item\n---\n", "---\nid PND-9\n---\n", "---\n Id: x\n---\n",
		"---\nbad name: x\n---\n", "---\narea: [a, b\n---\n", "---\nid: PND-9\n  - x\n---\n",
		"\xef\xbb\xbf---\r\nid: PND-9\r\ntitle: Windows\r\nstatus: todo\r\n---\r\n"}
	head := "---\nid: PND-9\ntitle: T\nstatus: todo\n"
	for _, f := range []string{
		"", "id: PND-10", "id:", "project: other", "project: POND", "title:", "status:", "status: flying", "status: In_Progress",
		"status: cancelled", "status: canceled", "status: doing", "status: done", "status: on hold", "stage: In-Review", "stage: 9x",
		"priority: 0", "priority: 9", "priority: x", "code_red: TRUE", "code_red: yes", "backlog: true", "backlog: true\ncode_red: true",
		"order: -2.5", "order: NaN", "order: 1e99", "revision: 3", "revision: 0", "lead: Ferret", "coordinator: Heron",
		"subagents: [a, \"b c\", 'd']", "area:\n- one\n- two # why", "depends_on: [PND-1]", "hold_reason: \"waiting\"",
		"origin: suites", "raised_by: Ferret via nightwatch", "created: 2026-12-01T10:00:00Z", "updated: yesterday",
		"title: \"a # b\"", "title: token=sk-abcdefghijklmnopqrstuvwxyz123456",
	} {
		variants = append(variants, head+f+"\n---\n")
	}
	for _, s := range []string{"## Owner's words\n### 2026-12-11T21:40:00Z | sha256:3f1c9ab2\n> hi\n## Acceptance\n- [x] C1: a\n- [!] C2 (rev 2): b\n- [ ] c (replaced)\n",
		"## Summary\nOne line.\n## First step\nGo.\n## Raised\nRaised by: Heron\n## Notes\n- n\n## Out of scope\n- s\n## Other\n- o\n"} {
		variants = append(variants, head+"---\n"+s)
	}
	return variants
}

func (a *answers) parsing() {
	for i, text := range cardVariants() {
		fmt.Fprintf(&a.out, "## card %d %q\n", i, text)
		p, err := parseCard(text)
		if err != nil {
			a.keep("error", err.Error())
			continue
		}
		c, err := buildCard(p, "pond", "PND-9", goldenNow)
		if err != nil {
			a.keep("error", err.Error())
			continue
		}
		a.keep("card", c)
		a.keep("parts", []any{p.words(), p.optional(), p.summary(), p.criteria(), p.items("notes"), p.items("scope")})
	}
}

// moves words every action over every pair of columns.
func (a *answers) moves() {
	a.digest = true
	defer func() { a.digest = false }()
	actions := []string{"", "wake", "create", "created", "pick", "picked", "amend", "amended", "split", "followup", "reopen", "reopened",
		"cancel", "canceled", "cancelled", "hold", "held", "release", "released", "reorder", "reordered", "move", "done", "finish",
		"finished", "review", "reviewed", "approve", "approved", "reject", "rejected", "edit", "edited", "review-approve",
		"review-reject", "stage", "note", "proof", "subagent", "subagent-add", "subagent-done", "area", "checkpoint", "unheard"}
	columns := []string{"", StatusTodo, StatusInProgress, StatusOnHold, StatusDone, StatusCanceled}
	changed := []string{"", "To the backlog", "out of the backlog", "approve", "rejected", "send back"}
	stages := []string{"", "planning", "in-review", "changes-requested", "approved", "odd"}
	for _, action := range actions {
		var said []string
		for _, from := range columns {
			for _, to := range columns {
				for i, st := range stages {
					e := Event{Action: action, From: from, To: to, Stage: st, Card: "PND-1", Changed: changed[i]}
					said = append(said, describe(e, ""), describe(e, "planning"))
					e.Card, e.Changed = "", changed[(i+1)%len(changed)]
					said = append(said, describe(e, st))
				}
			}
		}
		a.keep("verbs "+action, said)
	}
}

// refusals asks every action of every card of a board with a command.
func (a *answers) refusals() {
	cards := []Card{}
	for i, st := range []string{StatusTodo, StatusInProgress, StatusOnHold, StatusDone, StatusCanceled, StatusTodo, StatusTodo, StatusTodo} {
		cards = append(cards, Card{ID: fmt.Sprintf("PND-%d", i+1), Project: "pond", Status: st, Backlog: i == 5, CodeRed: i == 6})
	}
	s := New(nil, func() time.Time { return goldenNow }, nil)
	s.set = Settings{Kind: KindFolder, Command: "tool"}
	s.view = View{Cards: cards}
	places := []Action{{}, {First: true}, {Last: true}, {First: true, Last: true}, {Before: "pnd-8"}, {After: "PND-8"}, {Before: "PND-1"},
		{Before: "PND-6"}, {Before: "PND-2"}, {After: "PND-99"}, {After: "../x"}}
	reasons := []string{"", " a\x00b\n c ", strings.Repeat("é", MaxHoldRunes+1)}
	statuses := []string{"", "todo", "in-progress", "on-hold", "done", "backlog", "nowhere"}
	for _, verb := range []string{"", "reorder", "hold", "release", "move", "reject", "delete"} {
		for _, card := range []string{"", "../x", "pnd-1", "PND-1", "PND-8", "PND-2", "PND-3", "PND-4", "PND-5", "PND-6", "PND-7", "PND-99"} {
			var all []string
			for i := range len(places) * len(statuses) {
				act := places[i%len(places)]
				act.Action, act.Card, act.Status, act.Reason = verb, card, statuses[i%len(statuses)], reasons[i%len(reasons)]
				said := "ok"
				if err := s.check(&act); err != nil {
					said = fmt.Sprintf("%d %s", err.(refusal).status, err)
				}
				all = append(all, fmt.Sprintf("%d: %s %q", i, said, Args("d", act)))
			}
			sum := sha256.Sum256([]byte(strings.Join(all, "\n")))
			fmt.Fprintf(&a.out, "%s %q %x, first: %s\n", verb, card, sum, all[0])
		}
	}
	other := Action{Action: "hold", Card: "PND-2", Project: "burrow"}
	a.keep("another project", fmt.Sprint(s.check(&other)))
	s.set.Command = ""
	a.keep("watch only", fmt.Sprint(s.check(&other)))
}

// demo keeps the invented board over some minutes of its clock.
func (a *answers) demo() {
	a.digest = true
	defer func() { a.digest = false }()
	bots := append([]BotRef{{ID: "boss", Name: "Boss"}}, testBots...)
	d := newDemo(goldenNow)
	for i := range 40 {
		now := goldenNow.Add(time.Duration(i*11) * time.Second)
		v, moves := d.scan(now, bots)
		acts, reads := d.takeActs()
		if i%8 == 0 {
			a.keep("demo view", v)
			for _, c := range v.Cards {
				det, err := d.detail(now, c.Project, c.ID, bots)
				if err != nil {
					a.t.Fatal(err)
				}
				a.keep("demo detail", det)
			}
		}
		a.keep("demo news", []any{v.Rev, moves, acts, reads})
	}
}

// folder keeps what a board folder answers while it changes.
func (a *answers) folder() {
	dir := filepath.Join(a.t.TempDir(), "board")
	clk := goldenNow
	var changes []Change
	s := New(nil, func() time.Time { return clk }, func(c Change) { changes = append(changes, c) })
	s.Configure(Settings{Kind: KindFolder, Dir: dir, Bots: testBots, Command: "tool"})
	look := func(name string) {
		a.t.Helper()
		clk = clk.Add(5 * time.Second)
		changes = nil
		s.Rescan()
		fmt.Fprintf(&a.out, "## %s\n", name)
		a.keep("view", s.View())
		a.keep("changes", changes)
		for _, c := range s.View().Cards {
			det, err := s.Detail(c.Project, strings.ToLower(c.ID))
			a.keep("detail", []any{det, fmt.Sprint(err)})
		}
	}
	look("no folder")
	writeFile(a.t, dir, "a file")
	look("a file for a folder")
	if err := os.Remove(dir); err != nil {
		a.t.Fatal(err)
	}
	a.card(dir, "pond/PND-001.md", goodCard, -time.Hour)
	a.card(dir, "pond/PND-002.md", "---\nid: PND-002\ntitle: Two\nstatus: todo\n---\n", -time.Hour)
	a.card(dir, "pond/pnd-002.md", "---\nid: PND-002\ntitle: Twice\nstatus: todo\n---\n", -time.Hour)
	a.card(dir, "pond/PND-003.md", "garbage", -time.Hour)
	a.card(dir, "pond/bad name.md", "garbage", -time.Hour)
	a.card(dir, "pond/.hidden.md", "garbage", -time.Hour)
	a.card(dir, "pond/PND-004.md", "---\n"+strings.Repeat("x", MaxCardBytes), -time.Hour)
	a.card(dir, "burrow/BUR-1.md", "---\nid: BUR-1\ntitle: Dig\nstatus: done\n---\n", -time.Hour)
	a.card(dir, ".hidden/X-1.md", "---\nid: X-1\n---\n", -time.Hour)
	a.logLines(dir, look)
	a.wander(dir, look)
}

func (a *answers) logLines(dir string, look func(string)) {
	events := filepath.Join(dir, EventsFile)
	reads := filepath.Join(dir, ReadsFile)
	appendTo(a.t, events, `{"ts":"2026-11-01T10:00:00Z","card":"PND-001","to":"todo","who":"Ferret","action":"create","seq":1}
{"ts":"2026-12-11T21:00:00Z","card":"PND-001","project":"pond","from":"todo","to":"in-progress","who":"Ferret","action":"pick","seq":"2","revision":1.0}
not json

{"time":1765486800,"card":"PND-001","from":{"status":"in-progress","stage":"building"},"to":{"status":"in-progress","stage":"in-review"},"who":"Ferret","seq":3}
{"time":1765486800000,"card":"PND-001","action":"review","who":"Heron","what":["a","b"],"seq":4}
{"time":"2026-12-11T21:45:00Z","card":"PND-001","action":"amend","who":"owner","detail":{"b":2,"a":1},"seq":5}
{"card":"PND-001","action":"pick"}
{"time":"2026-12-11T21:46:00Z","action":"wake","who":"board","target":"Mole","seq":6}
{"time":"2026-12-11T21:47:00Z","action":"pick","seq":7}
{"time":"2026-12-11T21:48:00Z","card":"PND-002","from":5,"to":true,"who":"Nobody","role":"Reviewer","action":"note","changed":null,"seq":8}
{"time":"2026-12-11T21:49:00Z","card":"PND-0`)
	appendTo(a.t, reads, `{"ts":"2026-12-11T21:00:00Z","who":"Ferret","cmd":"show","card":"PND-001"}
`)
	look("first look")
	look("nothing new")
	appendTo(a.t, events, `02","action":"pick","who":"Mole","from":"todo","to":"in-progress","seq":9}
{"time":"2026-12-11T22:00:00Z","card":"PND-001","action":"stage","stage":"approved","who":"Heron","seq":10}
`)
	appendTo(a.t, reads, `{"ts":"2026-12-11T22:00:00Z","who":"Heron","cmd":"List","project":"pond"}
{"ts":"2026-12-11T22:00:00Z","who":"Heron","cmd":"List","project":"pond"}
{"ts":"2026-12-11T22:00:00Z","who":"Mole","cmd":"show","card":"BUR-1"}
{"ts":"2026-12-11T21:00:00Z","who":"Mole","cmd":"show"}
{"ts":"2026-12-11T22:00:01Z","who":"Stranger","cmd":"show"}
{"who":"Mole"}
nonsense
{"ts":"2026-12-11T22:00:02Z","who":"Mole","spec":"a.md"`)
	a.card(dir, "pond/PND-001.md", strings.Replace(goodCard, "stage: in-review", "stage: approved", 1), 0)
	look("moves and reads")
	appendTo(a.t, reads, "}\n")
	look("the torn read ends")
	writeFile(a.t, reads, `{"ts":"2026-12-11T22:00:02Z","who":"Ferret"}`+"\n")
	writeFile(a.t, events, `{"time":"2026-12-11T22:00:03Z","card":"PND-002","action":"done","who":"owner","seq":11}`+"\n")
	look("both files replaced")
	if err := os.Remove(events); err != nil {
		a.t.Fatal(err)
	}
	if err := os.Remove(reads); err != nil {
		a.t.Fatal(err)
	}
	look("the logs are gone")
}

// wander changes the board at random from a fixed seed.
func (a *answers) wander(dir string, look func(string)) {
	r := rand.New(rand.NewSource(286))
	statuses := []string{"todo", "in-progress", "on-hold", "done", "canceled"}
	actions := []string{"", "pick", "hold", "review", "amend", "stage", "done", "note", "wake"}
	whos := []string{"Ferret", "Heron", "Mole", "owner", "scout", ""}
	seq := 100
	a.digest = true
	for i := range 40 {
		id := fmt.Sprintf("PND-%03d", 1+r.Intn(8))
		a.card(dir, "pond/"+id+".md", fmt.Sprintf("---\nid: %s\ntitle: W\nstatus: %s\npriority: %d\norder: %d\nlead: %s\nrevision: %d\nstage: %s\n---\n",
			id, statuses[r.Intn(len(statuses))], 1+r.Intn(3), r.Intn(5), whos[r.Intn(len(whos))], 1+r.Intn(2), []string{"", "in-review", "approved"}[r.Intn(3)]), time.Duration(i)*time.Second)
		for range r.Intn(3) {
			seq++
			appendTo(a.t, filepath.Join(dir, EventsFile), fmt.Sprintf(`{"time":"2026-12-11T22:%02d:%02dZ","card":%q,"from":%q,"to":%q,"stage":%q,"who":%q,"target":"Mole","action":%q,"seq":%d}`+"\n",
				r.Intn(10), r.Intn(60), id, statuses[r.Intn(len(statuses))], statuses[r.Intn(len(statuses))], []string{"", "in-review", "building"}[r.Intn(3)],
				whos[r.Intn(len(whos))], actions[r.Intn(len(actions))], seq))
		}
		look(fmt.Sprintf("step %d", i))
	}
}

// TestBoardAnswersTheSame compares everything the board answers to invented
// cards, logs and actions with what testdata/board.golden keeps.
func TestBoardAnswersTheSame(t *testing.T) {
	if IsWindows {
		t.Skip("the system words its errors otherwise")
	}
	a := &answers{t: t}
	a.parsing()
	a.moves()
	a.refusals()
	a.demo()
	a.folder()
	path := filepath.Join("testdata", "board.golden")
	if *updateGolden {
		writeFile(t, path, a.out.String())
		return
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(want) == a.out.String() {
		return
	}
	w, g := strings.Split(string(want), "\n"), strings.Split(a.out.String(), "\n")
	for i := 0; i < len(w) && i < len(g); i++ {
		if w[i] != g[i] {
			t.Fatalf("line %d differs\nwant %.600s\ngot  %.600s", i+1, w[i], g[i])
		}
	}
	t.Fatalf("got %d lines, want %d", len(g), len(w))
}
