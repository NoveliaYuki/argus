package collector

import (
	"slices"
	"time"

	"agentmonitor/internal/activity"
	"agentmonitor/internal/model"
)

// states decides every bot's status anew and adds a line for every change.
func (p *pass) states() {
	stale := time.Duration(p.cfg.StaleAfterMinutes()) * time.Minute
	// After a pause the status starts afresh: a working bot's streak, for
	// example, is not carried over a time nobody watched.
	prev := p.c.status
	if p.mode != modeLive {
		prev = nil
	}
	status, times := deriveStatus(p.cfg, p.obs, p.c.mails, p.now, stale, prev)
	if p.mode != modeFirst {
		for _, b := range p.cfg.Bots {
			if old, had := p.c.status[b.ID]; had {
				p.changes(&stateChange{bot: b.ID, old: old, cur: status[b.ID], times: times[b.ID]})
			}
		}
	}
	p.c.status = status
}

// stateChange is one bot's status before and after a reading.
type stateChange struct {
	bot      string
	old, cur model.BotStatus
	times    botTimes
}

// changes adds the lines of one bot: its work, its wait, its helpers.
func (p *pass) changes(s *stateChange) {
	wentIdle := p.work(s)
	p.wait(s, wentIdle)
	p.helpers(s, wentIdle)
}

// at dates a state line: every state event carries the source's own time of
// the change, kept within the span in which it must have happened: after the
// previous good reading (which still saw the old state) and not after now. A
// change whose time the source cannot tell is dated now. So a change that
// happened while nobody watched keeps its real time, and a live one is never
// dated before an event the page already shows.
func (p *pass) at(t time.Time) time.Time { return within(t, p.prevGood, p.now) }

// work adds the line of a bot that started working or went idle, and reports
// the latter.
func (p *pass) work(s *stateChange) (wentIdle bool) {
	switch {
	case s.cur.State == s.old.State:
	case s.cur.State == model.StateWorking:
		var began time.Time
		if s.cur.Since != nil {
			began = *s.cur.Since // the start of its running streak
		}
		p.add(model.Event{Time: p.at(began), Kind: model.KindWorking, Bot: s.bot, Text: activity.StartedWorking(p.name(s.bot))})
	case s.old.State == model.StateWorking:
		p.add(model.Event{Time: p.at(s.times.workEnded), Kind: model.KindIdle, Bot: s.bot, Text: activity.WentIdle(p.name(s.bot))})
		return true
	}
	return false
}

// wait adds the line of a bot that began to wait, or waits for more bots.
func (p *pass) wait(s *stateChange, wentIdle bool) {
	cur, old := s.cur, s.old
	if cur.State != model.StateWaiting || (old.State == model.StateWaiting && !grew(old.WaitingFor, cur.WaitingFor)) {
		return
	}
	// Since the newest of the questions that made it wait (for the bots it
	// did not wait for before), and not before its work ended when it was
	// working.
	var since time.Time
	for _, o := range cur.WaitingFor {
		if old.State == model.StateWaiting && slices.Contains(old.WaitingFor, o) {
			continue
		}
		if q := s.times.asked[o]; q.After(since) {
			since = q
		}
	}
	if wentIdle && s.times.workEnded.After(since) {
		since = s.times.workEnded
	}
	others := make([]string, len(cur.WaitingFor))
	for i, o := range cur.WaitingFor {
		others[i] = p.name(o)
	}
	p.add(model.Event{Time: p.at(since), Kind: model.KindWaiting, Bot: s.bot, To: cur.WaitingFor, Text: activity.WaitingFor(p.name(s.bot), others)})
}

// helpers adds the lines of the helpers that started and finished.
func (p *pass) helpers(s *stateChange, wentIdle bool) {
	d := helperChanges(s.old, s.cur, s.times.helperEnded)
	if d.started > 0 {
		began := d.firstStart
		if began.IsZero() && s.cur.Since != nil && s.old.State != model.StateWorking {
			began = *s.cur.Since // started with the bot's work
		}
		p.add(model.Event{Time: p.at(began), Kind: model.KindHelper, Bot: s.bot, Text: activity.StartedHelper(p.name(s.bot), d.started)})
	}
	if d.finished > 0 {
		p.add(model.Event{Time: p.helperEnd(d.lastEnd, s.times.workEnded, wentIdle), Kind: model.KindHelperDone, Bot: s.bot, Text: activity.HelperFinished(p.name(s.bot), d.finished)})
	}
}

// helperEnd dates finished helpers. The source's own end of a helper is
// believed even before the previous reading: a helper that one answer left
// out was kept running until the next confirmed it gone, and it ended when
// the first of them missed it.
func (p *pass) helperEnd(told, workEnded time.Time, wentIdle bool) time.Time {
	switch {
	case !told.IsZero():
		return within(told, time.Time{}, p.now)
	case wentIdle:
		return p.at(workEnded) // at the latest when the bot's work ended
	}
	return p.now
}

// within dates a state event: the source's own time t of the change, kept
// within the span in which the change must have happened (not before after,
// the previous good reading, which still saw the old state, and not after
// now). A time the source cannot tell (zero) is now.
func within(t, after, now time.Time) time.Time {
	switch {
	case t.IsZero() || t.After(now):
		return now
	case t.Before(after):
		return after
	}
	return t
}

// helperDiff is what changed among a bot's helpers between two readings.
type helperDiff struct {
	started, finished int
	firstStart        time.Time // the earliest known start of the new helpers
	lastEnd           time.Time // the latest known end of the finished ones
}

// helperChanges counts the helpers that started and finished between two
// statuses of a bot, with the earliest start of the new ones and the latest
// end of the finished ones (from ended, by helper id) when known. Helpers
// are told apart by id; beyond the listed ones only the count is known.
func helperChanges(prev, cur model.BotStatus, ended map[string]time.Time) helperDiff {
	var d helperDiff
	was := map[string]bool{}
	for _, h := range prev.HelperList {
		was[h.ID] = true
	}
	is := map[string]bool{}
	for _, h := range cur.HelperList {
		is[h.ID] = true
		if !was[h.ID] {
			d.start(h.Started)
		}
	}
	for id := range was {
		if !is[id] {
			d.finish(ended[id])
		}
	}
	// Helpers beyond the list: compare the counts of the unlisted rest.
	restPrev, restCur := prev.Helpers-len(prev.HelperList), cur.Helpers-len(cur.HelperList)
	d.started += max(restCur-restPrev, 0)
	d.finished += max(restPrev-restCur, 0)
	return d
}

func (d *helperDiff) start(at *time.Time) {
	d.started++
	if at != nil && (d.firstStart.IsZero() || at.Before(d.firstStart)) {
		d.firstStart = *at
	}
}

func (d *helperDiff) finish(at time.Time) {
	d.finished++
	if at.After(d.lastEnd) {
		d.lastEnd = at
	}
}

// grew reports whether after names a bot that before does not.
func grew(before, after []string) bool {
	return slices.ContainsFunc(after, func(a string) bool { return !slices.Contains(before, a) })
}
