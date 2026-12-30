package orca

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/model"
	"agentmonitor/internal/source"
)

// A page left and another came back later. Nothing ran in between, so the
// first reading after the pause takes the full status and the inbox at
// once, scans the bots' folders, and the collector logs everything that
// happened meanwhile with the source's own times, in time order. All data
// here is invented.

type manualClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *manualClock) Now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *manualClock) Set(t time.Time) {
	c.mu.Lock()
	c.t = t
	c.mu.Unlock()
}

func ms(t time.Time) int64 { return t.UnixMilli() }

// psAnswer is a "worktree ps" answer with one home workspace per bot.
func psAnswer(t *testing.T, wts ...map[string]any) []byte {
	t.Helper()
	roster := []map[string]any{}
	for i, n := range []string{"Conductor", "Lumen", "Lumen-Builder", "Lumen-Reviewer", "Tide"} {
		roster = append(roster, map[string]any{"id": fmt.Sprintf("o%d", i), "name": n})
	}
	b, err := json.Marshal(map[string]any{"ok": true, "result": map[string]any{"worktrees": wts, "otherBots": roster}})
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func home(bot string, agents ...map[string]any) map[string]any {
	return map[string]any{"worktreeId": "folder:" + strings.ToLower(bot), "bot": bot, "botHome": true, "agents": agents}
}

func agentRow(session, state string, started, updated time.Time, children ...map[string]any) map[string]any {
	if children == nil {
		children = []map[string]any{}
	}
	return map[string]any{"paneKey": "pane-" + session, "orcaSessionId": session, "state": state,
		"stateStartedAt": ms(started), "updatedAt": ms(updated), "subagentObservation": "unverifiable",
		"subagents": []any{}, "children": children}
}

func inboxAnswer(t *testing.T, msgs ...map[string]any) []byte {
	t.Helper()
	if msgs == nil {
		msgs = []map[string]any{}
	}
	b, err := json.Marshal(map[string]any{"ok": true, "result": map[string]any{"count": len(msgs), "messages": msgs}})
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestChangesWhileNobodyWatchedFoundInOneReading(t *testing.T) {
	at := func(d time.Duration) time.Time { return base.Add(d) }
	minute := time.Minute
	f := newFake(t)
	// No chat lists: idle times come from the sessions alone here.
	delete(f.answers, "bot chats --bot Tide --json")
	delete(f.answers, "bot chats --bot Lumen-Builder --json")
	data := fakeData(t)
	s := newSource("orca", f)
	s.data = newDataWatch(data)
	cfg := testSetup(t)
	worker := filepath.Join(cfg.Source.BotsDir, "lumen-builder")
	write(t, filepath.Join(worker, fileDigest), "# Work notes\n## Read the board\n", at(-time.Hour))
	write(t, filepath.Join(worker, fileTasks), "- [ ] build the dock\n", at(-time.Hour))

	// The starting picture: the worker works with a sub-agent.
	f.set(func(f *fakeRunner) {
		f.answers["worktree ps --json --since 2d"] = psAnswer(t,
			home("Conductor", agentRow("ses-c", "done", at(-time.Hour), at(-time.Hour))),
			home("Lumen", agentRow("ses-l", "done", at(-2*time.Hour), at(-2*time.Hour))),
			home("Lumen-Builder", agentRow("ses-w", "working", at(-5*minute), base,
				map[string]any{"id": "c1", "kind": "agent", "membership": "live", "state": "working", "agentType": "general-purpose",
					"description": "find the flaky test", "firstObservedAt": ms(at(-4 * minute))})))
		f.answers["orchestration inbox --json --full --limit 60"] = inboxAnswer(t)
	})
	clk := &manualClock{t: base}
	c := collector.New(collector.Options{Source: s, Config: cfg, Interval: time.Second, Now: clk.Now})
	ctx := context.Background()
	snap := c.Snapshot(ctx)
	if n := len(snap.Events) - countKinds(snap.Events, model.KindRound, model.KindRoundFailed, model.KindChecks); n != 0 {
		t.Fatalf("the starting picture made events: %+v", snap.Events)
	}
	if st := snap.State.Status["lumen-builder"]; st.State != model.StateWorking || st.Helpers != 1 {
		t.Fatalf("worker at the start = %+v", st)
	}
	// A page watched for a moment (the collector looks at the data files).
	s.Due(clk.Now())

	// Half an hour with nobody watching. The worker's sub-agent settles
	// and its turn ends; the coordinator asks the lead a question and ends
	// its turn; the lead starts working with a sub-agent of its own; the
	// worker writes a work note and updates its task list. Orca writes its
	// databases as it goes.
	clk.Set(at(30 * minute))
	f.set(func(f *fakeRunner) {
		f.answers["worktree ps --json --since 2d"] = psAnswer(t,
			home("Conductor", agentRow("ses-c", "done", at(10*minute), at(10*minute))),
			home("Lumen", agentRow("ses-l", "working", at(11*minute), at(30*minute),
				map[string]any{"id": "c2", "kind": "agent", "membership": "live", "state": "working", "agentType": "general-purpose",
					"description": "read the dock's notes", "firstObservedAt": ms(at(12 * minute))})),
			home("Lumen-Builder", agentRow("ses-w", "done", at(8*minute), at(8*minute),
				map[string]any{"id": "c1", "kind": "agent", "membership": "settled", "state": "done", "agentType": "general-purpose",
					"description": "find the flaky test", "firstObservedAt": ms(at(-4 * minute)), "settledAt": ms(at(7 * minute))})))
		f.answers["orchestration inbox --json --full --limit 60"] = inboxAnswer(t, map[string]any{
			"id": "msg-1", "from_handle": "orca_session_id:ses-c", "to_handle": "orca_session_id:ses-l",
			"subject": "TASK: build the dock", "body": "BODY-TEXT", "type": "question", "thread_id": nil,
			"created_at": at(9 * minute).Format(time.RFC3339)})
	})
	appendTo(t, filepath.Join(worker, fileDigest), "## Wired the dock\n", at(13*minute))
	write(t, filepath.Join(worker, fileTasks), "- [x] build the dock\n", at(14*minute))
	touch(t, data, "agent-session-domain.db-wal", at(11*minute))
	touch(t, data, "orchestration.db-wal", at(9*minute))

	// Another page: one reading finds all of it.
	before := len(f.Calls())
	snap = c.Snapshot(ctx)
	ran := strings.Join(f.Calls()[before:], " | ")
	if strings.Count(ran, "worktree ps --json --since 2d") != 1 || strings.Count(ran, "orchestration inbox") != 1 {
		t.Errorf("the reading after the pause ran %q, want the full status and the inbox", ran)
	}
	var got []string
	for i := len(snap.Events) - 1; i >= 0; i-- {
		e := snap.Events[i]
		if countKinds([]model.Event{e}, model.KindRound, model.KindRoundFailed, model.KindChecks) > 0 {
			continue // the scheduled rounds before the start
		}
		got = append(got, fmt.Sprintf("%v %s", e.Time.Sub(base), e.Text))
	}
	want := []string{
		"7m0s Lumen-Builder's helper finished",
		"8m0s Lumen-Builder went idle",
		"9m0s Conductor is waiting for Lumen",
		"9m0s Conductor delivered a task to Lumen",
		"11m0s Lumen started working",
		"12m0s Lumen started a helper",
		"13m0s Lumen-Builder wrote a work note",
		"14m0s Lumen-Builder updated its task list",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("log after the pause, oldest first:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	if st := snap.State.Status["lumen"]; st.State != model.StateWorking || !st.Since.Equal(at(11*minute)) || st.Helpers != 1 {
		t.Errorf("lead = %+v", st)
	}
	// The changes are read: the next look finds nothing to do.
	if isDue(s, at(30*minute+PollEvery)) {
		slot, _ := s.nextSlot(at(30*minute + PollEvery))
		t.Errorf("the look after the reading still found changes to read: pend %v chatsMissing %v slot %d found %v", s.pend, s.chatsMissing, slot, s.data.found)
	}
}

func TestResumeReadsBothParts(t *testing.T) {
	// Without a page nobody looks at the data files, so the reading after
	// the pause cannot know which part changed: it reads both, once.
	dir := fakeData(t)
	p := newPoller(t, dir, true)
	p.run(20 * time.Second)
	// Nobody watches until shortly before the slow commands are due again,
	// so that only the two essential parts fill the next slots.
	gapEnd := p.s.sched["automations"].next.Add(-70 * time.Second)
	if !gapEnd.After(p.now) {
		t.Fatalf("the automations are due too soon (%v)", p.s.sched["automations"].next.Sub(p.start))
	}
	touch(t, dir, "agent-session-domain.db-wal", p.now.Add(time.Second))
	n := len(p.f.Calls())
	if _, err := p.s.Read(context.Background(), sourceRequest(p, gapEnd, true)); err != nil {
		t.Fatal(err)
	}
	var kinds []string
	for _, c := range p.f.Calls()[n:] {
		if k := short(c); k == "wide" || k == "narrow" || k == "inbox" {
			kinds = append(kinds, k)
		}
	}
	sort.Strings(kinds) // read side by side
	if strings.Join(kinds, ",") != "inbox,wide" {
		t.Errorf("the reading after the pause ran %v, want the full status and the inbox", kinds)
	}
	if isDue(p.s, gapEnd.Add(PollEvery)) {
		t.Error("the change seen by the resumed reading was read again")
	}
	// Then the safety net takes the two by turns again, one each slot:
	// never two slots without a reading, which the collector would take
	// for another pause.
	p.now = gapEnd.Add(PollEvery)
	n = len(p.ran)
	p.run(time.Minute)
	var got []string
	for _, r := range p.ran[n:] {
		got = append(got, fmt.Sprintf("%s@%v", r.cmd, (r.at-gapEnd.Sub(p.start)).Round(time.Second)))
	}
	if strings.Join(got, " ") != "inbox@15s wide@30s inbox@45s wide@1m0s" {
		t.Errorf("after the resumed reading: %v, want the inbox and the full status by turns, every 15 s", got)
	}
}

func TestSettledHelpersSayWhenTheyEnded(t *testing.T) {
	settled := psAgent{Kind: "agent", Membership: "settled", ID: "c1", FirstObservedAt: millis{base}, SettledAt: millis{base.Add(time.Minute)}}
	h, ok := childHelper(&settled)
	if !ok || h.Running || !h.Ended.Equal(base.Add(time.Minute)) {
		t.Errorf("settled child = %+v", h)
	}
	live := psAgent{Kind: "agent", Membership: "live", ID: "c2", FirstObservedAt: millis{base}}
	if h, _ := childHelper(&live); !h.Running || !h.Ended.IsZero() {
		t.Errorf("live child = %+v", h)
	}
	done := psAgent{PaneKey: "p", State: "done", StateStartedAt: millis{base.Add(2 * time.Minute)}}
	if h := agentHelper(&done, model.HelperWorker, "wt"); h.Running || !h.Ended.Equal(base.Add(2*time.Minute)) {
		t.Errorf("finished helper worker = %+v", h)
	}
}

// The recorded answer's settled sub-agent says when it ended.
func TestRecordedSettledHelperSaysWhenItEnded(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "worktree-ps-children.json"))
	if err != nil {
		t.Fatal(err)
	}
	var ps psResult
	if err := decode(raw, &ps); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, w := range ps.Worktrees {
		for _, a := range w.Agents {
			for i := range a.Children {
				if string(a.Children[i].Membership) != "settled" {
					continue
				}
				h, _ := childHelper(&a.Children[i])
				found = !h.Ended.IsZero() && h.Ended.Equal(a.Children[i].SettledAt.Time)
			}
		}
	}
	if !found {
		t.Error("the recorded settled sub-agent has no end time")
	}
}

func sourceRequest(p *poller, now time.Time, resume bool) source.Request {
	return source.Request{Now: now, Config: p.cfg, Resume: resume}
}

// countKinds counts the events of the given kinds (the scheduled rounds,
// which come from the run history like old mail).
func countKinds(es []model.Event, kinds ...string) int {
	n := 0
	for _, e := range es {
		for _, k := range kinds {
			if e.Kind == k {
				n++
			}
		}
	}
	return n
}
