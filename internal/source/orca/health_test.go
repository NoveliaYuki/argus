package orca

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/model"
	"agentmonitor/internal/source"
)

// The source reports the health of its parts to the collector.
var _ source.Reporter = (*Source)(nil)

func TestHelperDetails(t *testing.T) {
	cfg := testSetup(t)
	s := newSource("orca", newFake(t))
	obs := read(t, s, cfg, base)
	byDesc := map[string]model.Helper{}
	for _, ss := range obs.Bots["lumen"].Sessions {
		for _, h := range ss.Helpers {
			byDesc[h.Description] = h
		}
	}
	sub := byDesc["Review the draft"]
	if sub.ID != "sub-1" || sub.Kind != model.HelperSubagent || sub.Type != "example-helper" || !sub.Started.Equal(time.UnixMilli(1772445560000)) {
		t.Errorf("subagent = %+v", sub)
	}
	w := byDesc["Build worker"]
	if w.Kind != model.HelperWorker || w.Type != "example-agent" || !strings.HasSuffix(w.ID, "/term_worker-0001:1") || !w.Started.Equal(time.UnixMilli(1772445480000)) {
		t.Errorf("helper worker = %+v", w)
	}
}

// Recorded (and anonymised) output of a bot running exactly one
// sub-agent: its children list also holds a settled sub-agent and two
// background shell commands. Exactly one helper counts, and the collector
// shows it with what it was asked.
func TestChildrenKinds(t *testing.T) {
	cfg := testSetup(t)
	f := newFake(t)
	data, err := os.ReadFile(filepath.Join("testdata", "worktree-ps-children.json"))
	if err != nil {
		t.Fatal(err)
	}
	f.answers["worktree ps --json --since 2d"] = data
	s := newSource("orca", f)
	obs := read(t, s, cfg, base)
	var running []model.Helper
	for _, ss := range obs.Bots["lumen-builder"].Sessions {
		for _, h := range ss.Helpers {
			if h.Running {
				running = append(running, h)
			}
		}
	}
	if len(running) != 1 {
		t.Fatalf("running helpers = %+v", running)
	}
	h := running[0]
	if h.ID != "0a1b2c3d-0000-4000-8000-000000000002" || h.Type != "general-purpose" || h.Description != "Find the flaky test in the parser suite" ||
		!h.Started.Equal(time.UnixMilli(1772445560000)) {
		t.Errorf("helper = %+v", h)
	}

	c := collector.New(collector.Options{Source: newSource("orca", f), Config: cfg, Now: func() time.Time { return base }})
	st := c.Snapshot(context.Background()).State.Status["lumen-builder"]
	if st.State != model.StateWorking || st.Helpers != 1 || len(st.HelperList) != 1 || st.HelperList[0].Asked != "Find the flaky test in the parser suite" || st.HelperList[0].What != "general-purpose" {
		t.Errorf("status = %+v", st)
	}
}

func partOf(list []model.SourceStatus, id string) (model.SourceStatus, bool) {
	for _, p := range list {
		if p.ID == id {
			return p, true
		}
	}
	return model.SourceStatus{}, false
}

// checkPartsAnswer checks that every part is listed as answering.
func checkPartsAnswer(t *testing.T, list []model.SourceStatus) {
	t.Helper()
	for _, id := range []string{partWorkspaces, partMail, partJobs} {
		p, ok := partOf(list, id)
		if !ok || !p.OK || p.FailingSince != nil || p.LastGood != nil || p.Name == "" || p.Affects == "" || !strings.HasPrefix(p.Command, "orca ") {
			t.Errorf("%s = %+v (listed %v)", id, p, ok)
		}
	}
}

func TestStatusOfParts(t *testing.T) {
	cfg := testSetup(t)
	f := newFake(t)
	s := newSource("orca", f)
	read(t, s, cfg, base)
	list := s.Status()
	checkPartsAnswer(t, list)

	// A secondary command fails with an exit code and a message.
	f.set(func(f *fakeRunner) { f.fail["automations list"] = errors.New("exit status 2: not signed in") })
	failAt := base.Add(3 * time.Minute)
	read(t, s, cfg, failAt)
	jobs, _ := partOf(s.Status(), partJobs)
	if jobs.OK || jobs.Reason != "exit code 2 · not signed in" || !jobs.FailingSince.Equal(failAt) || !jobs.LastGood.Equal(base) {
		t.Errorf("failing jobs = %+v", jobs)
	}
	if ws, _ := partOf(s.Status(), partWorkspaces); !ws.OK {
		t.Errorf("workspaces = %+v", ws)
	}
	// Still failing later: since when stays.
	read(t, s, cfg, failAt.Add(retryFirst+time.Second))
	if jobs, _ = partOf(s.Status(), partJobs); !jobs.FailingSince.Equal(failAt) {
		t.Errorf("failing since moved: %+v", jobs)
	}
	// Recovery.
	f.set(func(f *fakeRunner) { delete(f.fail, "automations list") })
	read(t, s, cfg, failAt.Add(10*time.Minute))
	if jobs, _ = partOf(s.Status(), partJobs); !jobs.OK || jobs.Reason != "" {
		t.Errorf("recovered jobs = %+v", jobs)
	}

	// The essential command times out.
	f.set(func(f *fakeRunner) { f.block = true })
	s.timeout = 30 * time.Millisecond
	if _, err := s.Read(context.Background(), source.Request{Now: failAt.Add(11 * time.Minute), Config: cfg}); err == nil {
		t.Fatal("no error")
	}
	ws, _ := partOf(s.Status(), partWorkspaces)
	if ws.OK || ws.Reason != "no answer within 0 s" || !ws.LastGood.Equal(failAt.Add(10*time.Minute)) {
		t.Errorf("timed out workspaces = %+v", ws)
	}
}

func TestReasonOf(t *testing.T) {
	for _, c := range []struct {
		err  error
		want string
	}{
		{&timeoutError{what: "orca inbox", after: 8 * time.Second}, "no answer within 8 s"},
		{errNotFound, "the orca command was not found"},
		{errors.New("orca worktree ps failed: exit status 2"), "exit code 2"},
		{errors.New("orca worktree ps failed: exit status 1: runtime not reachable"), "exit code 1 · runtime not reachable"},
		{errors.New("orca orchestration: unexpected output (not JSON): invalid character"), "unexpected output (not JSON): invalid character"},
		{context.DeadlineExceeded, "the reading ran out of time"},
	} {
		if got := reasonOf(c.err); got != c.want {
			t.Errorf("reasonOf(%v) = %q, want %q", c.err, got, c.want)
		}
	}
}

func TestForgottenCommands(t *testing.T) {
	s := newSource("orca", newFake(t))
	s.mu.Lock()
	s.note(partChats, "chats:gone", base, errors.New("exit status 1"))
	s.note(partWorkspaces, "worktree ps", base.Add(healthForget+time.Minute), nil)
	s.mu.Unlock()
	if p, ok := partOf(s.Status(), partChats); ok {
		t.Errorf("a command that no longer runs is still listed: %+v", p)
	}
}
