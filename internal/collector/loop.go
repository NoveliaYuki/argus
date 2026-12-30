package collector

import (
	"context"
	"sync"
	"time"

	"agentmonitor/internal/source"
)

// Run reads the source while subscribers exist, until ctx ends. It always
// returns nil after ctx ends. A source.Trigger source is read when it says
// something changed; any other source on a fixed interval.
func (c *Collector) Run(ctx context.Context) error {
	trig, _ := c.opts.Source.(source.Trigger)
	for {
		for c.Subscribers() == 0 {
			select {
			case <-ctx.Done():
				return nil
			case <-c.wake:
			}
		}
		if trig != nil {
			if !c.runTriggered(ctx, trig) {
				return nil
			}
			continue
		}
		if !c.runTimed(ctx) {
			return nil
		}
	}
}

// runTimed takes one reading of a source read on an interval and waits for
// the next. It returns false when ctx ended.
func (c *Collector) runTimed(ctx context.Context) bool {
	// Never read more often than four times per interval, even when
	// browsers connect in a burst.
	c.mu.Lock()
	gap := c.Interval()/4 - c.opts.Now().Sub(c.lastAttempt)
	c.mu.Unlock()
	if gap > 0 && !sleep(ctx, gap) {
		return false
	}
	delay := c.tick(ctx)
	timer := time.NewTimer(delay)
	select {
	case <-ctx.Done():
		timer.Stop()
		return false
	case <-timer.C:
	case <-c.wake: // a new subscriber: read again soon
		timer.Stop()
	}
	return true
}

// ended is how a reading of a triggered source went.
type ended struct {
	failed bool
	delay  time.Duration
}

// triggered is the state of serving a source.Trigger.
type triggered struct {
	c     *Collector
	ctx   context.Context
	trig  source.Trigger
	nudge chan struct{} // the source says something changed
	// Every reading sends once on planned (when it has decided what to
	// read and lets others run, or when it ends) and once on done.
	planned           chan struct{}
	done              chan ended
	running, planning int
	alone             bool // a first or resume reading runs: start nothing else
	retry             bool // read without asking the source (the first reading, a retry)
	notBefore         time.Time
}

// runTriggered serves a source.Trigger while anybody watches. It starts the
// source's watch (Trigger.Watch) before anything is read, reads at once,
// and then reads whenever the source says a reading is worth taking: as
// soon as it is told of a change, or at the time the source asked to be
// asked again. Each reading runs on its own goroutine, so that a reading of
// one part of the source never waits for one of another part (they meet
// only in the short steps tick keeps in order); the first reading, and the
// first after a pause, run alone. After a failed reading the next waits
// for the back-off. In between it only keeps the heartbeat going. It
// returns false when ctx ended, true when the last subscriber left; either
// way the watch has stopped and every reading it started has ended.
func (c *Collector) runTriggered(ctx context.Context, trig source.Trigger) bool {
	t := &triggered{c: c, ctx: ctx, trig: trig, nudge: make(chan struct{}, 1),
		planned: make(chan struct{}, 64), done: make(chan ended, 64), retry: true}
	stop := trig.Watch(func() {
		select {
		case t.nudge <- struct{}{}:
		default:
		}
	})
	defer func() {
		stop()
		t.drain()
	}()
	timer := time.NewTimer(time.Hour)
	defer timer.Stop()
	for c.Subscribers() > 0 {
		now := c.opts.Now()
		next, watched := t.look(now)
		if !watched {
			break
		}
		c.beat(now)
		timer.Reset(t.sleepFor(now, next))
		if !t.wait(timer) {
			return false
		}
	}
	return true
}

// start runs one reading on its own goroutine.
func (t *triggered) start(exclusive bool) {
	t.running++
	t.planning++
	t.alone = exclusive
	go func() {
		var once sync.Once
		mark := func() { once.Do(func() { t.planned <- struct{}{} }) }
		delay, failed := t.c.reading(t.ctx, mark)
		mark()
		t.done <- ended{failed: failed, delay: delay}
	}()
}

// drain waits for every reading that was started.
func (t *triggered) drain() {
	for t.running > 0 || t.planning > 0 {
		select {
		case <-t.planned:
			t.planning--
		case <-t.done:
			t.running--
		}
	}
}

// look starts a reading when one is worth taking. It returns when the source
// asked to be asked again (zero for no time), and false when the last page
// has left.
func (t *triggered) look(now time.Time) (next time.Time, watched bool) {
	c := t.c
	// A changed configuration file (looked at as cheaply as the data files)
	// is applied by a reading at once.
	c.checkSettings()
	c.mu.Lock()
	if len(c.subs) == 0 {
		// The last page left since the loop's check: its leaving marks the
		// next reading as a resume, and nothing may be read for nobody.
		c.mu.Unlock()
		return next, false
	}
	reload := c.snapDue
	// The starting picture, or everything since a pause, is read at once and
	// alone: one reading that takes it all.
	first := !c.primed || c.unwatched
	exclusive := first || now.Sub(c.updatedAt) > c.quietLocked()
	c.mu.Unlock()
	if t.alone || t.planning > 0 || now.Before(t.notBefore) || (exclusive && t.running > 0) {
		return next, true
	}
	want := first || t.retry || reload
	if !want {
		want, next = t.trig.Due(now)
	}
	if want {
		t.start(exclusive)
		t.retry = false
	}
	return next, true
}

// sleepFor is how long to sleep until the next thing to do: the heartbeat,
// the source's own time or the retry of a failed reading.
func (t *triggered) sleepFor(now, next time.Time) time.Duration {
	t.c.mu.Lock()
	wakeAt := t.c.lastBeat.Add(t.c.opts.Heartbeat)
	t.c.mu.Unlock()
	if next.After(now) && next.Before(wakeAt) {
		wakeAt = next
	}
	if t.retry && t.notBefore.After(now) && t.notBefore.Before(wakeAt) {
		wakeAt = t.notBefore
	}
	return max(wakeAt.Sub(now), time.Millisecond)
}

// wait sleeps until the timer, a notification, a reading's progress or a
// page that came or went. It returns false when ctx ended.
func (t *triggered) wait(timer *time.Timer) bool {
	select {
	case <-t.ctx.Done():
		return false
	case <-t.nudge:
	case <-t.planned:
		t.planning--
	case e := <-t.done:
		t.finished(e)
	case <-timer.C:
	case <-t.c.wake:
	}
	if !timer.Stop() {
		select {
		case <-timer.C:
		default:
		}
	}
	return true
}

// finished counts a reading that ended and notes whether to try again.
func (t *triggered) finished(e ended) {
	t.running--
	if t.alone && t.running == 0 {
		t.alone = false
	}
	if e.failed {
		t.retry, t.notBefore = true, t.c.opts.Now().Add(e.delay)
	} else if t.running == 0 {
		t.retry, t.notBefore = false, time.Time{}
	}
}

// quietLocked is how long without a good reading counts as a pause.
func (c *Collector) quietLocked() time.Duration {
	if _, ok := c.opts.Source.(source.Trigger); ok {
		return 2 * c.Interval()
	}
	return BackfillGap * c.Interval()
}

// beat sends the heartbeat between readings, so that an open page knows
// the stream is alive while nothing changes.
func (c *Collector) beat(now time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.subs) == 0 || now.Sub(c.lastBeat) < c.opts.Heartbeat {
		return
	}
	c.lastBeat = now
	c.broadcastLocked(c.encode(EventHeartbeat, c.heartbeatLocked(now)))
	c.pushesLocked(nil)
}

func sleep(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}
