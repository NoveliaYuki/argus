package collector

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
	"agentmonitor/internal/source"
)

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) Now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) Add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

type fakeSource struct {
	mu    sync.Mutex
	obs   *model.Observation
	err   error
	panic bool
	reads int
	// resumed records, per reading, whether it was marked as the first
	// reading after a pause.
	resumed []bool
}

func (f *fakeSource) Name() string { return "fake" }
func (f *fakeSource) Read(ctx context.Context, req source.Request) (*model.Observation, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reads++
	f.resumed = append(f.resumed, req.Resume)
	if f.panic {
		panic("boom")
	}
	if f.err != nil {
		return nil, f.err
	}
	cp := *f.obs
	return &cp, nil
}
func (f *fakeSource) set(fn func(o *model.Observation)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	fn(f.obs)
}
func (f *fakeSource) Reads() int { f.mu.Lock(); defer f.mu.Unlock(); return f.reads }
func (f *fakeSource) lastResumed() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.resumed) > 0 && f.resumed[len(f.resumed)-1]
}

var start = time.Date(2026, 5, 4, 9, 0, 0, 0, time.UTC)

func testConfig() *config.Config {
	return &config.Config{
		Version: 1,
		Teams:   []config.Team{{Key: "alpha", Label: "Alpha", Color: "#f6a560"}},
		Bots: []config.Bot{
			{ID: "boss", Name: "Conductor", Role: "coordinator", Team: "core"},
			{ID: "lead", Name: "Lumen", Parent: "boss", Role: "lead", Team: "alpha"},
			{ID: "dev", Name: "Lumen-Builder", Parent: "lead", Role: "builder", Team: "alpha"},
			{ID: "rev", Name: "Lumen-Reviewer", Parent: "lead", Role: "reviewer", Team: "alpha"},
			{ID: "ghost", Name: "Ghost", Parent: "boss"},
		},
	}
}

func idleObs(now time.Time) *model.Observation {
	o := &model.Observation{At: now, Bots: map[string]model.BotObservation{}}
	for i, id := range []string{"boss", "lead", "dev", "rev"} {
		o.Bots[id] = model.BotObservation{Known: true, LastActive: now.Add(-time.Duration(i+1) * time.Hour)}
	}
	return o
}

func newTest(t *testing.T, mod ...func(*Options)) (*Collector, *fakeSource, *clock) {
	t.Helper()
	clk := &clock{t: start}
	src := &fakeSource{obs: idleObs(start)}
	o := Options{Source: src, Config: testConfig(), Version: "test", Interval: time.Second, Heartbeat: time.Second, Now: clk.Now}
	for _, m := range mod {
		m(&o)
	}
	return New(o), src, clk
}

func drain(s *Subscription) []Message {
	var out []Message
	for {
		select {
		case m, ok := <-s.C:
			if !ok {
				return out
			}
			out = append(out, m)
		default:
			return out
		}
	}
}

func events(t *testing.T, ms []Message) []model.Event {
	t.Helper()
	var out []model.Event
	for _, m := range ms {
		if m.Event != EventActivity {
			continue
		}
		var p struct{ Events []model.Event }
		if err := json.Unmarshal(m.Data, &p); err != nil {
			t.Fatal(err)
		}
		out = append(out, p.Events...)
	}
	return out
}

func texts(es []model.Event) string {
	s := make([]string, len(es))
	for i, e := range es {
		s[i] = e.Text
	}
	return strings.Join(s, " | ")
}

func TestNothingReadWithoutSubscribers(t *testing.T) {
	c, src, _ := newTest(t, func(o *Options) { o.Now = time.Now; o.Interval = 20 * time.Millisecond })
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { _ = c.Run(ctx); close(done) }()
	time.Sleep(150 * time.Millisecond)
	if n := src.Reads(); n != 0 {
		t.Fatalf("read %d times with nobody watching", n)
	}
	sub, err := c.Subscribe()
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for src.Reads() < 3 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if src.Reads() < 3 {
		t.Fatalf("only %d reads while watched", src.Reads())
	}
	sub.Close()
	time.Sleep(100 * time.Millisecond)
	settled := src.Reads()
	time.Sleep(200 * time.Millisecond)
	if src.Reads() != settled {
		t.Fatalf("kept reading after the last subscriber left: %d -> %d", settled, src.Reads())
	}
	cancel()
	<-done
}

func TestStatusModel(t *testing.T) {
	c, src, clk := newTest(t)
	now := start
	src.set(func(o *model.Observation) {
		o.Bots["dev"] = model.BotObservation{Known: true, Sessions: []model.Session{
			{ID: "s1", Running: true, Started: now.Add(-90 * time.Second), Updated: now.Add(-5 * time.Second), Activity: "Running the tests",
				Helpers: []model.Helper{{Description: "Collecting logs", Running: true}, {Description: "done one", Running: false}}},
		}}
		o.Bots["rev"] = model.BotObservation{Known: true, LastActive: now.Add(-3 * time.Hour), Sessions: []model.Session{
			{ID: "s2", Running: true, Started: now.Add(-5 * time.Hour), Updated: now.Add(-2 * time.Hour)},
		}}
		o.Mails = []model.Mail{
			{ID: "q1", From: "lead", To: "dev", Type: "question", Subject: "Which port?", Time: now.Add(-40 * time.Second)},
			{ID: "q2", From: "lead", To: "rev", Type: "question", Subject: "Ready?", Time: now.Add(-20 * time.Second)},
			{ID: "q3", From: "boss", To: "lead", Type: "question", Subject: "Status?", Time: now.Add(-2 * time.Minute)},
			{ID: "a3", From: "lead", To: "boss", Subject: "Re: status", ReplyTo: "q3", Time: now.Add(-time.Minute)},
		}
	})
	c.tick(context.Background())
	snap := c.Snapshot(context.Background())
	st := snap.State.Status

	checkBusyStatuses(t, st, now)

	if s := st["boss"]; s.State != model.StateSleeping || !s.Since.Equal(now.Add(-time.Hour)) {
		t.Errorf("boss (answered) = %+v", s)
	}
	if s := st["ghost"]; s.State != model.StateUnknown || s.Since != nil {
		t.Errorf("ghost = %+v", s)
	}
	want := model.Counts{Working: 1, Waiting: 1, Sleeping: 2, Unknown: 1, Helpers: 1, Total: 5}
	if snap.State.Counts != want {
		t.Errorf("counts = %+v, want %+v", snap.State.Counts, want)
	}
	if len(snap.State.Links) != 3 || snap.State.Links[0].A != "lead" || snap.State.Links[0].B != "rev" {
		t.Errorf("links = %+v", snap.State.Links)
	}
	_ = clk
}

// checkBusyStatuses checks the bot that works, the stale one and the one that waits.
func checkBusyStatuses(t *testing.T, st map[string]model.BotStatus, now time.Time) {
	if s := st["dev"]; s.State != model.StateWorking || !s.Since.Equal(now.Add(-90*time.Second)) || s.Helpers != 1 || s.Activity != "Running the tests" || len(s.HelperInfo) != 1 {
		t.Errorf("dev = %+v", s)
	}
	if s := st["rev"]; s.State != model.StateSleeping || !s.Stale || !s.Since.Equal(now.Add(-2*time.Hour)) {
		t.Errorf("rev (stale session) = %+v since %v", s, s.Since)
	}
	if s := st["lead"]; s.State != model.StateWaiting || strings.Join(s.WaitingFor, ",") != "dev,rev" || !s.Since.Equal(now.Add(-40*time.Second)) {
		t.Errorf("lead = %+v", s)
	}
}

func TestSinceSurvivesRestart(t *testing.T) {
	// Two fresh collectors over the same data agree on "since": it comes from
	// the source's timestamps, not from when the collector started.
	var sinces []time.Time
	for i := 0; i < 2; i++ {
		c, src, clk := newTest(t)
		clk.Add(time.Duration(i) * 10 * time.Minute)
		src.set(func(o *model.Observation) {
			o.Bots["dev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "s", Running: true, Started: start.Add(-time.Minute), Updated: clk.Now()}}}
		})
		c.tick(context.Background())
		sinces = append(sinces, *c.Snapshot(context.Background()).State.Status["dev"].Since)
	}
	if !sinces[0].Equal(sinces[1]) {
		t.Errorf("since differs after restart: %v vs %v", sinces[0], sinces[1])
	}
}

func TestTransitionsAndMailEvents(t *testing.T) {
	c, src, clk := newTest(t)
	sub, _ := c.Subscribe()
	defer sub.Close()
	if sub.Snapshot.Event != EventSnapshot {
		t.Fatal("first message is not a snapshot")
	}
	// Backfilled mail at the first reading lands in history without a flood
	// of transition events.
	src.set(func(o *model.Observation) {
		o.Mails = []model.Mail{{ID: "old", From: "boss", To: "lead", Subject: "ROUTE: earlier request", Time: start.Add(-time.Hour)}}
	})
	c.tick(context.Background())
	ms := drain(sub)
	if len(ms) != 1 || ms[0].Event != EventSnapshot {
		t.Fatalf("first reading should publish one snapshot, got %v", eventsNames(ms))
	}
	var snap model.Snapshot
	unmarshal(t, ms[0].Data, &snap)
	if len(snap.Events) != 1 || snap.Events[0].Text != "Conductor routed a request to Lumen" || snap.Events[0].Subject != "earlier request" {
		t.Fatalf("backfill events = %+v", snap.Events)
	}

	// Lumen hands a task down and the builder starts working.
	clk.Add(3 * time.Second)
	now := clk.Now()
	src.set(func(o *model.Observation) {
		o.Mails = append(o.Mails, model.Mail{ID: "t1", From: "lead", To: "dev", Subject: "TASK: add the dock", Time: now.Add(-time.Second)})
		o.Bots["dev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "s", Running: true, Started: now, Updated: now}}}
	})
	c.tick(context.Background())
	ms = drain(sub)
	if names := eventsNames(ms); names != "activity,state" {
		t.Fatalf("messages = %s", names)
	}
	got := texts(events(t, ms))
	if got != "Lumen delivered a task to Lumen-Builder | Lumen-Builder started working" {
		t.Fatalf("events = %s", got)
	}
	ev := events(t, ms)[0]
	checkTaskMail(t, ev)

	// The same mail again is not a new event; a helper starts.
	clk.Add(3 * time.Second)
	now = clk.Now()
	src.set(func(o *model.Observation) {
		o.Bots["dev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "s", Running: true, Started: start, Updated: now,
			Helpers: []model.Helper{{Description: "Searching", Running: true}}}}}
	})
	c.tick(context.Background())
	if got := texts(events(t, drain(sub))); got != "Lumen-Builder started a helper" {
		t.Fatalf("events = %s", got)
	}

	// Builder finishes and asks a question; it goes idle and waits.
	clk.Add(3 * time.Second)
	now = clk.Now()
	src.set(func(o *model.Observation) {
		o.Bots["dev"] = model.BotObservation{Known: true, LastActive: now}
		o.Mails = append(o.Mails, model.Mail{ID: "q", From: "dev", To: "lead", Type: "question", Subject: "Which port?", Time: now})
	})
	c.tick(context.Background())
	got = texts(events(t, drain(sub)))
	if got != "Lumen-Builder asked Lumen a question | Lumen-Builder went idle | Lumen-Builder is waiting for Lumen | Lumen-Builder's helper finished" {
		t.Fatalf("events = %s", got)
	}

	checkQuietThenHeartbeat(t, c, clk, sub)
}

// checkTaskMail checks the log line of the task handed down.
func checkTaskMail(t *testing.T, ev model.Event) {
	if !ev.Mail || ev.Bot != "lead" || ev.To[0] != "dev" || ev.Kind != model.KindTask || strings.Join(ev.Teams, ",") != "alpha" {
		t.Errorf("mail event = %+v", ev)
	}
}

// checkQuietThenHeartbeat checks that an unchanged reading sends nothing until the heartbeat is due.
func checkQuietThenHeartbeat(t *testing.T, c *Collector, clk *clock, sub *Subscription) {
	clk.Add(100 * time.Millisecond)
	c.tick(context.Background())
	if ms := drain(sub); len(ms) != 0 {
		t.Fatalf("unchanged reading sent %s", eventsNames(ms))
	}
	clk.Add(2 * time.Second)
	c.tick(context.Background())
	ms := drain(sub)
	if eventsNames(ms) != "heartbeat" {
		t.Fatalf("want heartbeat, got %s", eventsNames(ms))
	}
	var hb Heartbeat
	unmarshal(t, ms[0].Data, &hb)
	if hb.UpdatedAt == nil || !hb.UpdatedAt.Equal(clk.Now()) || hb.Delayed {
		t.Errorf("heartbeat = %+v", hb)
	}
}

func eventsNames(ms []Message) string {
	s := make([]string, len(ms))
	for i, m := range ms {
		s[i] = m.Event
	}
	return strings.Join(s, ",")
}

func TestMailFiltering(t *testing.T) {
	c, src, _ := newTest(t)
	src.set(func(o *model.Observation) {
		o.Mails = []model.Mail{
			{ID: "1", From: "stranger", To: "lead", Subject: "x", Time: start},
			{ID: "2", From: "lead", To: "lead", Subject: "self", Time: start},
			{ID: "3", From: "lead", To: "dev", Subject: "too old", Time: start.Add(-25 * time.Hour)},
			{ID: "", From: "lead", To: "dev", Subject: "no id", Time: start},
			{ID: "4", From: "lead", To: "dev", Subject: "future", Time: start.Add(time.Hour)},
		}
	})
	c.tick(context.Background())
	evs := c.Snapshot(context.Background()).Events
	if len(evs) != 1 || evs[0].Subject != "future" || !evs[0].Time.Equal(start) {
		t.Fatalf("events = %+v", evs)
	}
}

func TestHappeningsDeduplicated(t *testing.T) {
	c, src, clk := newTest(t)
	src.set(func(o *model.Observation) {
		o.Happenings = []model.Happening{
			{Time: start, Bot: "dev", Kind: model.HappenNote},
			{Time: start, Bot: "dev", Kind: model.HappenDeleted, Name: "/tmp/x/old-branch"},
			{Time: start, Bot: "nobody", Kind: model.HappenNote},
		}
	})
	c.tick(context.Background())
	clk.Add(time.Second)
	c.tick(context.Background())
	got := texts(c.Snapshot(context.Background()).Events)
	if got != "Lumen-Builder wrote a work note | Lumen-Builder deleted old-branch" && got != "Lumen-Builder deleted old-branch | Lumen-Builder wrote a work note" {
		t.Fatalf("events = %s", got)
	}
}

func TestSourceFailuresKeepLastGoodPicture(t *testing.T) {
	c, src, clk := newTest(t, func(o *Options) { o.MaxBackoff = 5 * time.Second })
	src.set(func(o *model.Observation) {
		o.Bots["dev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "s", Running: true, Started: start, Updated: start}}}
	})
	if d := c.tick(context.Background()); d != c.Interval() {
		t.Fatalf("delay after success = %v", d)
	}
	src.mu.Lock()
	src.err = errors.New("orca exited with status 1: token=ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789")
	src.mu.Unlock()
	var delays []time.Duration
	for i := 0; i < 5; i++ {
		clk.Add(time.Second)
		delays = append(delays, c.tick(context.Background()))
	}
	if delays[0] != time.Second || delays[1] != 2*time.Second || delays[2] != 4*time.Second || delays[3] != 5*time.Second || delays[4] != 5*time.Second {
		t.Errorf("back-off = %v", delays)
	}
	snap := c.Snapshot(context.Background())
	checkDelayedPicture(t, snap)

	// A panicking source does not crash anything.
	src.mu.Lock()
	src.err, src.panic = nil, true
	src.mu.Unlock()
	c.tick(context.Background())
	if !c.Snapshot(context.Background()).State.Delayed {
		t.Error("panic not reported as delay")
	}

	// Recovery clears the notice.
	src.mu.Lock()
	src.panic = false
	src.mu.Unlock()
	clk.Add(time.Second)
	c.tick(context.Background())
	snap = c.Snapshot(context.Background())
	if snap.State.Delayed || len(snap.State.Notices) != 0 {
		t.Errorf("not recovered: %+v", snap.State)
	}
}

// checkDelayedPicture checks that the last good picture is shown, with a notice that holds no secret.
func checkDelayedPicture(t *testing.T, snap model.Snapshot) {
	if !snap.State.Delayed || snap.State.Status["dev"].State != model.StateWorking {
		t.Errorf("last good picture lost: %+v", snap.State)
	}
	if len(snap.State.Notices) == 0 || snap.State.Notices[0].ID != "delayed" || strings.Contains(snap.State.Notices[0].Text, "ghp_") {
		t.Errorf("notices = %+v", snap.State.Notices)
	}
	if !strings.Contains(snap.State.Notices[0].Text, "Data delayed") {
		t.Errorf("notice text = %q", snap.State.Notices[0].Text)
	}
}

type slowSource struct{}

func (slowSource) Name() string { return "slow" }
func (slowSource) Read(ctx context.Context, _ source.Request) (*model.Observation, error) {
	<-ctx.Done()
	return nil, ctx.Err()
}

func TestSlowSourceTimesOut(t *testing.T) {
	c := New(Options{Source: slowSource{}, Config: testConfig(), ReadTimeout: 30 * time.Millisecond, Interval: 10 * time.Millisecond})
	c.tick(context.Background())
	snap := c.Snapshot(context.Background())
	if !snap.State.Delayed || !strings.Contains(snap.State.Notices[0].Text, "did not answer in time") {
		t.Errorf("state = %+v", snap.State)
	}
}

func TestRedactionEverywhere(t *testing.T) {
	secret := "sk-abcdefghijklmnop1234567890ABCD" //gitleaks:allow
	c, src, clk := newTest(t)
	sub, _ := c.Subscribe()
	defer sub.Close()
	c.tick(context.Background())
	clk.Add(time.Second)
	src.set(func(o *model.Observation) {
		o.Bots["dev"] = model.BotObservation{Known: true, LastSaid: "my key is " + secret, Notes: []string{"note " + secret},
			Jobs:     []model.Job{{Name: "job " + secret, Schedule: "30 12 * * *", LastResult: "failed: " + secret}},
			Sessions: []model.Session{{ID: "s", Running: true, Started: start, Updated: clk.Now(), Activity: "export KEY=" + secret, Helpers: []model.Helper{{Description: "helper " + secret, Running: true}}}}}
		o.Mails = []model.Mail{{ID: "m", From: "lead", To: "dev", Subject: "TASK use " + secret, Time: clk.Now()}}
		o.Happenings = []model.Happening{{Time: clk.Now(), Bot: "dev", Kind: model.HappenDeleted, Name: secret}}
	})
	c.tick(context.Background())
	all := sub.Snapshot.Data
	for _, m := range drain(sub) {
		all = append(all, m.Data...)
	}
	snap, _ := json.Marshal(c.Snapshot(context.Background()))
	all = append(all, snap...)
	if strings.Contains(string(all), "sk-abc") {
		t.Fatalf("secret reached the browser data:\n%s", all)
	}
	if !strings.Contains(string(snap), "daily at 12:30") {
		t.Error("schedule not in plain words")
	}
}

func TestSlowSubscriberIsDropped(t *testing.T) {
	c, src, clk := newTest(t)
	sub, _ := c.Subscribe()
	c.tick(context.Background())
	for i := 0; i < subscriberBuffer+5; i++ {
		clk.Add(2 * time.Second)
		n := i
		src.set(func(o *model.Observation) {
			o.Bots["boss"] = model.BotObservation{Known: true, LastActive: start.Add(time.Duration(n) * time.Second)}
		})
		c.tick(context.Background())
	}
	if c.Subscribers() != 0 {
		t.Fatal("slow subscriber still registered")
	}
	count := 0
	for range sub.C {
		count++
	}
	if count != subscriberBuffer {
		t.Errorf("got %d buffered messages", count)
	}
	sub.Close() // closing twice is harmless
}

func TestSubscriberLimit(t *testing.T) {
	c, _, _ := newTest(t, func(o *Options) { o.MaxSubscribers = 2 })
	a, _ := c.Subscribe()
	b, _ := c.Subscribe()
	if _, err := c.Subscribe(); !errors.Is(err, ErrTooManySubscribers) {
		t.Fatalf("third subscriber: %v", err)
	}
	a.Close()
	if _, err := c.Subscribe(); err != nil {
		t.Fatalf("after close: %v", err)
	}
	b.Close()
}

func TestSnapshotReadsOnceWhenUnwatched(t *testing.T) {
	c, src, clk := newTest(t)
	c.Snapshot(context.Background())
	c.Snapshot(context.Background())
	if src.Reads() != 1 {
		t.Fatalf("reads = %d", src.Reads())
	}
	clk.Add(time.Second)
	snap := c.Snapshot(context.Background())
	if src.Reads() != 2 {
		t.Fatalf("reads = %d", src.Reads())
	}
	if snap.App.Name != "agent-monitor" || snap.App.Version != "test" || len(snap.Bots) != 5 || snap.Bots[2].Depth != 2 || snap.Bots[0].Item != "" || snap.App.Theme != (model.ThemeInfo{}) {
		t.Errorf("snapshot = %+v", snap.App)
	}
	if len(snap.Teams) != 2 || snap.Teams[1].Label != "Alpha" {
		t.Errorf("teams = %+v", snap.Teams)
	}
}

func TestConfigReload(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "config.json")
	write := func(c *config.Config) {
		b, _ := json.Marshal(c)
		if err := putFile(path, b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	cfg := testConfig()
	write(cfg)
	c, _, clk := newTest(t, func(o *Options) { o.Config = cfg; o.Watcher = config.NewWatcher(path) })
	sub, _ := c.Subscribe()
	defer sub.Close()
	c.tickChecked()
	drain(sub)

	renamed := testConfig()
	renamed.Bots[1].Name = "Lumen Prime"
	write(renamed)
	clk.Add(time.Second)
	c.tickChecked()
	ms := drain(sub)
	if eventsNames(ms) != "snapshot" {
		t.Fatalf("reload published %s", eventsNames(ms))
	}
	var snap model.Snapshot
	unmarshal(t, ms[0].Data, &snap)
	if snap.Bots[1].Name != "Lumen Prime" || len(snap.State.Notices) != 0 {
		t.Fatalf("reload not applied: %+v %+v", snap.Bots[1], snap.State.Notices)
	}

	// An invalid file keeps the last good settings and says why.
	put(t, path, []byte(`{"version": 1, "bots": []}`))
	clk.Add(time.Second)
	c.tickChecked()
	snap = c.Snapshot(context.Background())
	if snap.Bots[1].Name != "Lumen Prime" || len(snap.State.Notices) != 1 || !strings.Contains(snap.State.Notices[0].Text, "last good settings") {
		t.Fatalf("invalid reload: %+v %+v", snap.Bots[1], snap.State.Notices)
	}

	// A port change is reported as needing a restart.
	moved := testConfig()
	moved.Port = 9999
	write(moved)
	clk.Add(time.Second)
	c.tickChecked()
	snap = c.Snapshot(context.Background())
	if len(snap.State.Notices) != 1 || snap.State.Notices[0].ID != "restart" || !strings.Contains(snap.State.Notices[0].Text, "port") {
		t.Fatalf("restart notice: %+v", snap.State.Notices)
	}
}

func TestDemoNotices(t *testing.T) {
	c, _, _ := newTest(t, func(o *Options) { o.Origin = config.Origin{Demo: true} })
	if n := c.Snapshot(context.Background()).State.Notices; len(n) != 1 || n[0].ID != "demo" || !strings.Contains(n[0].Text, "Demo mode") {
		t.Errorf("notices = %+v", n)
	}
}

func TestHistoryAndMemoryBounded(t *testing.T) {
	c, src, clk := newTest(t, func(o *Options) { o.Keep = 20; o.KeepPerTeam = 5 })
	for i := 0; i < 200; i++ {
		clk.Add(10 * time.Minute)
		now := clk.Now()
		n := i
		src.set(func(o *model.Observation) {
			o.Mails = []model.Mail{{ID: "m" + string(rune('a'+n%26)) + now.String(), From: "lead", To: "dev", Subject: "TASK x", Time: now}}
		})
		c.tick(context.Background())
	}
	snap := c.Snapshot(context.Background())
	if len(snap.Events) > 25 {
		t.Errorf("history holds %d events", len(snap.Events))
	}
	c.mu.Lock()
	mails := len(c.mails.byID)
	c.mu.Unlock()
	if mails > int(MailWindow/(10*time.Minute))+1 {
		t.Errorf("mail store holds %d mails", mails)
	}
}

func TestActivityBatchOldestFirst(t *testing.T) {
	c, src, clk := newTest(t)
	sub, _ := c.Subscribe()
	defer sub.Close()
	c.tick(context.Background())
	drain(sub)
	clk.Add(time.Second)
	now := clk.Now()
	src.set(func(o *model.Observation) {
		o.Happenings = []model.Happening{{Time: now.Add(-900 * time.Millisecond), Bot: "lead", Kind: model.HappenNote}}
		o.Mails = []model.Mail{{ID: "late", From: "lead", To: "dev", Subject: "TASK: x", Time: now.Add(-100 * time.Millisecond)}}
		o.Bots["dev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "s", Running: true, Started: now, Updated: now}}}
	})
	c.tick(context.Background())
	evs := events(t, drain(sub))
	for i := 1; i < len(evs); i++ {
		if evs[i].Time.Before(evs[i-1].Time) {
			t.Fatalf("batch not oldest first: %s", texts(evs))
		}
	}
	if len(evs) != 3 || evs[0].Kind != model.KindNote {
		t.Errorf("events = %s", texts(evs))
	}
}

func TestMailWordedBySubjectWaitingByType(t *testing.T) {
	// Bots send most work as type "question": the sentence follows the
	// subject, while waiting still follows the type.
	c, src, clk := newTest(t)
	now := clk.Now()
	src.set(func(o *model.Observation) {
		o.Mails = []model.Mail{
			{ID: "t1", From: "lead", To: "dev", Type: model.MailQuestion, Subject: "TASK: wire the dock", Time: now.Add(-3 * time.Minute)},
			{ID: "r1", From: "lead", To: "rev", Type: model.MailQuestion, Subject: "REVIEW: commit abc1234", Verdict: model.VerdictSendBack, Time: now.Add(-2 * time.Minute)},
			{ID: "h1", From: "boss", To: "lead", Type: model.MailHandoff, Subject: "SWEEP: nightly", Time: now.Add(-time.Minute)},
		}
	})
	c.tick(context.Background())
	snap := c.Snapshot(context.Background())
	got := texts(snap.Events)
	for _, want := range []string{"Lumen delivered a task to Lumen-Builder", "Lumen asked Lumen-Reviewer to review a change", "Conductor handed a report to Lumen"} {
		if !strings.Contains(got, want) {
			t.Errorf("events %s lack %q", got, want)
		}
	}
	if strings.Contains(got, "a question") || strings.Contains(got, "sent a change back") {
		t.Errorf("events worded by type or by a quoted verdict: %s", got)
	}
	if s := snap.State.Status["lead"]; s.State != model.StateWaiting || strings.Join(s.WaitingFor, ",") != "dev,rev" {
		t.Errorf("lead = %+v", s)
	}
	if s := snap.State.Status["boss"]; s.State == model.StateWaiting {
		t.Errorf("a handoff made boss wait: %+v", s)
	}

	// The answers report back and approve; lead waits no more.
	clk.Add(time.Minute)
	now = clk.Now()
	src.set(func(o *model.Observation) {
		o.Mails = append(o.Mails,
			model.Mail{ID: "t1a", From: "dev", To: "lead", Type: model.MailStatus, Subject: "Re: TASK: wire the dock", ReplyTo: "t1", Time: now.Add(-20 * time.Second)},
			model.Mail{ID: "r1a", From: "rev", To: "lead", Type: model.MailStatus, Subject: "Re: REVIEW: commit abc1234", ReplyTo: "r1", Verdict: model.VerdictApprove, Time: now.Add(-10 * time.Second)},
		)
	})
	c.tick(context.Background())
	snap = c.Snapshot(context.Background())
	got = texts(snap.Events)
	for _, want := range []string{"Lumen-Builder reported back to Lumen", "Lumen-Reviewer approved a change"} {
		if !strings.Contains(got, want) {
			t.Errorf("events %s lack %q", got, want)
		}
	}
	if s := snap.State.Status["lead"]; s.State == model.StateWaiting {
		t.Errorf("lead still waiting: %+v", s)
	}
}

// unmarshal decodes what the code under test wrote.
func unmarshal(t testing.TB, data []byte, v any) {
	t.Helper()
	if err := json.Unmarshal(data, v); err != nil {
		t.Fatal(err)
	}
}

// put writes a file the code under test reads.
func put(t testing.TB, path string, data []byte) {
	t.Helper()
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
}

// touch gives a file a modification time.
func touch(t testing.TB, path string, at time.Time) {
	t.Helper()
	if err := os.Chtimes(path, at, at); err != nil {
		t.Fatal(err)
	}
}

// emptySource answers neither a reading nor an error.
type emptySource struct{ fakeSource }

func (*emptySource) Read(context.Context, source.Request) (*model.Observation, error) {
	return nil, nil
}

func TestEmptyAnswerOfTheSourceIsRefused(t *testing.T) {
	c := New(Options{Source: &emptySource{}, Config: testConfig(), Interval: time.Second, Now: func() time.Time { return start }})
	c.tick(context.Background())
	st := c.Snapshot(context.Background()).State
	if !st.Delayed || len(st.Notices) == 0 || !strings.Contains(st.Notices[0].Text, "returned nothing") {
		t.Fatalf("state = %+v", st)
	}
}

// A source that reports mail without end does not fill the memory.
func TestMailMemoryIsBounded(t *testing.T) {
	s := newMailStore()
	for i := range maxMails + 100 {
		s.add(model.Mail{ID: fmt.Sprint(i), From: "lead", To: "dev", Time: start.Add(time.Duration(i) * time.Millisecond)}, start.Add(time.Hour))
	}
	s.prune(start.Add(time.Hour))
	if len(s.byID) != maxMails {
		t.Fatalf("%d mails kept", len(s.byID))
	}
}
