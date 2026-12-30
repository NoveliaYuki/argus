package orca

import (
	"time"

	"agentmonitor/internal/model"
)

// Running sessions and helpers that a status reading leaves out.

// A running session or helper that the status no longer lists, without
// saying that it ended, counts as ended only once goneAfter status
// readings in a row, over at least goneFor, have not listed it. A live
// sub-agent was seen on a real team reported as finished and, ten seconds
// later, as started again with the same id; an answer that leaves out what
// still runs would do exactly that, and nothing in an answer tells such a
// gap from a real end (a sub-agent that finished was seen to leave the
// list without a trace). One that really ended is still missing a slot
// later.
const (
	goneAfter = 2
	goneFor   = SafetyEvery
)

// holding is one look for what vanished: whether this reading read the
// status, whether it is the first after a pause, and the keys asked about.
type holding struct {
	s                  *Source
	statusRead, resume bool
	now                time.Time
	touched            map[string]bool
}

// hold reports whether what key names is still held as running. When it is
// not, it also says when it ended (zero: unknown).
func (h *holding) hold(key string) (bool, time.Time) {
	h.touched[key] = true
	m := h.s.missing[key]
	if h.statusRead {
		if m.times == 0 {
			m.since = h.now
		}
		m.times++
	}
	if !h.resume && (m.times < goneAfter || h.now.Sub(m.since) < goneFor) {
		h.s.missing[key] = m
		return true, time.Time{}
	}
	delete(h.s.missing, key)
	if h.resume {
		return false, time.Time{}
	}
	return false, m.since
}

// holdVanished keeps what ran at the previous reading but is no longer
// listed (or listed as not running without an end time) as running, until
// goneAfter status readings in a row over goneFor agree (statusRead: this
// reading read the status). Then it reports it once more, as ended when
// the first of those readings missed it. A session or helper that says it
// ended (a finished turn, a settled sub-agent, a finished helper worker)
// ends at once, at its own time. The first reading after a pause holds
// nothing: what is gone after a time nobody watched is gone, and it must
// be found by that reading; when it ended is unknown then.
func (s *Source) holdVanished(sessions map[string][]model.Session, statusRead, resume bool, now time.Time) {
	h := &holding{s: s, statusRead: statusRead, resume: resume, now: now, touched: map[string]bool{}}
	for bot, prev := range s.lastRun {
		sessions[bot] = h.sessions(bot, prev, sessions[bot])
	}
	for k := range s.missing {
		if !h.touched[k] {
			delete(s.missing, k)
		}
	}
	s.lastRun = runningNow(sessions)
}

// sessions holds what a bot ran before in what it runs now.
func (h *holding) sessions(bot string, prev, cur []model.Session) []model.Session {
	at := map[string]int{}
	for i, ss := range cur {
		at[ss.ID] = i
	}
	for _, ps := range prev {
		key := bot + "\x00" + ps.ID
		i, listed := at[ps.ID]
		if !listed {
			cur = append(cur, h.session(key, ps))
			continue
		}
		if c := &cur[i]; c.Running { // else its turn ended, and with it its helpers
			h.helpers(key, ps.Helpers, c)
		}
	}
	return cur
}

// session is a session no longer listed: still running while held.
func (h *holding) session(key string, ps model.Session) model.Session {
	held, end := h.hold(key)
	if held {
		return ps
	}
	if end.IsZero() {
		end = ps.Updated // its last report
	}
	ps.Running, ps.Ended, ps.Helpers = false, end, nil
	return ps
}

// helpers holds the helpers a session had before in what it has now.
func (h *holding) helpers(session string, prev []model.Helper, c *model.Session) {
	hat := map[string]int{}
	for j, x := range c.Helpers {
		if x.ID != "" {
			hat[x.ID] = j
		}
	}
	for _, ph := range prev {
		if ph.ID == "" {
			continue
		}
		j, listed := hat[ph.ID]
		if listed && (c.Helpers[j].Running || !c.Helpers[j].Ended.IsZero()) {
			continue // runs, or says when it ended
		}
		held, end := h.hold(session + "\x00" + ph.ID)
		switch {
		case held && listed:
			c.Helpers[j].Running = true
		case held:
			c.Helpers = append(c.Helpers, ph)
		case listed:
			c.Helpers[j].Ended = end
		default:
			gone := ph
			gone.Running, gone.Ended = false, end
			c.Helpers = append(c.Helpers, gone)
		}
	}
}

// runningNow is what runs, with only its running helpers, for the next
// reading.
func runningNow(sessions map[string][]model.Session) map[string][]model.Session {
	out := map[string][]model.Session{}
	for bot, list := range sessions {
		for _, ss := range list {
			if !ss.Running {
				continue
			}
			run := ss
			run.Helpers = nil
			for _, h := range ss.Helpers {
				if h.Running {
					run.Helpers = append(run.Helpers, h)
				}
			}
			out[bot] = append(out[bot], run)
		}
	}
	return out
}
