package orca

import (
	"bytes"
	"context"
	"testing"
	"time"
)

// renameInOrca makes the invented orca program call a bot by another name:
// in the workspaces, in the roster of "worktree ps" and in "bot list".
func renameInOrca(f *fakeRunner, from, to string) {
	f.set(func(f *fakeRunner) {
		for key, ans := range f.answers {
			f.answers[key] = bytes.ReplaceAll(ans, []byte(`"name": "`+from+`"`), []byte(`"name": "`+to+`"`))
			f.answers[key] = bytes.ReplaceAll(f.answers[key], []byte(`"bot": "`+from+`"`), []byte(`"bot": "`+to+`"`))
		}
	})
}

// The names come from Orca, matched through the id in the bot's
// bot.json: a bot configured under another name shows Orca's name, and a
// rename in Orca while a page is open shows within a refresh, with the
// bot's workspaces still its own.
func TestOrcaNamesFollowRenames(t *testing.T) {
	f := newFake(t)
	s := newSource("orca", f)
	cfg := testSetup(t)
	cfg.Bots[3].Name = "" // lumen-reviewer: no configured name at all
	obs := read(t, s, cfg, base)
	if got := obs.Bots["lumen-builder"].Name; got != "Lumen-Builder" {
		t.Errorf("builder's name = %q", got)
	}
	if got := obs.Bots["lumen-reviewer"].Name; got != "Lumen-Reviewer" {
		t.Errorf("reviewer's name = %q (configured: none)", got)
	}
	if got := obs.Bots["ghost"].Name; got != "" {
		t.Errorf("a bot Orca does not know has the name %q", got)
	}
	before := obs.Bots["lumen"]
	if len(before.Sessions) == 0 {
		t.Fatal("no sessions for lumen")
	}

	renameInOrca(f, "Lumen", "Lumen Prime")
	obs = read(t, s, cfg, base.Add(5*time.Second))
	got := obs.Bots["lumen"]
	if got.Name != "Lumen Prime" {
		t.Errorf("after the rename the name is %q", got.Name)
	}
	if len(got.Sessions) != len(before.Sessions) || !got.Known {
		t.Errorf("the renamed bot lost its sessions: %d of %d, known %v", len(got.Sessions), len(before.Sessions), got.Known)
	}
	if obs.Bots["lumen-builder"].Name != "Lumen-Builder" {
		t.Errorf("another bot's name changed: %q", obs.Bots["lumen-builder"].Name)
	}
}

// A rename in Orca reaches an open page through the whole chain: the source,
// the collector and its snapshot.
func TestRenameWhileAPageIsOpen(t *testing.T) {
	f := newFake(t)
	s := newSource("orca", f)
	c, _ := startCollector(t, s, 2*time.Second)
	sub, err := c.Subscribe()
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Close()
	nameOf := func(id string) string {
		for _, b := range c.Snapshot(context.Background()).Bots {
			if b.ID == id {
				return b.Name
			}
		}
		return ""
	}
	waitFor(t, "the reading", func() bool { return nameOf("tide") == "Tide" && nameOf("lumen-reviewer") == "Lumen-Reviewer" })
	renameInOrca(f, "Tide", "Tidewater")
	// The change reaches the page without a restart (the safety net's slot
	// or a notification reads again).
	s.mu.Lock()
	s.refresh = 20 * time.Millisecond
	s.mu.Unlock()
	waitFor(t, "the new name", func() bool { return nameOf("tide") == "Tidewater" })
}

// CurrentNames is what "agent-monitor check" prints: one bot list command,
// the bots matched like the running source does.
func TestCurrentNames(t *testing.T) {
	f := newFake(t)
	cfg := testSetup(t)
	cfg.Bots[5].Name = "Configured only"
	names, err := currentNames(context.Background(), cfg, f)
	if err != nil {
		t.Fatal(err)
	}
	if names["tide"] != "Tide" || names["conductor"] != "Conductor" || len(names) != 2 {
		t.Errorf("names = %v", names)
	}
	if calls := f.Calls(); len(calls) != 1 || calls[0] != "bot list --json" {
		t.Errorf("commands = %v", calls)
	}
	f.set(func(f *fakeRunner) { f.fail["bot list"] = context.DeadlineExceeded })
	if _, err := currentNames(context.Background(), cfg, f); err == nil {
		t.Error("a failing orca gave no error")
	}
}
