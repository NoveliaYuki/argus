package orca

import (
	"time"
)

// The scheduling: the lanes a reading runs commands in, when a part is
// due (on a change of its files, or in the safety net's slot) and when to
// ask again.

// Timing of the readings while a page watches (nothing at all is read
// while nobody watches). Every orca command costs about 0.2 s of CPU,
// mostly the command's own start, whatever its window; so what costs is
// the number of commands. They run when something changed, and otherwise
// only in the safety net's slots.
const (
	// PollEvery is how often the data files' sizes and times are looked
	// at where the operating system's file-change notifications are not
	// available or failed (the fallback). With notifications nothing is
	// looked at on a timer: a change is read as soon as it is notified.
	PollEvery = 250 * time.Millisecond
	// Settle: a notified change is read this long after its first
	// notification, so that the several writes of one database
	// transaction (observed within a fraction of a millisecond) cost one
	// command rather than a second one for the writes it caught already.
	Settle = 5 * time.Millisecond
	// SafetyEvery is the default of the safety net's slot
	// (source.refreshSeconds, see SetRefresh): while nothing changes, at
	// most one command per slot, the most overdue of the full status, the
	// inbox (each due two slots after it was last read) and the slow
	// commands (automations, a job's runs, a bot's chats). It is also the
	// shortest interval the collector is told (see Interval).
	SafetyEvery = 15 * time.Second
	// WideEvery: fast readings on a change use a narrow window merged over
	// the last full reading, or the full one once half of this has passed.
	WideEvery = 30 * time.Second
	// ChangeBurst and ChangeEvery bound the readings of a part for its
	// changes: every change is read at once (after a reading of the same
	// part that is still running), up to ChangeBurst readings in a row;
	// only a database written more often than once per ChangeEvery for
	// longer than that is read once per ChangeEvery, so that constant
	// writes cost a bounded number of commands.
	ChangeBurst = 4
	ChangeEvery = time.Second
	// ReadEvery is the fixed cadence used instead when none of Orca's data
	// files can be found (another platform or Orca version): both commands
	// at every reading, as there is no change to wait for.
	ReadEvery = 1500 * time.Millisecond
	// LookEvery: a bot's own folder (work notes, task lists) that no
	// notification follows is looked at this often while a page watches
	// (sizes and times).
	LookEvery = time.Second
	// narrowMin is the smallest narrow window (orca counts in minutes).
	narrowMin = 2 * time.Minute
)

// A reading's parts that run commands. Each lane runs at most one command
// at a time (but see LaneOverlap, and readUnread in the slow lane); the
// lanes run side by side, so that a reading of one never waits for a
// reading of another.
type lane int

const (
	laneStatus lane = iota // worktree ps: sessions, their states and helpers
	laneInbox              // orchestration inbox: mail between bots
	laneSlow               // automations, run histories, chats, bot list
	numLanes
)

// laneState is what the scheduling knows about a lane.
type laneState struct {
	busy   int       // readings running the lane's commands right now
	settle time.Time // a notified change of the lane's files is read from then on
	budget bucket    // readings for changes (status and inbox)
	failed error     // its last command failed: read again (after the collector's back-off)
	newest time.Time // the time of the newest reading whose answer was kept
}

// LaneOverlap bounds the commands of one lane that run at once. A change
// that comes while a command of its lane still runs is read at once by a
// second command beside it (that command may have looked before the
// change), instead of after it; an answer that comes after a newer
// reading's answer is dropped.
const LaneOverlap = 2

// lanePart is the part of the pending changes each lane reads.
var lanePart = [numLanes]string{laneStatus: partStatus, laneInbox: partInbox}

// bucket allows ChangeBurst readings for changes at once, refilled by one
// per ChangeEvery.
type bucket struct {
	credit time.Duration // ChangeEvery per reading allowed
	at     time.Time
}

func (b *bucket) fill(now time.Time) {
	const full = ChangeBurst * ChangeEvery
	switch {
	case b.at.IsZero():
		b.credit = full
	case now.After(b.at):
		b.credit += now.Sub(b.at)
		if b.credit > full {
			b.credit = full
		}
	default:
		return
	}
	b.at = now
}

func (b *bucket) ready(now time.Time) bool {
	b.fill(now)
	return b.credit >= ChangeEvery
}

func (b *bucket) take(now time.Time) {
	b.fill(now)
	if b.credit >= ChangeEvery {
		b.credit -= ChangeEvery
	}
}

// next is when the bucket allows the next reading.
func (b *bucket) next(now time.Time) time.Time {
	b.fill(now)
	if b.credit >= ChangeEvery {
		return now
	}
	return now.Add(ChangeEvery - b.credit)
}

// Interval implements source.Interval: while a page watches, a reading
// happens at least about this often (a safety-net slot), and the collector
// treats twice this without a good reading as a pause. A slot shorter than
// SafetyEvery still reports SafetyEvery, so that a short interval never
// turns a slow answer into a pause.
func (s *Source) Interval() time.Duration {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.refresh > SafetyEvery {
		return s.refresh
	}
	return SafetyEvery
}

// slowEvery is how often a slow command of the safety net runs: every,
// or every fourth slot when the slots are long, so that the slow commands
// never take most of the slots from the status and the inbox (s.mu held).
func (s *Source) slowEvery(every time.Duration) time.Duration {
	if four := 4 * s.slot(); four > every {
		return four
	}
	return every
}

// slot is the safety net's slot (s.mu held).
func (s *Source) slot() time.Duration {
	if s.refresh <= 0 {
		return SafetyEvery
	}
	return s.refresh
}

// Due implements source.Trigger. It takes in what the notifications told
// (or, without them, looks at the followed files' sizes and times; never
// at their contents), and says whether a reading would run anything now
// and when to ask again.
func (s *Source) Due(now time.Time) (bool, time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.lookAtFiles(now)
	return s.wants(now), s.nextAsk(now)
}

// wants reports whether a reading planned now would read anything.
func (s *Source) wants(now time.Time) bool {
	free := s.lane[laneStatus].busy == 0 && s.lane[laneInbox].busy == 0
	switch {
	case s.ps == nil || !s.haveInbox:
		return free
	case !s.data.found:
		return free && now.Sub(s.lastRead) >= ReadEvery
	case s.filesDue(now) || s.changeDue(laneStatus, now) || s.changeDue(laneInbox, now) || s.startupDue(now):
		return true
	case s.scheduleDue(now) || s.afterRunDue(now):
		return true
	}
	slot, _ := s.nextSlot(now)
	return slot != slotNone
}

// earliest keeps the first of the times it is told (zero: none).
type earliest struct{ first time.Time }

func (e *earliest) at(t time.Time) {
	if !t.IsZero() && (e.first.IsZero() || t.Before(e.first)) {
		e.first = t
	}
}

// nextAsk is the latest time at which Due should be asked again when
// nothing is notified: the next look at the files where there are no
// notifications, a change waiting for its settle time or for the bucket,
// the next safety-net slot, the next look at the bots' folders. A lane
// that is busy is asked about again when its reading ends.
func (s *Source) nextAsk(now time.Time) time.Time {
	var next earliest
	if s.watching && s.pollNeeded() {
		next.at(now.Add(fallbackEvery))
	}
	if s.watching && s.notifyFailed {
		next.at(s.retryNotify)
	}
	if s.pend[partFiles] {
		next.at(s.filesSettle)
	}
	if s.ps != nil && s.haveInbox && !s.data.found {
		next.at(s.lastRead.Add(ReadEvery))
	}
	s.askForChanges(&next, now)
	next.at(s.slotAt(now))
	if s.lookNeeded() {
		next.at(s.nextLook)
	}
	s.askForChats(&next, now)
	return next.first
}

// askForChanges adds when the changes that wait may be read: the jobs'
// data and the parts of the essential lanes.
func (s *Source) askForChanges(next *earliest, now time.Time) {
	if s.pend[partSchedule] && s.lane[laneSlow].busy == 0 {
		next.at(later(s.scheduleBudget.next(now), s.scheduleSettle))
	}
	for _, l := range []lane{laneStatus, laneInbox} {
		ls := &s.lane[l]
		if ls.busy < LaneOverlap && s.pend[lanePart[l]] {
			next.at(later(ls.budget.next(now), ls.settle))
		}
	}
}

// askForChats adds when the chats never answered since the start are asked
// for again.
func (s *Source) askForChats(next *earliest, now time.Time) {
	if !s.chatsMissing || s.lane[laneSlow].busy > 0 {
		return
	}
	if t, ok := s.unreadAt(); ok {
		if t = later(t, s.startupWait); t.After(now) {
			next.at(t)
		}
	}
}

// changeDue: a lane's part changed (or its last command failed, or the
// inbox may have a gap) and may be read for it now.
func (s *Source) changeDue(l lane, now time.Time) bool {
	ls := &s.lane[l]
	switch {
	case ls.busy >= LaneOverlap:
		return false
	case ls.failed != nil || (l == laneInbox && s.inboxGap):
		return ls.busy == 0
	case !s.pend[lanePart[l]] || now.Before(ls.settle):
		return false
	}
	return ls.budget.ready(now)
}

// startupDue: the chats of a known bot never answered since the start
// (the first reading reads them all, but it starts none after
// chatsFirstFor, and one may fail): they are read at once, in a reading of
// their own, since an idle bot's "since" comes from them; a failed one
// after its back-off (unreadRetry, doubling). A reading that could run no
// chat (no time left in the reading) is not tried again before
// startupWait.
func (s *Source) startupDue(now time.Time) bool {
	if !s.chatsMissing || s.lane[laneSlow].busy > 0 || now.Before(s.startupWait) {
		return false
	}
	at, ok := s.unreadAt()
	return ok && !now.Before(at)
}

// unread reports whether a bot's chats never answered since the start
// (s.mu held).
func (s *Source) unread(name string) bool {
	return s.chats[norm(name)] == nil
}

// chatsReadAt reports whether the chats of every bot whose chats can be
// read were read by the reading at now (s.mu held).
func (s *Source) chatsReadAt(now time.Time) bool {
	for _, cb := range s.chatBots {
		if ci := s.chats[norm(cb.name)]; ci == nil || !ci.read.Equal(now) {
			return false
		}
	}
	return len(s.chatBots) > 0
}

// unreadAt is when the first of the chats that never answered is due
// (s.mu held).
func (s *Source) unreadAt() (time.Time, bool) {
	var first time.Time
	ok := false
	for _, cb := range s.chatBots {
		if !s.unread(cb.name) {
			continue
		}
		if t := s.chatNext(cb.id, cb.name); !ok || t.Before(first) {
			first, ok = t, true
		}
	}
	return first, ok
}

// filesDue: a notified change of a bot's folder settled (or a look found
// one): the next reading scans the folders. It runs no command.
func (s *Source) filesDue(now time.Time) bool {
	return s.pend[partFiles] && !now.Before(s.filesSettle)
}

// scheduleDue: the scheduled jobs' data changed (a profile database was
// written) and the automations list may be read for it now. Orca writes
// that database a few times a minute for other reasons too (about 3 a
// minute were measured); every write is read, within the lane's budget,
// since a run can be recorded by any of them (also one started by hand).
func (s *Source) scheduleDue(now time.Time) bool {
	if !s.pend[partSchedule] || s.lane[laneSlow].busy > 0 || now.Before(s.scheduleSettle) || s.ps == nil || !s.haveInbox {
		return false
	}
	return s.scheduleBudget.ready(now)
}

// afterRunDue: a scheduled job ran or its run moved on (seen in the list
// read for a change): its run history, and the chats of a bot whose job
// ran, are read now instead of in the safety net's slots.
func (s *Source) afterRunDue(now time.Time) bool {
	if s.lane[laneSlow].busy > 0 || s.ps == nil || !s.haveInbox {
		return false
	}
	if s.runsNow {
		return true
	}
	for _, cb := range s.chatBots {
		if s.chatsNow[cb.id] && !now.Before(s.chatNext(cb.id, cb.name)) {
			return true
		}
	}
	return false
}

// What the safety net's next slot reads.
const (
	slotNone = iota
	slotStatus
	slotInbox
	slotSlow
)

// slotDue says since when each part is due for the safety net (ok false:
// not at all, or its lane is busy).
func (s *Source) slotDue(kind int) (time.Time, bool) {
	switch kind {
	case slotStatus:
		if s.lane[laneStatus].busy > 0 {
			return time.Time{}, false
		}
		at := s.lastStatus.Add(2 * s.slot())
		if w := s.lastWide.Add(2 * s.slot()); w.Before(at) {
			at = w
		}
		return at, true
	case slotInbox:
		if s.lane[laneInbox].busy > 0 {
			return time.Time{}, false
		}
		return s.lastInbox.Add(2 * s.slot()), true
	case slotSlow:
		if s.lane[laneSlow].busy > 0 {
			return time.Time{}, false
		}
		return s.slowNext()
	}
	return time.Time{}, false
}

// nextSlot picks the most overdue part for the slot, if the slot is free,
// and says since when it is due. Parts whose lane is busy wait.
func (s *Source) nextSlot(now time.Time) (int, time.Time) {
	if now.Sub(s.lastSlot) < s.slot() {
		return slotNone, time.Time{}
	}
	best, bestAt := slotNone, time.Time{}
	for _, kind := range []int{slotStatus, slotInbox, slotSlow} {
		at, ok := s.slotDue(kind)
		if ok && !at.After(now) && (best == slotNone || at.Before(bestAt)) {
			best, bestAt = kind, at
		}
	}
	return best, bestAt
}

// slotAt is when the safety net's next slot will read something (zero:
// nothing to read while every lane is busy).
func (s *Source) slotAt(now time.Time) time.Time {
	var first time.Time
	for _, kind := range []int{slotStatus, slotInbox, slotSlow} {
		if at, ok := s.slotDue(kind); ok && (first.IsZero() || at.Before(first)) {
			first = at
		}
	}
	if first.IsZero() {
		return first
	}
	if open := s.lastSlot.Add(s.slot()); open.After(first) {
		first = open
	}
	return first
}

// slowNext is when the earliest slow command is due: the automations list,
// a wanted run history, a bot's chats, the bot list.
func (s *Source) slowNext() (time.Time, bool) {
	var at time.Time
	ok := false
	take := func(t time.Time) {
		if !ok || t.Before(at) {
			at, ok = t, true
		}
	}
	if sc := s.sched["automations"]; sc == nil {
		take(time.Time{})
	} else {
		take(sc.next)
	}
	if !s.runsWanted.IsZero() {
		take(s.runsWanted)
	}
	for _, cb := range s.chatBots {
		take(s.chatNext(cb.id, cb.name))
	}
	if s.needRoster() {
		take(s.schedNext("bot list"))
	}
	return at, ok
}

// needRoster: worktree ps does not list Orca's bots, so the bot list is
// read (every rosterEvery).
func (s *Source) needRoster() bool {
	return s.ps != nil && len(s.ps.OtherBots) == 0
}

// schedNext is when a secondary command is due (zero: now).
func (s *Source) schedNext(key string) time.Time {
	if sc := s.sched[key]; sc != nil {
		return sc.next
	}
	return time.Time{}
}
