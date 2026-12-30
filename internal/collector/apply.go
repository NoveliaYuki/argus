package collector

import (
	"fmt"
	"hash/fnv"
	"sort"
	"time"

	"agentmonitor/internal/activity"
	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
	"agentmonitor/internal/redact"
)

// LateMail is how long before the previous good reading a mail must be to
// count as old news, when it turns up (or can first be told apart) only now.
// It goes into the history quietly, with a fresh snapshot, instead of
// animating as if it had just been sent; at start, chats that resolve older
// senders bit by bit would otherwise replay old mail.
const LateMail = time.Minute

// stateStep orders a bot's state lines of one reading as they are made.
var stateStep = map[string]int{
	model.KindWorking: 1, model.KindIdle: 1, model.KindWaiting: 2, model.KindHelper: 3, model.KindHelperDone: 4,
}

// pass is one observation being folded into the state. It reads and writes
// the collector's state, so c.mu is held for as long as a pass is used.
type pass struct {
	c             *Collector
	cfg           *config.Config
	obs           *model.Observation
	now, prevGood time.Time // prevGood: the time of the previous good reading
	mode          readMode
	known         map[string]int    // bot id -> its place in the configuration
	names, teams  map[string]string // by bot id
	events        []model.Event     // the new lines, sent as they happen
	quiet         []model.Event     // old news: into the history without animation
}

// applyLocked folds an observation into the state and returns new events
// (oldest first). prevGood is the time of the previous good reading.
func (c *Collector) applyLocked(cfg *config.Config, obs *model.Observation, now, prevGood time.Time, mode readMode) []model.Event {
	p := c.newPassLocked(cfg, obs, now, prevGood, mode)
	// The order of the kinds is the order of lines of the same time.
	p.mail()
	p.happenings()
	summaries := p.runs()
	p.states()
	p.keep()
	p.replace(p.lastActive(summaries))
	p.dropOvertaken()
	p.forget()
	return p.events
}

func (c *Collector) newPassLocked(cfg *config.Config, obs *model.Observation, now, prevGood time.Time, mode readMode) *pass {
	p := &pass{c: c, cfg: cfg, obs: obs, now: now, prevGood: prevGood, mode: mode, known: botOrder(cfg)}
	c.noteNamesLocked(cfg, obs)
	p.names = make(map[string]string, len(cfg.Bots))
	p.teams = make(map[string]string, len(cfg.Bots))
	for _, b := range cfg.Bots {
		p.names[b.ID] = displayName(b, c.liveNames)
		p.teams[b.ID] = config.TeamOf(b)
	}
	return p
}

func (p *pass) name(id string) string {
	if n, ok := p.names[id]; ok {
		return n
	}
	return id
}

// add makes a line of e, which gives its time, kind, bot and sentence, and
// optionally whom it went to, its subject and its id.
func (p *pass) add(e model.Event) {
	t := e.Time
	if e.ID == "" {
		// A line without a record of the source (a state line) is
		// identified by its time and sentence, so the same
		// line kept by the record and found again is one line. The history
		// orders lines of the same time by id, so the id starts with what
		// keeps them in the order they are made in: "e" (before file "h"
		// and mail "m" lines), the bot's place in the configuration and
		// the kind's step.
		e.ID = fmt.Sprintf("e%04d%d%s", p.known[e.Bot], stateStep[e.Kind], shortHash(fmt.Sprintf("%d|%s", t.UTC().UnixNano(), e.Text)))
	}
	if e.To == nil {
		e.To = []string{}
	}
	e.Time, e.Teams = t.UTC(), teamsOf(p.teams, e.Bot, e.To)
	old := e.Mail || e.Kind == model.KindRound || e.Kind == model.KindRoundFailed
	if old && p.mode == modeLive && !p.prevGood.IsZero() && t.Before(p.prevGood.Add(-LateMail)) {
		p.quiet = append(p.quiet, e)
		return
	}
	p.events = append(p.events, e)
}

// notAfterNow dates a time of the source no later than the reading.
func (p *pass) notAfterNow(t time.Time) time.Time {
	if t.After(p.now) {
		return p.now
	}
	return t
}

// mail adds a line for every mail between known bots that is new.
func (p *pass) mail() {
	var fresh []model.Mail
	for _, m := range p.obs.Mails {
		if _, ok := p.known[m.From]; !ok {
			continue
		}
		if _, ok := p.known[m.To]; !ok || m.From == m.To {
			continue
		}
		m.Time = p.notAfterNow(m.Time)
		if p.c.mails.add(m, p.now) {
			fresh = append(fresh, m)
		}
	}
	sort.Slice(fresh, func(i, j int) bool { return fresh[i].Time.Before(fresh[j].Time) })
	phrases := p.cfg.Phrases()
	for _, m := range fresh {
		kind, text, subject := activity.Mail(m, phrases, p.name)
		p.add(model.Event{Time: m.Time, Kind: kind, Bot: m.From, To: []string{m.To}, Text: text, Subject: subject, Mail: true, ID: "m" + shortHash(m.ID)})
	}
}

// happenings adds a line for every file happening that is new.
func (p *pass) happenings() {
	haps := append([]model.Happening(nil), p.obs.Happenings...)
	sort.Slice(haps, func(i, j int) bool { return haps[i].Time.Before(haps[j].Time) })
	for _, h := range haps {
		if _, ok := p.known[h.Bot]; !ok || p.now.Sub(h.Time) > MailWindow {
			continue
		}
		key := fmt.Sprintf("%d|%s|%s|%s", h.Time.UnixNano(), h.Bot, h.Kind, h.Name)
		if _, seen := p.c.haps[key]; seen {
			continue
		}
		p.c.haps[key] = h.Time
		kind, text := activity.Happening(h, p.name)
		p.add(model.Event{Time: p.notAfterNow(h.Time), Kind: kind, Bot: h.Bot, Text: text, ID: "h" + shortHash(key)})
	}
}

// daySum counts one bot's rounds of one day that were skipped with nothing
// to do.
type daySum struct {
	bot  string
	n    int
	last time.Time
}

// runTally is what the rounds of all bots add up to.
type runTally struct {
	seen       map[string]bool    // the finished and failed rounds the source reports
	sums       map[string]*daySum // by bot and day
	oldestOrca time.Time          // the oldest activity the source knows of
	lastCheck  time.Time          // the newest skipped round
}

func (t *runTally) older(at time.Time) {
	if !at.IsZero() && (t.oldestOrca.IsZero() || at.Before(t.oldestOrca)) {
		t.oldestOrca = at
	}
}

func (t *runTally) skipped(bot string, at time.Time) {
	if at.After(t.lastCheck) {
		t.lastCheck = at
	}
	key := bot + "|" + at.In(time.Local).Format("2006-01-02")
	s := t.sums[key]
	if s == nil {
		s = &daySum{bot: bot}
		t.sums[key] = s
	}
	s.n++
	if at.After(s.last) {
		s.last = at
	}
}

// runs folds in the scheduled rounds: finished and failed rounds
// are lines of their own; rounds skipped with nothing to do are one summary
// per bot and day. The summaries are returned: they are lines that change.
func (p *pass) runs() []model.Event {
	t := &runTally{seen: map[string]bool{}, sums: map[string]*daySum{}}
	for _, b := range p.cfg.Bots {
		p.botRuns(t, b.ID)
	}
	p.c.runSeen = t.seen
	p.c.orcaOldest = t.oldestOrca
	if !t.lastCheck.IsZero() {
		p.c.lastCheck = t.lastCheck
	}
	return p.summaries(t.sums)
}

func (p *pass) botRuns(t *runTally, bot string) {
	bo := p.obs.Bots[bot]
	if !bo.LastActivePending {
		t.older(bo.LastActive)
	}
	runs := append([]model.JobRun(nil), bo.Runs...)
	sort.Slice(runs, func(i, j int) bool { return runs[i].Time.Before(runs[j].Time) })
	for _, run := range runs {
		at := p.notAfterNow(run.Time)
		t.older(at)
		id := "r" + shortHash(run.ID)
		switch run.Status {
		case model.RunSkipped:
			t.skipped(bot, at)
		case model.RunFinished, model.RunFailed:
			t.seen[id] = true
			if !p.c.runSeen[id] {
				p.round(bot, run, at, id)
			}
		}
	}
}

// round adds the line of a round that finished or failed.
func (p *pass) round(bot string, run model.JobRun, at time.Time, id string) {
	e := model.Event{Time: at, Kind: model.KindRound, Bot: bot, Text: activity.FinishedRound(p.name(bot)), Subject: redact.Line(run.Job, activity.SubjectMax), ID: id}
	if run.Status == model.RunFailed {
		e.Kind, e.Text, e.Subject = model.KindRoundFailed, activity.RoundFailed(p.name(bot), run.Job), redact.Line(run.Reason, activity.SubjectMax)
	}
	p.add(e)
}

// summaries words the skipped rounds, one line per bot and day.
func (p *pass) summaries(sums map[string]*daySum) []model.Event {
	keys := make([]string, 0, len(sums))
	for k := range sums {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var out []model.Event
	for _, k := range keys {
		s := sums[k]
		out = append(out, model.Event{ID: "k" + shortHash(k), Time: s.last.UTC(), Kind: model.KindChecks, Bot: s.bot, To: []string{},
			Teams: teamsOf(p.teams, s.bot, nil), Text: activity.ChecksSummary(p.name(s.bot), s.n)})
	}
	return out
}

// keep puts the new lines into the history and the record, oldest first, as
// the stream promises.
func (p *pass) keep() {
	sort.SliceStable(p.events, func(i, j int) bool { return p.events[i].Time.Before(p.events[j].Time) })
	// A line the history already holds (one the record gave back at the
	// start, which the source still has) is not news: it is neither sent
	// nor animated again.
	p.events = p.c.addNew(p.events)
	p.quiet = p.c.addNew(p.quiet)
	// The record keeps every line (it leaves out those it holds).
	p.c.opts.Record.Add(p.events)
	p.c.opts.Record.Add(p.quiet)
	if len(p.quiet) > 0 {
		p.c.snapDue = true
	}
}

// lastActive appends to the changing lines a bot's last activity, when the
// log holds nothing newer of it (also none of this reading's lines). Only
// with a record: these lines keep a log that Orca's cleanups emptied from
// being a blank page.
func (p *pass) lastActive(changing []model.Event) []model.Event {
	for _, b := range p.cfg.Bots {
		bo := p.obs.Bots[b.ID]
		if p.c.opts.Record == nil || bo.LastActivePending || bo.LastActive.IsZero() {
			continue
		}
		t := p.notAfterNow(bo.LastActive)
		if !p.c.history.NewestOf(b.ID, model.KindLastActive).Before(t.Add(-time.Second)) || newestOf(changing, b.ID).After(t.Add(-time.Second)) {
			continue
		}
		changing = append(changing, model.Event{ID: "a" + shortHash(b.ID), Time: t.UTC(), Kind: model.KindLastActive, Bot: b.ID, To: []string{},
			Teams: teamsOf(p.teams, b.ID, nil), Text: activity.LastActive(p.name(b.ID))})
	}
	return changing
}

// replace puts the lines that change into the history: shown in their newest
// version only, quietly (a fresh snapshot), never older than what the log or
// the record holds. Each version is offered once (also when the history is
// too full to keep it and the record cannot take it).
func (p *pass) replace(changing []model.Event) {
	offered := make(map[string]time.Time, len(changing))
	for _, e := range changing {
		offered[e.ID] = e.Time
		if t, ok := p.c.offered[e.ID]; ok && !e.Time.After(t) {
			continue
		}
		if p.outdated(e) || !p.c.history.Replace(e) {
			continue
		}
		p.c.opts.Record.Add([]model.Event{e})
		if p.mode == modeLive {
			p.c.changed = append(p.c.changed, e) // sent with the reading's lines
		} else {
			p.c.snapDue = true
		}
	}
	p.c.offered = offered
}

// outdated reports whether the history, or else the record, holds a version
// of the line that is as new.
func (p *pass) outdated(e model.Event) bool {
	held, ok := p.c.history.Get(e.ID)
	if !ok {
		held.Time, ok = p.c.opts.Record.Holds(e.ID)
	}
	return ok && !e.Time.After(held.Time)
}

// dropOvertaken removes a bot's last activity once a newer line of it is in
// the log.
func (p *pass) dropOvertaken() {
	for _, b := range p.cfg.Bots {
		id := "a" + shortHash(b.ID)
		la, ok := p.c.history.Get(id)
		if !ok || !p.c.history.NewestOf(b.ID, model.KindLastActive).After(la.Time.Add(time.Second)) || !p.c.history.Remove(id) {
			continue
		}
		if p.mode == modeLive {
			p.c.removed = append(p.c.removed, id)
		} else {
			p.c.snapDue = true
		}
	}
}

// forget keeps the memory of mails and happenings bounded and closes the
// reading.
func (p *pass) forget() {
	p.c.mails.prune(p.now)
	for k, t := range p.c.haps {
		if p.now.Sub(t) > MailWindow {
			delete(p.c.haps, k)
		}
	}
	p.c.primed = true
	if p.mode != modeLive {
		p.c.snapDue = true
	}
}

// newestOf returns the time of the newest of the lines of a bot (as its
// actor), or zero.
func newestOf(lines []model.Event, bot string) time.Time {
	var t time.Time
	for _, e := range lines {
		if e.Bot == bot && e.Time.After(t) {
			t = e.Time
		}
	}
	return t
}

// addNew adds events to the history and returns those it did not hold yet
// (in their order).
func (c *Collector) addNew(events []model.Event) []model.Event {
	var out []model.Event
	for _, e := range events {
		if c.history.Has(e.ID) {
			continue
		}
		c.history.Add(e)
		out = append(out, e)
	}
	return out
}

// teamsOf lists the teams of a line's bot and of those it went to, each once.
func teamsOf(teams map[string]string, bot string, to []string) []string {
	out := []string{}
	add := func(id string) {
		t := teams[id]
		if t == "" {
			return
		}
		for _, x := range out {
			if x == t {
				return
			}
		}
		out = append(out, t)
	}
	add(bot)
	for _, o := range to {
		add(o)
	}
	return out
}

func shortHash(s string) string {
	h := fnv.New64a()
	h.Write([]byte(s))
	return fmt.Sprintf("%016x", h.Sum64())
}
