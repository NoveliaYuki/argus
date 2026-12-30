package orca

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/model"
)

// One status answer can miss what still runs: on a real team a live
// sub-agent was missing from one reading and back in the next, which
// logged "<Bot>'s helper finished" and, ten seconds later, "<Bot> started a
// helper" for a helper that never stopped. A running helper or session
// that is merely missing counts as ended only when the next status reading
// misses it as well. All data here is invented.

// stateEvents lists the logged changes of state, oldest first, with the time
// of each since the start of the test.
func stateEvents(es []model.Event) []string {
	var out []string
	for i := len(es) - 1; i >= 0; i-- {
		if k := es[i].Kind; !es[i].Mail && k != model.KindRound && k != model.KindRoundFailed && k != model.KindChecks {
			out = append(out, fmt.Sprintf("%v %s", es[i].Time.Sub(base), es[i].Text))
		}
	}
	return out
}

// flapPicture says how the lead and the worker are shown.
func flapPicture(snap model.Snapshot) string {
	st := snap.State.Status
	return fmt.Sprintf("lead %s, worker %s with %d helper(s)", st["lumen"].State, st["lumen-builder"].State, st["lumen-builder"].Helpers)
}

// checkFlapsChangeNothing reads answers that miss what runs for one or two
// readings, and then list it again: nothing happened, nothing is logged, and
// the picture never changes.
func checkFlapsChangeNothing(t *testing.T, read func(func() []byte) model.Snapshot, partial, full func() []byte) {
	t.Helper()
	var snap model.Snapshot
	for i, answer := range []func() []byte{partial, full, partial, partial, full} {
		snap = read(answer)
		if got := flapPicture(snap); got != "lead working, worker working with 1 helper(s)" {
			t.Errorf("reading %d: %s", i+1, got)
		}
	}
	if got := stateEvents(snap.Events); len(got) != 0 {
		t.Fatalf("readings missing what runs were logged: %q", got)
	}
}

func TestOneReadingMissingWhatRunsLogsNothing(t *testing.T) {
	f := newFake(t)
	delete(f.answers, "bot chats --bot Tide --json")
	delete(f.answers, "bot chats --bot Lumen-Builder --json")
	data := fakeData(t)
	s := newSource("orca", f)
	s.data = newDataWatch(data)
	cfg := testSetup(t)
	clk := &manualClock{t: base}
	c := collector.New(collector.Options{Source: s, Config: cfg, Interval: time.Second, Now: clk.Now})
	ctx := context.Background()

	child := map[string]any{"id": "c1", "kind": "agent", "membership": "live", "state": "working", "agentType": "general-purpose",
		"description": "find the flaky test", "firstObservedAt": ms(base.Add(-time.Minute))}
	full := func() []byte {
		return psAnswer(t,
			home("Conductor", agentRow("ses-c", "done", base.Add(-time.Hour), base.Add(-time.Hour))),
			home("Lumen", agentRow("ses-l", "working", base.Add(-2*time.Minute), clk.Now())),
			home("Lumen-Builder", agentRow("ses-w", "working", base.Add(-90*time.Second), clk.Now(), child)))
	}
	// The same picture, but the worker's sub-agent and the lead's whole
	// workspace are missing from the answer.
	partial := func() []byte {
		return psAnswer(t,
			home("Conductor", agentRow("ses-c", "done", base.Add(-time.Hour), base.Add(-time.Hour))),
			home("Lumen-Builder", agentRow("ses-w", "working", base.Add(-90*time.Second), clk.Now())))
	}
	f.set(func(f *fakeRunner) {
		f.answers["worktree ps --json --since 2d"] = full()
		f.answers["orchestration inbox --json --full --limit 60"] = inboxAnswer(t)
	})
	snap := c.Snapshot(ctx)
	s.Due(clk.Now())
	// read takes one status reading of the given answer, 1.5 s after the
	// previous one, as Orca's session database changes.
	read := func(answer func() []byte) model.Snapshot {
		t.Helper()
		clk.Set(clk.Now().Add(1500 * time.Millisecond))
		f.set(func(f *fakeRunner) { f.answers["worktree ps --json --since 2d"] = answer() })
		touch(t, data, "agent-session-domain.db-wal", clk.Now())
		s.Due(clk.Now())
		before := f.count("worktree ps")
		snap := c.Snapshot(ctx)
		if f.count("worktree ps") != before+1 {
			t.Fatalf("no status reading at %v", clk.Now().Sub(base))
		}
		return snap
	}
	if got := flapPicture(snap); got != "lead working, worker working with 1 helper(s)" {
		t.Fatalf("start: %s", got)
	}

	checkFlapsChangeNothing(t, read, partial, full)

	// Missing from the status readings of a whole slot (with a reading of
	// the mail in between): they really ended, when the first reading
	// missed them.
	snap = read(partial)
	firstMiss := clk.Now()
	if got := stateEvents(snap.Events); len(got) != 0 {
		t.Fatalf("logged at the first miss: %q", got)
	}
	clk.Set(clk.Now().Add(1500 * time.Millisecond))
	touch(t, data, "orchestration.db-wal", clk.Now())
	s.Due(clk.Now())
	statusBefore := f.count("worktree ps")
	snap = c.Snapshot(ctx)
	if f.count("worktree ps") != statusBefore || len(stateEvents(snap.Events)) != 0 {
		t.Fatalf("the mail reading read the status or logged: %q", stateEvents(snap.Events))
	}
	for clk.Now().Add(1500*time.Millisecond).Sub(firstMiss) < goneFor {
		snap = read(partial)
		if got := stateEvents(snap.Events); len(got) != 0 {
			t.Fatalf("logged %v after the first miss: %q", clk.Now().Sub(firstMiss), got)
		}
	}
	snap = read(partial)
	got := stateEvents(snap.Events)
	want := fmt.Sprintf("%v Lumen-Builder's helper finished", firstMiss.Sub(base))
	if len(got) != 2 || got[0] != want || !strings.HasSuffix(got[1], " Lumen went idle") {
		t.Errorf("after a slot without them: %q, want the helper finished at the first miss (%q) and the lead idle", got, want)
	}
	if got := flapPicture(snap); got != "lead sleeping, worker working with 0 helper(s)" {
		t.Errorf("after a slot without them: %s", got)
	}

	// A sub-agent that says it finished (settled, with its time) ends at
	// once, at that time.
	child["membership"], child["state"] = "live", "working"
	child["id"] = "c2"
	snap = read(func() []byte {
		return psAnswer(t,
			home("Conductor", agentRow("ses-c", "done", base.Add(-time.Hour), base.Add(-time.Hour))),
			home("Lumen-Builder", agentRow("ses-w", "working", base.Add(-90*time.Second), clk.Now(), child)))
	})
	settled := clk.Now().Add(time.Second)
	snap = read(func() []byte {
		c2 := map[string]any{"id": "c2", "kind": "agent", "membership": "settled", "state": "done", "agentType": "general-purpose",
			"description": "find the flaky test", "firstObservedAt": ms(base), "settledAt": ms(settled)}
		return psAnswer(t,
			home("Conductor", agentRow("ses-c", "done", base.Add(-time.Hour), base.Add(-time.Hour))),
			home("Lumen-Builder", agentRow("ses-w", "working", base.Add(-90*time.Second), clk.Now(), c2)))
	})
	got = stateEvents(snap.Events)
	if last := got[len(got)-1]; last != fmt.Sprintf("%v Lumen-Builder's helper finished", settled.Sub(base)) {
		t.Errorf("a settled sub-agent: %q", got)
	}
}

func TestAfterAPauseWhatIsGoneIsGone(t *testing.T) {
	// The first reading after a pause holds nothing back: a sub-agent that
	// is no longer listed after a time nobody watched has finished, and
	// that reading must say so.
	f := newFake(t)
	delete(f.answers, "bot chats --bot Tide --json")
	delete(f.answers, "bot chats --bot Lumen-Builder --json")
	data := fakeData(t)
	s := newSource("orca", f)
	s.data = newDataWatch(data)
	cfg := testSetup(t)
	clk := &manualClock{t: base}
	c := collector.New(collector.Options{Source: s, Config: cfg, Interval: time.Second, Now: clk.Now})
	child := map[string]any{"id": "c1", "kind": "agent", "membership": "live", "state": "working", "agentType": "general-purpose",
		"description": "find the flaky test", "firstObservedAt": ms(base.Add(-time.Minute))}
	f.set(func(f *fakeRunner) {
		f.answers["worktree ps --json --since 2d"] = psAnswer(t,
			home("Lumen-Builder", agentRow("ses-w", "working", base.Add(-90*time.Second), base, child)))
		f.answers["orchestration inbox --json --full --limit 60"] = inboxAnswer(t)
	})
	c.Snapshot(context.Background())
	s.Due(clk.Now())
	clk.Set(base.Add(10 * time.Minute))
	f.set(func(f *fakeRunner) {
		f.answers["worktree ps --json --since 2d"] = psAnswer(t,
			home("Lumen-Builder", agentRow("ses-w", "working", base.Add(-90*time.Second), clk.Now())))
	})
	snap := c.Snapshot(context.Background())
	if st := snap.State.Status["lumen-builder"]; st.State != model.StateWorking || st.Helpers != 0 {
		t.Errorf("worker after the pause = %+v", st)
	}
	found := false
	for _, e := range snap.Events {
		found = found || e.Text == "Lumen-Builder's helper finished"
	}
	if !found {
		t.Errorf("the first reading after the pause did not log the finished helper: %+v", snap.Events)
	}
}
