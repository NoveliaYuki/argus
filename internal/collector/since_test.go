package collector

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/model"
)

// "Since" must count from real work: an idle bot from the end of its last
// real turn (or its last chat or mail), never from a bookkeeping update; a
// working bot from the start of its current running streak.

func sinceOf(t *testing.T, c *Collector, id string) (string, time.Time) {
	t.Helper()
	st := c.Snapshot(context.Background()).State.Status[id]
	if st.Since == nil {
		return st.State, time.Time{}
	}
	return st.State, *st.Since
}

func TestIdleSinceIgnoresBareUpdates(t *testing.T) {
	c, src, _ := newTest(t)
	now := start
	src.set(func(o *model.Observation) {
		// A home session whose update time moved 21 hours ago without any
		// work; its last turn (and the bot's last real one) ended long
		// before.
		o.Bots["dev"] = model.BotObservation{Known: true, Sessions: []model.Session{
			{ID: "home", Started: now.Add(-44 * time.Hour), Updated: now.Add(-21 * time.Hour), Ended: now.Add(-44 * time.Hour)},
			{ID: "work", Started: now.Add(-42 * time.Hour), Updated: now.Add(-42 * time.Hour), Ended: now.Add(-42 * time.Hour)},
		}}
		// The last chat activity (an automation run, a mail-started chat)
		// is newer than every listed session.
		o.Bots["rev"] = model.BotObservation{Known: true, LastActive: now.Add(-25 * time.Hour), Sessions: []model.Session{
			{ID: "old", Started: now.Add(-36 * time.Hour), Updated: now.Add(-3 * time.Hour), Ended: now.Add(-36 * time.Hour)},
		}}
		// A source that cannot tell when a turn ended: its update time is
		// the best guess.
		o.Bots["lead"] = model.BotObservation{Known: true, Sessions: []model.Session{
			{ID: "plain", Updated: now.Add(-90 * time.Minute)},
		}}
	})
	c.tick(context.Background())
	if st, s := sinceOf(t, c, "dev"); st != model.StateSleeping || !s.Equal(now.Add(-42*time.Hour)) {
		t.Errorf("dev: %s since %v, want sleeping since the last real turn 42h ago", st, now.Sub(s))
	}
	if st, s := sinceOf(t, c, "rev"); st != model.StateSleeping || !s.Equal(now.Add(-25*time.Hour)) {
		t.Errorf("rev: %s since %v, want sleeping since its last chat 25h ago", st, now.Sub(s))
	}
	if st, s := sinceOf(t, c, "lead"); st != model.StateSleeping || !s.Equal(now.Add(-90*time.Minute)) {
		t.Errorf("lead: %s since %v", st, now.Sub(s))
	}
}

func TestWorkingSinceIsTheRunningStreak(t *testing.T) {
	c, src, clk := newTest(t)
	t0 := start
	at := func(d time.Duration) time.Time { return t0.Add(d) }
	sec := time.Second
	// Readings two seconds apart, as while a page watches.
	step := func(d time.Duration, sessions ...model.Session) {
		clk.Add(d)
		src.set(func(o *model.Observation) {
			o.Bots["dev"] = model.BotObservation{Known: true, LastActive: t0.Add(-time.Hour), Sessions: sessions}
		})
		c.tick(context.Background())
	}
	// A turn starts five minutes before the first look.
	step(0, model.Session{ID: "a", Running: true, Started: at(-5 * time.Minute), Updated: t0})
	if st, s := sinceOf(t, c, "dev"); st != model.StateWorking || !s.Equal(at(-5*time.Minute)) {
		t.Fatalf("first look: %s since %v", st, s)
	}
	// Another session takes over while the first ends: still the same
	// streak.
	step(2*sec,
		model.Session{ID: "a", Started: at(sec), Updated: at(sec), Ended: at(sec)},
		model.Session{ID: "b", Running: true, Started: at(sec / 2), Updated: at(2 * sec)})
	if st, s := sinceOf(t, c, "dev"); st != model.StateWorking || !s.Equal(at(-5*time.Minute)) {
		t.Fatalf("handover: %s since %v, want the streak's start", st, s)
	}
	// A next turn of the same session right after the last one.
	step(2*sec, model.Session{ID: "b", Running: true, Started: at(3500 * time.Millisecond), Updated: at(4 * sec)})
	if _, s := sinceOf(t, c, "dev"); !s.Equal(at(-5 * time.Minute)) {
		t.Fatalf("next turn: since %v, want the streak's start", s)
	}
	// The streak ends: idle since the last turn ended.
	step(2*sec, model.Session{ID: "b", Started: at(5 * sec), Updated: at(5 * sec), Ended: at(5 * sec)})
	if st, s := sinceOf(t, c, "dev"); st != model.StateSleeping || !s.Equal(at(5*sec)) {
		t.Fatalf("after the streak: %s since %v", st, s)
	}
	// A new streak starts fresh.
	step(2*sec, model.Session{ID: "c", Running: true, Started: at(7 * sec), Updated: at(7 * sec)})
	if st, s := sinceOf(t, c, "dev"); st != model.StateWorking || !s.Equal(at(7*sec)) {
		t.Fatalf("new streak: %s since %v", st, s)
	}
	// Nobody watched for ten minutes; now a turn runs that began a minute
	// ago. Whether the bot worked all along is unknown: the streak counts
	// from what the source says, not from before the pause.
	step(10*time.Minute, model.Session{ID: "d", Running: true, Started: at(9 * time.Minute), Updated: at(10 * time.Minute)})
	if st, s := sinceOf(t, c, "dev"); st != model.StateWorking || !s.Equal(at(9*time.Minute)) {
		t.Fatalf("after a pause: %s since %v, want the running turn's start", st, s)
	}
}

func TestSinceNeverMadeUp(t *testing.T) {
	// A time nothing tells is never the time the program or the page first
	// saw the bot: "since" is null, and the state says why.
	c, src, clk := newTest(t)
	now := start
	statusOf := func(id string) model.BotStatus {
		t.Helper()
		return c.Snapshot(context.Background()).State.Status[id]
	}
	src.set(func(o *model.Observation) {
		// Its chats were not read yet: the turn listed ended 43 hours ago,
		// but a newer chat (a scheduled run's own) may exist.
		o.Bots["dev"] = model.BotObservation{Known: true, LastActivePending: true, Sessions: []model.Session{
			{ID: "old", Started: now.Add(-43 * time.Hour), Updated: now.Add(-43 * time.Hour), Ended: now.Add(-43 * time.Hour)},
		}}
		// Nothing tells when it last worked.
		o.Bots["rev"] = model.BotObservation{Known: true}
		// A running session without a start time.
		o.Bots["lead"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "run", Running: true, Updated: now}}}
	})
	for i := 0; i < 3; i++ { // the first reading, then live ones
		c.tick(context.Background())
		for id, want := range map[string][2]string{
			"dev":  {model.StateSleeping, model.SincePending},
			"rev":  {model.StateSleeping, model.SinceNone},
			"lead": {model.StateWorking, model.SinceNone},
		} {
			st := statusOf(id)
			if st.State != want[0] || st.Since != nil || st.SinceUnknown != want[1] {
				var since any
				if st.Since != nil {
					since = st.Since.Sub(start)
				}
				t.Errorf("reading %d: %s is %s since %v (%q), want %s with no since (%q)", i, id, st.State, since, st.SinceUnknown, want[0], want[1])
			}
		}
		clk.Add(2 * time.Second)
	}
	if st := statusOf("ghost"); st.State != model.StateUnknown || st.Since != nil || st.SinceUnknown != "" {
		t.Errorf("ghost = %+v", st)
	}
	// Its chats answered: the real time, at once.
	src.set(func(o *model.Observation) {
		bo := o.Bots["dev"]
		bo.LastActivePending, bo.LastActive = false, now.Add(-21*time.Hour)
		o.Bots["dev"] = bo
	})
	c.tick(context.Background())
	if st := statusOf("dev"); st.State != model.StateSleeping || st.Since == nil || !st.Since.Equal(now.Add(-21*time.Hour)) || st.SinceUnknown != "" {
		t.Errorf("dev after its chats = %+v, want sleeping since 21h ago", st)
	}
	checkSinceUnknownJSON(t, statusOf("rev"))
}

// checkSinceUnknownJSON checks the JSON the page gets for a time nothing tells.
func checkSinceUnknownJSON(t *testing.T, st model.BotStatus) {
	b, err := json.Marshal(st)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), `"since":null`) || !strings.Contains(string(b), `"sinceUnknown":"none"`) {
		t.Errorf("rev as the page gets it: %s", b)
	}
}
