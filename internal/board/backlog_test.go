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

// backlog: true puts a card of To do in its project's backlog. The reader sets
// the flag for the word true only, on a card in To do that is not code red, and
// never fails on any other value.

func backlogCard(status, front string) string {
	return "---\nid: PND-060\nproject: pond\ntitle: Tidy the shore\nstatus: " + status + "\npriority: 2\norder: 10\n" + front + "---\n"
}

func TestBacklogFlagValues(t *testing.T) {
	for name, tc := range map[string]struct {
		status, front string
		want          bool
	}{
		"absent":           {"todo", "", false},
		"true":             {"todo", "backlog: true\n", true},
		"true capitalised": {"todo", "backlog: True\n", true},
		"true in quotes":   {"todo", "backlog: \"true\"\n", true},
		"true then a note": {"todo", "backlog: true   # waits\n", true},
		"false":            {"todo", "backlog: false\n", false},
		"empty":            {"todo", "backlog:\n", false},
		"yes":              {"todo", "backlog: yes\n", false},
		"one":              {"todo", "backlog: 1\n", false},
		"words":            {"todo", "backlog: later please\n", false},
		"inline list":      {"todo", "backlog: [true]\n", false},
		"block list":       {"todo", "backlog:\n  - true\n", false},
		"similar key":      {"todo", "back-log: true\n", false},
		"a very long text": {"todo", "backlog: " + strings.Repeat("true", 200) + "\n", false},
		"in progress":      {"in-progress", "backlog: true\n", false},
		"on hold":          {"on-hold", "backlog: true\n", false},
		"done":             {"done", "backlog: true\n", false},
		"canceled":         {"canceled", "backlog: true\n", false},
		"code red too":     {"todo", "backlog: true\ncode_red: true\n", false},
		"code red false":   {"todo", "backlog: true\ncode_red: false\n", true},
	} {
		c, _ := build(t, "PND-060", backlogCard(tc.status, tc.front))
		if c.Backlog != tc.want {
			t.Errorf("%s: Backlog = %v, want %v", name, c.Backlog, tc.want)
		}
		if c.Priority != 2 || c.Title != "Tidy the shore" || c.Order != 10 || c.Status != tc.status {
			t.Errorf("%s: the other fields changed: %+v", name, c)
		}
	}
}

func TestBacklogReachesThePageAndTheSheet(t *testing.T) {
	dir := t.TempDir()
	card := func(id, status, front string) {
		writeFile(t, filepath.Join(dir, "pond", id+".md"), "---\nid: "+id+"\ntitle: Card "+id+"\nstatus: "+status+"\npriority: 2\norder: 1\n"+front+"---\n")
	}
	card("PND-070", "todo", "")
	card("PND-071", "todo", "backlog: true\n")
	card("PND-072", "todo", "backlog: sometimes\n")
	card("PND-073", "done", "backlog: true\n")
	card("PND-074", "todo", "backlog: [1, 2\n") // unreadable, listed as such
	s := newScanner(dir)
	v, _ := s.scan(testBots)
	if len(v.Cards) != 4 || len(v.Malformed) != 1 {
		t.Fatalf("cards %d malformed %+v", len(v.Cards), v.Malformed)
	}
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var back struct {
		Cards []map[string]any `json:"cards"`
	}
	if err := json.Unmarshal(b, &back); err != nil {
		t.Fatal(err)
	}
	for _, c := range back.Cards {
		flag, ok := c["backlog"].(bool)
		if !ok {
			t.Fatalf("the card JSON carries backlog as a boolean: %v", c)
		}
		if flag != (c["id"] == "PND-071") {
			t.Errorf("%v: backlog %v", c["id"], flag)
		}
		if c["status"] == nil || c["codeRed"] == nil || c["priority"] == nil {
			t.Errorf("the other fields stay: %v", c)
		}
	}
	svc := New(nil, nil, nil)
	svc.Configure(Settings{Kind: KindFolder, Dir: dir, Bots: testBots})
	svc.Fresh()
	d, err := svc.Detail("pond", "PND-071")
	if err != nil || !d.Card.Backlog {
		t.Fatalf("detail: %+v %v", d.Card, err)
	}
	d, err = svc.Detail("pond", "PND-073")
	if err != nil || d.Card.Backlog {
		t.Fatalf("detail of a done card: %+v %v", d.Card, err)
	}
}

// The flag is part of what the page shows, so a card whose flag changes makes a new revision of the view.
func TestBacklogChangeIsANewRevision(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "pond", "PND-080.md")
	writeFile(t, file, "---\nid: PND-080\ntitle: Card\nstatus: todo\n---\n")
	s := newScanner(dir)
	v1, _ := s.scan(testBots)
	writeFile(t, file, "---\nid: PND-080\ntitle: Card\nstatus: todo\nbacklog: true\n---\n")
	v2, _ := s.scan(testBots)
	if v1.Cards[0].Backlog || !v2.Cards[0].Backlog || v1.Rev == v2.Rev {
		t.Fatalf("flag %v then %v, revisions %d then %d", v1.Cards[0].Backlog, v2.Cards[0].Backlog, v1.Rev, v2.Rev)
	}
}

func TestBacklogArgs(t *testing.T) {
	for word, want := range map[string]string{
		"backlog": "--board /b --as owner --json move PND-002 backlog",
		"todo":    "--board /b --as owner --json move PND-002 todo",
	} {
		if got := strings.Join(Args("/b", Action{Action: "move", Card: "PND-002", Status: word}), " "); got != want {
			t.Errorf("%s: %q", word, got)
		}
	}
}

func TestMoveRefusal(t *testing.T) {
	todo := Card{ID: "PND-1", Status: StatusTodo}
	waiting := Card{ID: "PND-2", Status: StatusTodo, Backlog: true}
	red := Card{ID: "PND-3", Status: StatusTodo, CodeRed: true}
	busy := Card{ID: "PND-4", Status: StatusInProgress}
	done := Card{ID: "PND-5", Status: StatusDone}
	for name, tc := range map[string]struct {
		card Card
		to   string
		want string // "" allowed, else a part of the words
	}{
		"to do into the backlog":      {todo, StatusBacklog, ""},
		"out of the backlog":          {waiting, StatusTodo, ""},
		"already in the backlog":      {waiting, StatusBacklog, "already in the backlog"},
		"code red never waits":        {red, StatusBacklog, "code red"},
		"in progress is not to do":    {busy, StatusBacklog, "only a card in To do"},
		"done is not to do":           {done, StatusBacklog, "only a card in To do"},
		"backlog to in progress":      {waiting, StatusInProgress, "move it to To do first"},
		"backlog to done":             {waiting, StatusDone, "move it to To do first"},
		"to do to to do is no move":   {todo, StatusTodo, "already there"},
		"to do to in progress as was": {todo, StatusInProgress, ""},
		"to do to on hold as was":     {todo, StatusOnHold, "in progress first"},
		"done is final as was":        {done, StatusTodo, "Done is final"},
		"not a column as was":         {todo, "later", "not a column"},
	} {
		got := MoveRefusal(tc.card, tc.to)
		if (tc.want == "") != (got == "") || !strings.Contains(got, tc.want) {
			t.Errorf("%s: %q, want %q", name, got, tc.want)
		}
	}
}

// The move goes to the board tool as the owner with the one word after the id,
// and what the tool says is what the page shows. A move the program refuses
// first never starts the tool.
func TestRunBacklogMoves(t *testing.T) {
	s, out := toolService(t, "")
	writeFile(t, filepath.Join(s.set.Dir, "pond", "PND-010.md"), "---\nid: PND-010\ntitle: Waits\nstatus: todo\nbacklog: true\n---\n")
	writeFile(t, filepath.Join(s.set.Dir, "pond", "PND-011.md"), "---\nid: PND-011\ntitle: Red\nstatus: todo\ncode_red: true\n---\n")
	s.scanNow(false)
	ran := func(a Action) []string {
		remove(t, out)
		if res, code := s.Run(context.Background(), a); code != 200 || !res.OK {
			t.Fatalf("%+v: %d %+v", a, code, res)
		}
		b, err := os.ReadFile(out)
		if err != nil {
			t.Fatal(err)
		}
		var got struct{ Args []string }
		unmarshal(t, b, &got)
		return got.Args
	}
	if got := strings.Join(ran(Action{Action: "move", Project: "pond", Card: "PND-002", Status: "backlog", Reason: "dropped"})[2:], " "); got != "--as owner --json move PND-002 backlog" {
		t.Errorf("into the backlog: %q", got)
	}
	if got := strings.Join(ran(Action{Action: "move", Project: "pond", Card: "PND-010", Status: "todo"})[2:], " "); got != "--as owner --json move PND-010 todo" {
		t.Errorf("out of the backlog: %q", got)
	}
	remove(t, out)
	for _, a := range []Action{
		{Action: "move", Card: "PND-010", Status: "backlog"},     // already there
		{Action: "move", Card: "PND-011", Status: "backlog"},     // code red
		{Action: "move", Card: "PND-002", Status: "todo"},        // not in the backlog
		{Action: "move", Card: "PND-010", Status: "in-progress"}, // out of the backlog first
		{Action: "reorder", Card: "PND-010", Last: true},         // not in the To do column
		{Action: "reorder", Card: "PND-002", Before: "PND-010"},  // a place in the backlog
	} {
		res, code := s.Run(context.Background(), a)
		if code != 409 && code != 400 || res.OK || res.Message == "" {
			t.Errorf("%+v was run: %d %+v", a, code, res)
		}
	}
	if _, err := os.Stat(out); err == nil {
		t.Fatal("the tool was started for a refused request")
	}
}

func TestRunBacklogRefusalShown(t *testing.T) {
	s, _ := toolService(t, "refuse")
	res, code := s.Run(context.Background(), Action{Action: "move", Project: "pond", Card: "PND-002", Status: "backlog"})
	if code != 200 || res.OK || !strings.Contains(res.Message, "needs a reason") {
		t.Fatalf("%d %+v", code, res)
	}
}

func TestBacklogMoveLogLines(t *testing.T) {
	now := time.Now()
	for _, tc := range []struct{ detail, want string }{
		{"to the backlog", "The owner moved PND-9 to the backlog"},
		{"to the backlog: not now", "The owner moved PND-9 to the backlog"},
		{"out of the backlog", "The owner moved PND-9 out of the backlog"},
	} {
		line := `{"seq":1,"ts":"` + now.UTC().Format(time.RFC3339) + `","card":"PND-9","project":"pond","action":"move","who":"owner","from":{"status":"todo"},"to":{"status":"todo"},"detail":"` + tc.detail + `"}`
		e, ok := parseEvent([]byte(line))
		if !ok {
			t.Fatal("not an event")
		}
		m, ok := moveOf(e, "", Card{ID: "PND-9", Project: "pond"}, testBots)
		if !ok || m.Text != tc.want || !m.Owner {
			t.Errorf("%s: %+v", tc.detail, m)
		}
	}
	// A move of a card from To do to To do with no word of the backlog is no news, as before.
	e, _ := parseEvent([]byte(`{"seq":2,"ts":"` + now.UTC().Format(time.RFC3339) + `","card":"PND-9","action":"move","who":"owner","from":{"status":"todo"},"to":{"status":"todo"}}`))
	if _, ok := moveOf(e, "", Card{ID: "PND-9"}, testBots); ok {
		t.Error("a plain todo to todo move is no log line")
	}
}

// remove removes a file that may not be there.
func remove(t *testing.T, path string) {
	t.Helper()
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
}
