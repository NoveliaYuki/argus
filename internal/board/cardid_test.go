package board

import (
	"context"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"
)

const bigNumber = "123456789012345678901234567890" // more digits than any fixed-width integer holds

func TestCardKeyAndSameCard(t *testing.T) {
	for id, want := range map[string]string{
		"PND-13":            "PND-13",
		"PND-013":           "PND-13",
		"PND-00013":         "PND-13",
		"PND-0":             "PND-0",
		"PND-000":           "PND-0",
		"PND-1000":          "PND-1000",
		"PND-12345":         "PND-12345",
		"PND-0" + bigNumber: "PND-" + bigNumber,
		"my-proj-07":        "my-proj-7", // the number is what follows the last dash
		"PND":               "PND",       // no number: its own key
		"PND-":              "PND-",
		"PND-1a":            "PND-1a",
	} {
		if got := cardKey(id); got != want {
			t.Errorf("cardKey(%q) = %q, want %q", id, got, want)
		}
	}
	if !sameCard("PND-013", "PND-13") || sameCard("PND-13", "PND-130") || sameCard("PND-13", "BUR-13") || sameCard("PND-13", "pnd-13") {
		t.Error("sameCard: the padded and the plain form of one prefix are one card, nothing else is")
	}
}

func TestCompareCardIDsByNumber(t *testing.T) {
	ids := []string{"PND-1001", "PND-99", "PND-" + bigNumber, "PND-12345", "PND-999", "PND-100", "PND-1000"}
	sort.Slice(ids, func(i, j int) bool { return compareCardIDs(ids[i], ids[j]) < 0 })
	if got, want := strings.Join(ids, " "), "PND-99 PND-100 PND-999 PND-1000 PND-1001 PND-12345 PND-"+bigNumber; got != want {
		t.Fatalf("order %s, want %s", got, want)
	}
	if compareCardIDs("PND-013", "PND-13") != 0 || compareCardIDs("PND-014", "PND-13") <= 0 || compareCardIDs("PND-9", "PND-013") >= 0 {
		t.Error("the padded form orders as its number")
	}
	if compareCardIDs("BUR-500", "PND-1") >= 0 || compareCardIDs("PND", "PND-1") >= 0 {
		t.Error("the prefix first; an id without a number before the numbered ones of its prefix")
	}
}

// cardFile is a card of the invented board folder: one column, one priority and one order, so only the id decides.
func cardFile(t *testing.T, dir, name, id, extra string) {
	t.Helper()
	writeFile(t, filepath.Join(dir, "pond", name+".md"), "---\nid: "+id+"\ntitle: Card "+id+"\nstatus: todo\npriority: 2\norder: 10\n"+extra+"---\n")
}

func TestScanOrdersCardsByTheNumberInTheID(t *testing.T) {
	dir := t.TempDir()
	for _, id := range []string{"PND-1001", "PND-99", "PND-12345", "PND-999", "PND-100", "PND-1000", "PND-" + bigNumber} {
		cardFile(t, dir, id, id, "")
	}
	v, _ := newScanner(dir).scan(testBots)
	var got []string
	for _, c := range v.Cards {
		got = append(got, c.ID)
	}
	if want := "PND-99 PND-100 PND-999 PND-1000 PND-1001 PND-12345 PND-" + bigNumber; strings.Join(got, " ") != want {
		t.Fatalf("cards %v, want %s", got, want)
	}
	if len(v.Malformed) != 0 {
		t.Fatalf("malformed: %v", v.Malformed)
	}
}

func TestPaddedAndPlainIDsAreOneCard(t *testing.T) {
	dir := t.TempDir()
	// The file and the front matter write the id in different forms: still one card, shown as the file has it.
	writeFile(t, filepath.Join(dir, EventsFile),
		`{"time":"2026-12-11T21:00:00Z","card":"PND-13","project":"pond","from":"todo","to":"in-progress","who":"Ferret","action":"pick","seq":1}`+"\n"+
			`{"time":"2026-12-11T21:30:00Z","card":"PND-0013","project":"pond","action":"review","who":"Heron","seq":2}`+"\n"+
			`{"time":"2026-12-11T21:45:00Z","card":"PND-13","action":"amend","who":"owner","seq":3}`+"\n")
	writeFile(t, filepath.Join(dir, "pond", "PND-013.md"), "---\nid: PND-13\ntitle: Card 13\nstatus: in-progress\nstage: in-review\nlead: Ferret\nrevision: 2\n---\n")
	s := newScanner(dir)
	v, events := s.scan(testBots)
	if len(v.Cards) != 1 || len(v.Malformed) != 0 || v.Cards[0].ID != "PND-013" {
		t.Fatalf("cards %+v malformed %v", v.Cards, v.Malformed)
	}
	c := v.Cards[0]
	if c.Entered == nil || !c.Entered.Equal(time.Date(2026, 12, 11, 21, 0, 0, 0, time.UTC)) || !c.Changed || c.Reviewer != "heron" {
		t.Fatalf("what the log says of PND-13 reaches the card PND-013: %+v", c)
	}
	moves := s.movesOf(events, map[string]Card{cardKey(c.ID): c}, testBots)
	if len(moves) != 3 || moves[0].Subject != "Card 13" || moves[0].Lead != "ferret" {
		t.Fatalf("moves %+v", moves)
	}
	if got := len(s.eventsOf("PND-13")); got != 3 {
		t.Fatalf("moves of the card by its plain id: %d", got)
	}
}

func TestDetailByEitherForm(t *testing.T) {
	dir := t.TempDir()
	cardFile(t, dir, "PND-013", "PND-013", "")
	writeFile(t, filepath.Join(dir, EventsFile), `{"time":"2026-12-11T21:00:00Z","card":"PND-13","project":"pond","from":"todo","to":"on-hold","who":"owner","seq":1}`+"\n")
	svc := New(nil, nil, nil)
	svc.Configure(Settings{Kind: KindFolder, Dir: dir, Bots: testBots})
	svc.scanNow(false)
	for _, id := range []string{"PND-13", "PND-013", "PND-0013"} {
		d, err := svc.Detail("pond", id)
		if err != nil || d.Card.ID != "PND-013" || len(d.Moves) != 1 {
			t.Fatalf("Detail(%s): %v %+v", id, err, d)
		}
	}
	if _, err := svc.Detail("pond", "PND-130"); err != ErrNotFound {
		t.Fatalf("another number is another card: %v", err)
	}
}

func TestOneFileIsReadForTwoFormsOfACard(t *testing.T) {
	dir := t.TempDir()
	cardFile(t, dir, "PND-013", "PND-013", "")
	cardFile(t, dir, "PND-13", "PND-13", "")
	cardFile(t, dir, "PND-014", "PND-014", "")
	cardFile(t, dir, "PND-0014", "PND-0014", "")
	s := newScanner(dir)
	v, _ := s.scan(testBots)
	var got []string
	for _, c := range v.Cards {
		got = append(got, c.ID)
	}
	if strings.Join(got, " ") != "PND-13 PND-0014" {
		t.Fatalf("the plain form is read, else the first: %v", got)
	}
	if len(v.Malformed) != 2 || v.Malformed[0].File != "pond/PND-013.md" || !strings.Contains(v.Malformed[0].Reason, "same card as PND-13.md") || !strings.Contains(v.Malformed[1].Reason, "same card as PND-0014.md") {
		t.Fatalf("the other forms are listed: %+v", v.Malformed)
	}
	if rel := s.paths["pond/PND-14"]; rel != "pond/PND-0014.md" {
		t.Fatalf("the file of the card by its key: %q", rel)
	}
}

func TestReadsOfTwoFormsAtOneMomentAreOneRead(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, ReadsFile)
	appendFile(t, path, `{"ts":"2026-12-12T09:00:00Z","who":"Mole","cmd":"show","card":"BUR-5"}`+"\n")
	s := newScanner(dir)
	s.readReads(testBots)
	appendFile(t, path, `{"ts":"2026-12-12T09:00:05Z","who":"Ferret","cmd":"show","card":"PND-013"}`+"\n"+
		`{"ts":"2026-12-12T09:00:05Z","who":"Ferret","cmd":"show","card":"PND-13"}`+"\n"+
		`{"ts":"2026-12-12T09:00:05Z","who":"Ferret","cmd":"show","card":"PND-14"}`+"\n")
	if got := s.readReads(testBots); len(got) != 2 {
		t.Fatalf("a read of 013 and of 13 at one moment is one read: %+v", got)
	}
}

func TestRunNamesTheCardAsItsFileDoes(t *testing.T) {
	s, out := toolService(t, "")
	addCard(t, s, "PND-013", "todo")
	addCard(t, s, "PND-014", "todo")
	res, code := s.Run(context.Background(), Action{Action: "reorder", Project: "pond", Card: "PND-13", Before: "PND-14"})
	if code != 200 || !res.OK {
		t.Fatalf("%d %+v", code, res)
	}
	var got struct{ Args []string }
	b, _ := os.ReadFile(out)
	unmarshal(t, b, &got)
	if strings.Join(got.Args[5:], " ") != "reorder PND-013 --before PND-014" {
		t.Fatalf("args %q", got.Args)
	}
	// After a card of the same number in another form is the card itself.
	if _, code := s.Run(context.Background(), Action{Action: "reorder", Project: "pond", Card: "PND-13", After: "PND-0013"}); code == 200 {
		t.Fatal("a card cannot be put after itself, in whatever form")
	}
	if _, code := s.Run(context.Background(), Action{Action: "reorder", Project: "pond", Card: "PND-014", After: "PND-13"}); code != 200 {
		t.Fatalf("after: %d", code)
	}
	b, _ = os.ReadFile(out)
	unmarshal(t, b, &got)
	if strings.Join(got.Args[5:], " ") != "reorder PND-014 --after PND-013" {
		t.Fatalf("args %q", got.Args)
	}
}

func TestDemoDetailByEitherForm(t *testing.T) {
	d := newDemo(time.Now())
	now := time.Now()
	v, _ := d.scan(now, testBots)
	c := v.Cards[0]
	prefix, number, _ := splitCardID(c.ID)
	if _, err := d.detail(now, c.Project, prefix+"-00"+number, testBots); err != nil {
		t.Fatal(err)
	}
}
