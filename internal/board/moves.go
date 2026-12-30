package board

import (
	"strings"
)

// stageWords names a stage in a log line.
var stageWords = map[string]string{
	"planning":          "planning",
	"building":          "building",
	"checking":          "checking",
	"in-review":         "review",
	"changes-requested": "changes requested",
	"approved":          "approved",
}

// columnWords names a column in a log line.
var columnWords = map[string]string{
	StatusTodo:       "To do",
	StatusInProgress: "In progress",
	StatusOnHold:     "On hold",
	StatusDone:       "Done",
	StatusCanceled:   "Canceled",
}

// verb words an action of the log around the card's id.
type verb struct{ before, after string }

// verbs are the actions whose words need nothing but the card's id. A verb
// with no words is bookkeeping that is no news (a note, a proof, a recorded
// subagent).
var verbs = map[string]verb{
	"create": {"created ", ""}, "created": {"created ", ""},
	"pick": {"picked ", ""}, "picked": {"picked ", ""},
	"amend": {"amended ", ""}, "amended": {"amended ", ""},
	"split":    {"split ", ""},
	"followup": {"opened a follow-up to ", ""},
	"reopen":   {"reopened ", ""}, "reopened": {"reopened ", ""},
	"cancel": {"canceled ", ""}, "canceled": {"canceled ", ""}, "cancelled": {"canceled ", ""},
	"hold": {"put ", " on hold"}, "held": {"put ", " on hold"},
	"release": {"released ", ""}, "released": {"released ", ""},
	"reorder": {"moved ", " in To do"}, "reordered": {"moved ", " in To do"},
	"done": {"finished ", ""}, "finish": {"finished ", ""}, "finished": {"finished ", ""},
	"approve": {"approved ", ""}, "approved": {"approved ", ""}, "review-approve": {"approved ", ""},
	"reject": {"sent ", " back"}, "rejected": {"sent ", " back"}, "review-reject": {"sent ", " back"},
	"edit": {"edited ", ""}, "edited": {"edited ", ""},
	"note": {}, "proof": {}, "subagent": {}, "subagent-add": {}, "subagent-done": {}, "area": {}, "checkpoint": {},
}

// describe turns a move into the verb phrase of a log line ("picked",
// "sent back", "put on hold") with the card's id after it, or "" when the
// move is bookkeeping that is no news (a note, a proof, a recorded
// subagent, a stage that did not change).
func describe(e Event, prevStage string) string {
	id := e.Card
	if w, ok := verbs[e.Action]; ok {
		if w == (verb{}) {
			return ""
		}
		return w.before + id + w.after
	}
	switch e.Action {
	case ActionWake:
		if id == "" {
			return "was woken"
		}
		return "was woken for " + id
	case "review", "reviewed":
		return reviewed(e)
	case "stage":
		if e.Stage == "" || e.Stage == prevStage {
			return ""
		}
		return stageMove(id, e.Stage)
	case "move":
		if s := backlogMove(e); s != "" {
			return s
		}
	}
	return describeColumns(e, prevStage)
}

// reviewed words a review by what it says of its outcome.
func reviewed(e Event) string {
	low := strings.ToLower(e.Changed + " " + e.Stage)
	if strings.Contains(low, "approve") {
		return "approved " + e.Card
	}
	for _, back := range []string{"reject", "changes-requested", "changes requested", "send back"} {
		if strings.Contains(low, back) {
			return "sent " + e.Card + " back"
		}
	}
	return "reviewed " + e.Card
}

// backlogMove words a move into the backlog or out of it: To do to To do,
// the log says which in its words. "" for any other move.
func backlogMove(e Event) string {
	if e.From != StatusTodo || e.To != StatusTodo {
		return ""
	}
	low := strings.ToLower(e.Changed)
	switch {
	case strings.HasPrefix(low, "to the backlog"):
		return "moved " + e.Card + " to the backlog"
	case strings.HasPrefix(low, "out of the backlog"):
		return "moved " + e.Card + " out of the backlog"
	}
	return ""
}

// describeColumns words a move with no action named, by its columns and
// stage.
func describeColumns(e Event, prevStage string) string {
	if said := columnChange(e); said != "" {
		return said
	}
	if e.Stage != "" && e.Stage != prevStage {
		return stageMove(e.Card, e.Stage)
	}
	return ""
}

// columnChange words a move between columns, "" when it is none.
func columnChange(e Event) string {
	switch {
	case e.From == StatusTodo && e.To == StatusInProgress:
		return "picked " + e.Card
	case e.To == StatusDone && e.From != StatusDone:
		return "finished " + e.Card
	case e.To == StatusOnHold && e.From != StatusOnHold:
		return "put " + e.Card + " on hold"
	}
	return leftColumn(e)
}

// leftColumn words the other moves between columns.
func leftColumn(e Event) string {
	switch {
	case e.From == StatusOnHold && e.To != "" && e.To != StatusOnHold:
		return "released " + e.Card
	case e.To == StatusCanceled && e.From != StatusCanceled:
		return "canceled " + e.Card
	case e.To == StatusTodo && e.From == StatusDone:
		return "reopened " + e.Card
	case e.To != "" && e.From != "" && e.To != e.From:
		return "moved " + e.Card + " to " + columnWords[e.To]
	}
	return ""
}

func stageMove(id, stage string) string {
	switch stage {
	case StageInReview:
		return "sent " + id + " to review"
	case "changes-requested":
		return "sent " + id + " back"
	case "approved":
		return "approved " + id
	}
	if w, ok := stageWords[stage]; ok {
		return "moved " + id + " to " + w
	}
	return "moved " + id + " to " + stage
}

// movesOf turns new moves into log lines. cards holds the cards as they
// are now by card key (for the holder and the title).
func (s *scanner) movesOf(events []Event, cards map[string]Card, bots []BotRef) []Move {
	var out []Move
	for _, e := range events {
		card := cardKey(e.Card)
		prev := s.stage[card]
		if e.Stage != "" {
			s.stage[card] = e.Stage
		} else if e.To == StatusTodo || e.To == StatusDone || e.To == StatusOnHold {
			s.stage[card] = ""
		}
		if m, ok := moveOf(e, prev, cards[card], bots); ok {
			out = append(out, m)
		}
	}
	return out
}

// moveOf makes the log line of one move: who did what to which card.
func moveOf(e Event, prevStage string, c Card, bots []BotRef) (Move, bool) {
	verb := describe(e, prevStage)
	if verb == "" {
		return Move{}, false
	}
	project := firstNonEmpty(e.Project, c.Project)
	who := e.Who
	if e.Action == ActionWake {
		who = e.Target // the line is about the bot that was woken
		if who == "" {
			return Move{}, false
		}
	}
	actor := resolveBot(who, bots, project)
	name := "The board"
	switch {
	case actor != "":
		for _, b := range bots {
			if b.ID == actor {
				name = b.Name
				break
			}
		}
	case strings.EqualFold(who, "owner"):
		name = "The owner"
	case who != "":
		name = who
	}
	lead := c.Bot
	if lead == "" {
		for _, b := range bots {
			if strings.EqualFold(b.Project, project) {
				lead = b.ID
				break
			}
		}
	}
	return Move{ID: moveID(e), Time: e.Time, Bot: actor, Lead: lead, Project: project,
		Text: clean(name+" "+verb, 160), Subject: c.Title, Owner: strings.EqualFold(who, "owner")}, true
}

func firstNonEmpty(list ...string) string {
	for _, s := range list {
		if s != "" {
			return s
		}
	}
	return ""
}
