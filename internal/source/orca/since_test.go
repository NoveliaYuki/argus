package orca

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/model"
)

// "Since" over anonymised recordings of the cases seen on a real team
// (testdata/worktree-ps-since.json and bot-chats-since-*.json, all names,
// ids and texts invented):
//   - Conductor: a session's update time moved 21 h ago without any turn
//     and without any chat (seen live: a session showed "working" for 47 s,
//     then "done" again with its old stateStartedAt, a new updatedAt, and
//     its chat's lastActivityAt unchanged); its last real turn ended 42 h
//     ago.
//   - Lumen: one of Orca's own suggestion runs ("Look around ...") claims
//     to work for hours, with helpers; the home session's update moved 35
//     minutes ago; the last real turn ended 4 h ago.
//   - Tide: the home session's update moved 25 h ago, when a scheduled run
//     of the bot finished in a chat that worktree ps does not list (seen
//     live: the run's chatSessionId is that chat); the run is real work.
//   - Lumen-Builder: working for 5 minutes.

func sinceFake(t *testing.T) *fakeRunner {
	t.Helper()
	f := newFake(t)
	for key, file := range map[string]string{
		"worktree ps --json --since 2d":    "worktree-ps-since.json",
		"bot chats --bot Lumen --json":     "bot-chats-since-lumen.json",
		"bot chats --bot Tide --json":      "bot-chats-since-tide.json",
		"bot chats --bot Conductor --json": "bot-chats-since-conductor.json",
	} {
		data, err := os.ReadFile(filepath.Join("testdata", file))
		if err != nil {
			t.Fatal(err)
		}
		f.answers[key] = data
	}
	f.answers["orchestration inbox --json --full --limit 60"] = []byte(`{"ok":true,"result":{"count":0,"messages":[]}}`)
	return f
}

// checkShownSince checks how long the page says each bot has been as it is.
func checkShownSince(t *testing.T, st map[string]model.BotStatus, now time.Time) {
	t.Helper()
	h := time.Hour
	for _, tc := range []struct {
		bot, state string
		ago        time.Duration
	}{
		{"conductor", model.StateSleeping, 42*h + 2*time.Second},
		{"lumen", model.StateSleeping, 4*h + 2*time.Second},
		{"tide", model.StateSleeping, 25*h + 2*time.Second},
		{"lumen-builder", model.StateWorking, 5*time.Minute + 2*time.Second},
	} {
		got := st[tc.bot]
		if got.State != tc.state || got.Since == nil || now.Sub(*got.Since) != tc.ago {
			var ago time.Duration
			if got.Since != nil {
				ago = now.Sub(*got.Since)
			}
			t.Errorf("%s: %s since %v ago, want %s since %v ago", tc.bot, got.State, ago, tc.state, tc.ago)
		}
	}
	if st["lumen"].Helpers != 0 {
		t.Errorf("lumen shows %d helpers of a suggestion run", st["lumen"].Helpers)
	}
}

func TestSinceFromRealWork(t *testing.T) {
	cfg := testSetup(t)
	f := sinceFake(t)
	s := newSource("orca", f)
	// A few readings, so that every bot's chats were read once.
	var obs *model.Observation
	for i := 0; i < 3; i++ {
		obs = read(t, s, cfg, base.Add(time.Duration(i)*time.Second))
	}
	now := base.Add(2 * time.Second)
	h := time.Hour

	// The suggestion run is no session of the bot at all: not running, no
	// helpers, no activity, and its chat does not count either.
	lumen := obs.Bots["lumen"]
	for _, ss := range lumen.Sessions {
		if ss.ID == "ses-lumen-look" || ss.Running || len(ss.Helpers) > 0 {
			t.Errorf("lumen session %+v: a suggestion run counted", ss)
		}
	}
	if want := base.Add(-4 * h); !lumen.LastActive.Equal(want) {
		t.Errorf("lumen last active %v ago, want 4h (its last real turn)", base.Sub(lumen.LastActive))
	}
	// Turn ends come from the state's start, never from a moved update.
	cond := obs.Bots["conductor"]
	for _, ss := range cond.Sessions {
		if ss.ID == "ses-cond-home" && !ss.Ended.Equal(base.Add(-44*h)) {
			t.Errorf("home session ended %v ago, want 44h", base.Sub(ss.Ended))
		}
	}
	if want := base.Add(-42 * h); !cond.LastActive.Equal(want) {
		t.Errorf("conductor last active %v ago, want 42h (not the home session's moved update 21h ago)", base.Sub(cond.LastActive))
	}
	// A chat worktree ps does not list (a scheduled run) is real work.
	if want := base.Add(-25 * h); !obs.Bots["tide"].LastActive.Equal(want) {
		t.Errorf("tide last active %v ago, want 25h (its newest chat)", base.Sub(obs.Bots["tide"].LastActive))
	}

	// The same through the collector, as the page shows it.
	c := collector.New(collector.Options{Source: s, Config: cfg, Interval: time.Hour, ReadTimeout: 2 * time.Second, Now: func() time.Time { return now }})
	st := c.Snapshot(context.Background()).State.Status
	checkShownSince(t, st, now)
}

func TestSuggestionRunNeverWorks(t *testing.T) {
	// Even hours later, while it still claims to work and reports fresh.
	for _, prompt := range []string{"Look around INVENTED", "  look around INVENTED", "LOOK AROUND"} {
		a := &psAgent{State: "working", Prompt: text(prompt)}
		if !isSuggestion(a) {
			t.Errorf("%q is not taken for a suggestion run", prompt)
		}
	}
	for _, prompt := range []string{"Looking around INVENTED", "Please look around", "", "Look"} {
		if isSuggestion(&psAgent{Prompt: text(prompt)}) {
			t.Errorf("%q taken for a suggestion run", prompt)
		}
	}
}

func TestJobRunRereadsTheBotsChats(t *testing.T) {
	// A scheduled run has its own chat that worktree ps does not list, so
	// the bot's chats are read again after its job ran, not only hourly.
	cfg := testSetup(t)
	f := newFake(t)
	s := newSource("orca", f)
	now := base
	step := func(d time.Duration) {
		for end := now.Add(d); now.Before(end); now = now.Add(10 * time.Second) {
			read(t, s, cfg, now)
		}
	}
	step(5 * time.Minute)
	if n := f.count("bot chats --bot Lumen "); n != 1 {
		t.Fatalf("Lumen's chats ran %d times in five quiet minutes", n)
	}
	// Lumen's job runs (its lastRunAt moves).
	f.set(func(f *fakeRunner) {
		key := "automations list --json"
		f.answers[key] = []byte(strings.Replace(string(f.answers[key]), `"lastRunAt": 1772368200000`, `"lastRunAt": 1772445600000`, 1))
	})
	step(3 * time.Minute)
	if n := f.count("bot chats --bot Lumen "); n != 2 {
		t.Errorf("Lumen's chats ran %d times, want once more after its job ran", n)
	}
	if n := f.count("bot chats --bot Tide "); n != 1 {
		t.Errorf("Tide's chats ran %d times although its job did not run", n)
	}
}
