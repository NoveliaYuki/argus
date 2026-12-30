package collector

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
)

// These tests prove the collector's side of the safety net: its
// interval reaches the source at start and at once on a reload (without a
// restart notice), the collector follows the source's interval as it
// changes, nothing runs while no page is open whatever the interval, and
// the state tells the page how the picture is kept current.

// refreshSource is a triggered source that takes the safety net's
// interval and reports its watch health.
type refreshSource struct {
	trigSource
	rmu      sync.Mutex
	refresh  []time.Duration
	notified bool
	polled   []string
}

func (s *refreshSource) SetRefresh(d time.Duration) {
	s.rmu.Lock()
	defer s.rmu.Unlock()
	s.refresh = append(s.refresh, d)
}

func (s *refreshSource) Interval() time.Duration {
	s.rmu.Lock()
	defer s.rmu.Unlock()
	if len(s.refresh) == 0 {
		return 0
	}
	return s.refresh[len(s.refresh)-1]
}

func (s *refreshSource) WatchHealth() (bool, []string) {
	s.rmu.Lock()
	defer s.rmu.Unlock()
	return s.notified, append([]string(nil), s.polled...)
}

func (s *refreshSource) sets() []time.Duration {
	s.rmu.Lock()
	defer s.rmu.Unlock()
	return append([]time.Duration(nil), s.refresh...)
}

func writeConfig(t *testing.T, path string, c *config.Config, n int) {
	t.Helper()
	b, _ := json.Marshal(c)
	if err := os.WriteFile(path, b, 0o600); err != nil {
		t.Fatal(err)
	}
	later := time.Now().Add(time.Duration(n) * time.Hour)
	touch(t, path, later)
}

func TestRefreshReachesTheSourceAndAReloadAppliesItAtOnce(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")
	cfg := testConfig()
	cfg.Source.Kind = config.SourceOrca
	cfg.Source.RefreshSeconds = 15
	writeConfig(t, path, cfg, 1)
	src := &refreshSource{trigSource: trigSource{fakeSource: fakeSource{obs: idleObs(start)}}}
	c := New(Options{Source: src, Config: cfg, Watcher: config.NewWatcher(path), Version: "test", Heartbeat: 20 * time.Millisecond})
	if got := src.sets(); len(got) != 1 || got[0] != 15*time.Second {
		t.Fatalf("at start the source was told %v, want 15s", got)
	}
	if c.Interval() != 15*time.Second {
		t.Errorf("the collector's interval is %v, want the source's 15s", c.Interval())
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { _ = c.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()
	sub, err := c.Subscribe()
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Close()
	waitUntil(t, "the first reading", func() bool { return src.Reads() >= 1 })

	// The owner sets 2 s: the source has it at the collector's next look
	// (a heartbeat at the latest), with no restart notice and no reading
	// on a timer.
	cfg2 := testConfig()
	cfg2.Source.Kind = config.SourceOrca
	cfg2.Source.RefreshSeconds = 2
	writeConfig(t, path, cfg2, 2)
	began := time.Now()
	waitUntil(t, "the new interval", func() bool {
		got := src.sets()
		return got[len(got)-1] == 2*time.Second
	})
	// Heartbeats come every 20 ms; the old 15 s timer would be far later.
	if took := time.Since(began); took > 10*time.Second {
		t.Errorf("the new interval reached the source after %v, like the old timer", took)
	}
	snap := c.Snapshot(context.Background())
	for _, n := range snap.State.Notices {
		if n.ID == "restart" {
			t.Errorf("changing refreshSeconds asks for a restart: %q", n.Text)
		}
	}
	if snap.State.Live.RefreshSeconds != 2 {
		t.Errorf("live.refreshSeconds = %d, want 2", snap.State.Live.RefreshSeconds)
	}
	// The pause rule follows the source's own interval as it changes.
	if c.Interval() != 2*time.Second {
		t.Errorf("the collector's interval is %v after the reload, want 2s", c.Interval())
	}
	// Another source setting still needs a restart.
	cfg3 := testConfig()
	cfg3.Source.Kind = config.SourceOrca
	cfg3.Source.RefreshSeconds = 2
	cfg3.Source.StaleAfterMinutes = 9
	writeConfig(t, path, cfg3, 3)
	waitUntil(t, "the restart notice", func() bool {
		for _, n := range c.Snapshot(context.Background()).State.Notices {
			if n.ID == "restart" && strings.Contains(n.Text, "source") {
				return true
			}
		}
		return false
	})
}

func TestNothingRunsWithoutAPageWhateverTheInterval(t *testing.T) {
	cfg := testConfig()
	cfg.Source.Kind = config.SourceOrca
	cfg.Source.RefreshSeconds = 1
	src := &refreshSource{trigSource: trigSource{fakeSource: fakeSource{obs: idleObs(start)}, every: time.Millisecond}}
	src.due = true
	c := New(Options{Source: src, Config: cfg, Version: "test", Heartbeat: 5 * time.Millisecond})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { _ = c.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()
	time.Sleep(1500 * time.Millisecond)
	if src.Reads() != 0 || src.Polls() != 0 || src.Watching() != 0 {
		t.Fatalf("without a page: %d readings, %d looks, %d watches", src.Reads(), src.Polls(), src.Watching())
	}
	sub, err := c.Subscribe()
	if err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "a reading with a page", func() bool { return src.Reads() >= 1 })
	sub.Close()
	waitUntil(t, "the watch to stop", func() bool { return src.Watching() == 0 })
	n, p := src.Reads(), src.Polls()
	time.Sleep(1500 * time.Millisecond)
	if src.Reads() != n || src.Polls() != p {
		t.Errorf("after the page left: %d readings, %d looks", src.Reads()-n, src.Polls()-p)
	}
}

func TestStateTellsHowThePictureIsKeptCurrent(t *testing.T) {
	cfg := testConfig()
	cfg.Source.Kind = config.SourceOrca
	cfg.Source.RefreshSeconds = 20
	clk := &clock{t: start}
	src := &refreshSource{trigSource: trigSource{fakeSource: fakeSource{obs: idleObs(start)}}, notified: true}
	c := New(Options{Source: src, Config: cfg, Version: "test", Interval: time.Second, Heartbeat: time.Second, Now: clk.Now})
	sub, _ := c.Subscribe()
	defer sub.Close()
	c.tick(context.Background())
	ms := drain(sub)
	snap := c.Snapshot(context.Background())
	live := snap.State.Live
	if !live.Notified || len(live.Polled) != 0 || live.RefreshSeconds != 20 {
		t.Errorf("live = %+v", live)
	}
	// The starting picture is no change.
	if live.ChangedAt != nil {
		t.Errorf("changedAt %v after the starting picture", live.ChangedAt)
	}
	_ = ms

	// Readings that change nothing leave it; a heartbeat carries it.
	// (Readings a second apart: the fake's interval, so none is a pause.)
	clk.Add(time.Second)
	c.tick(context.Background())
	if c.Snapshot(context.Background()).State.Live.ChangedAt != nil {
		t.Error("a reading that changed nothing set changedAt")
	}
	// A bot starts working: the picture changed.
	clk.Add(time.Second)
	changeAt := clk.Now()
	src.set(func(o *model.Observation) {
		bo := o.Bots["lead"]
		bo.Sessions = []model.Session{{ID: "s1", Running: true, Started: changeAt, Updated: changeAt}}
		o.Bots["lead"] = bo
	})
	drain(sub)
	c.tick(context.Background())
	got := c.Snapshot(context.Background()).State.Live.ChangedAt
	if got == nil || !got.Equal(changeAt) {
		t.Fatalf("changedAt = %v, want %v", got, changeAt)
	}
	// Later readings without a change keep it, and the heartbeat says it.
	clk.Add(time.Second)
	c.tick(context.Background())
	var hb *Heartbeat
	for _, m := range drain(sub) {
		if m.Event == EventHeartbeat {
			hb = &Heartbeat{}
			unmarshal(t, m.Data, hb)
		}
	}
	if hb == nil || hb.ChangedAt == nil || !hb.ChangedAt.Equal(changeAt) {
		t.Errorf("heartbeat = %+v, want changedAt %v", hb, changeAt)
	}

	checkFallbackToPolling(t, c, src, clk, sub, changeAt)
}

// checkFallbackToPolling checks that a fallback to polling is a state change and no change of the picture.
func checkFallbackToPolling(t *testing.T, c *Collector, src *refreshSource, clk *clock, sub *Subscription, changeAt time.Time) {
	src.rmu.Lock()
	src.notified, src.polled = false, []string{"the folder of Lumen (looked at every 1 s)"}
	src.rmu.Unlock()
	clk.Add(time.Second)
	c.tick(context.Background())
	var st *model.State
	for _, m := range drain(sub) {
		if m.Event == EventState {
			st = &model.State{}
			unmarshal(t, m.Data, st)
		}
	}
	if st == nil || st.Live.Notified || len(st.Live.Polled) != 1 || st.Live.ChangedAt == nil || !st.Live.ChangedAt.Equal(changeAt) {
		t.Errorf("after the fallback: %+v", st)
	}
}

func TestASourceWithoutNotificationsIsNotNotified(t *testing.T) {
	c, _, _ := newTest(t)
	live := c.Snapshot(context.Background()).State.Live
	if live.Notified || live.RefreshSeconds != 0 || live.Polled == nil {
		t.Errorf("a source read on a timer: %+v", live)
	}
}
