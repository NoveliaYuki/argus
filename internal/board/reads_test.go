package board

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func appendFile(t *testing.T, path, text string) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := f.Close(); err != nil {
			t.Error(err)
		}
	}()
	if _, err := f.WriteString(text); err != nil {
		t.Fatal(err)
	}
}

func TestReadsAreNewsOnlyAfterTheFirstLook(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, ReadsFile)
	appendFile(t, path, `{"ts":"2026-12-12T09:00:00Z","who":"Ferret","role":"builder","cmd":"show","card":"PND-001"}`+"\n")
	s := newScanner(dir)
	if got := s.readReads(testBots); len(got) != 0 {
		t.Fatalf("history on the first look: %v", got)
	}
	appendFile(t, path, `{"ts":"2026-12-12T09:00:05Z","who":"ferret","cmd":"list","project":"pond"}`+"\n"+
		"not json\n"+
		`{"ts":1797066009,"who":"Mole","cmd":"spec","spec":"how cards move"}`+"\n"+
		`{"ts":"2026-12-12T09:00:07Z","who":"Stranger","cmd":"show"}`+"\n"+
		`{"ts":"2026-12-12T09:00:08Z","cmd":"show"}`+"\n")
	got := s.readReads(testBots)
	if len(got) != 2 || got[0].Bot != "ferret" || got[0].Cmd != "list" || got[0].Project != "pond" || got[1].Bot != "mole" || got[1].Spec != "how cards move" {
		t.Fatalf("new reads: %+v", got)
	}
	// Nothing new: nothing.
	if got := s.readReads(testBots); len(got) != 0 {
		t.Fatalf("again: %v", got)
	}
}

func TestTrimmedReadsAreNotReplayed(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, ReadsFile)
	lines := []string{
		`{"ts":"2026-12-12T09:00:00Z","who":"Ferret","cmd":"show","card":"PND-001"}`,
		`{"ts":"2026-12-12T09:00:01Z","who":"Heron","cmd":"show","card":"PND-002"}`,
		`{"ts":"2026-12-12T09:00:02Z","who":"Mole","cmd":"show","card":"BUR-001"}`,
	}
	appendFile(t, path, strings.Join(lines, "\n")+"\n")
	s := newScanner(dir)
	s.readReads(testBots)
	// The tool trims the file to its newest line and a new read follows.
	if err := os.WriteFile(path, []byte(lines[2]+"\n"+`{"ts":"2026-12-12T09:00:09Z","who":"Heron","cmd":"list"}`+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	got := s.readReads(testBots)
	if len(got) != 1 || got[0].Bot != "heron" || got[0].Cmd != "list" {
		t.Fatalf("after a trim only the new read is news: %+v", got)
	}
}

func TestReadsFileThatComesLaterIsNews(t *testing.T) {
	dir := t.TempDir()
	s := newScanner(dir)
	if got := s.readReads(testBots); len(got) != 0 {
		t.Fatal(got)
	}
	appendFile(t, filepath.Join(dir, ReadsFile), `{"ts":"2026-12-12T09:00:00Z","who":"Ferret","cmd":"show"}`+"\n")
	if got := s.readReads(testBots); len(got) != 1 {
		t.Fatalf("a file that appears after the first look: %v", got)
	}
}

func TestActsAreEveryWriteWithTheOwnersMarked(t *testing.T) {
	now := time.Now().UTC()
	events := []Event{
		{Time: now, Card: "PND-001", Project: "pond", Who: "Ferret", Action: "pick"},
		{Time: now, Card: "PND-001", Project: "pond", Who: "Ferret", Action: "note"},
		{Time: now, Card: "PND-001", Project: "pond", Who: "owner", Action: "hold"},
		{Time: now, Card: "PND-001", Project: "pond", Who: "Nobody", Action: "proof"},
	}
	acts := actsOf(events, testBots)
	if len(acts) != 3 {
		t.Fatalf("%+v", acts)
	}
	if acts[0].Bot != "ferret" || acts[1].Action != "note" || !acts[2].Owner || acts[2].Bot != "" {
		t.Fatalf("%+v", acts)
	}
}

func TestDemoMakesStarsAndPulses(t *testing.T) {
	d := newDemo(time.Now())
	now := time.Now()
	d.scan(now, testBots)
	var acts, reads int
	for i := 1; i <= 120; i++ {
		d.scan(now.Add(time.Duration(i)*time.Second), testBots)
		a, r := d.takeActs()
		acts += len(a)
		reads += len(r)
	}
	if acts == 0 || reads == 0 {
		t.Fatalf("a minute of the demo: %d writes, %d reads", acts, reads)
	}
}
