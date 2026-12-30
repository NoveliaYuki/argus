package collector

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/activity"
	"agentmonitor/internal/model"
)

// The history survives Orca's cleanups and restarts: a
// collector with a record keeps every line in it, and a collector started
// later on the same record shows those lines merged with the live ones.

// runWith opens the record at path and makes a collector on it that reads
// src with the clock clk.
func runWith(t *testing.T, path string, src *fakeSource, clk *clock) (*Collector, *activity.Record) {
	t.Helper()
	rec, restored := activity.OpenRecord(activity.RecordOptions{Path: path, Now: clk.Now})
	t.Cleanup(rec.Close)
	c := New(Options{Source: src, Config: testConfig(), Version: "test", Interval: time.Second, Heartbeat: time.Second, Now: clk.Now,
		Record: rec, Restored: restored})
	return c, rec
}

func snapTexts(c *Collector) string {
	var out []string
	for _, e := range withoutLastActive(c.Snapshot(context.Background()).Events) {
		out = append(out, e.Text)
	}
	return strings.Join(out, " | ")
}

// withoutLastActive leaves out the bots' last-activity lines
// (TestRoundsAndLastActivity checks them).
func withoutLastActive(es []model.Event) []model.Event {
	var out []model.Event
	for _, e := range es {
		if e.Kind != model.KindLastActive {
			out = append(out, e)
		}
	}
	return out
}

func TestRecordKeepsTheLogOverAPruneAndARestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "activity-log.jsonl")
	clk := &clock{t: start}
	src := &fakeSource{obs: idleObs(start)}
	src.set(func(o *model.Observation) {
		o.Mails = []model.Mail{
			{ID: "old1", From: "boss", To: "lead", Subject: "ROUTE: earlier request", Time: start.Add(-2 * time.Hour)},
			{ID: "old2", From: "lead", To: "dev", Subject: "TASK: build the dock", Time: start.Add(-time.Hour)},
		}
	})
	c, rec := runWith(t, path, src, clk)
	sub, _ := c.Subscribe()
	c.tick(context.Background()) // the starting picture: the old mail
	// A live change: the builder starts working (a state line, which has
	// no record of the source).
	clk.Add(3 * time.Second)
	now := clk.Now()
	src.set(func(o *model.Observation) {
		o.Bots["dev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "s", Running: true, Started: now.Add(-time.Second), Updated: now}}}
	})
	c.tick(context.Background())
	sub.Close()
	before := snapTexts(c)
	want := "Lumen-Builder started working | Lumen delivered a task to Lumen-Builder | Conductor routed a request to Lumen"
	if before != want {
		t.Fatalf("log before the restart: %s", before)
	}
	rec.Flush()
	rec.Close()

	// Overnight Orca pruned its mail history and nothing happened; the
	// program restarts.
	clk.Add(8 * time.Hour)
	src2 := &fakeSource{obs: idleObs(clk.Now())}
	c2, rec2 := runWith(t, path, src2, clk)
	if got := snapTexts(c2); got != want {
		t.Fatalf("after a prune and a restart the log shows %q, want %q", got, want)
	}
	checkRestored(t, c2)

	// Orca still holds one of the old mails, and a new one comes: each
	// line once, in time order.
	sub2, _ := c2.Subscribe()
	defer sub2.Close()
	c2.tick(context.Background()) // the starting picture: Orca holds nothing
	drain(sub2)
	clk.Add(3 * time.Second)
	src2.set(func(o *model.Observation) {
		o.Mails = []model.Mail{
			{ID: "old2", From: "lead", To: "dev", Subject: "TASK: build the dock", Time: start.Add(-time.Hour)},
			{ID: "new", From: "dev", To: "lead", Subject: "REPORT: the dock is built", Time: clk.Now().Add(-time.Minute)},
		}
	})
	c2.tick(context.Background())
	// Only the new mail is news: the old one is neither sent nor
	// animated again, and no fresh snapshot is needed for it.
	ms := drain(sub2)
	if names, got := eventsNames(ms), texts(events(t, ms)); names != "activity,state" || got != "Lumen-Builder reported back to Lumen" {
		t.Errorf("messages %s with events %q; want only the new mail as news", names, got)
	}
	got := snapTexts(c2)
	want2 := "Lumen-Builder reported back to Lumen | " + want
	if got != want2 {
		t.Fatalf("log with a line in both the record and the source: %q, want %q", got, want2)
	}
	rec2.Flush()
	data, _ := os.ReadFile(path)
	if n := bytes.Count(data, []byte(`"text":"Lumen delivered a task to Lumen-Builder"`)); n != 1 {
		t.Errorf("the record holds the mail in both %d times:\n%s", n, data)
	}
	if n := bytes.Count(data, []byte("\n")) - bytes.Count(data, []byte(`"kind":"lastactive"`)); n != 5 {
		t.Errorf("the record holds %d lines, want the header and 4 besides the last-activity lines:\n%s", n, data)
	}
	rec2.Close()

	// A third start shows all four, each once.
	c3, _ := runWith(t, path, &fakeSource{obs: idleObs(clk.Now())}, clk)
	if got := snapTexts(c3); got != want2 {
		t.Fatalf("after a second restart: %q", got)
	}
}

// checkRestored checks that restored lines keep their times, kinds, bots and
// arcs.
func checkRestored(t *testing.T, c2 *Collector) {
	evs := withoutLastActive(c2.Snapshot(context.Background()).Events)
	if e := evs[1]; !e.Mail || e.Kind != model.KindTask || e.Bot != "lead" || e.To[0] != "dev" || !e.Time.Equal(start.Add(-time.Hour)) ||
		strings.Join(e.Teams, ",") != "alpha" || e.Subject != "build the dock" {
		t.Errorf("restored mail line: %+v", e)
	}
	// Links follow the restored mail as they follow the log.
	if links := c2.Snapshot(context.Background()).State.Links; len(links) != 2 {
		t.Errorf("links after the restart: %+v", links)
	}
}

func TestRecordedLinesFollowTheConfiguration(t *testing.T) {
	path := filepath.Join(t.TempDir(), "activity-log.jsonl")
	clk := &clock{t: start}
	secret := "ghp_" + strings.Repeat("aB3dE5", 6)
	lines := []model.Event{
		{ID: "m1", Time: start.Add(-time.Hour), Kind: model.KindTask, Bot: "lead", To: []string{"dev"}, Teams: []string{"old-team"}, Mail: true, Text: "Lumen delivered a task to Lumen-Builder", Subject: "key " + secret},
		{ID: "m2", Time: start.Add(-time.Hour), Kind: model.KindTask, Bot: "gone", To: []string{"dev"}, Mail: true, Text: "Gone delivered a task to Lumen-Builder"},
		{ID: "m3", Time: start.Add(-time.Hour), Kind: model.KindTask, Bot: "lead", To: []string{"gone"}, Mail: true, Text: "Lumen delivered a task to Gone"},
	}
	data := []byte(`{"format":"agent-monitor activity log","version":1}` + "\n")
	for _, e := range lines {
		b, _ := json.Marshal(e)
		data = append(append(data, b...), '\n')
	}
	put(t, path, data)
	c, _ := runWith(t, path, &fakeSource{obs: idleObs(start)}, clk)
	evs := withoutLastActive(c.Snapshot(context.Background()).Events)
	if len(evs) != 1 || evs[0].ID != "m1" {
		t.Fatalf("restored %+v; lines of bots the configuration does not name must be left out", evs)
	}
	if strings.Join(evs[0].Teams, ",") != "alpha" || strings.Contains(evs[0].Subject, secret) {
		t.Errorf("a restored line takes today's teams and is redacted: %+v", evs[0])
	}
}

func TestCorruptRecordIsANoticeNotAFailure(t *testing.T) {
	path := filepath.Join(t.TempDir(), "activity-log.jsonl")
	put(t, path, []byte("this is not a record\n"))
	clk := &clock{t: start}
	c, _ := runWith(t, path, &fakeSource{obs: idleObs(start)}, clk)
	c.tick(context.Background())
	var found *model.Notice
	for _, n := range c.Snapshot(context.Background()).State.Notices {
		if n.ID == "record" {
			found = &n
		}
	}
	if found == nil || found.Level != "warn" || !strings.Contains(found.Text, "set aside") {
		t.Fatalf("notices: %+v", c.Snapshot(context.Background()).State.Notices)
	}
	if m, _ := filepath.Glob(path + ".corrupt-*"); len(m) != 1 {
		t.Errorf("set aside: %v", m)
	}
}

func TestStateLineIDsAreStable(t *testing.T) {
	// The same state change found by two programs gets the same id (time
	// and sentence), so a line in the record and found again is one line.
	mk := func() string {
		c, src, clk := newTest(t)
		c.tick(context.Background())
		sub, _ := c.Subscribe()
		defer sub.Close()
		clk.Add(3 * time.Second)
		now := clk.Now()
		src.set(func(o *model.Observation) {
			o.Bots["dev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "s", Running: true, Started: now.Add(-time.Second), Updated: now}}}
		})
		c.tick(context.Background())
		evs := events(t, drain(sub))
		if len(evs) != 1 {
			t.Fatalf("events %+v", evs)
		}
		return evs[0].ID
	}
	if a, b := mk(), mk(); a != b || !strings.HasPrefix(a, "e") {
		t.Fatalf("ids %q and %q", a, b)
	}
}
