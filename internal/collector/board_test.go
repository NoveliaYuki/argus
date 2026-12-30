package collector

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"agentmonitor/internal/board"
	"agentmonitor/internal/model"
)

func withBoard(o *Options) { o.Board = board.New(nil, nil, nil) }

func boardMessages(ms []Message) (boards, acts, snaps []Message) {
	for _, m := range ms {
		switch m.Event {
		case EventBoard:
			boards = append(boards, m)
		case EventBoardAct:
			acts = append(acts, m)
		case EventSnapshot:
			snaps = append(snaps, m)
		}
	}
	return
}

func TestBoardMovesBecomeActivityLines(t *testing.T) {
	c, _, clk := newTest(t, withBoard)
	sub, _ := c.Subscribe()
	defer sub.Close()
	c.tick(context.Background())
	drain(sub)
	now := clk.Now()

	c.boardChanged(board.Change{ViewChanged: true, Moves: []board.Move{
		{ID: "bm1", Time: now.Add(-time.Minute), Bot: "dev", Project: "pond", Text: "Lumen-Builder picked PND-1", Subject: "Add the dock"},
		// A move by the owner is filed under the card's lead and says whose card it is.
		{ID: "bm2", Time: now.Add(-30 * time.Second), Lead: "lead", Project: "pond", Text: "The owner held PND-2", Owner: true},
		// An unknown actor and no lead fall back to the root; a time in the
		// future is held back to now.
		{ID: "bm3", Time: now.Add(time.Hour), Bot: "nobody", Text: "Someone moved PND-3"},
	}})
	ms := drain(sub)
	boards, _, _ := boardMessages(ms)
	if len(boards) != 1 {
		t.Fatalf("a changed board is told once, got %d in %s", len(boards), eventsNames(ms))
	}
	byID := map[string]model.Event{}
	for _, e := range events(t, ms) {
		byID[e.ID] = e
	}
	if len(byID) != 3 {
		t.Fatalf("lines = %+v", byID)
	}
	if e := byID["bm1"]; e.Bot != "dev" || e.Kind != model.KindBoard || e.Subject != "Add the dock" {
		t.Errorf("bm1 = %+v", e)
	}
	if e := byID["bm2"]; e.Bot != "lead" || !e.Owner || e.Text != "The owner held PND-2 (Lumen's card)" {
		t.Errorf("bm2 = %+v", e)
	}
	if e := byID["bm3"]; e.Bot != "boss" || e.Time.After(now) {
		t.Errorf("bm3 = %+v", e)
	}
	// The same move told again is not a new line.
	c.boardChanged(board.Change{ViewChanged: true, Moves: []board.Move{{ID: "bm1", Time: now, Bot: "dev", Text: "again"}}})
	if got := events(t, drain(sub)); len(got) != 0 {
		t.Fatalf("a known move came again: %+v", got)
	}
}

func TestBoardActsAreLimitedToKnownBots(t *testing.T) {
	c, _, clk := newTest(t, withBoard)
	sub, _ := c.Subscribe()
	defer sub.Close()
	c.tick(context.Background())
	drain(sub)
	now := clk.Now()

	c.boardChanged(board.Change{
		Acts:  []board.Act{{ID: "a1", Time: now, Bot: "dev"}, {ID: "a2", Time: now, Bot: "stranger"}, {ID: "a3", Time: now, Bot: "stranger", Owner: true}},
		Reads: []board.Read{{ID: "r1", Time: now, Bot: "rev", Cmd: "list"}, {ID: "r2", Time: now, Bot: "stranger", Cmd: "list"}},
	})
	boards, acts, _ := boardMessages(drain(sub))
	if len(boards) != 0 || len(acts) != 1 {
		t.Fatalf("only the acts message is sent when the view is the same: %d boards, %d acts", len(boards), len(acts))
	}
	var got boardActs
	if err := json.Unmarshal(acts[0].Data, &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Writes) != 2 || got.Writes[0].ID != "a1" || got.Writes[1].ID != "a3" {
		t.Errorf("writes = %+v", got.Writes)
	}
	if len(got.Reads) != 1 || got.Reads[0].ID != "r1" {
		t.Errorf("reads = %+v", got.Reads)
	}

	// Only strangers: nothing to show, nothing sent.
	c.boardChanged(board.Change{Acts: []board.Act{{ID: "a4", Time: now, Bot: "stranger"}}, Reads: []board.Read{{ID: "r3", Time: now, Bot: "stranger"}}})
	if ms := drain(sub); len(ms) != 0 {
		t.Fatalf("sent %s for acts nobody can show", eventsNames(ms))
	}
}

func TestQuietBoardChangeSendsASnapshotNotAMessage(t *testing.T) {
	c, _, clk := newTest(t, withBoard)
	sub, _ := c.Subscribe()
	defer sub.Close()
	c.tick(context.Background())
	drain(sub)

	c.boardChanged(board.Change{Quiet: true, Moves: []board.Move{{ID: "old1", Time: clk.Now().Add(-48 * time.Hour), Bot: "dev", Text: "Lumen-Builder finished PND-0"}}})
	boards, _, snaps := boardMessages(drain(sub))
	if len(boards) != 0 || len(snaps) != 1 {
		t.Fatalf("history is carried by one snapshot: %d boards, %d snapshots", len(boards), len(snaps))
	}
}

func TestBoardShownOnlyWhenConfigured(t *testing.T) {
	c, _, _ := newTest(t, withBoard)
	snap := c.Snapshot(context.Background())
	if snap.Board != nil {
		t.Fatalf("no board is set up, yet the snapshot has one: %+v", snap.Board)
	}

	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "pond"), 0o755); err != nil {
		t.Fatal(err)
	}
	card := "---\nid: PND-001\ntitle: First card\nstatus: todo\n---\n"
	if err := os.WriteFile(filepath.Join(dir, "pond", "PND-001.md"), []byte(card), 0o644); err != nil {
		t.Fatal(err)
	}
	c, _, _ = newTest(t, withBoard, func(o *Options) {
		cfg := testConfig()
		cfg.Board.Dir = dir
		o.Config = cfg
	})
	sub, _ := c.Subscribe() // the first page starts the board's watching
	defer sub.Close()
	snap = c.Snapshot(context.Background())
	if snap.Board == nil || snap.Board.Kind != board.KindFolder {
		t.Fatalf("the board of the configured folder is missing: %+v", snap.Board)
	}
}
