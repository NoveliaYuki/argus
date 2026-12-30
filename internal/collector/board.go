package collector

import (
	"strings"
	"time"

	"agentmonitor/internal/activity"
	"agentmonitor/internal/board"
	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
	"agentmonitor/internal/redact"
)

// The task board: the collector tells the board service which
// bots and which board the configuration names, starts and stops its
// watching with the pages, hands the page the board in its snapshot and
// its changes as "board" stream messages, and makes the board's moves
// lines of the history (and of the history file, like any other line, with ids
// that are the same after a restart).

// configureBoard passes the configuration's board settings and bots on.
func (c *Collector) configureBoard(cfg *config.Config) {
	if c.opts.Board == nil {
		return
	}
	set := board.Settings{Dir: cfg.BoardDir(), Command: cfg.BoardCommand(), ReviewerRoles: cfg.BoardReviewerRoles()}
	switch cfg.BoardKind() {
	case config.BoardFolder:
		set.Kind = board.KindFolder
	case config.BoardDemo:
		set.Kind = board.KindDemo
	}
	for _, b := range cfg.Bots {
		set.Bots = append(set.Bots, board.BotRef{ID: b.ID, Name: displayName(b, c.liveNames), Folder: b.Folder, Project: b.Project, Role: b.Role})
	}
	c.opts.Board.Configure(set)
}

// BotHomes calls add for each bot with the name the pages show and its folder.
func (c *Collector) BotHomes(add func(id, name, folder string)) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, b := range c.cfg.Bots {
		add(b.ID, displayName(b, c.liveNames), c.cfg.BotFolder(b))
	}
}

// freshBoard lets the board read itself when nobody watches (a page's
// first snapshot); it takes no lock of the collector.
func (c *Collector) freshBoard() {
	if c.opts.Board != nil {
		c.opts.Board.Fresh()
	}
}

// syncBoard starts the board's watching with the first page and stops it
// with the last.
func (c *Collector) syncBoard() {
	if c.opts.Board == nil {
		return
	}
	c.boardMu.Lock()
	defer c.boardMu.Unlock()
	c.opts.Board.SetWatched(c.Subscribers() > 0)
}

// boardViewLocked is the board for a snapshot, nil when none is set up.
func (c *Collector) boardViewLocked() *board.View {
	if c.opts.Board == nil || c.opts.Board.Kind() == "" {
		return nil
	}
	v := c.opts.Board.View()
	return &v
}

// boardChanged is called by the board when a scan found it changed: its
// moves become lines of the log, the page gets the board (a fresh
// snapshot when the moves are history, a "board" message otherwise).
func (c *Collector) boardChanged(ch board.Change) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.opts.Now()
	known := botOrder(c.cfg)
	fresh := c.addNew(c.boardLinesLocked(ch.Moves, known, now))
	c.opts.Record.Add(fresh)
	c.boardActsLocked(ch, known)
	if !ch.ViewChanged && len(ch.Moves) == 0 && !ch.Quiet {
		return
	}
	if ch.Quiet {
		// History, not news: a fresh snapshot carries the board and the
		// lines without animating any of them.
		c.snapDue = true
		c.publishLocked(now, nil)
		return
	}
	v := ch.View
	c.broadcastLocked(c.encode(EventBoard, &v))
	c.publishLocked(now, fresh)
}

// boardLinesLocked makes the moves lines of the log. A move of no
// configured bot is filed under the card's holder, else the root.
func (c *Collector) boardLinesLocked(moves []board.Move, known map[string]int, now time.Time) []model.Event {
	cfg := c.cfg
	teams := make(map[string]string, len(cfg.Bots))
	for _, b := range cfg.Bots {
		teams[b.ID] = config.TeamOf(b)
	}
	var lines []model.Event
	for _, m := range moves {
		bot, ok := firstKnown(known, m.Bot, m.Lead, cfg.Root)
		if !ok {
			continue
		}
		t := m.Time
		if t.After(now) {
			t = now
		}
		lines = append(lines, model.Event{ID: m.ID, Time: t.UTC(), Kind: model.KindBoard, Bot: bot, To: []string{},
			Teams: teamsOf(teams, bot, nil), Text: redact.Line(c.namedLocked(m.Text, bot), 400), Subject: redact.Line(m.Subject, activity.SubjectMax), Owner: m.Owner})
	}
	return lines
}

// firstKnown is the configured bot among the actor, the card's holder and
// the root.
func firstKnown(known map[string]int, actor, lead string, root func() string) (string, bool) {
	for _, id := range []string{actor, lead} {
		if _, ok := known[id]; ok {
			return id, true
		}
	}
	id := root()
	_, ok := known[id]
	return id, ok
}

// namedLocked adds the bot to a sentence that does not name it: a move by
// the owner (or a name that is no bot) names the bot the line is filed
// under, so every line names its bot.
func (c *Collector) namedLocked(text, bot string) string {
	for _, b := range c.cfg.Bots {
		if n := displayName(b, c.liveNames); b.ID == bot && !strings.Contains(text, n) {
			text += " (" + n + "'s card)"
		}
	}
	return text
}

// boardActsLocked sends the writes and reads of this moment.
// Those of a bot that is not configured are left out.
func (c *Collector) boardActsLocked(ch board.Change, known map[string]int) {
	acts := boardActs{Writes: []board.Act{}, Reads: []board.Read{}}
	for _, a := range ch.Acts {
		if _, ok := known[a.Bot]; ok || a.Owner {
			acts.Writes = append(acts.Writes, a)
		}
	}
	for _, r := range ch.Reads {
		if _, ok := known[r.Bot]; ok {
			acts.Reads = append(acts.Reads, r)
		}
	}
	if len(acts.Writes) > 0 || len(acts.Reads) > 0 {
		c.broadcastLocked(c.encode(EventBoardAct, &acts))
	}
}

// boardActs is the "boardact" stream message: the writes to the board and the
// reads of it that just happened.
type boardActs struct {
	Writes []board.Act  `json:"writes"`
	Reads  []board.Read `json:"reads"`
}
