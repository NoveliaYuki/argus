package collector

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/model"
)

// The names come from the data source: a bot's current name in
// the source wins over the configured one, a rename reaches an open page as
// a fresh snapshot, new lines use the new name and old lines keep theirs.
func TestNamesFollowTheSource(t *testing.T) {
	c, src, clk := newTest(t)
	sub, _ := c.Subscribe()
	defer sub.Close()

	// The source names two bots; the others keep their configured names.
	src.set(func(o *model.Observation) {
		for id, name := range map[string]string{"lead": "Lumen Prime", "rev": "Checker"} {
			bo := o.Bots[id]
			bo.Name = name
			o.Bots[id] = bo
		}
		o.Mails = []model.Mail{{ID: "m1", From: "lead", To: "dev", Subject: "TASK: add the dock", Time: start.Add(-time.Second)}}
	})
	c.tick(context.Background())
	snap := lastSnapshot(t, drain(sub))
	names := map[string]string{}
	for _, b := range snap.Bots {
		names[b.ID] = b.Name
	}
	if names["lead"] != "Lumen Prime" || names["rev"] != "Checker" || names["dev"] != "Lumen-Builder" || names["boss"] != "Conductor" {
		t.Fatalf("names = %v", names)
	}
	if got := texts(snap.Events); got != "Lumen Prime delivered a task to Lumen-Builder" {
		t.Fatalf("first line = %s", got)
	}

	// Renamed while the page is open: one fresh snapshot, then new lines
	// with the new name; the old line stays as it was written.
	clk.Add(3 * time.Second)
	now := clk.Now()
	src.set(func(o *model.Observation) {
		bo := o.Bots["lead"]
		bo.Name = "Lumen Third"
		o.Bots["lead"] = bo
		o.Mails = append(o.Mails, model.Mail{ID: "m2", From: "lead", To: "dev", Subject: "TASK: add the shelf", Time: now.Add(-time.Second)})
	})
	c.tick(context.Background())
	ms := drain(sub)
	snap = lastSnapshot(t, ms)
	for _, b := range snap.Bots {
		if b.ID == "lead" && b.Name != "Lumen Third" {
			t.Errorf("the page still shows %q", b.Name)
		}
	}
	var all []string
	for _, e := range snap.Events {
		all = append(all, e.Text)
	}
	got := strings.Join(all, " | ")
	if !strings.Contains(got, "Lumen Third delivered a task to Lumen-Builder") || !strings.Contains(got, "Lumen Prime delivered a task to Lumen-Builder") {
		t.Fatalf("lines = %s", got)
	}

	checkNameFallback(t, c, src, clk, sub)
}

// checkNameFallback checks the name shown when the source stops naming the bot
// (Orca does not know it): the configured name, else the id.
func checkNameFallback(t *testing.T, c *Collector, src *fakeSource, clk *clock, sub *Subscription) {
	clk.Add(3 * time.Second)
	src.set(func(o *model.Observation) {
		bo := o.Bots["lead"]
		bo.Name = ""
		o.Bots["lead"] = bo
	})
	c.tick(context.Background())
	snap := lastSnapshot(t, drain(sub))
	for _, b := range snap.Bots {
		if b.ID == "lead" && b.Name != "Lumen" {
			t.Errorf("fallback name = %q", b.Name)
		}
	}
	c.cfg.Bots[1].Name = ""
	c.mu.Lock()
	c.setConfig(c.cfg)
	c.mu.Unlock()
	for _, b := range c.Snapshot(context.Background()).Bots {
		if b.ID == "lead" && b.Name != "lead" {
			t.Errorf("name without a configured one = %q", b.Name)
		}
	}
}

func lastSnapshot(t *testing.T, ms []Message) model.Snapshot {
	t.Helper()
	var snap model.Snapshot
	found := false
	for _, m := range ms {
		if m.Event == EventSnapshot {
			snap = model.Snapshot{}
			if err := json.Unmarshal(m.Data, &snap); err != nil {
				t.Fatal(err)
			}
			found = true
		}
	}
	if !found {
		t.Fatalf("no snapshot among %s", eventsNames(ms))
	}
	return snap
}
