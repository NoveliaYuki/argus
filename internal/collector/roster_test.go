package collector

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
)

// A roster file beside the configuration: a bot it lists shows up while the
// program runs, the configuration's own settings stay, and a roster with a
// problem is told on the page.
func TestRosterReload(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "team.json")
	rosterPath := filepath.Join(dir, "config.json")
	cfg := testConfig()
	b, _ := json.Marshal(cfg)
	put(t, cfgPath, b)
	var tick int
	put := func(text string) {
		put(t, rosterPath, []byte(text))
		tick++
		at := time.Now().Add(time.Duration(tick) * time.Minute)
		touch(t, rosterPath, at)
	}
	put(`{"schema_version":1,"bots":[{"id":"ferret","name":"Ferret","parent":"lead","role":"release"}]}`)
	merged, ro := config.WithRoster(cfg, cfgPath)
	c, _, clk := newTest(t, func(o *Options) {
		o.Config = merged
		o.Origin = config.Origin{Path: cfgPath, Roster: ro}
		o.Watcher = config.NewWatcher(cfgPath)
	})
	sub, _ := c.Subscribe()
	defer sub.Close()
	c.tickChecked()
	drain(sub)
	names := func(s model.Snapshot) string {
		var n []string
		for _, b := range s.Bots {
			n = append(n, b.Name)
		}
		return strings.Join(n, ",")
	}
	snap := c.Snapshot(context.Background())
	if !strings.Contains(names(snap), "Ferret") {
		t.Fatalf("a bot of the roster is missing at the start: %s", names(snap))
	}

	put(`{"schema_version":1,"bots":[{"id":"ferret","name":"Ferret","parent":"lead","role":"release"},{"id":"otter","name":"Otter","parent":"boss","role":"helper"}]}`)
	clk.Add(time.Second)
	c.tickChecked()
	snap = c.Snapshot(context.Background())
	if !strings.Contains(names(snap), "Otter") || !strings.Contains(names(snap), "Lumen-Builder") || len(snap.State.Notices) != 0 {
		t.Fatalf("a roster change was not applied: %s %+v", names(snap), snap.State.Notices)
	}

	put(`{"schema_version":1,"bots":[`)
	clk.Add(time.Second)
	c.tickChecked()
	snap = c.Snapshot(context.Background())
	var note string
	for _, n := range snap.State.Notices {
		if n.ID == "roster" {
			note = n.Text
		}
	}
	if !strings.Contains(note, "roster file") || !strings.Contains(note, "last good") || !strings.Contains(names(snap), "Otter") {
		t.Fatalf("a broken roster: %q %s", note, names(snap))
	}

	put(`{"schema_version":1,"bots":[{"id":"otter","name":"Otter","parent":"boss","role":"helper"}]}`)
	clk.Add(time.Second)
	c.tickChecked()
	snap = c.Snapshot(context.Background())
	if len(snap.State.Notices) != 0 || strings.Contains(names(snap), "Ferret") {
		t.Fatalf("a mended roster: %s %+v", names(snap), snap.State.Notices)
	}
}

func TestRosterNoteAtStart(t *testing.T) {
	c, _, _ := newTest(t, func(o *Options) {
		o.Origin = config.Origin{Roster: config.RosterInfo{Note: "the roster file x has a problem (it is not a JSON object), so its bots are left out"}}
	})
	n := c.Snapshot(context.Background()).State.Notices
	if len(n) != 1 || n[0].ID != "roster" || !strings.HasPrefix(n[0].Text, "The roster file x") {
		t.Errorf("notices = %+v", n)
	}
}
