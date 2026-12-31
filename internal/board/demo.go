package board

import (
	"fmt"
	"strings"
	"time"
)

// demoBoard is the invented board of the built-in examples: every project
// works through a never-ending line of invented cards, one at a time, so
// that cards pick up, change stage, wait for review and finish while the
// page is open. It reads no files and runs no commands; everything is a
// function of the clock (and the time the board was started, which numbers
// the cards).
type demoBoard struct {
	base  int64 // the first card number's slot
	prev  map[string]Card
	sc    scanner // only its revision counter is used
	roles []string
	// The writes and reads the invented board makes, taken by
	// the service after every scan; the slots keep a clock-driven one from
	// repeating.
	acts      []Act
	reads     []Read
	writeSlot int64
	readSlot  int64
}

const demoStep = 90 // seconds one card takes in its project

// newDemo starts the invented board at now, the clock it is scanned with.
func newDemo(now time.Time) *demoBoard {
	return &demoBoard{base: now.Unix() / demoStep, prev: map[string]Card{}}
}

var demoTitles = []string{
	"Tidy the setup guide", "Fix the flaky nightly test", "Make the status column calmer", "Add the missing translation",
	"Speed up the search page", "Rename a settings option", "Write the weekly summary", "Check the release notes",
	"Sort the open questions", "Improve the error messages", "Update the sample data", "Clear the old drafts",
}

var demoWords = []string{
	"could you make this a bit calmer, it feels busy",
	"i want the summary to be shorter and the dates on the left",
	"this one is flaky, please find out why and fix it for good",
	"the old name confuses people, use the new one everywhere",
}

type demoProject struct {
	key      string
	lead     string // bot id
	reviewer string
	prefix   string
	off      int64
}

// demoProjects picks the projects of the invented board from the bots:
// each project of the configuration (its first bot leads, a bot whose role
// says reviewer or the second bot reviews), or one project for a setup
// without projects.
func demoProjects(bots []BotRef, roles []string) []demoProject {
	var out []demoProject
	index := map[string]int{}
	for _, b := range bots {
		key := b.Project
		if key == "" {
			continue
		}
		i, ok := index[key]
		if !ok {
			i = len(out)
			index[key] = i
			out = append(out, demoProject{key: key, lead: b.ID})
			continue
		}
		p := &out[i]
		if p.reviewer == "" || isReviewerRole(b.Role, roles) {
			p.reviewer = b.ID
		}
	}
	if len(out) == 0 && len(bots) > 0 {
		out = append(out, demoProject{key: "main", lead: bots[0].ID})
	}
	for i := range out {
		pre := strings.ToUpper(norm(out[i].key))
		if len(pre) > 3 {
			pre = pre[:3]
		}
		if pre == "" {
			pre = "CRD"
		}
		out[i].prefix = pre
		out[i].off = int64(i) * 31
	}
	return out
}

func demoStage(k, kNow int64, f float64) (status, stage string) {
	switch {
	case k < kNow:
		return StatusDone, ""
	case k > kNow:
		return StatusTodo, ""
	}
	switch {
	case f < 0.15:
		return StatusInProgress, "planning"
	case f < 0.5:
		return StatusInProgress, "building"
	case f < 0.65:
		return StatusInProgress, "checking"
	case f < 0.85:
		return StatusInProgress, StageInReview
	case k%3 == 0 && f < 0.93:
		return StatusInProgress, "changes-requested"
	}
	return StatusInProgress, "approved"
}

func (d *demoBoard) cards(now time.Time, bots []BotRef) []Card {
	var out []Card
	for pi, p := range demoProjects(bots, d.roles) {
		t := now.Unix() + p.off
		kNow := t / demoStep
		f := float64(t%demoStep) / demoStep
		for k := kNow - 5; k <= kNow+5; k++ {
			status, stage := demoStage(k, kNow, f)
			if status == StatusTodo && k%7 == 3 && k-kNow <= 4 {
				status = StatusOnHold
			}
			id := fmt.Sprintf("%s-%03d", p.prefix, k-d.base+101)
			title := demoTitles[(int(k)+pi*5)%len(demoTitles)]
			c := Card{ID: id, Project: p.key, Title: title, Status: status, Stage: stage, Priority: 2 + int(k%2), Order: float64(k * 10),
				Revision: 1, Subagents: []string{}, Area: []string{"docs/", "styles/"}, DependsOn: []string{},
				Criteria: Criteria{Total: 3}}
			if k%6 == 1 {
				c.Priority = 1
			}
			demoProgress(&c, p, k, f)
			if c.Origin == "" && k%9 == 4 {
				c.Origin = p.reviewer
			}
			out = append(out, c)
		}
	}
	return out
}

// demoProgress dates the card of slot k and fills in what its column shows,
// f being how far the present slot has come.
func demoProgress(c *Card, p demoProject, k int64, f float64) {
	start := time.Unix(k*demoStep-p.off, 0).UTC()
	end := time.Unix((k+1)*demoStep-p.off, 0).UTC()
	created := start.Add(-6 * demoStep * time.Second)
	c.Created, c.Updated = tptr(created), tptr(start)
	c.Entered = tptr(created)
	switch c.Status {
	case StatusDone:
		c.Lead, c.Bot = p.lead, p.lead
		c.Entered, c.Updated = tptr(end), tptr(end)
		c.Criteria.Done = 3
	case StatusInProgress:
		c.Lead, c.Bot = p.lead, p.lead
		c.Entered = tptr(start)
		c.Revision = 1
		if k%4 == 2 && f > 0.3 {
			c.Revision, c.Changed = 2, true
		}
		demoWork(c, p)
	case StatusOnHold:
		c.HoldReason = "Waiting for the owner's answer about the wording."
		c.Entered = tptr(start.Add(-2 * demoStep * time.Second))
	}
}

// demoWork fills in what a card in progress shows at its stage.
func demoWork(c *Card, p demoProject) {
	if c.Stage != "planning" {
		c.Subagents = []string{"parcel-1", "parcel-2"}
	}
	switch c.Stage {
	case StageInReview, "approved", "changes-requested":
		c.Reviewer = p.reviewer
		c.Criteria.Done = 3
	case "checking":
		c.Criteria.Done = 2
	}
}

// scan makes the view at a time and the moves since the previous scan.
func (d *demoBoard) scan(now time.Time, bots []BotRef) (View, []Move) {
	cards := d.cards(now, bots)
	v := View{Kind: KindDemo, Name: "demo", WatchOnly: true, Cards: cards, Malformed: []Malformed{}}
	byProject := map[string]demoProject{}
	for _, p := range demoProjects(bots, d.roles) {
		byProject[p.key] = p
	}
	var moves []Move
	next := map[string]Card{}
	for _, c := range cards {
		next[c.ID] = c
		old, seen := d.prev[c.ID]
		if !seen || (old.Status == c.Status && old.Stage == c.Stage) {
			continue
		}
		p := byProject[c.Project]
		e := Event{Time: now.UTC(), Card: c.ID, Project: c.Project, From: old.Status, To: c.Status, Stage: c.Stage, Who: p.lead}
		switch {
		case c.Status == StatusOnHold:
			e.Who, e.Action = "owner", "hold"
		case c.Stage == "approved" || c.Stage == "changes-requested":
			if p.reviewer != "" {
				e.Who = p.reviewer
			}
			e.Action = "review"
			if c.Stage == "approved" {
				e.Changed = "approve"
			} else {
				e.Changed = "reject"
			}
		}
		// A bot reads the board before it writes; no read is made up for the owner.
		if e.Who != "owner" {
			d.reads = append(d.reads, Read{ID: "d" + moveID(e), Time: now.UTC(), Bot: e.Who, Cmd: "show", Card: c.ID, Project: c.Project})
		}
		d.acts = append(d.acts, Act{ID: moveID(e), Time: now.UTC(), Bot: botOf(e.Who), Owner: e.Who == "owner", Card: c.ID, Project: c.Project, Action: e.Action})
		if m, ok := moveOf(e, old.Stage, c, bots); ok {
			moves = append(moves, m)
		}
	}
	d.prev = next
	v.Moves = len(next)
	d.clock(now, bots)
	return d.sc.finish(v), moves
}

func botOf(who string) string {
	if who == "owner" {
		return ""
	}
	return who
}

// clock invents the bookkeeping of a team at work: every few seconds one
// bot adds a note or a proof (a write that is no line of the log), the top
// bot now and then creates a card, and another reads the board. Nothing
// repeats while the clock stays in the same slot.
func (d *demoBoard) clock(now time.Time, bots []BotRef) {
	if len(bots) == 0 || len(d.prev) == 0 {
		return
	}
	t := now.Unix()
	if slot := t / 15; slot != d.writeSlot {
		first := d.writeSlot == 0
		d.writeSlot = slot
		if !first {
			who := bots[int(slot*5)%len(bots)]
			action := "note"
			if slot%3 == 0 {
				who, action = bots[0], "create"
			}
			d.acts = append(d.acts, Act{ID: fmt.Sprintf("dw%d", slot), Time: now.UTC(), Bot: who.ID, Action: action, Project: who.Project})
		}
	}
	if slot := t / 8; slot != d.readSlot {
		first := d.readSlot == 0
		d.readSlot = slot
		if !first {
			who := bots[int(slot*7+3)%len(bots)]
			d.reads = append(d.reads, Read{ID: fmt.Sprintf("dr%d", slot), Time: now.UTC(), Bot: who.ID, Cmd: "list", Project: who.Project})
		}
	}
}

// takeActs hands over the writes and reads invented since the last call.
func (d *demoBoard) takeActs() ([]Act, []Read) {
	a, r := d.acts, d.reads
	d.acts, d.reads = nil, nil
	return a, r
}

// detail makes the Detail of an invented card.
func (d *demoBoard) detail(now time.Time, project, id string, bots []BotRef) (Detail, error) {
	for _, c := range d.cards(now, bots) {
		if sameCard(c.ID, id) && strings.EqualFold(c.Project, project) {
			return demoSheet(c), nil
		}
	}
	return Detail{}, ErrNotFound
}

func demoSheet(c Card) Detail {
	seed := int(c.Order/10) + len(c.Title)
	t0 := time.Now().UTC().Add(-3 * time.Hour)
	if c.Created != nil {
		t0 = *c.Created
	}
	det := Detail{Card: c, Moves: []Event{}, OutOfScope: []string{"Anything outside the pages named in the area."},
		Notes: []string{}, Proof: []string{}, Review: []string{}, History: []string{}}
	words := demoWords[seed%len(demoWords)]
	const hashMask int64 = 0xffffffffffff
	det.Words = []Words{{Time: tptr(t0), Hash: fmt.Sprintf("%012x", (int64(seed)*2654435761)%hashMask), Text: words}}
	if c.Revision > 1 {
		det.Words = append(det.Words, Words{Time: tptr(t0.Add(40 * time.Minute)), Hash: fmt.Sprintf("%012x", (int64(seed)*40503)%hashMask),
			Text: "actually keep the old colours, only change the spacing"})
		det.Notes = append(det.Notes, "Revision 2: the owner changed what to do while it was being built.")
	}
	det.Summary = "Do what the owner asked for in " + strings.ToLower(c.Title) + ", and leave the rest of the page as it is."
	demoCriteria(&det)
	demoVerdict(&det)
	det.History = append(det.History, fmt.Sprintf("%s created (to do)", t0.Format(time.RFC3339)))
	if c.Entered != nil && c.Status != StatusTodo {
		det.History = append(det.History, fmt.Sprintf("%s moved to %s", c.Entered.Format(time.RFC3339), columnWords[c.Status]))
	}
	return det
}

// demoCriteria lists an invented card's criteria and the proof of those that pass.
func demoCriteria(det *Detail) {
	for i, t := range []string{"The change is visible on the page in the light and dark looks.", "Nothing else on the page changes.", "The checks of the project pass."} {
		state := "open"
		if i < det.Card.Criteria.Done {
			state = "pass"
			det.Proof = append(det.Proof, fmt.Sprintf("C%d: screenshots of both looks and the passing check output.", i+1))
		}
		det.Criteria = append(det.Criteria, Criterion{ID: fmt.Sprintf("C%d", i+1), State: state, Rev: 1, Text: t})
	}
}

// demoVerdict writes what the reviewer said so far (nothing while the
// review runs).
func demoVerdict(det *Detail) {
	switch det.Card.Stage {
	case "approved":
		det.Review = append(det.Review, "C1 pass, C2 pass, C3 pass: every criterion has its proof. Approved.")
	case "changes-requested":
		det.Review = append(det.Review, "C2 fail: the footer changed as well. Sent back.")
	}
	if det.Card.Status == StatusDone {
		det.Review = append(det.Review, "C1 pass, C2 pass, C3 pass: approved.")
	}
}
