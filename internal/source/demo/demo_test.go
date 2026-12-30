package demo

import (
	"context"
	"reflect"
	"testing"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
	"agentmonitor/internal/source"
)

var t0 = time.Date(2026, 3, 14, 10, 0, 0, 0, time.UTC)

// treeConfig is an invented setup without projects: a top bot with two
// managers, one of them with a single bot.
func treeConfig() *config.Config {
	return &config.Config{
		Version: config.Version,
		Source:  config.Source{Kind: config.SourceDemo},
		Bots: []config.Bot{
			{ID: "hub", Name: "Hub", Role: "coordinator"},
			{ID: "north", Name: "North", Parent: "hub", Role: "lead"},
			{ID: "north-hand", Name: "North Hand", Parent: "north", Role: "builder"},
			{ID: "south", Name: "South", Parent: "hub", Role: "manager"},
			{ID: "south-maker", Name: "South Maker", Parent: "south", Role: "builder"},
			{ID: "south-check", Name: "South Check", Parent: "south", Role: "reviewer"},
			{ID: "south-scribe", Name: "South Scribe", Parent: "south", Role: "writer"},
		},
	}
}

func read(t *testing.T, d *Demo, c *config.Config, now time.Time) *model.Observation {
	t.Helper()
	obs, err := d.Read(context.Background(), source.Request{Now: now, Config: c})
	if err != nil {
		t.Fatal(err)
	}
	return obs
}

func TestDeterministic(t *testing.T) {
	c := treeConfig()
	a := read(t, New(5, t0), c, t0.Add(time.Hour))
	b := read(t, New(5, t0), c, t0.Add(time.Hour))
	if !reflect.DeepEqual(a, b) {
		t.Fatal("same seed and clock gave different observations")
	}
	other := read(t, New(6, t0), c, t0.Add(time.Hour))
	if reflect.DeepEqual(a.Mails, other.Mails) {
		t.Fatal("different seeds gave the same mail")
	}
}

func TestPlausibleActivity(t *testing.T) {
	for name, c := range map[string]*config.Config{"tree": treeConfig(), "studio": studio()} {
		t.Run(name, func(t *testing.T) { plausible(t, c) })
	}
}

func studio() *config.Config {
	c, _ := config.Example(config.ExampleStudio)
	return c
}

func plausible(t *testing.T, c *config.Config) {
	d := New(42, t0)
	ids := map[string]bool{}
	for _, b := range c.Bots {
		ids[b.ID] = true
	}
	saw := map[string]bool{}
	mailIDs := map[string]model.Mail{}
	for now := t0; now.Before(t0.Add(20 * time.Minute)); now = now.Add(2 * time.Second) {
		obs := read(t, d, c, now)
		if len(obs.Bots) != len(c.Bots) {
			t.Fatalf("bots = %d", len(obs.Bots))
		}
		for id, bo := range obs.Bots {
			plausibleBot(t, id, bo, now, saw)
		}
		for _, m := range obs.Mails {
			plausibleMail(t, m, now, ids, mailIDs, saw)
		}
		for _, h := range obs.Happenings {
			if h.Kind == model.HappenNote {
				saw["note"] = true
			}
		}
	}
	for _, name := range []string{"working", "helper", "question", "reply", "verdict", "task", "note"} {
		if !saw[name] {
			t.Errorf("never saw %s in 20 minutes", name)
		}
	}
}

// plausibleBot checks one bot of a reading, and notes what it was seen doing.
func plausibleBot(t *testing.T, id string, bo model.BotObservation, now time.Time, saw map[string]bool) {
	t.Helper()
	if !bo.Known {
		t.Fatalf("%s unknown", id)
	}
	if bo.LastActive.IsZero() || bo.LastActive.After(now) {
		t.Fatalf("%s last active %v (now %v)", id, bo.LastActive, now)
	}
	for _, s := range bo.Sessions {
		if !s.Running {
			continue
		}
		saw["working"] = true
		if s.Started.After(now) {
			t.Fatalf("session starts in the future")
		}
		for _, h := range s.Helpers {
			if h.Running {
				saw["helper"] = true
			}
		}
	}
}

// plausibleMail checks one message of a reading against what was read before,
// and notes its kind.
func plausibleMail(t *testing.T, m model.Mail, now time.Time, ids map[string]bool, mailIDs map[string]model.Mail, saw map[string]bool) {
	t.Helper()
	if m.Time.After(now) {
		t.Fatalf("mail from the future: %+v", m)
	}
	if !ids[m.From] || !ids[m.To] || m.From == m.To {
		t.Fatalf("mail between unknown bots: %+v", m)
	}
	if prev, ok := mailIDs[m.ID]; ok && !reflect.DeepEqual(prev, m) {
		t.Fatalf("mail id %s changed between readings", m.ID)
	}
	mailIDs[m.ID] = m
	switch {
	case m.Type == model.MailQuestion:
		saw["question"] = true
	case m.Verdict != "":
		saw["verdict"] = true
	case m.ReplyTo != "":
		saw["reply"] = true
	default:
		saw["task"] = true
	}
}

func TestManagersHaveDailyJobs(t *testing.T) {
	c := treeConfig()
	obs := read(t, New(1, t0), c, t0)
	jobs := obs.Bots["north"].Jobs
	if len(jobs) != 1 || jobs[0].Name == "" || !jobs[0].Enabled || jobs[0].LastRun.After(t0) || !jobs[0].NextRun.After(t0) {
		t.Fatalf("jobs = %+v", jobs)
	}
	if len(obs.Bots["north-hand"].Jobs) != 0 {
		t.Error("a bot without children has a job")
	}
}

func TestLastActiveNeverMovesBack(t *testing.T) {
	c := studio()
	d := New(3, t0)
	prev := map[string]time.Time{}
	for now := t0; now.Before(t0.Add(3 * time.Hour)); now = now.Add(37 * time.Second) {
		obs := read(t, d, c, now)
		for id, bo := range obs.Bots {
			if bo.LastActive.Before(prev[id]) {
				t.Fatalf("%s last active moved back at %v", id, now)
			}
			prev[id] = bo.LastActive
		}
	}
}

func TestSingleBotAndCancel(t *testing.T) {
	c, _ := config.Example(config.ExampleSolo)
	d := New(1, t0)
	// A bot on its own works now and then and rests in between.
	working, resting := 0, 0
	for now := t0; now.Before(t0.Add(2 * time.Hour)); now = now.Add(5 * time.Second) {
		obs := read(t, d, c, now)
		if len(obs.Mails) != 0 {
			t.Fatalf("a bot on its own sent mail: %+v", obs.Mails)
		}
		running := false
		for _, s := range obs.Bots["scout"].Sessions {
			running = running || s.Running
		}
		if running {
			working++
		} else {
			resting++
		}
	}
	if working < 100 || resting < 100 {
		t.Errorf("working %d, resting %d readings in two hours", working, resting)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := d.Read(ctx, source.Request{Now: t0, Config: c}); err == nil {
		t.Error("cancelled read succeeded")
	}
}

func TestRegistered(t *testing.T) {
	c := studio()
	s, err := source.Open(c)
	if err != nil || s.Name() != "demo" {
		t.Fatalf("Open: %v %v", s, err)
	}
	if iv, ok := s.(source.Interval); !ok || iv.Interval() <= 0 {
		t.Error("no interval")
	}
	live := &config.Config{Version: 1, Bots: c.Bots}
	if _, err := source.Open(live); err == nil {
		t.Error("orca source opened although none is registered in this package's tests")
	}
}

func TestFloorDiv(t *testing.T) {
	if floorDiv(-1, 8) != -1 || floorDiv(7, 8) != 0 || floorDiv(8, 8) != 1 || floorDiv(-8, 8) != -1 {
		t.Error("floorDiv")
	}
}
