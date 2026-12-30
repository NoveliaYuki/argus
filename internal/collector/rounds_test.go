package collector

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/model"
)

// The log is never a blank page: scheduled rounds from the
// run history, a day's skipped rounds summed up in one line, and each
// bot's last activity; all kept by the record without duplicates.

func kinds(es []model.Event, ks ...string) []model.Event {
	var out []model.Event
	for _, e := range es {
		for _, k := range ks {
			if e.Kind == k {
				out = append(out, e)
			}
		}
	}
	return out
}

func TestRoundsAndLastActivity(t *testing.T) {
	path := filepath.Join(t.TempDir(), "activity-log.jsonl")
	clk := &clock{t: start}
	src := &fakeSource{obs: idleObs(start)}
	day := func(d int, h int) time.Time {
		y, m, dd := start.In(time.Local).Date()
		return time.Date(y, m, dd-d, h, 0, 0, 0, time.Local)
	}
	src.set(func(o *model.Observation) {
		lead := o.Bots["lead"]
		lead.Runs = []model.JobRun{
			{ID: "job/1", Job: "Morning sweep", Status: model.RunFinished, Time: day(3, 9)},
			{ID: "job/2", Job: "Patrol", Status: model.RunFailed, Time: day(3, 10), Reason: "the token ghp_" + strings.Repeat("aB3dE5", 6) + " expired"},
			{ID: "job/3", Status: model.RunSkipped, Time: day(2, 1)},
			{ID: "job/4", Status: model.RunSkipped, Time: day(2, 2)},
			{ID: "job/5", Status: model.RunSkipped, Time: day(2, 3)},
			{ID: "job/6", Status: model.RunSkipped, Time: day(1, 4)},
		}
		lead.LastActive = start.Add(-4 * 24 * time.Hour) // older than its rounds
		o.Bots["lead"] = lead
		// The others: nothing newer than their last activity.
	})
	c, rec := runWith(t, path, src, clk)
	sub, _ := c.Subscribe()
	defer sub.Close()
	c.tick(context.Background())
	evs := c.Snapshot(context.Background()).Events
	checkFirstRounds(t, evs, day)

	checkLastActivity(t, c, evs, day)

	evs = checkCountedOn(t, c, src, clk, sub, day)

	rec.Flush()
	rec.Close()

	checkRestartKeepsRounds(t, path, clk, evs, day)
}

// checkFirstRounds checks the lines of the rounds run and of a day's skipped ones.
func checkFirstRounds(t *testing.T, evs []model.Event, day func(int, int) time.Time) {
	rounds := kinds(evs, model.KindRound, model.KindRoundFailed)
	if len(rounds) != 2 || rounds[0].Text != "Lumen's Patrol failed" || strings.Contains(rounds[0].Subject, "ghp_") || !strings.Contains(rounds[0].Subject, "[redacted]") ||
		rounds[1].Text != "Lumen finished its round" || rounds[1].Subject != "Morning sweep" || !rounds[1].Time.Equal(day(3, 9).UTC()) {
		t.Fatalf("rounds: %+v", rounds)
	}
	checks := kinds(evs, model.KindChecks)
	if len(checks) != 2 || checks[0].Text != "Lumen checked once, nothing to do" || checks[1].Text != "Lumen checked 3 times, nothing to do" ||
		!checks[1].Time.Equal(day(2, 3).UTC()) {
		t.Fatalf("a day's skipped rounds are one line with the last check's time: %+v", checks)
	}
}

// checkLastActivity checks the last-activity lines and what the record says of itself.
func checkLastActivity(t *testing.T, c *Collector, evs []model.Event, day func(int, int) time.Time) {
	last := kinds(evs, model.KindLastActive)
	who := map[string]bool{}
	for _, e := range last {
		who[e.Bot] = true
	}
	if !who["boss"] || !who["dev"] || !who["rev"] || who["lead"] {
		t.Fatalf("last activity once per bot with nothing newer (not Lumen, whose rounds are newer): %+v", last)
	}
	snap := c.Snapshot(context.Background())
	if snap.Record == nil || snap.Record.LastCheck == nil || !snap.Record.LastCheck.Equal(day(1, 4).UTC()) || snap.Record.Started == nil ||
		!snap.Record.OlderRemoved { // the record started now, Orca knows of older activity
		t.Fatalf("record info: %+v", snap.Record)
	}
}

// checkCountedOn skips one more round today and checks that the day's line
// counts on (a newer version, quietly, in a fresh snapshot); nothing else
// repeats.
func checkCountedOn(t *testing.T, c *Collector, src *fakeSource, clk *clock, sub *Subscription, day func(int, int) time.Time) []model.Event {
	clk.Add(3 * time.Second)
	drain(sub)
	src.set(func(o *model.Observation) {
		lead := o.Bots["lead"]
		lead.Runs = append(lead.Runs, model.JobRun{ID: "job/7", Status: model.RunSkipped, Time: day(1, 5)})
		o.Bots["lead"] = lead
	})
	c.tick(context.Background())
	ms := drain(sub)
	var upd struct {
		Events   []model.Event
		Replaced []model.Event
		Removed  []string
	}
	for _, m := range ms {
		if m.Event == EventActivity {
			unmarshal(t, m.Data, &upd)
		}
	}
	if names := eventsNames(ms); strings.Contains(names, "snapshot") || len(upd.Events) != 0 || len(upd.Replaced) != 1 || upd.Replaced[0].Text != "Lumen checked twice, nothing to do" {
		t.Errorf("a summary that counted on came as %s %+v; want it replaced in place, not as a new line nor a snapshot", names, upd)
	}
	evs := c.Snapshot(context.Background()).Events
	checks := kinds(evs, model.KindChecks)
	if len(checks) != 2 || checks[0].Text != "Lumen checked twice, nothing to do" || !checks[0].Time.Equal(day(1, 5).UTC()) {
		t.Fatalf("after one more check: %+v", checks)
	}
	if n := len(kinds(evs, model.KindRound, model.KindRoundFailed)); n != 2 {
		t.Errorf("rounds repeated: %d", n)
	}
	return evs
}

// checkRestartKeepsRounds restarts with a pruned run history and checks the same lines, once.
func checkRestartKeepsRounds(t *testing.T, path string, clk *clock, evs []model.Event, day func(int, int) time.Time) {
	src2 := &fakeSource{obs: idleObs(clk.Now())}
	src2.set(func(o *model.Observation) {
		lead := o.Bots["lead"]
		lead.Runs = []model.JobRun{{ID: "job/7", Status: model.RunSkipped, Time: day(1, 5)}} // the rest pruned
		lead.LastActive = start.Add(-4 * 24 * time.Hour)
		o.Bots["lead"] = lead
	})
	c2, rec2 := runWith(t, path, src2, clk)
	c2.tick(context.Background())
	evs2 := c2.Snapshot(context.Background()).Events
	if got, want := texts(kinds(evs2, model.KindRound, model.KindRoundFailed, model.KindChecks)), texts(kinds(evs, model.KindRound, model.KindRoundFailed, model.KindChecks)); got != want {
		t.Fatalf("after a restart with a pruned history:\n%s\nwant:\n%s", got, want)
	}
	rec2.Flush()
	data, _ := os.ReadFile(path)
	for _, s := range []string{"Lumen finished its round", "Lumen's Patrol failed"} {
		if n := bytes.Count(data, []byte(s)); n != 1 {
			t.Errorf("%q is %d times in the record", s, n)
		}
	}
	if bytes.Contains(data, []byte("ghp_")) {
		t.Error("a secret reached the record")
	}
}

func TestLastActivityNotRepeated(t *testing.T) {
	path := filepath.Join(t.TempDir(), "activity-log.jsonl")
	clk := &clock{t: start}
	src := &fakeSource{obs: idleObs(start)}
	c, _ := runWith(t, path, src, clk)
	sub, _ := c.Subscribe()
	defer sub.Close()
	c.tick(context.Background())
	for i := 0; i < 3; i++ {
		clk.Add(3 * time.Second)
		c.tick(context.Background())
	}
	evs := kinds(c.Snapshot(context.Background()).Events, model.KindLastActive)
	if len(evs) != 4 {
		t.Fatalf("last activity lines: %d, want one per bot: %+v", len(evs), evs)
	}
	// The builder works and goes idle: newer lines exist, no new last
	// activity line for it.
	clk.Add(3 * time.Second)
	now := clk.Now()
	src.set(func(o *model.Observation) {
		o.Bots["dev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "s", Running: true, Started: now, Updated: now}}}
	})
	c.tick(context.Background())
	clk.Add(3 * time.Second)
	end := clk.Now()
	src.set(func(o *model.Observation) {
		o.Bots["dev"] = model.BotObservation{Known: true, LastActive: end, Sessions: []model.Session{{ID: "s", Started: now, Updated: end, Ended: end}}}
	})
	c.tick(context.Background())
	for _, e := range kinds(c.Snapshot(context.Background()).Events, model.KindLastActive) {
		if e.Bot == "dev" {
			t.Fatalf("the builder's last-activity line stayed under its newer lines: %+v", e)
		}
	}
}

func TestChangingLinesOfferedOnce(t *testing.T) {
	// Without a record and with a full history, an old day's summary is
	// refused by the history; it is not offered again (no snapshot on
	// every reading, which would take the live mail's star).
	c, src, clk := newTest(t, func(o *Options) { o.Keep = 2; o.KeepPerTeam = 1 })
	src.set(func(o *model.Observation) {
		o.Mails = []model.Mail{
			{ID: "x1", From: "lead", To: "dev", Subject: "TASK: one", Time: start.Add(-time.Minute)},
			{ID: "x2", From: "lead", To: "rev", Subject: "TASK: two", Time: start.Add(-time.Minute)},
			{ID: "x3", From: "boss", To: "ghost", Subject: "TASK: three", Time: start.Add(-time.Minute)},
		}
	})
	sub, _ := c.Subscribe()
	defer sub.Close()
	c.tick(context.Background())
	clk.Add(3 * time.Second)
	src.set(func(o *model.Observation) {
		lead := o.Bots["lead"]
		lead.Runs = []model.JobRun{{ID: "old", Status: model.RunSkipped, Time: start.Add(-20 * 24 * time.Hour)}}
		o.Bots["lead"] = lead
	})
	c.tick(context.Background())
	drain(sub)
	for i := 0; i < 3; i++ {
		clk.Add(3 * time.Second)
		c.tick(context.Background())
		if names := eventsNames(drain(sub)); strings.Contains(names, "snapshot") || strings.Contains(names, "activity") {
			t.Fatalf("reading %d sent %s for a summary already offered", i, names)
		}
	}
}

func TestNoLastActivityWithoutARecord(t *testing.T) {
	c, _, _ := newTest(t)
	c.tick(context.Background())
	if n := len(kinds(c.Snapshot(context.Background()).Events, model.KindLastActive)); n != 0 {
		t.Fatalf("%d last-activity lines without a record", n)
	}
	if c.Snapshot(context.Background()).Record != nil {
		t.Fatal("record info without a record")
	}
}

func TestOlderActivityFromTheRecord(t *testing.T) {
	path := filepath.Join(t.TempDir(), "activity-log.jsonl")
	clk := &clock{t: start}
	// A record of three weeks: one line a day, except a week without any.
	var lines []model.Event
	for d := 1; d <= 28; d++ {
		if d >= 8 && d <= 14 {
			continue // an empty week
		}
		t0 := start.Add(-time.Duration(d) * 24 * time.Hour)
		lines = append(lines, model.Event{ID: "m" + t0.Format("0102"), Time: t0, Kind: model.KindTask, Bot: "lead", To: []string{"dev"}, Mail: true,
			Text: "Lumen delivered a task to Lumen-Builder", Subject: t0.Format("Jan 2")})
	}
	writeRecord(t, path, start.Add(-30*24*time.Hour), lines)
	c, rec := runWith(t, path, &fakeSource{obs: idleObs(start)}, clk)
	c.tick(context.Background())
	snap := c.Snapshot(context.Background())
	if snap.Record == nil || snap.Record.Older != nil {
		// All 21 lines fit in the newest window: nothing older to show.
		t.Fatalf("record info with every line shown: %+v", snap.Record)
	}
	_ = rec

	// Pages straight from the record, as the page asks for them.
	before := start.Add(-3*24*time.Hour - time.Hour) // the window ends here
	var got []int
	for i := 0; i < 10; i++ {
		page := c.Older(before)
		if len(page.Events) == 0 {
			break
		}
		got = append(got, len(page.Events))
		for _, e := range page.Events {
			if !e.Time.Before(before) {
				t.Fatalf("page %d has a line at %v, not before %v", i, e.Time, before)
			}
		}
		if page.Next == nil {
			break
		}
		before = page.Next.Before
	}
	// The seven newest days with lines before it: 4-7 and 15-17 (the empty
	// week between is skipped), then 18-24, then 25-28, the start.
	if len(got) != 3 || got[0] != 7 || got[1] != 7 || got[2] != 4 {
		t.Fatalf("pages: %v, want [7 7 4] (the empty week skipped)", got)
	}
}

// writeRecord writes a record file with the given start and lines.
func writeRecord(t *testing.T, path string, started time.Time, lines []model.Event) {
	t.Helper()
	var b bytes.Buffer
	b.WriteString(`{"format":"agent-monitor activity log","version":1,"started":"` + started.UTC().Format(time.RFC3339) + `"}` + "\n")
	for _, e := range lines {
		b.WriteString(`{"id":"` + e.ID + `","time":"` + e.Time.UTC().Format(time.RFC3339Nano) + `","kind":"` + e.Kind + `","bot":"` + e.Bot + `","to":["` + strings.Join(e.To, `","`) + `"],"teams":[],"mail":true,"text":"` + e.Text + `","subject":"` + e.Subject + `"}` + "\n")
	}
	if err := os.WriteFile(path, b.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
}
