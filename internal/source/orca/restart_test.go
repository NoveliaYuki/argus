package orca

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/model"
)

// After a restart of the program, the first picture a page gets must have
// every idle bot's real "since", also of the bots whose newest work only
// their chats tell (a scheduled run's own chat, which worktree ps does not
// list, or a chat older than its window), and also of the bots after the
// first three (the safety net reads at most three chats a reading). Until
// a bot's chats answered, its "since" is null and says "pending": never a
// time counted from the program's or the page's start. All data invented.

// restartFake is an invented team at base:
//   - Conductor: its last listed turn ended 5 h ago, a chat 2 h ago;
//   - Lumen: working for 5 minutes;
//   - Lumen-Builder: its last turn ended 30 minutes ago;
//   - Lumen-Reviewer (4th): its home session's turn ended 43 h ago; its
//     scheduled job ran 21 h ago and did its work in a chat of its own;
//   - Tide (5th): nothing in worktree ps's window; a chat 3 days ago.
func restartFake(t *testing.T) *fakeRunner {
	t.Helper()
	h := time.Hour
	at := func(d time.Duration) time.Time { return base.Add(d) }
	f := &fakeRunner{answers: map[string][]byte{}, fail: map[string]error{}}
	f.answers["worktree ps --json --since 2d"] = psAnswer(t,
		home("Conductor", agentRow("ses-c", "done", at(-5*h), at(-5*h))),
		home("Lumen", agentRow("ses-l", "working", at(-5*time.Minute), base)),
		home("Lumen-Builder", agentRow("ses-w", "done", at(-30*time.Minute), at(-30*time.Minute))),
		home("Lumen-Reviewer", agentRow("ses-r", "done", at(-43*h), at(-21*h))))
	f.answers["orchestration inbox --json --full --limit 60"] = inboxAnswer(t)
	chats := func(bot string, list ...map[string]any) {
		b, err := json.Marshal(map[string]any{"ok": true, "result": map[string]any{"bot": bot, "chats": list}})
		if err != nil {
			t.Fatal(err)
		}
		f.answers["bot chats --bot "+bot+" --json"] = b
	}
	chat := func(id string, last time.Time) map[string]any {
		return map[string]any{"id": id, "lastActivityAt": ms(last), "lastSaid": "INVENTED answer"}
	}
	chats("Conductor", chat("ses-c", at(-5*h)), chat("chat-c-mail", at(-2*h)))
	chats("Lumen-Reviewer", chat("ses-r", at(-43*h)), chat("chat-r-run", at(-21*h)))
	chats("Tide", chat("chat-t-old", at(-72*h)))
	const job = "22222222-2222-4222-8222-0000000000a1"
	f.answers["automations list --json"] = []byte(fmt.Sprintf(`{"ok":true,"result":{"automations":[
		{"id":%q,"name":"Nightly check","bot":{"botId":"11111111-1111-4111-8111-000000000004"},
		 "rrule":"0 13 * * *","enabled":true,"lastRunAt":%d,"nextRunAt":%d}],"items":[]}}`,
		job, ms(at(-21*h)), ms(at(3*h))))
	f.answers["automations runs --id "+job+" --json"] = []byte(fmt.Sprintf(`{"ok":true,"result":{"runs":[
		{"status":"completed","chatSessionId":"chat-r-run","createdAt":%d,"startedAt":%d}]}}`,
		ms(at(-21*h-time.Minute)), ms(at(-21*h-time.Minute))))
	return f
}

// restartWants is every bot's status at the start: the state and the
// exact "since" (zero: none, for the bot Orca does not know).
func restartWants() map[string]struct {
	state string
	since time.Time
} {
	h := time.Hour
	type want = struct {
		state string
		since time.Time
	}
	return map[string]want{
		"conductor":      {model.StateSleeping, base.Add(-2 * h)},
		"lumen":          {model.StateWorking, base.Add(-5 * time.Minute)},
		"lumen-builder":  {model.StateSleeping, base.Add(-30 * time.Minute)},
		"lumen-reviewer": {model.StateSleeping, base.Add(-21 * h)},
		"tide":           {model.StateSleeping, base.Add(-72 * h)},
		"ghost":          {model.StateUnknown, time.Time{}},
	}
}

// startAfterRestart starts a fresh source and collector over an invented
// data folder (so that the source follows it as on a real machine) and
// opens a page. The collector's clock runs from base.
func startAfterRestart(t *testing.T, f *fakeRunner) <-chan collector.Message {
	t.Helper()
	data := fakeData(t)
	prof := filepath.Join(data, profilesDir, "default")
	if err := os.MkdirAll(prof, 0o700); err != nil {
		t.Fatal(err)
	}
	for name := range profileFiles {
		if err := os.WriteFile(filepath.Join(prof, name), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	s := newSource("orca", f)
	s.data = newDataWatch(data)
	cfg := testSetup(t)
	s.ensureFolders(cfg)
	started := time.Now()
	c := collector.New(collector.Options{Source: s, Config: cfg,
		Now: func() time.Time { return base.Add(time.Since(started)) }})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { _ = c.Run(ctx); close(done) }()
	sub, err := c.Subscribe()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sub.Close(); cancel(); <-done })
	return sub.C
}

// nextStatuses waits for the next picture the page gets (a snapshot or a
// state message) that has the bots' statuses.
func nextStatuses(t *testing.T, ch <-chan collector.Message) map[string]model.BotStatus {
	t.Helper()
	deadline := time.After(5 * time.Second)
	for {
		select {
		case m, ok := <-ch:
			if !ok {
				t.Fatal("the stream closed")
			}
			var st model.State
			switch m.Event {
			case collector.EventSnapshot:
				var snap model.Snapshot
				if err := json.Unmarshal(m.Data, &snap); err != nil {
					t.Fatal(err)
				}
				st = snap.State
			case collector.EventState:
				if err := json.Unmarshal(m.Data, &st); err != nil {
					t.Fatal(err)
				}
			default:
				continue
			}
			if len(st.Status) > 0 {
				return st.Status
			}
		case <-deadline:
			t.Fatal("no picture with the bots' statuses")
		}
	}
}

// checkSince compares a picture with the wanted statuses. A bot listed in
// pending may instead have no "since" yet, saying so.
func checkSince(t *testing.T, which string, got map[string]model.BotStatus, pending map[string]bool) {
	t.Helper()
	for id, w := range restartWants() {
		st := got[id]
		switch {
		case st.State != w.state:
			t.Errorf("%s: %s is %s, want %s", which, id, st.State, w.state)
		case st.Since == nil && pending[id] && st.SinceUnknown == model.SincePending:
			// Not known yet, and it says so.
		case st.Since == nil && w.since.IsZero():
		case st.Since == nil:
			t.Errorf("%s: %s has no since (%q), want %v ago", which, id, st.SinceUnknown, base.Sub(w.since))
		case !st.Since.Equal(w.since):
			t.Errorf("%s: %s since %v ago, want %v ago (never a time from the start)", which, id, base.Sub(*st.Since), base.Sub(w.since))
		}
	}
}

func TestRestartKnowsEverySinceAtOnce(t *testing.T) {
	f := restartFake(t)
	ch := startAfterRestart(t, f)
	checkSince(t, "the first picture", nextStatuses(t, ch), nil)
	// Every bot Orca knows was asked for its chats once, in that reading.
	for _, name := range []string{"Conductor", "Lumen", "Lumen-Builder", "Lumen-Reviewer", "Tide"} {
		if n := f.count("bot chats --bot " + name + " "); n != 1 {
			t.Errorf("chats of %s ran %d times", name, n)
		}
	}
}

func TestSinceNotKnownUntilTheChatsAnswer(t *testing.T) {
	// Tide's chats fail at first: until they answer, its "since" is not
	// known and the page is told so; they are asked again soon, and the
	// page gets the real time at once.
	setFor(t, &unreadRetry, 300*time.Millisecond)
	f := restartFake(t)
	f.fail["bot chats --bot Tide "] = errors.New("exit status 1")
	ch := startAfterRestart(t, f)
	first := nextStatuses(t, ch)
	if st := first["tide"]; st.Since != nil || st.SinceUnknown != model.SincePending {
		t.Errorf("the first picture: tide = %+v, want no since, pending", st)
	}
	checkSince(t, "the first picture", first, map[string]bool{"tide": true})
	f.set(func(f *fakeRunner) { delete(f.fail, "bot chats --bot Tide ") })
	for i := 0; ; i++ {
		got := nextStatuses(t, ch)
		checkSince(t, fmt.Sprintf("picture %d", i+2), got, map[string]bool{"tide": true})
		if got["tide"].Since != nil {
			break
		}
	}
	if n := f.count("bot chats --bot Tide "); n < 2 {
		t.Errorf("Tide's chats ran %d times", n)
	}
}
