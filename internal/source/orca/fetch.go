package orca

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/trace"
)

// Running the commands of a plan and keeping their answers.

// run runs one allowed orca command with its own timeout. Anything outside
// the allowlist is refused before a process is started.
func (s *Source) run(ctx context.Context, args []string) ([]byte, error) {
	if err := Allowed(args); err != nil {
		return nil, err
	}
	what := "orca " + strings.Join(args[:2], " ")
	cctx, cancel := context.WithTimeout(ctx, s.timeout)
	defer cancel()
	trace.MarkOf("3 source read start", what)
	out, err := s.runner.Run(cctx, s.program, args)
	trace.MarkOf("4 source read end", what)
	if err == nil {
		return out, nil
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if errors.Is(err, errNotFound) {
		return nil, err
	}
	if cctx.Err() != nil || errors.Is(err, context.DeadlineExceeded) {
		return nil, &timeoutError{what: what, after: s.timeout}
	}
	return nil, fmt.Errorf("%s failed: %v", what, err)
}

// runInto runs a command and decodes its result.
func (s *Source) runInto(ctx context.Context, args []string, v any) error {
	out, err := s.run(ctx, args)
	if err != nil {
		return err
	}
	if err := decode(out, v); err != nil {
		return fmt.Errorf("orca %s: %v", strings.Join(args[:2], " "), err)
	}
	return nil
}

// healthy reports whether a secondary command's last run (if any) did not
// fail: a failing one waits for its back-off even when a change calls for
// it.
func (s *Source) healthy(key string) bool {
	sc := s.sched[key]
	return sc == nil || sc.failures == 0
}

// due reports whether a secondary command may run now.
func (s *Source) due(key string, now time.Time) bool {
	sc := s.sched[key]
	return sc == nil || !now.Before(sc.next)
}

// done records the outcome of a secondary command: on success it runs again
// after every, on failure after a doubling back-off.
func (s *Source) done(key string, now time.Time, every time.Duration, err error) {
	s.doneRetry(key, now, every, retryFirst, err)
}

// doneRetry is done with the back-off's first wait.
func (s *Source) doneRetry(key string, now time.Time, every, first time.Duration, err error) {
	sc := s.sched[key]
	if sc == nil {
		sc = &schedule{}
		s.sched[key] = sc
	}
	if err == nil {
		sc.failures = 0
		sc.next = now.Add(every)
		return
	}
	sc.failures++
	wait := first
	for i := 1; i < sc.failures && wait < retryMax; i++ {
		wait *= 2
	}
	if wait > retryMax {
		wait = retryMax
	}
	sc.next = now.Add(wait)
}

// roomFor reports whether the reading's deadline leaves time for one more
// secondary command.
func (s *Source) roomFor(ctx context.Context) bool {
	if ctx.Err() != nil {
		return false
	}
	dl, ok := ctx.Deadline()
	return !ok || time.Until(dl) > s.timeout+time.Second
}

// fetched is what a reading's essential commands answered.
type fetched struct {
	ps       *psResult
	psErr    error
	inbox    *inboxResult
	inboxErr error
}

// fetch runs the essential commands of a plan (the status and the inbox),
// side by side when there are both. It holds no lock of the source except
// a lane's own while that lane runs.
func (s *Source) fetch(ctx context.Context, p readPlan) fetched {
	var f fetched
	status := func() {
		var r psResult
		if f.psErr = s.runInto(ctx, argsWorktreePS(p.window), &r); f.psErr == nil {
			f.ps = &r
		}
	}
	inbox := func() {
		var r inboxResult
		if f.inboxErr = s.runInto(ctx, argsInbox(p.limit), &r); f.inboxErr == nil {
			f.inbox = &r
		}
	}
	switch {
	case p.status && p.inbox:
		var wg sync.WaitGroup
		wg.Add(1)
		go func() {
			defer wg.Done()
			inbox()
		}()
		status()
		wg.Wait()
	case p.status:
		status()
	case p.inbox:
		inbox()
	}
	return f
}

// keep takes in the answers of the essential commands. An answer that
// comes after the answer of a newer reading of its lane (two ran side by
// side, see LaneOverlap) is old news and dropped, its failure too. It
// returns the plan as far as it was kept, so that the reading does not
// count a dropped status as read.
func (s *Source) keep(p readPlan, f *fetched, now time.Time) readPlan {
	p.status = p.status && !now.Before(s.lane[laneStatus].newest)
	p.inbox = p.inbox && !now.Before(s.lane[laneInbox].newest)
	if p.status {
		s.lane[laneStatus].newest = now
	}
	if p.inbox {
		s.lane[laneInbox].newest = now
	}
	if p.status {
		s.keepStatus(p, f, now)
	}
	if p.inbox {
		s.keepInbox(p, f, now)
	}
	return p
}

func (s *Source) keepStatus(p readPlan, f *fetched, now time.Time) {
	s.note(partWorkspaces, "worktree ps", now, f.psErr)
	s.lane[laneStatus].failed = f.psErr
	if f.psErr != nil {
		s.pend[partStatus] = true
		return
	}
	if p.wide || s.ps == nil {
		s.ps, s.lastWide = f.ps, later(s.lastWide, now)
	} else {
		s.ps = mergePS(s.ps, f.ps)
	}
	s.lastStatus = later(s.lastStatus, now)
}

func (s *Source) keepInbox(p readPlan, f *fetched, now time.Time) {
	s.note(partMail, "inbox", now, f.inboxErr)
	s.lane[laneInbox].failed = f.inboxErr
	if f.inboxErr != nil {
		s.pend[partInbox] = true
		return
	}
	first := !s.haveInbox
	known := s.mergeInbox(f.inbox.Messages, now)
	s.haveInbox = true
	switch {
	case p.limit >= InboxLimit:
		s.inboxGap = false
	case len(f.inbox.Messages) >= p.limit && known == 0:
		// None of the newest few was known: more may have come at once
		// than were read. The newest InboxLimit are read next, at once.
		s.inboxGap = true
		s.pend[partInbox] = true
	}
	if (first || p.both) && p.status {
		// The reading took both: from now on the safety net reads the
		// inbox and the full status by turns (a reading every slot, never
		// two slots without one).
		s.lastInbox = now.Add(-s.slot())
		s.lastSlot = now
		return
	}
	s.lastInbox = later(s.lastInbox, now)
}

// failure is the error of an essential part whose last command failed.
func (s *Source) failure() error {
	if err := s.lane[laneStatus].failed; err != nil {
		return err
	}
	return s.lane[laneInbox].failed
}

func later(a, b time.Time) time.Time {
	if b.After(a) {
		return b
	}
	return a
}

// fetchSlow runs the slow lane's commands of a plan: the bot list (when
// worktree ps does not list the bots), then the scheduled jobs, then the
// chats not read yet since the start, side by side (p.unread), then other
// due chats. It holds the source's lock only to decide and to keep
// answers.
func (s *Source) fetchSlow(ctx context.Context, p readPlan, ix *index, cfg *config.Config, idents map[string]identity, now time.Time) {
	if p.roster && s.roomFor(ctx) {
		var bl botListResult
		err := s.runInto(ctx, argsBotList(), &bl)
		s.mu.Lock()
		if err == nil {
			s.roster, s.haveRoster = bl.Bots, true
			// The bots it names have chats to read, in this reading.
			var known map[string]bool
			var orcaName map[string]string
			ix, known, orcaName = s.whoIsWho(cfg, idents)
			s.noteChatBots(cfg, known, orcaName)
		}
		s.done("bot list", now, s.slowEvery(rosterEvery), err)
		s.note(partRoster, "bot list", now, err)
		s.mu.Unlock()
		if p.slowOne {
			return // the slot's one command
		}
	}
	budget := p.jobs
	s.fetchJobs(ctx, p, ix, now, &budget)
	if p.listNow {
		// Published at once; the run histories and chats it calls for get
		// the next reading.
		return
	}
	if p.unread {
		// After the run histories: a run they found ended asks for its
		// bot's chats (chatsNow), which this answers in the same reading.
		ran, due := s.readUnread(ctx, now)
		s.mu.Lock()
		s.wantChats = false
		if ran == 0 && due > 0 {
			// No time was left in the reading for a single one.
			s.startupWait = now.Add(s.slot())
		}
		s.mu.Unlock()
	}
	chats := p.chats
	if p.slowOne && budget > 0 {
		chats = 1 // no job command was due: the slot reads a chat
	}
	if chats > 0 {
		s.readChats(ctx, chats, now)
		s.mu.Lock()
		s.wantChats = false
		s.mu.Unlock()
	}
}
