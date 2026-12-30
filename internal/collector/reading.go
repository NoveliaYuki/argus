package collector

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
	"agentmonitor/internal/redact"
	"agentmonitor/internal/source"
)

// tick takes one reading and publishes the result. It returns the delay
// until the next reading (longer after failures).
func (c *Collector) tick(ctx context.Context) time.Duration {
	delay, _ := c.reading(ctx, nil)
	return delay
}

// turn is one reading's hold of tickMu.
type turn struct {
	mu      *sync.Mutex
	held    bool
	planned func() // told before the lock is let go (nil: nobody to tell)
}

// outside runs f without the lock, so that other readings may proceed.
func (t *turn) outside(f func()) {
	if t.planned != nil {
		t.planned()
	}
	t.held = false
	t.mu.Unlock()
	defer func() {
		t.mu.Lock()
		t.held = true
	}()
	f()
}

func (t *turn) end() {
	if t.held {
		t.mu.Unlock()
	}
}

// attempt is what a reading knows before it reads the source.
type attempt struct {
	cfg     *config.Config
	now     time.Time
	mode    readMode
	watched bool
	// unwatched: the last page had left since the last good reading.
	unwatched bool
}

// reading takes one reading and publishes the result, one reading at a
// time (tickMu), except while the source runs its slow part outside
// (source.Request.Outside): then planned is called and other readings may
// proceed. So observations are applied in the order the source put them
// together. It returns the delay until the next reading (longer after
// failures) and whether this one failed.
func (c *Collector) reading(ctx context.Context, planned func()) (time.Duration, bool) {
	c.tickMu.Lock()
	t := &turn{mu: &c.tickMu, held: true, planned: planned}
	defer t.end()

	c.checkSettings()
	a := c.begin()
	if a.watched && c.opts.Weather != nil {
		c.opts.Weather.Poke(ctx)
	}

	obs, err := c.read(ctx, source.Request{Now: a.now, Config: a.cfg, Resume: a.mode == modeResume, Outside: t.outside})

	c.mu.Lock()
	defer c.mu.Unlock()
	// Readings that overlapped are applied in the order of their
	// observations, which need not be the order they started in: the
	// picture's time never goes back.
	now := a.now
	if now.Before(c.updatedAt) {
		now = c.updatedAt
	}
	if err != nil {
		c.unwatched = c.unwatched || a.unwatched
		return c.failedLocked(err, now), true
	}
	c.succeededLocked(a, obs, now)
	return c.Interval(), false
}

// begin counts a reading and decides how its result is folded in.
func (c *Collector) begin() attempt {
	c.mu.Lock()
	defer c.mu.Unlock()
	a := attempt{cfg: c.cfg, now: c.opts.Now(), mode: modeLive, watched: len(c.subs) > 0, unwatched: c.unwatched}
	c.lastAttempt = a.now
	c.reads++
	// After a pause (nobody watched, or the source was down for a while)
	// the changes since the previous good reading were not followed: this
	// reading must find them all, and they become events dated by the
	// source's own times. The very first reading is the starting picture.
	// A page leaving while this reading runs marks the next one again.
	c.unwatched = false
	quiet := c.quietLocked()
	switch {
	case !c.primed:
		a.mode = modeFirst
	case a.unwatched || a.now.Sub(c.updatedAt) > quiet:
		a.mode = modeResume
	}
	return a
}

// failedLocked publishes a failed reading over the last good picture and
// returns how long to wait before the next.
func (c *Collector) failedLocked(err error, now time.Time) time.Duration {
	c.failures++
	if c.failures == 1 {
		c.opts.Log.Printf("data source %s: %v (keeping the last good picture, retrying)", c.opts.Source.Name(), err)
	}
	backoff := c.backoff()
	c.delayed = true
	c.notices["delayed"] = model.Notice{ID: "delayed", Level: "warn", Text: redact.Line(fmt.Sprintf(
		"Data delayed: %s. Showing the last good picture; trying again in %s.", plainError(err), roundSeconds(backoff)), 200)}
	c.noteSourcesLocked(err, now)
	c.publishLocked(now, nil)
	return backoff
}

// backoff doubles the interval for every failure after the first, up to the
// longest wait.
func (c *Collector) backoff() time.Duration {
	d := c.Interval()
	for i := 1; i < c.failures && d < c.opts.MaxBackoff; i++ {
		d *= 2
	}
	return min(d, c.opts.MaxBackoff)
}

// succeededLocked folds a good reading into the picture and publishes it.
func (c *Collector) succeededLocked(a attempt, obs *model.Observation, now time.Time) {
	if c.failures > 0 {
		c.opts.Log.Printf("data source %s is back after %d failed readings", c.opts.Source.Name(), c.failures)
	}
	c.failures = 0
	c.delayed = false
	delete(c.notices, "delayed")
	prevGood := c.updatedAt
	c.updatedAt = now
	c.resuming = false
	c.noteSourcesLocked(nil, now)
	events := c.applyLocked(a.cfg, obs, now, prevGood, a.mode)
	c.publishLocked(now, events)
}

func roundSeconds(d time.Duration) string {
	return fmt.Sprintf("%ds", int((d+time.Second/2)/time.Second))
}

func plainError(err error) string {
	switch {
	case errors.Is(err, context.DeadlineExceeded):
		return "the data source did not answer in time"
	case errors.Is(err, context.Canceled):
		return "the reading was cancelled"
	}
	s := strings.TrimSuffix(err.Error(), ".")
	if s == "" {
		return "the data source failed"
	}
	return s
}

// read calls the source with a timeout and turns panics into errors.
func (c *Collector) read(ctx context.Context, req source.Request) (obs *model.Observation, err error) {
	ctx, cancel := context.WithTimeout(ctx, c.opts.ReadTimeout)
	defer cancel()
	defer func() {
		if r := recover(); r != nil {
			obs, err = nil, fmt.Errorf("the data source failed unexpectedly (%v)", r)
		}
	}()
	obs, err = c.opts.Source.Read(ctx, req)
	if err == nil && obs == nil {
		err = errors.New("the data source returned nothing")
	}
	return obs, err
}
