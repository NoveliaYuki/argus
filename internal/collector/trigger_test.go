package collector

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
	"agentmonitor/internal/source"
)

var (
	mtimeBase = time.Now().Add(time.Hour)
	mtimeStep atomic.Int64
)

// bumpMtime gives path a modification time later than every one given before,
// whatever the clock and the file system's resolution say: a watcher that
// compares times then sees each write, even two of the same length made in
// the same instant.
func bumpMtime(path string) {
	at := mtimeBase.Add(time.Duration(mtimeStep.Add(1)) * time.Second)
	if err := os.Chtimes(path, at, at); err != nil {
		panic(err) // no test to tell it to: the file was just written
	}
}

// tickChecked is a reading that also looks at the configuration files, as if
// the file-change notice of the write before it had come. The real notice
// arrives when the system delivers it, which a test that steps by hand must
// not wait for.
func (c *Collector) tickChecked() {
	c.cfgDirty.Store(true)
	c.tick(context.Background())
}

// putFile writes data to path so that it appears in one step with its later
// modification time: a watcher that looks in between sees either the old file
// or the whole new one, never new text under the old time.
func putFile(path string, data []byte, perm os.FileMode) error {
	tmp := path + ".new"
	if err := os.WriteFile(tmp, data, perm); err != nil {
		return err
	}
	bumpMtime(tmp)
	return os.Rename(tmp, path)
}

// A changed configuration file is applied at the next look, by a reading,
// even when the source has nothing new.
func TestTriggeredSourceAppliesConfigAtOnce(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")
	write := func(c *config.Config) {
		b, _ := json.Marshal(c)
		if err := putFile(path, b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	cfg := testConfig()
	write(cfg)
	src := &trigSource{fakeSource: fakeSource{obs: idleObs(start)}, every: 5 * time.Millisecond}
	c := New(Options{Source: src, Config: cfg, Watcher: config.NewWatcher(path), Version: "test"})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { _ = c.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()
	sub, _ := c.Subscribe()
	defer sub.Close()
	waitUntil(t, "the first reading", func() bool { return src.Reads() == 1 })
	renamed := testConfig()
	renamed.Bots[1].Name = "Lumen Prime"
	write(renamed)
	waitUntil(t, "a reading for the new configuration", func() bool { return src.Reads() == 2 })
	waitUntil(t, "the new name", func() bool { return c.Snapshot(context.Background()).Bots[1].Name == "Lumen Prime" })
}

// trigSource is a fake source.Trigger: Due answers what the test set,
// once, and asks to be asked again after every (zero: only when told).
type trigSource struct {
	fakeSource
	tmu      sync.Mutex
	due      bool
	polls    int
	every    time.Duration
	changed  func()
	watching int // Watch called and not stopped
	watches  int
}

func (s *trigSource) Watch(changed func()) func() {
	s.tmu.Lock()
	defer s.tmu.Unlock()
	s.changed = changed
	s.watching++
	s.watches++
	return func() {
		s.tmu.Lock()
		defer s.tmu.Unlock()
		s.watching--
		s.changed = nil
	}
}

func (s *trigSource) Due(now time.Time) (bool, time.Time) {
	s.tmu.Lock()
	defer s.tmu.Unlock()
	s.polls++
	d := s.due
	s.due = false
	var next time.Time
	if s.every > 0 {
		next = now.Add(s.every)
	}
	return d, next
}

// change marks a change due without telling the collector (it finds it
// at its next look); notify also tells it, as a notification does.
func (s *trigSource) change() { s.tmu.Lock(); s.due = true; s.tmu.Unlock() }
func (s *trigSource) notify() {
	s.tmu.Lock()
	s.due = true
	changed := s.changed
	s.tmu.Unlock()
	if changed != nil {
		changed()
	}
}
func (s *trigSource) Polls() int {
	s.tmu.Lock()
	defer s.tmu.Unlock()
	return s.polls
}
func (s *trigSource) Watching() int {
	s.tmu.Lock()
	defer s.tmu.Unlock()
	return s.watching
}

func waitUntil(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(2 * time.Millisecond)
	}
}

// A source that knows when its data changed is read when it says so, not
// on a timer: between changes the collector only looks (Due) and keeps the
// heartbeat going; nothing at all happens while nobody watches.
func TestTriggeredSourceIsReadOnChangeOnly(t *testing.T) {
	src := &trigSource{fakeSource: fakeSource{obs: idleObs(start)}, every: 5 * time.Millisecond}
	c := New(Options{Source: src, Config: testConfig(), Version: "test", Interval: 10 * time.Millisecond, Heartbeat: 20 * time.Millisecond})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { _ = c.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()

	time.Sleep(60 * time.Millisecond)
	if src.Reads() != 0 || src.Polls() != 0 || src.Watching() != 0 {
		t.Fatalf("with nobody watching: %d reads, %d looks, %d watches", src.Reads(), src.Polls(), src.Watching())
	}
	sub, err := c.Subscribe()
	if err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "the first reading", func() bool { return src.Reads() == 1 })
	if src.Watching() != 1 {
		t.Errorf("%d watches while a page watches, want 1", src.Watching())
	}
	// Ten times the collector's own interval without a change: it keeps
	// looking, reads nothing, and the page still hears a heartbeat.
	time.Sleep(150 * time.Millisecond)
	if n := src.Reads(); n != 1 {
		t.Fatalf("%d readings without any change", n)
	}
	if src.Polls() < 5 {
		t.Fatalf("only %d looks in 150 ms", src.Polls())
	}
	beats := 0
	for _, m := range drain(sub) {
		if m.Event == EventHeartbeat {
			beats++
		}
	}
	if beats == 0 {
		t.Error("no heartbeat while nothing changed")
	}
	// A change is read at the next look, once.
	src.change()
	waitUntil(t, "the reading after a change", func() bool { return src.Reads() == 2 })
	time.Sleep(50 * time.Millisecond)
	if n := src.Reads(); n != 2 {
		t.Fatalf("%d readings after one change", n)
	}
	// Nobody watches any more: the looks and the watch stop too.
	sub.Close()
	waitUntil(t, "the watch to stop", func() bool { return src.Watching() == 0 })
	p := src.Polls()
	time.Sleep(60 * time.Millisecond)
	if src.Polls() != p || src.Reads() != 2 {
		t.Errorf("still looking or reading after the last page left: %d looks, %d reads", src.Polls()-p, src.Reads())
	}
}

// A notification is acted on at once: the collector asks the source and
// reads, although the source asked to be asked only on notifications and
// the heartbeat is far away.
func TestTriggeredSourceReadsWhenNotified(t *testing.T) {
	src := &trigSource{fakeSource: fakeSource{obs: idleObs(start)}}
	c := New(Options{Source: src, Config: testConfig(), Version: "test", Interval: time.Hour, Heartbeat: time.Hour})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { _ = c.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()
	sub, _ := c.Subscribe()
	defer sub.Close()
	waitUntil(t, "the first reading", func() bool { return src.Reads() == 1 })
	time.Sleep(50 * time.Millisecond)
	polls := src.Polls()
	if polls > 2 {
		t.Errorf("%d looks without a notification", polls)
	}
	for i := 2; i <= 4; i++ {
		// Interval and heartbeat are an hour: the reading is the
		// notification's, and arriving at all proves it.
		src.notify()
		waitUntil(t, "the reading after a notification", func() bool { return src.Reads() == i })
	}
}

// laneSource is a fake source whose readings run their slow part outside
// the collector's order (source.Request.Outside), as the orca source's
// readings of different parts do: a "slow" reading waits in it until
// released, a "fast" one does not.
type laneSource struct {
	mu      sync.Mutex
	queue   []string // what the next readings are
	release chan struct{}
	built   int
	obs     *model.Observation
	mails   []model.Mail
	due     bool
	changed func()
}

func (s *laneSource) Name() string { return "lanes" }

func (s *laneSource) Watch(changed func()) func() {
	s.mu.Lock()
	s.changed = changed
	s.mu.Unlock()
	return func() {}
}

func (s *laneSource) Due(now time.Time) (bool, time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d := s.due && len(s.queue) > 0
	s.due = false
	return d, time.Time{}
}

func (s *laneSource) next(kind string) {
	s.mu.Lock()
	s.queue = append(s.queue, kind)
	s.due = true
	changed := s.changed
	s.mu.Unlock()
	changed()
}

func (s *laneSource) Read(ctx context.Context, req source.Request) (*model.Observation, error) {
	s.mu.Lock()
	kind := "first"
	if len(s.queue) > 0 {
		kind, s.queue = s.queue[0], s.queue[1:]
	}
	s.mu.Unlock()
	req.RunOutside(func() {
		if kind == "slow" {
			<-s.release
		}
	})
	s.mu.Lock()
	defer s.mu.Unlock()
	s.built++
	if kind != "first" && kind != "slow" {
		s.mails = append(s.mails, model.Mail{ID: kind, From: "lead", To: "dev", Subject: "TASK: " + kind, Type: "question", Time: req.Now})
	}
	cp := *s.obs
	cp.Mails = append([]model.Mail(nil), s.mails...)
	return &cp, nil
}

// A reading that waits outside (a slow command) holds up no other reading:
// a fast one that started later is applied and pushed while it waits.
func TestOverlappingReadingsDoNotWaitForEachOther(t *testing.T) {
	src := &laneSource{release: make(chan struct{}), obs: idleObs(start)}
	c := New(Options{Source: src, Config: testConfig(), Version: "test", Interval: time.Hour, Heartbeat: time.Hour})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { _ = c.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()
	sub, _ := c.Subscribe()
	defer sub.Close()
	built := func() int { src.mu.Lock(); defer src.mu.Unlock(); return src.built }
	waitUntil(t, "the first reading", func() bool { return built() == 1 })
	drain(sub)

	src.next("slow")
	time.Sleep(20 * time.Millisecond)
	src.next("mail-1")
	deadline := time.After(2 * time.Second)
	got := false
	for !got {
		select {
		case m := <-sub.C:
			got = m.Event == EventActivity && strings.Contains(string(m.Data), "mail-1")
		case <-deadline:
			t.Fatal("the fast reading waited for the slow one")
		}
	}
	if built() != 2 {
		t.Errorf("%d observations built while the slow reading waits, want 2", built())
	}
	close(src.release)
	waitUntil(t, "the slow reading", func() bool { return built() == 3 })
	// The slow reading was put together last and applied last: the mail
	// and what it made of the picture stay.
	snap := c.Snapshot(context.Background())
	mails := 0
	for _, e := range snap.Events {
		if e.Mail {
			mails++
		}
	}
	if mails != 1 || snap.State.Status["lead"].State != model.StateWaiting {
		t.Errorf("after the slow reading: %d mail events, lead %s", mails, snap.State.Status["lead"].State)
	}
}

// A failed reading is tried again after the back-off even when nothing
// changes, and the last good picture stays meanwhile.
func TestTriggeredSourceRetriesAfterFailure(t *testing.T) {
	src := &trigSource{fakeSource: fakeSource{obs: idleObs(start)}, every: 5 * time.Millisecond}
	c := New(Options{Source: src, Config: testConfig(), Version: "test", Interval: 10 * time.Millisecond, MaxBackoff: 20 * time.Millisecond})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { _ = c.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()
	sub, _ := c.Subscribe()
	defer sub.Close()
	waitUntil(t, "the first reading", func() bool { return src.Reads() == 1 })
	src.mu.Lock()
	src.err = errors.New("orca is not answering")
	src.mu.Unlock()
	src.change()
	waitUntil(t, "a retry after the failure", func() bool { return src.Reads() >= 3 })
	src.mu.Lock()
	src.err = nil
	src.mu.Unlock()
	waitUntil(t, "recovery", func() bool { return !c.Snapshot(context.Background()).State.Delayed })
}
