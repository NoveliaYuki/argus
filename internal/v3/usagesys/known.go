package usagesys

// GET /api/v3/system and GET /api/v3/usage answer with what is known: a page
// does not wait for the commands where its view was read before.

import (
	"context"
	"reflect"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"agentmonitor/internal/runlimit"
)

// numbered is a view that knows which reading it is.
type numbered interface{ number() int64 }

// known is a view that is answered with what was read before. readings numbers
// its readings; told is the last one the pages were told of; asked is when GET
// asked for it last.
type known[T numbered] struct {
	cached[T]
	readings, told, asked atomic.Int64
}

// held gives the newest reading there is at once, as shown gives it; where it
// may be out of date, anew reads beside the answer (see readOn). has is false
// before the first reading. It is what GET asks, and notes when.
func (k *known[T]) held(now time.Time, ttl time.Duration, shown func(T) T, anew func() T, differs func(a, b T) bool, tell func()) (v T, has bool) {
	k.asked.Store(now.UnixNano())
	v, current, has := k.newest(now, ttl)
	if !has {
		return v, false
	}
	v = shown(v)
	if !current {
		go k.readOn(v, anew, differs, tell)
	}
	return v, true
}

// readOn reads again behind an answer that was given, and has the pages told
// where it reads otherwise: once for a reading, however many asked.
func (k *known[T]) readOn(given T, anew func() T, differs func(a, b T) bool, tell func()) {
	v := anew()
	if !differs(given, v) || k.told.Swap(v.number()) == v.number() {
		return
	}
	if tell != nil {
		tell()
	}
}

const (
	// A work feed read longer ago than feedOld would be called stale by the
	// page, so a new reading of it is waited for, at most feedWait. A younger
	// one goes out as it is held.
	feedOld  = 30 * time.Second
	feedWait = 500 * time.Millisecond
	// passDrift is how far the end of a pass may seem to move between two
	// readings that count in whole seconds.
	passDrift = 2 * time.Second
	// followedFor is how long after a question a view counts as followed: an
	// open page asks at least every minute.
	followedFor = 75 * time.Second
)

// shownSystem is the answer of GET /api/v3/system. What was read already goes
// out at once; where it may be out of date it is read again beside the answer,
// and the pages are told if that changes what they were given. Before the first
// reading the answer waits for one.
func (s *Service) shownSystem(ctx context.Context) SystemView {
	if s.o.Demo || s.run == nil {
		return s.System(ctx)
	}
	now := s.now()
	v, has := s.system.held(now, s.o.TTL, func(v SystemView) SystemView {
		v = v.asOf(now)
		v.Feed = s.heldFeed(ctx)
		return v
	}, func() SystemView { return s.readSystem(context.WithoutCancel(ctx), s.now()) }, differs, s.o.Changed)
	if !has {
		return s.System(ctx)
	}
	// Only the first answer of the failures report is waited for.
	return s.counted(func() SystemView { return v }, s.last.Load() == nil)
}

// shownUsage is the answer of GET /api/v3/usage, given as the System view's is.
// Of the report of the week's jobs only the first answer is waited for.
func (s *Service) shownUsage(ctx context.Context) UsageView {
	if s.o.Demo || s.run == nil {
		return s.Usage(ctx)
	}
	now := s.now()
	shared := context.WithoutCancel(ctx)
	v, has := s.usage.held(now, s.o.TTL, func(v UsageView) UsageView { return v },
		func() UsageView { return s.readUsage(shared, s.now(), nil) }, usageDiffers, s.o.UsageChanged)
	if !has {
		return s.Usage(ctx)
	}
	s.addJobs(&v, s.askJobs(shared, now, s.lastJobs.Load() == nil))
	return v
}

// usageDiffers tells whether two readings of the usage view say something else,
// the clock aside.
func usageDiffers(a, b UsageView) bool {
	a.GeneratedAt, a.seq, b.GeneratedAt, b.seq = "", 0, "", 0
	return !reflect.DeepEqual(a, b)
}

// Warm makes the first reading of the System page's data, of the failures
// report and of the Usage page's data, so that the first page finds them; one
// that was made or is going serves. It returns when they are read.
func (s *Service) Warm() {
	if s.o.Demo || s.run == nil {
		return
	}
	s.readSystem(context.Background(), s.now())
	// After it, so that not all the places for commands are taken at once.
	s.Failures()
	// The Usage page's last, also with a place left free: two of its commands at
	// a time, and the report of the week's jobs after them.
	s.readUsage(context.Background(), s.now(), make(chan struct{}, runlimit.Most-1))
	s.readJobs(context.Background(), s.now())
}

// SystemFileChanged is InvalidateSystemAt for a watched file, called before
// the pages are told of it: the System view and the failures report are read
// first, as readFirst says.
func (s *Service) SystemFileChanged(at time.Time) {
	s.InvalidateSystemAt(at)
	s.readFirst(&s.system.asked,
		func() { s.readSystem(context.Background(), s.now()) },
		func() { s.Failures() })
}

// UsageFileChanged is InvalidateUsage for a watched file, as SystemFileChanged
// is for the System view: the Usage view and the report of the week's jobs,
// where the kept one is old, are read first.
func (s *Service) UsageFileChanged(at time.Time) {
	s.invalidateUsageAt(at)
	s.readFirst(&s.usage.asked,
		func() { s.readUsage(context.Background(), s.now(), nil) },
		func() { <-s.askJobs(context.Background(), s.now(), false).came })
}

// readFirst reads a view and the report beside it for a change the pages are
// about to be told of, while a page follows the view (asked is when GET asked
// for it last), so that the page's one question finds them. A reading slower
// than Options.ReportWait does not hold the word to the pages back: they hear
// of it again when it comes.
func (s *Service) readFirst(asked *atomic.Int64, view, report func()) {
	if s.o.Demo || s.run == nil || s.now().Sub(time.Unix(0, asked.Load())) > followedFor {
		return
	}
	bound := s.after(s.o.ReportWait)
	came := make(chan struct{})
	go func() {
		var beside sync.WaitGroup
		beside.Add(1)
		go func() { defer beside.Done(); report() }()
		view()
		beside.Wait()
		close(came)
	}()
	select {
	case <-came:
	case <-bound:
	}
}

// asOf is the view with its ages and countdowns as they are at now: the page
// counts them from the moment it gets them. GeneratedAt stays the reading's.
func (v SystemView) asOf(now time.Time) SystemView {
	v.Cadences = slices.Clone(v.Cadences)
	for i := range v.Cadences {
		v.Cadences[i].ageAt(now)
	}
	passed := max(0, int64(now.Sub(v.vaultAt)/time.Second))
	v.Vault.Passes = slices.Clone(v.Vault.Passes)
	for i := range v.Vault.Passes {
		p := &v.Vault.Passes[i]
		p.ExpiresIn = max(min(p.ExpiresIn, 0), p.ExpiresIn-passed)
	}
	v.vaultAt = v.vaultAt.Add(time.Duration(passed) * time.Second)
	return v
}

// differs tells whether two readings say something else, the clock aside.
func differs(a, b SystemView) bool {
	if len(a.Vault.Passes) == len(b.Vault.Passes) {
		for i, p := range a.Vault.Passes {
			end := a.vaultAt.Add(time.Duration(p.ExpiresIn) * time.Second)
			other := b.vaultAt.Add(time.Duration(b.Vault.Passes[i].ExpiresIn) * time.Second)
			if end.Sub(other).Abs() > passDrift {
				return true
			}
		}
	}
	return !reflect.DeepEqual(a.unclocked(), b.unclocked())
}

// unclocked is the view without what only the clock moves.
func (v SystemView) unclocked() SystemView {
	v.GeneratedAt, v.Feed, v.vaultAt, v.seq = "", Feed{}, time.Time{}, 0
	v.Cadences = slices.Clone(v.Cadences)
	for i := range v.Cadences {
		v.Cadences[i].AgeS = nil
	}
	v.Vault.Passes = slices.Clone(v.Vault.Passes)
	for i := range v.Vault.Passes {
		v.Vault.Passes[i].ExpiresIn = 0
	}
	return v
}

// heldFeed is the feed as it is held, without waiting for a reading of it,
// except where what is held is old.
func (s *Service) heldFeed(ctx context.Context) Feed {
	if s.o.Feed == nil {
		return Feed{}
	}
	// A request that has ended takes what is there, and still has the feed read.
	ended, end := context.WithCancel(ctx)
	end()
	f := feedOf(s.o.Feed(ended))
	if f.FreshS == nil || *f.FreshS <= feedOld.Seconds() {
		return f
	}
	ctx, cancel := context.WithTimeout(ctx, feedWait)
	defer cancel()
	return feedOf(s.o.Feed(ctx))
}
