package board

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
)

// code_red: true is the owner's highest priority. The card keeps its priority
// (1 to 3) underneath; the reader sets the flag for the word true only and
// never fails on any other value.

func codeRedCard(front string) string {
	return "---\nid: PND-030\nproject: pond\ntitle: Dry the reeds\nstatus: todo\npriority: 2\norder: 10\n" + front + "---\n"
}

func TestCodeRedFlagValues(t *testing.T) {
	for name, tc := range map[string]struct {
		front string
		want  bool
	}{
		"absent":           {"", false},
		"true":             {"code_red: true\n", true},
		"true capitalised": {"code_red: True\n", true},
		"true in quotes":   {"code_red: \"true\"\n", true},
		"true then a note": {"code_red: true   # waiting on it\n", true},
		"false":            {"code_red: false\n", false},
		"empty":            {"code_red:\n", false},
		"yes":              {"code_red: yes\n", false},
		"one":              {"code_red: 1\n", false},
		"words":            {"code_red: urgent please\n", false},
		"inline list":      {"code_red: [true]\n", false},
		"block list":       {"code_red:\n  - true\n", false},
		"empty list":       {"code_red: []\n", false},
		"wrong case key":   {"CODE_RED: true\n", true},
		"similar key":      {"code-red: true\n", false},
		"a very long text": {"code_red: " + strings.Repeat("true", 200) + "\n", false},
	} {
		c, _ := build(t, "PND-030", codeRedCard(tc.front))
		if c.CodeRed != tc.want {
			t.Errorf("%s: CodeRed = %v, want %v", name, c.CodeRed, tc.want)
		}
		if c.Priority != 2 || c.Title != "Dry the reeds" || c.Order != 10 || c.Status != StatusTodo {
			t.Errorf("%s: the other fields changed: %+v", name, c)
		}
	}
}

func TestCodeRedKeepsThePriorityUnderneath(t *testing.T) {
	for _, pr := range []string{"1", "2", "3"} {
		text := "---\nid: PND-031\nproject: pond\ntitle: T\nstatus: todo\npriority: " + pr + "\ncode_red: true\npriority_label: code red\n---\n"
		c, _ := build(t, "PND-031", text)
		if !c.CodeRed || c.Priority != int(pr[0]-'0') {
			t.Errorf("priority %s: %+v", pr, c)
		}
	}
	// Other priority values never break the card; a priority that says code red is no flag by itself.
	for name, pr := range map[string]string{"zero": "0", "text": "code red", "label": "code-red", "big": "99", "negative": "-1"} {
		c, _ := build(t, "PND-031", "---\nid: PND-031\nproject: pond\ntitle: T\nstatus: todo\npriority: "+pr+"\n---\n")
		if c.CodeRed || c.Priority != 2 {
			t.Errorf("%s: %+v", name, c)
		}
	}
}

func TestCodeRedReachesThePageAndTheSheet(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, filepath.Join(dir, "pond", "PND-040.md"), "---\nid: PND-040\ntitle: Plain card\nstatus: todo\npriority: 1\norder: 1\n---\n")
	writeFile(t, filepath.Join(dir, "pond", "PND-041.md"), "---\nid: PND-041\ntitle: Flagged card\nstatus: todo\npriority: 3\norder: 99\ncode_red: true\n---\n")
	writeFile(t, filepath.Join(dir, "pond", "PND-042.md"), "---\nid: PND-042\ntitle: Not flagged\nstatus: todo\npriority: 2\norder: 2\ncode_red: false\n---\n")
	writeFile(t, filepath.Join(dir, "pond", "PND-043.md"), "---\nid: PND-043\ntitle: Odd flag\nstatus: todo\npriority: 2\norder: 3\ncode_red: [1, 2\n---\n")
	writeFile(t, filepath.Join(dir, "pond", "PND-044.md"), "---\nid: PND-044\ntitle: Odd flag two\nstatus: todo\npriority: 2\norder: 4\ncode_red: maybe\n---\n")
	writeFile(t, filepath.Join(dir, "pond", "PND-045.md"), "---\nid: PND-045\ntitle: Flagged and done\nstatus: done\npriority: 2\ncode_red: true\n---\n")
	s := newScanner(dir)
	v, _ := s.scan(testBots)
	// The card with an unclosed list is listed as unreadable, as before; every other card is read.
	if len(v.Cards) != 5 || len(v.Malformed) != 1 || !strings.Contains(v.Malformed[0].File, "PND-043") {
		t.Fatalf("cards %d malformed %+v", len(v.Cards), v.Malformed)
	}
	var order []string
	for _, c := range v.Cards {
		order = append(order, c.ID)
		if want := c.ID == "PND-041" || c.ID == "PND-045"; c.CodeRed != want {
			t.Errorf("%s: CodeRed = %v", c.ID, c.CodeRed)
		}
	}
	// The columns sort by status first (done before todo); inside a column a code-red card
	// comes first, then the old order (priority, order, id).
	if got := strings.Join(order, ","); got != "PND-045,PND-041,PND-040,PND-042,PND-044" {
		t.Errorf("order %s", got)
	}
	checkCodeRedJSON(t, v)

	// The sheet's card is read through the same path.
	svc := New(nil, nil, nil)
	svc.Configure(Settings{Kind: KindFolder, Dir: dir, Bots: testBots})
	svc.Fresh()
	d, err := svc.Detail("pond", "PND-041")
	if err != nil || !d.Card.CodeRed || d.Card.Priority != 3 {
		t.Fatalf("detail: %+v %v", d.Card, err)
	}
	d, err = svc.Detail("pond", "PND-044")
	if err != nil || d.Card.CodeRed {
		t.Fatalf("detail of an odd value: %+v %v", d.Card, err)
	}
}

// checkCodeRedJSON checks what the page gets of the flag and of the other fields.
func checkCodeRedJSON(t *testing.T, v View) {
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
		flag, ok := c["codeRed"].(bool)
		if !ok {
			t.Fatalf("the card JSON carries codeRed as a boolean: %v", c)
		}
		if flag != (c["id"] == "PND-041" || c["id"] == "PND-045") {
			t.Errorf("%v: codeRed %v", c["id"], flag)
		}
		if c["priority"] == nil || c["title"] == nil || c["order"] == nil {
			t.Errorf("the other fields stay: %v", c)
		}
	}
}

// The flag is part of what the page shows, so a card whose flag changes makes a new revision of the view.
func TestCodeRedChangeIsANewRevision(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "pond", "PND-050.md")
	writeFile(t, file, "---\nid: PND-050\ntitle: Card\nstatus: todo\n---\n")
	s := newScanner(dir)
	v1, _ := s.scan(testBots)
	writeFile(t, file, "---\nid: PND-050\ntitle: Card\nstatus: todo\ncode_red: true\n---\nmore\n")
	v2, _ := s.scan(testBots)
	if v1.Cards[0].CodeRed || !v2.Cards[0].CodeRed || v1.Rev == v2.Rev {
		t.Fatalf("flag %v then %v, revisions %d then %d", v1.Cards[0].CodeRed, v2.Cards[0].CodeRed, v1.Rev, v2.Rev)
	}
}
