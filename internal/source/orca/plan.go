package orca

import (
	"strconv"
	"time"
)

// The plan of a reading: which commands it runs.

// readPlan says which commands a reading runs.
type readPlan struct {
	status, wide bool
	window       string
	inbox        bool
	limit        int // the inbox's --limit
	// slow: the reading runs slow commands, bounded by chats and jobs: at
	// most this many bot chats, and this many automations commands (the
	// list and run histories). A slot of the safety net runs one.
	slow        bool
	chats, jobs int
	slowOne     bool // the slot's one slow command: the bot list, a job command, else a chat
	roster      bool // the bot list (worktree ps does not list the bots)
	// unread: the chats of every known bot that never answered since the
	// start, side by side (see readUnread).
	unread bool
	// listNow: the automations list now, alone (the jobs' data changed);
	// afterRun: the run histories wanted now and the chats of the bots
	// whose job ran.
	listNow, afterRun bool
	// both: the reading takes both essential parts at once (the first
	// reading, or the first after a pause); the safety net then takes
	// them by turns again.
	both bool
}

// lanes lists the essential lanes a plan runs commands in (the slow lane
// is p.slow).
func (p readPlan) lanes() []lane {
	var out []lane
	if p.status {
		out = append(out, laneStatus)
	}
	if p.inbox {
		out = append(out, laneInbox)
	}
	return out
}

// plan decides the commands of a reading and takes their pending changes.
// resume marks the first reading after a pause (see source.Request).
func (s *Source) plan(now time.Time, resume bool) readPlan {
	s.takeNotes(now)
	var p readPlan
	switch {
	case s.ps == nil || !s.haveInbox || !s.data.found:
		p = s.planAll()
	case resume:
		p = s.planResume(now)
	default:
		p = s.planChanged(now)
	}
	s.takePending(&p, now)
	return p
}

// planAll is the first reading, or one without data files to follow:
// everything, and the chats of every bot not read yet, so that the first
// picture has every idle bot's real "since".
func (s *Source) planAll() readPlan {
	return readPlan{
		status: true, wide: true, inbox: true, limit: InboxLimit,
		slow: true, chats: maxChatsPerRead, jobs: 1 + maxRunsPerRead,
		unread: s.chatsMissing || s.ps == nil,
	}
}

// planResume is the first reading after a pause. Nobody watched since the
// last reading, so no change was followed: the full status and the inbox
// now, in this one reading, so that everything that happened meanwhile is
// found at once. The data files' changes so far are covered by it.
func (s *Source) planResume(now time.Time) readPlan {
	s.data.poll()
	p := readPlan{status: true, wide: true, inbox: true, limit: InboxLimit, both: true}
	s.lastSlot = now
	if s.chatsMissing {
		p.slow, p.unread = true, true
	}
	return p
}

// planChanged is any other reading: one part per reading. A reading is
// published when its own command answered, and another part that is due as
// well gets the next reading, which the collector starts at once, beside
// this one.
func (s *Source) planChanged(now time.Time) readPlan {
	var p readPlan
	s.planPart(&p, now)
	changed := p.status || p.inbox
	if !changed {
		s.planJobs(&p, now)
	}
	s.planSlot(&p, changed, now)
	if !p.status && !p.inbox && !p.slow && s.startupDue(now) {
		p.slow, p.unread = true, true
	}
	return p
}

// planPart picks the essential part that changed. The mail goes first,
// unless the status failed last time: then the reading after the back-off
// retries the status first.
func (s *Source) planPart(p *readPlan, now time.Time) {
	statusFailed := s.lane[laneStatus].failed != nil
	switch {
	case !statusFailed && s.changeDue(laneInbox, now):
		s.planInbox(p, now)
	case s.changeDue(laneStatus, now):
		// A full reading when half its interval has passed anyway, or
		// while a bot works: a session or helper that ends may also
		// vanish from the list, which only the full reading shows.
		p.status = true
		p.wide = now.Sub(s.lastWide) >= WideEvery/2 || s.busy
		if !statusFailed {
			s.lane[laneStatus].budget.take(now)
		}
	case s.changeDue(laneInbox, now):
		s.planInbox(p, now)
	}
}

// planInbox reads the newest few messages, merged into the ones known, or
// the newest InboxLimit when there may be a gap.
func (s *Source) planInbox(p *readPlan, now time.Time) {
	p.inbox, p.limit = true, InboxFew
	if s.inboxGap {
		p.limit = InboxLimit
	} else if s.lane[laneInbox].failed == nil {
		s.lane[laneInbox].budget.take(now)
	}
}

// planJobs reads for a change of the jobs' data, or a job that ran: a
// reading of the slow lane of its own (it runs beside the others).
func (s *Source) planJobs(p *readPlan, now time.Time) {
	switch {
	case s.scheduleDue(now):
		p.slow, p.listNow, p.jobs = true, true, 1
		s.scheduleBudget.take(now)
		delete(s.pend, partSchedule)
	case s.afterRunDue(now):
		p.slow, p.afterRun, p.jobs, p.chats = true, true, maxRunsPerRead, maxChatsPerRead
		s.runsNow = false
	}
}

// planSlot takes the safety net's slot: a change reading of the slot's part
// takes it (the full status, or the newest InboxLimit); any other part
// waits for a reading of its own.
func (s *Source) planSlot(p *readPlan, changed bool, now time.Time) {
	switch slot, _ := s.nextSlot(now); {
	case slot == slotStatus && !p.inbox && !p.slow:
		p.status, p.wide = true, true
	case slot == slotInbox && !p.status && !p.slow:
		p.inbox, p.limit = true, InboxLimit
	case slot == slotSlow && !changed && !p.slow:
		p.slow, p.jobs, p.slowOne = true, 1, true
	default:
		return
	}
	s.lastSlot = now
}

// takePending words the status window and takes the changes the plan reads.
func (s *Source) takePending(p *readPlan, now time.Time) {
	if p.status {
		p.window = Since
		if !p.wide {
			p.window = narrowWindow(now.Sub(s.lastWide))
		}
		delete(s.pend, partStatus)
	}
	if p.inbox {
		delete(s.pend, partInbox)
	}
	delete(s.pend, partFiles)
}

// narrowWindow is the "worktree ps --since" window of a fast reading: it
// reaches back past the last full reading, so every workspace that changed
// since then is in it.
func narrowWindow(sinceWide time.Duration) string {
	w := sinceWide + time.Minute
	if w < narrowMin {
		w = narrowMin
	}
	m := int((w + time.Minute - 1) / time.Minute)
	if m > 9999 {
		return Since
	}
	return strconv.Itoa(m) + "m"
}

// mergePS lays a narrow reading over the picture so far: a workspace in
// the narrow reading replaces its earlier version, new ones are added and
// the others stay as last seen (the next full reading drops closed ones).
func mergePS(base, narrow *psResult) *psResult {
	out := &psResult{OtherBots: narrow.OtherBots}
	if len(out.OtherBots) == 0 {
		out.OtherBots = base.OtherBots
	}
	fresh := map[string]int{}
	for i, w := range narrow.Worktrees {
		if id := string(w.WorktreeID); id != "" {
			fresh[id] = i
		}
	}
	used := make([]bool, len(narrow.Worktrees))
	for _, w := range base.Worktrees {
		if i, ok := fresh[string(w.WorktreeID)]; ok && string(w.WorktreeID) != "" {
			out.Worktrees = append(out.Worktrees, narrow.Worktrees[i])
			used[i] = true
			continue
		}
		out.Worktrees = append(out.Worktrees, w)
	}
	for i, w := range narrow.Worktrees {
		if !used[i] {
			out.Worktrees = append(out.Worktrees, w)
		}
	}
	return out
}
