package collector

import (
	"context"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/model"
)

// Arcs (state.links) exist exactly for the pairs with a mail in the history
// the page receives, and status-change events come as the changes are
// read, without a burst of old ones at the start.

func linkKeys(ls []model.Link) string {
	s := make([]string, len(ls))
	for i, l := range ls {
		s[i] = l.A + "-" + l.B
	}
	return strings.Join(s, ",")
}

func TestLinksFollowTheHistory(t *testing.T) {
	// A history that keeps only the newest three events (and one per team).
	c, src, clk := newTest(t, func(o *Options) { o.Keep, o.KeepPerTeam = 3, 1 })
	at := func(d time.Duration) time.Time { return start.Add(d) }
	src.set(func(o *model.Observation) {
		o.Mails = []model.Mail{
			{ID: "m1", From: "boss", To: "lead", Subject: "ROUTE: one", Time: at(-50 * time.Minute)},
			{ID: "m2", From: "lead", To: "dev", Subject: "TASK: two", Time: at(-40 * time.Minute)},
			{ID: "m3", From: "dev", To: "lead", Subject: "Re: two", ReplyTo: "m2", Time: at(-30 * time.Minute)},
		}
	})
	c.tick(context.Background())
	st := c.Snapshot(context.Background()).State
	if got := linkKeys(st.Links); got != "lead-dev,boss-lead" {
		t.Fatalf("links = %s", got)
	}
	if l := st.Links[0]; l.Count != 2 || !l.Last.Equal(at(-30*time.Minute)) {
		t.Errorf("lead-dev = %+v, want two mails, the newest 30 minutes ago", l)
	}
	// Newer mail pushes the oldest out of the history: its arc goes with
	// it, although the mail is still remembered (for waiting) for a day.
	clk.Add(time.Second)
	src.set(func(o *model.Observation) {
		o.Mails = append(o.Mails,
			model.Mail{ID: "m4", From: "lead", To: "rev", Subject: "REVIEW: three", Time: clk.Now()},
			model.Mail{ID: "m5", From: "rev", To: "lead", Subject: "Re: REVIEW: three", ReplyTo: "m4", Time: clk.Now()})
	})
	c.tick(context.Background())
	snap := c.Snapshot(context.Background())
	checkArcsFollowLog(t, snap)
}

// checkArcsFollowLog checks that the arcs are those of the mails the log holds.
func checkArcsFollowLog(t *testing.T, snap model.Snapshot) {
	inLog := map[string]bool{}
	for _, e := range snap.Events {
		if e.Mail {
			a, b := e.Bot, e.To[0]
			if a > b {
				a, b = b, a
			}
			inLog[a+"-"+b] = true
		}
	}
	got := map[string]bool{}
	for _, l := range snap.State.Links {
		a, b := l.A, l.B
		if a > b {
			a, b = b, a
		}
		got[a+"-"+b] = true
	}
	if len(got) != len(inLog) {
		t.Fatalf("links %v, mails in the log %v", got, inLog)
	}
	for k := range inLog {
		if !got[k] {
			t.Errorf("mail %s in the log without its arc", k)
		}
	}
	// The task (m2) left the log; the reply (m3) is still there: the arc
	// stays, counting what the log holds.
	for _, l := range snap.State.Links {
		if l.A == "lead" && l.B == "dev" && l.Count != 1 {
			t.Errorf("lead-dev counts %d mails, the log holds 1", l.Count)
		}
	}
	// A quiet team keeps its last event, and so its arc.
	if !got["boss-lead"] {
		t.Errorf("the quiet team's last mail lost its arc: %v", snap.State.Links)
	}
}

func TestLateMailJoinsTheHistoryQuietly(t *testing.T) {
	c, src, clk := newTest(t)
	sub, _ := c.Subscribe()
	defer sub.Close()
	c.tick(context.Background())
	drain(sub)
	// Five minutes on, two mails turn up: one just sent, one from long ago
	// whose sender could only now be told (a chat list read later).
	clk.Add(5 * time.Minute)
	now := clk.Now()
	src.set(func(o *model.Observation) {
		o.Mails = []model.Mail{
			{ID: "new", From: "lead", To: "dev", Subject: "TASK: fresh", Time: now.Add(-time.Second)},
			{ID: "old", From: "boss", To: "rev", Subject: "ROUTE: long ago", Time: now.Add(-3 * time.Hour)},
		}
	})
	c.tick(context.Background())
	ms := drain(sub)
	for _, e := range events(t, ms) {
		if e.ID == "m"+shortHash("old") {
			t.Errorf("old mail animated as new: %+v", e)
		}
	}
	var snap model.Snapshot
	found := false
	for _, m := range ms {
		if m.Event == EventSnapshot {
			unmarshal(t, m.Data, &snap)
			found = true
		}
	}
	if !found {
		t.Fatalf("no fresh snapshot for the quiet mail: %s", eventsNames(ms))
	}
	have := map[string]bool{}
	for _, e := range snap.Events {
		have[e.Text] = true
	}
	if !have["Conductor routed a request to Lumen-Reviewer"] || !have["Lumen delivered a task to Lumen-Builder"] {
		t.Errorf("snapshot events = %+v", snap.Events)
	}
}

func TestStatusEventsFromTheStartWithoutABurst(t *testing.T) {
	c, src, clk := newTest(t)
	sub, _ := c.Subscribe()
	defer sub.Close()
	// At the start two bots already work, one with a helper: that is the
	// picture, not news.
	src.set(func(o *model.Observation) {
		o.Bots["dev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "a", Running: true, Started: start.Add(-time.Hour), Updated: start,
			Helpers: []model.Helper{{ID: "h1", Description: "Searching", Running: true}}}}}
		o.Bots["rev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "b", Running: true, Started: start.Add(-time.Minute), Updated: start}}}
	})
	c.tick(context.Background())
	if es := events(t, drain(sub)); len(es) != 0 {
		t.Fatalf("events at the start: %s", texts(es))
	}
	// The very next reading tells every change as it happens.
	clk.Add(time.Second)
	now := clk.Now()
	src.set(func(o *model.Observation) {
		o.Bots["dev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "a", Running: true, Started: start.Add(-time.Hour), Updated: now}}}
		o.Bots["rev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "b", Started: now, Updated: now, Ended: now}}}
		o.Bots["lead"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "c", Running: true, Started: now, Updated: now,
			Helpers: []model.Helper{{ID: "h2", Description: "Testing", Running: true}}}}}
	})
	c.tick(context.Background())
	got := texts(events(t, drain(sub)))
	for _, want := range []string{"Lumen started working", "Lumen started a helper", "Lumen-Reviewer went idle", "Lumen-Builder's helper finished"} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in %q", want, got)
		}
	}
}

func TestNobodyWatchingIsAPause(t *testing.T) {
	// The last page leaves and a new one comes soon after: however short
	// the gap, the next reading follows a pause. What happened in between
	// is logged with its times in a fresh snapshot (no burst of
	// animations), and the readings after it tell changes live again.
	c, src, clk := newTest(t)
	sub, _ := c.Subscribe()
	c.tick(context.Background())
	drain(sub)
	sub.Close()
	clk.Add(time.Second)
	sub, _ = c.Subscribe()
	defer sub.Close()
	now := clk.Now()
	src.set(func(o *model.Observation) {
		o.Bots["dev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "s", Running: true, Started: now.Add(-time.Second / 4), Updated: now}}}
		o.Mails = []model.Mail{{ID: "m", From: "lead", To: "dev", Subject: "TASK: meanwhile", Time: now.Add(-time.Second / 2)}}
	})
	c.tick(context.Background())
	ms := drain(sub)
	if names := eventsNames(ms); names != "snapshot" {
		t.Fatalf("after nobody watched: %s, want one snapshot", names)
	}
	var snap model.Snapshot
	unmarshal(t, ms[0].Data, &snap)
	if got := texts(snap.Events); got != "Lumen-Builder started working | Lumen delivered a task to Lumen-Builder" ||
		!snap.Events[0].Time.Equal(now.Add(-time.Second/4)) || !snap.Events[1].Time.Equal(now.Add(-time.Second/2)) {
		t.Fatalf("after nobody watched: %s (%v, %v)", got, snap.Events[0].Time, snap.Events[1].Time)
	}
	clk.Add(time.Second)
	now = clk.Now()
	src.set(func(o *model.Observation) {
		o.Bots["dev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "s", Started: now, Updated: now, Ended: now}}}
	})
	c.tick(context.Background())
	if got := texts(events(t, drain(sub))); got != "Lumen-Builder went idle" {
		t.Errorf("next reading: %q", got)
	}
}
