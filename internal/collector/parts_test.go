package collector

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
)

func TestHelperDetailsAndEvents(t *testing.T) {
	secret := "sk-abcdefghijklmnop1234567890ABCD" //gitleaks:allow
	c, src, clk := newTest(t)
	sub, _ := c.Subscribe()
	defer sub.Close()
	two := []model.Helper{
		{ID: "sub-1", Type: "Explore agent", Description: "find the flaky test, key " + secret, Started: start.Add(-30 * time.Second), Running: true},
		{Kind: model.HelperWorker, Description: "run the long suite", Started: start.Add(-10 * time.Second), Running: true},
		{ID: "sub-old", Description: "done already", Running: false},
	}
	src.set(func(o *model.Observation) {
		o.Bots["dev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "s", Running: true, Started: start, Updated: start, Helpers: two}}}
	})
	c.tick(context.Background())
	drain(sub)
	st := c.Snapshot(context.Background()).State.Status["dev"]
	if st.Helpers != 2 || len(st.HelperList) != 2 {
		t.Fatalf("helpers = %d %+v", st.Helpers, st.HelperList)
	}
	h0, h1 := st.HelperList[0], st.HelperList[1]
	checkTwoHelpers(t, h0, h1)

	// The same helpers again keep their ids; then one finishes and a new
	// one starts.
	clk.Add(time.Second)
	c.tick(context.Background())
	if again := c.Snapshot(context.Background()).State.Status["dev"].HelperList; again[0].ID != h0.ID || again[1].ID != h1.ID {
		t.Errorf("ids changed: %+v", again)
	}
	drain(sub)
	clk.Add(time.Second)
	src.set(func(o *model.Observation) {
		next := []model.Helper{two[0], {ID: "sub-2", Description: "read the docs", Running: true}}
		o.Bots["dev"] = model.BotObservation{Known: true, Sessions: []model.Session{{ID: "s", Running: true, Started: start, Updated: clk.Now(), Helpers: next}}}
	})
	c.tick(context.Background())
	if got := texts(events(t, drain(sub))); got != "Lumen-Builder started a helper | Lumen-Builder's helper finished" {
		t.Errorf("events = %s", got)
	}
	found := false
	for _, e := range c.Snapshot(context.Background()).Events {
		if e.Text == "Lumen-Builder's helper finished" {
			found = e.Kind == model.KindHelperDone
		}
	}
	if !found {
		t.Error("no helperdone event in the history")
	}
}

// checkTwoHelpers checks what is told of a running helper and of a running worker.
func checkTwoHelpers(t *testing.T, h0, h1 model.HelperView) {
	if h0.Kind != model.HelperSubagent || h0.What != "Explore agent" || strings.Contains(h0.Asked, "sk-") || !strings.HasPrefix(h0.Asked, "find the flaky test") ||
		h0.Started == nil || !h0.Started.Equal(start.Add(-30*time.Second)) || h0.State != "running" {
		t.Errorf("first helper = %+v", h0)
	}
	if h1.Kind != model.HelperWorker || h1.What != "helper worker" || h1.Asked != "run the long suite" || h0.ID == h1.ID {
		t.Errorf("second helper = %+v", h1)
	}
}

func TestHelperChangesBeyondTheList(t *testing.T) {
	prev := model.BotStatus{Helpers: 15, HelperList: make([]model.HelperView, model.MaxHelperList)}
	cur := model.BotStatus{Helpers: 13, HelperList: make([]model.HelperView, model.MaxHelperList)}
	for i := range prev.HelperList {
		prev.HelperList[i].ID = string(rune('a' + i))
		cur.HelperList[i].ID = string(rune('a' + i))
	}
	if d := helperChanges(prev, cur, nil); d.started != 0 || d.finished != 2 {
		t.Errorf("started %d finished %d", d.started, d.finished)
	}
}

// partsSource reports the health of its parts, like the orca source.
type partsSource struct {
	fakeSource
	parts []model.SourceStatus
}

func (p *partsSource) Status() []model.SourceStatus {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]model.SourceStatus(nil), p.parts...)
}

func TestSourceStatus(t *testing.T) {
	secret := "ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789"
	clk := &clock{t: start}
	src := &partsSource{fakeSource: fakeSource{obs: idleObs(start)}}
	src.parts = []model.SourceStatus{{ID: "workspaces", Name: "Workspaces", OK: true}, {ID: "jobs", Name: "Jobs", OK: true}}
	c := New(Options{Source: src, Config: testConfig(), Interval: time.Second, Heartbeat: time.Second, Now: clk.Now, ReadTimeout: time.Second})
	sub, _ := c.Subscribe()
	defer sub.Close()
	c.tick(context.Background())
	st := c.Snapshot(context.Background()).State
	if len(st.Sources) != 2 || !st.Sources[0].OK || st.Sources[0].FailingSince != nil || st.Sources[0].LastGood != nil {
		t.Fatalf("sources = %+v", st.Sources)
	}
	// Healthy readings with nothing new send heartbeats, not states.
	drain(sub)
	clk.Add(1100 * time.Millisecond)
	c.tick(context.Background())
	if n := eventsNames(drain(sub)); n != "heartbeat" {
		t.Errorf("healthy reading sent %s", n)
	}

	// A secondary part fails: the reading still succeeds, the part says why.
	since := clk.Now().Add(-time.Minute)
	good := clk.Now().Add(-2 * time.Minute)
	src.mu.Lock()
	src.parts[1] = model.SourceStatus{ID: "jobs", Name: "Jobs", OK: false, FailingSince: &since, LastGood: &good, Reason: "exit code 2 · token " + secret}
	src.mu.Unlock()
	clk.Add(time.Second)
	c.tick(context.Background())
	st = c.Snapshot(context.Background()).State
	j := st.Sources[1]
	if st.Delayed || j.OK || j.FailingSince == nil || !j.FailingSince.Equal(since) || !j.LastGood.Equal(good) || strings.Contains(j.Reason, "ghp_") || !strings.HasPrefix(j.Reason, "exit code 2") {
		t.Errorf("failing part = %+v (delayed %v)", j, st.Delayed)
	}
	if n := eventsNames(drain(sub)); !strings.Contains(n, "state") {
		t.Errorf("a failing part sent no state: %s", n)
	}

	checkWholeReadingFails(t, c, src, clk)
}

// checkWholeReadingFails fails the reading for a reason no part explains and
// checks the "reading" entry, its last good reading and since when it fails,
// until the recovery.
func checkWholeReadingFails(t *testing.T, c *Collector, src *partsSource, clk *clock) {
	var st model.State
	src.mu.Lock()
	src.parts[1].OK = true
	src.err = context.DeadlineExceeded
	src.mu.Unlock()
	lastGood := clk.Now()
	clk.Add(time.Second)
	failStart := clk.Now()
	c.tick(context.Background())
	st = c.Snapshot(context.Background()).State
	r := st.Sources[len(st.Sources)-1]
	if !st.Delayed || r.ID != "reading" || r.OK || r.Reason != "no answer within 1 s" || r.LastGood == nil || !r.LastGood.Equal(lastGood) || !r.FailingSince.Equal(failStart) {
		t.Errorf("reading entry = %+v", r)
	}
	clk.Add(time.Second)
	c.tick(context.Background())
	if r2 := c.Snapshot(context.Background()).State.Sources; !r2[len(r2)-1].FailingSince.Equal(failStart) {
		t.Errorf("failing since moved: %+v", r2[len(r2)-1])
	}

	// Recovery: the entry goes away.
	src.mu.Lock()
	src.err = nil
	src.mu.Unlock()
	clk.Add(time.Second)
	c.tick(context.Background())
	for _, s := range c.Snapshot(context.Background()).State.Sources {
		if !s.OK || s.ID == "reading" {
			t.Errorf("not recovered: %+v", s)
		}
	}
}

func TestSourceStatusWithoutParts(t *testing.T) {
	c, src, clk := newTest(t)
	c.tick(context.Background())
	if s := c.Snapshot(context.Background()).State.Sources; len(s) != 1 || s[0].ID != "reading" || !s[0].OK {
		t.Errorf("sources = %+v", s)
	}
	src.mu.Lock()
	src.err = errors.New("exit status 3")
	src.mu.Unlock()
	clk.Add(time.Second)
	c.tick(context.Background())
	if s := c.Snapshot(context.Background()).State.Sources; len(s) != 1 || s[0].OK || s[0].Reason != "exit status 3" {
		t.Errorf("sources = %+v", s)
	}
}

func TestBuildInSnapshot(t *testing.T) {
	c, _, _ := newTest(t, func(o *Options) { o.Build = "b1234" })
	if b := c.Snapshot(context.Background()).App.Build; b != "b1234" {
		t.Errorf("build = %q", b)
	}
}

func TestTimeZoneOfTheWeatherPlace(t *testing.T) {
	c, _, _ := newTest(t)
	if tz := c.Snapshot(context.Background()).App.TimeZone; tz != "" {
		t.Errorf("time zone without weather = %q", tz)
	}
	c, _, _ = newTest(t, func(o *Options) {
		cfg := *o.Config
		cfg.Weather = config.Weather{Enabled: true, Label: "Harbourtown", Latitude: 1, Longitude: 2, TimeZone: "Pacific/Auckland"}
		o.Config = &cfg
	})
	if tz := c.Snapshot(context.Background()).App.TimeZone; tz != "Pacific/Auckland" {
		t.Errorf("time zone = %q", tz)
	}
}
