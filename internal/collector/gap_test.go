package collector

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/model"
)

// Nothing is read while nobody watches. So the first reading after a page
// connects again must find every change of the time in between and log it
// with the source's own time of the change, in time order; only the very
// first reading after the program started is the starting picture. Live
// readings date their changes the same way.

// timed lists events as "<offset from base> <text>", oldest first.
func timed(es []model.Event, base time.Time) []string {
	out := make([]string, len(es))
	for i, e := range es {
		out[i] = fmt.Sprintf("%v %s", e.Time.Sub(base), e.Text)
	}
	return out
}

// snapshotIn returns the last snapshot among the messages.
func snapshotIn(t *testing.T, ms []Message) (model.Snapshot, bool) {
	t.Helper()
	var snap model.Snapshot
	found := false
	for _, m := range ms {
		if m.Event == EventSnapshot {
			if err := json.Unmarshal(m.Data, &snap); err != nil {
				t.Fatal(err)
			}
			found = true
		}
	}
	return snap, found
}

// after returns the snapshot's events newer than t, oldest first.
func after(snap model.Snapshot, t time.Time) []model.Event {
	var out []model.Event
	for i := len(snap.Events) - 1; i >= 0; i-- {
		if e := snap.Events[i]; e.Time.After(t) {
			out = append(out, e)
		}
	}
	return out
}

func TestChangesWhileNobodyWatchedAreLoggedWithTheirTimes(t *testing.T) {
	c, src, clk := newTest(t)
	at := func(d time.Duration) time.Time { return start.Add(d) }
	minute := time.Minute

	// A page watches: the starting picture (the reviewer works with a
	// helper), then the page leaves.
	src.set(func(o *model.Observation) {
		o.Bots["rev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "r", Running: true, Started: at(-5 * minute), Updated: start,
			Helpers: []model.Helper{{ID: "rh", Description: "Reading the diff", Started: at(-4 * minute), Running: true}}}}}
	})
	sub, _ := c.Subscribe()
	c.tick(context.Background())
	if es := events(t, drain(sub)); len(es) != 0 {
		t.Fatalf("the starting picture made events: %s", texts(es))
	}
	sub.Close()

	// Half an hour with nobody watching. The reviewer's helper settles and
	// its turn ends; the coordinator asks the lead a question and ends its
	// turn; the lead starts working and hands a task to the builder, which
	// starts working with a helper, writes a work note and updates its task
	// list.
	clk.Add(30 * minute)
	src.set(func(o *model.Observation) {
		o.Bots["rev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "r", Started: at(3 * minute), Updated: at(3 * minute), Ended: at(3 * minute),
			Helpers: []model.Helper{{ID: "rh", Description: "Reading the diff", Started: at(-4 * minute), Ended: at(2 * minute)}}}}}
		o.Bots["boss"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "b", Started: at(10 * minute), Updated: at(10 * minute), Ended: at(10 * minute)}}}
		o.Mails = []model.Mail{
			{ID: "q1", From: "boss", To: "lead", Type: model.MailQuestion, Subject: "TASK: build the dock", Time: at(9 * minute)},
			{ID: "q2", From: "lead", To: "dev", Type: model.MailQuestion, Subject: "TASK: wire the dock", Time: at(12 * minute)},
		}
		o.Bots["lead"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "l", Running: true, Started: at(11 * minute), Updated: clk.Now()}}}
		o.Bots["dev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "d", Running: true, Started: at(13 * minute), Updated: clk.Now(),
			Helpers: []model.Helper{{ID: "dh", Type: "Explore agent", Description: "find the flaky test", Started: at(14 * minute), Running: true}}}}}
		o.Happenings = []model.Happening{
			{Time: at(15 * minute), Bot: "dev", Kind: model.HappenNote},
			{Time: at(16 * minute), Bot: "dev", Kind: model.HappenTasks},
		}
	})

	// A page connects again: one reading finds all of it.
	sub, _ = c.Subscribe()
	defer sub.Close()
	c.tick(context.Background())
	if !src.lastResumed() {
		t.Error("the reading after the pause was not marked as a resume for the source")
	}
	ms := drain(sub)
	if names := eventsNames(ms); names != "snapshot" {
		t.Fatalf("after the pause: %s, want one fresh snapshot (no burst of animations)", names)
	}
	snap, _ := snapshotIn(t, ms)
	got := timed(after(snap, start), start)
	want := []string{
		"2m0s Lumen-Reviewer's helper finished",
		"3m0s Lumen-Reviewer went idle",
		"9m0s Conductor is waiting for Lumen",
		"9m0s Conductor delivered a task to Lumen",
		"11m0s Lumen started working",
		"12m0s Lumen delivered a task to Lumen-Builder",
		"13m0s Lumen-Builder started working",
		"14m0s Lumen-Builder started a helper",
		"15m0s Lumen-Builder wrote a work note",
		"16m0s Lumen-Builder updated its task list",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("history after the pause, oldest first:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	st := snap.State.Status
	if s := st["dev"]; s.State != model.StateWorking || !s.Since.Equal(at(13*minute)) || s.Helpers != 1 {
		t.Errorf("dev = %+v", s)
	}
	if s := st["boss"]; s.State != model.StateWaiting || strings.Join(s.WaitingFor, ",") != "lead" {
		t.Errorf("boss = %+v", s)
	}

	now := checkLiveAfterPause(t, c, src, clk, sub)

	// The next page after the last one left: the same again.
	sub.Close()
	clk.Add(10 * minute)
	gone := clk.Now().Add(-4 * minute)
	src.set(func(o *model.Observation) {
		o.Bots["rev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "r2", Started: gone, Updated: gone, Ended: gone}}}
	})
	sub, _ = c.Subscribe()
	defer sub.Close()
	c.tick(context.Background())
	snap, ok := snapshotIn(t, drain(sub))
	if !ok {
		t.Fatal("no snapshot after the second pause")
	}
	if got := timed(after(snap, now), gone); strings.Join(got, "|") != "0s Lumen-Reviewer went idle" {
		t.Errorf("after the second pause: %q", got)
	}
}

// checkLiveAfterPause checks that changes read while the page stays are logged
// live, as they are read, with the source's times.
func checkLiveAfterPause(t *testing.T, c *Collector, src *fakeSource, clk *clock, sub *Subscription) time.Time {
	at := func(d time.Duration) time.Time { return start.Add(d) }
	minute := time.Minute
	var ms []Message
	var got, want []string
	clk.Add(2 * time.Second)
	now := clk.Now()
	src.set(func(o *model.Observation) {
		o.Happenings = nil
		o.Bots["dev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "d", Started: now.Add(-1200 * time.Millisecond), Updated: now, Ended: now.Add(-1200 * time.Millisecond),
			Helpers: []model.Helper{{ID: "dh", Type: "Explore agent", Description: "find the flaky test", Started: at(14 * minute), Ended: now.Add(-1500 * time.Millisecond)}}}}}
		o.Bots["rev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "r2", Running: true, Started: now.Add(-800 * time.Millisecond), Updated: now}}}
	})
	c.tick(context.Background())
	ms = drain(sub)
	if names := eventsNames(ms); names != "activity,state" {
		t.Fatalf("live changes sent %s, want activity then state", names)
	}
	got = timed(events(t, ms), now)
	want = []string{
		"-1.5s Lumen-Builder's helper finished",
		"-1.2s Lumen-Builder went idle",
		"-800ms Lumen-Reviewer started working",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("live events:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	for _, e := range events(t, ms) {
		if e.Mail {
			t.Errorf("a state event would animate: %+v", e)
		}
	}
	if src.lastResumed() {
		t.Error("a live reading was marked as a resume")
	}
	return now
}

func TestASessionWaitingForItsHelperIsNotStale(t *testing.T) {
	// A session whose sub-agent works reports nothing itself meanwhile (on
	// a real team its last report was ten minutes old). Its age must not
	// make it stale: that would log "went idle" and "helper finished" and,
	// at its next report, "started working" and "started a helper" for a
	// helper that never stopped.
	c, src, clk := newTest(t, func(o *Options) {
		cfg := testConfig()
		cfg.Source.StaleAfterMinutes = 10
		o.Config = cfg
	})
	sub, _ := c.Subscribe()
	defer sub.Close()
	report := start.Add(-9*time.Minute - 59*time.Second)
	set := func(updated time.Time, helper bool) {
		var hs []model.Helper
		if helper {
			hs = []model.Helper{{ID: "c1", Description: "find the flaky test", Started: start.Add(-8 * time.Minute), Running: true}}
		}
		src.set(func(o *model.Observation) {
			o.Bots["dev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "s", Running: true, Started: start.Add(-10 * time.Minute), Updated: updated, Helpers: hs}}}
		})
	}
	set(report, true)
	c.tick(context.Background())
	drain(sub)
	for i := 0; i < 4; i++ { // across the ten-minute mark
		clk.Add(time.Second)
		if i == 3 {
			clk.Add(2 * time.Minute)
			report = clk.Now() // the session reports again
		}
		set(report, true)
		c.tick(context.Background())
		if es := events(t, drain(sub)); len(es) != 0 {
			t.Fatalf("at %v: %s", clk.Now().Sub(start), texts(es))
		}
		if st := c.Snapshot(context.Background()).State.Status["dev"]; st.State != model.StateWorking || st.Helpers != 1 || st.Stale {
			t.Fatalf("at %v: %+v", clk.Now().Sub(start), st)
		}
	}
	// Without a helper, a session silent for longer than the limit is
	// still stale.
	clk.Add(11 * time.Minute)
	set(report, false)
	c.tick(context.Background())
	if st := c.Snapshot(context.Background()).State.Status["dev"]; st.State != model.StateSleeping || !st.Stale {
		t.Errorf("silent without a helper: %+v", st)
	}
}

func TestLiveStateEventsStayAfterThePreviousReading(t *testing.T) {
	// A source time from before the previous reading (which still saw the
	// old state) is not believed: the event is dated at that reading, so a
	// live line never lands below lines the page already shows. One the
	// source cannot tell is dated now.
	c, src, clk := newTest(t)
	sub, _ := c.Subscribe()
	defer sub.Close()
	src.set(func(o *model.Observation) {
		o.Bots["dev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "s", Running: true, Started: start.Add(-time.Minute), Updated: start,
			Helpers: []model.Helper{{Description: "Searching", Running: true}}}}}
	})
	c.tick(context.Background())
	drain(sub)
	prev := clk.Now()
	clk.Add(time.Second)
	now := clk.Now()
	src.set(func(o *model.Observation) {
		// The session vanished; the bot's last chat is an hour old.
		o.Bots["dev"] = model.BotObservation{Known: true, LastActive: start.Add(-time.Hour)}
		o.Bots["rev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "r", Running: true, Updated: now}}}
	})
	c.tick(context.Background())
	for _, e := range events(t, drain(sub)) {
		want := prev
		if e.Bot == "rev" {
			want = now // no start time known
		}
		if !e.Time.Equal(want) {
			t.Errorf("%s at %v, want %v", e.Text, e.Time.Sub(start), want.Sub(start))
		}
	}
}

func TestChangesWhileTheSourceWasDownAreLogged(t *testing.T) {
	// A page watches while the source fails for minutes: when it answers
	// again, what changed meanwhile is logged with its times in a fresh
	// snapshot, like after a pause.
	c, src, clk := newTest(t)
	sub, _ := c.Subscribe()
	defer sub.Close()
	c.tick(context.Background())
	drain(sub)
	src.mu.Lock()
	src.err = fmt.Errorf("orca is not running")
	src.mu.Unlock()
	for i := 0; i < 6; i++ {
		clk.Add(30 * time.Second)
		c.tick(context.Background())
	}
	drain(sub)
	began := clk.Now().Add(-2 * time.Minute)
	src.set(func(o *model.Observation) {
		o.Bots["lead"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "l", Running: true, Started: began, Updated: clk.Now()}}}
	})
	src.mu.Lock()
	src.err = nil
	src.mu.Unlock()
	clk.Add(time.Second)
	c.tick(context.Background())
	if !src.lastResumed() {
		t.Error("the reading after the outage was not marked as a resume")
	}
	ms := drain(sub)
	snap, ok := snapshotIn(t, ms)
	if !ok || len(events(t, ms)) != 0 {
		t.Fatalf("after the outage: %s, want a snapshot", eventsNames(ms))
	}
	if got := timed(after(snap, start), began); strings.Join(got, "|") != "0s Lumen started working" {
		t.Errorf("after the outage: %q", got)
	}
}
