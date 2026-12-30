package orca

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/filewatch"
)

// These tests run the source inside the real collector over an invented
// Orca data folder, with the operating system's file-change notifications
// (where the system has them): a change of a data file is read at once
// because it was notified, not because a timer looked; the fallback looks
// at the files where there are no notifications or they failed; a file
// that is replaced keeps being followed; and nothing is watched while no
// page is open.

// notifyOrSkip skips a test on systems without notifications.
func notifyOrSkip(t *testing.T) {
	t.Helper()
	w, err := filewatch.Open(t.TempDir(), []string{"x"}, nil, nil)
	if errors.Is(err, filewatch.ErrUnsupported) {
		t.Skip("no file-change notifications on this system")
	}
	if err != nil {
		t.Fatal(err)
	}
	_ = w.Close()
}

// setFor changes a package setting for one test.
func setFor[T any](t *testing.T, v *T, to T) {
	t.Helper()
	old := *v
	*v = to
	t.Cleanup(func() { *v = old })
}

// liveSource is an idle invented team (so that a change is read with the
// narrow window) over a fresh data folder.
func liveSource(t *testing.T) (*Source, *fakeRunner, string) {
	t.Helper()
	f := newFake(t)
	data := string(f.answers["worktree ps --json --since 2d"])
	data = strings.ReplaceAll(data, `"working"`, `"done"`)
	data = strings.ReplaceAll(data, `"membership": "live"`, `"membership": "settled"`)
	f.answers["worktree ps --json --since 2d"] = []byte(data)
	dir := fakeData(t)
	s := newSource("orca", f)
	s.data = newDataWatch(dir)
	return s, f, dir
}

// watchWith runs the collector with the source as the program does (the
// source's own interval) and opens a page.
func watchWith(t *testing.T, s *Source) (*collector.Collector, func()) {
	t.Helper()
	cfg := testSetup(t)
	s.ensureFolders(cfg) // as New does: the first watch follows the bots' folders
	c := collector.New(collector.Options{Source: s, Config: cfg})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { _ = c.Run(ctx); close(done) }()
	t.Cleanup(func() { cancel(); <-done })
	sub, err := c.Subscribe()
	if err != nil {
		t.Fatal(err)
	}
	return c, sub.Close
}

// settled waits for the readings of the start (the first reading and the
// chats of every bot) to be over.
func settled(t *testing.T, s *Source, f *fakeRunner) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for {
		s.mu.Lock()
		ok := s.ps != nil && s.haveInbox && !s.chatsMissing && s.lane[laneSlow].busy == 0
		state := []any{s.ps != nil, s.haveInbox, s.chatsMissing, s.lane, f.Calls()}
		s.mu.Unlock()
		if ok {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the readings of the start did not end: %v", state)
		}
		time.Sleep(10 * time.Millisecond)
	}
	time.Sleep(50 * time.Millisecond)
}

// readsAfter applies change and waits until a command starting with cmd
// ran. Its callers arrange that nothing else could have read (hour-long
// timers, or the 20 ms look that is the thing tested), so the reading
// arriving at all is the proof; there is no wall-clock limit to fail on a
// busy machine (limit is what a quiet one takes, kept as documentation),
// just a generous hang guard.
func readsAfter(t *testing.T, f *fakeRunner, cmd, what string, limit time.Duration, change func()) {
	t.Helper()
	before := f.count(cmd)
	change()
	deadline := time.Now().Add(60 * time.Second)
	for f.count(cmd) == before {
		if time.Now().After(deadline) {
			t.Fatalf("%s: %q did not run", what, cmd)
		}
		time.Sleep(time.Millisecond)
	}
}

func appendData(t *testing.T, dir, name string) {
	t.Helper()
	fh, err := os.OpenFile(filepath.Join(dir, name), os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = fh.Close() }()
	if _, err := fh.Write([]byte("y")); err != nil {
		t.Fatal(err)
	}
}

func replaceData(t *testing.T, dir, name string) {
	t.Helper()
	tmp := filepath.Join(dir, name+".new")
	if err := os.WriteFile(tmp, []byte("replaced"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(tmp, filepath.Join(dir, name)); err != nil {
		t.Fatal(err)
	}
}

func TestNotificationsReadChangesAtOnce(t *testing.T) {
	notifyOrSkip(t)
	// Without a notification nothing would look at the data files for an
	// hour: every reading below is the notification's.
	setFor(t, &fallbackEvery, time.Hour)
	s, f, dir := liveSource(t)
	_, leave := watchWith(t, s)
	defer leave()
	settled(t, s, f)

	const soon = 500 * time.Millisecond
	readsAfter(t, f, "worktree ps --json --since 2m", "a write of the session database", soon,
		func() { appendData(t, dir, "agent-session-domain.db-wal") })
	readsAfter(t, f, "orchestration inbox --json --full --limit 10", "a write of the mail database", soon,
		func() { appendData(t, dir, "orchestration.db-wal") })
	// Several writes at once (one transaction) cost one command.
	time.Sleep(100 * time.Millisecond)
	before := f.count("worktree ps")
	for i := 0; i < 5; i++ {
		appendData(t, dir, "agent-session-domain.db-wal")
	}
	waitFor(t, "the reading of the burst", func() bool { return f.count("worktree ps") > before })
	time.Sleep(300 * time.Millisecond)
	if n := f.count("worktree ps") - before; n > 2 {
		t.Errorf("five writes at once cost %d status readings", n)
	}
	// The main database files too.
	readsAfter(t, f, "worktree ps", "a write of the session database itself", soon,
		func() { appendData(t, dir, "agent-session-domain.db") })
	readsAfter(t, f, "orchestration inbox", "a write of the mail database itself", soon,
		func() { appendData(t, dir, "orchestration.db") })
}

func TestReplacedDataFilesKeepBeingWatched(t *testing.T) {
	notifyOrSkip(t)
	setFor(t, &fallbackEvery, time.Hour)
	s, f, dir := liveSource(t)
	_, leave := watchWith(t, s)
	defer leave()
	settled(t, s, f)

	const soon = 500 * time.Millisecond
	// Another file renamed over the write-ahead log, then written to.
	readsAfter(t, f, "worktree ps", "a replaced session log", soon,
		func() { replaceData(t, dir, "agent-session-domain.db-wal") })
	time.Sleep(50 * time.Millisecond)
	readsAfter(t, f, "worktree ps", "a write to the replaced session log", soon,
		func() { appendData(t, dir, "agent-session-domain.db-wal") })
	// Deleted (as SQLite does when the last connection closes), created
	// again, written to.
	readsAfter(t, f, "orchestration inbox", "a deleted mail log", soon, func() {
		if err := os.Remove(filepath.Join(dir, "orchestration.db-wal")); err != nil {
			t.Fatal(err)
		}
	})
	time.Sleep(50 * time.Millisecond)
	readsAfter(t, f, "orchestration inbox", "a mail log created again", soon, func() {
		if err := os.WriteFile(filepath.Join(dir, "orchestration.db-wal"), []byte("new"), 0o600); err != nil {
			t.Fatal(err)
		}
	})
	time.Sleep(50 * time.Millisecond)
	readsAfter(t, f, "orchestration inbox", "a write to the new mail log", soon,
		func() { appendData(t, dir, "orchestration.db-wal") })
	// And a second replacement of the same file.
	time.Sleep(50 * time.Millisecond)
	readsAfter(t, f, "worktree ps", "a second replacement", soon,
		func() { replaceData(t, dir, "agent-session-domain.db-wal") })
	time.Sleep(50 * time.Millisecond)
	readsAfter(t, f, "worktree ps", "a write after the second replacement", soon,
		func() { appendData(t, dir, "agent-session-domain.db-wal") })
}

func TestFallbackWithoutNotifications(t *testing.T) {
	setFor(t, &fallbackEvery, 20*time.Millisecond)
	withoutNotifications(t)
	s, f, dir := liveSource(t)
	// No slot of the safety net, so that nothing but the look at the files
	// can read the change; and so a reading of it takes the narrow or the
	// full window, whichever the time since the last full reading says
	// (that is the reading's business, tested with a fake clock).
	s.SetRefresh(time.Hour)
	_, leave := watchWith(t, s)
	defer leave()
	settled(t, s, f)
	if filewatch.Active() != 0 {
		t.Fatal("notifications are open although the system has none")
	}
	// The files are looked at instead (sizes and times), every
	// fallbackEvery.
	readsAfter(t, f, "worktree ps --json --since", "a session change without notifications", time.Second,
		func() { touch(t, dir, "agent-session-domain.db-wal", time.Now().Add(time.Hour)) })
	readsAfter(t, f, "orchestration inbox", "a mail change without notifications", time.Second,
		func() { touch(t, dir, "orchestration.db-wal", time.Now().Add(time.Hour)) })
}

// withoutNotifications makes the system have no file-change notifications
// for one test.
func withoutNotifications(t *testing.T) {
	t.Helper()
	setFor(t, &openWatch, func([]filewatch.Folder, func(string, string), func(error)) (*filewatch.Watch, error) {
		return nil, filewatch.ErrUnsupported
	})
}

// A change of a data file after the watch started but before the first
// look at the files is a change, not that look's baseline; one made while
// no watch ran is found by the next watch. The time is the reading's own
// (a fake clock), so no wall-clock wait decides anything.
func TestFallbackSeesAChangeBeforeTheFirstLook(t *testing.T) {
	withoutNotifications(t)
	s, f, dir := liveSource(t)
	cfg := testSetup(t)
	s.ensureFolders(cfg)
	stop := s.Watch(func() {})
	defer func() { stop() }()
	now := base
	read(t, s, cfg, now)

	now = now.Add(PollEvery)
	touch(t, dir, "agent-session-domain.db-wal", time.Now().Add(time.Hour))
	if !isDue(s, now) {
		t.Fatal("a change made before the first look was taken for its baseline")
	}
	n := f.count("worktree ps --json --since 2m")
	read(t, s, cfg, now)
	if got := f.count("worktree ps --json --since 2m") - n; got != 1 {
		t.Errorf("%d narrow status readings for the change, want 1", got)
	}

	// While no watch runs the files are not looked at; the next watch
	// starts with what changed meanwhile.
	stop()
	touch(t, dir, "orchestration.db-wal", time.Now().Add(2*time.Hour))
	stop = s.Watch(func() {})
	now = now.Add(PollEvery)
	if !isDue(s, now) {
		t.Fatal("a change made while no watch ran was not found by the next one")
	}
	n = f.count("orchestration inbox")
	read(t, s, cfg, now)
	if got := f.count("orchestration inbox") - n; got != 1 {
		t.Errorf("%d inbox readings for the change, want 1", got)
	}
}

func TestFallbackWhenNotificationsFail(t *testing.T) {
	notifyOrSkip(t)
	setFor(t, &fallbackEvery, 20*time.Millisecond)
	setFor(t, &notifyRetry, 300*time.Millisecond)
	var mu sync.Mutex
	var lose func(error)
	opened := 0
	real := openWatch
	setFor(t, &openWatch, func(folders []filewatch.Folder, changed func(string, string), lost func(error)) (*filewatch.Watch, error) {
		mu.Lock()
		defer mu.Unlock()
		opened++
		lose = lost
		return real(folders, changed, lost)
	})
	s, f, dir := liveSource(t)
	_, leave := watchWith(t, s)
	defer leave()
	settled(t, s, f)
	if filewatch.Active() != 1 {
		t.Fatalf("%d notification watches while a page watches, want 1", filewatch.Active())
	}

	// The notifications stop working (as when the folder goes away):
	// everything is read once, and the files are looked at instead.
	before := f.count("worktree ps")
	mu.Lock()
	lose(errors.New("invented failure"))
	mu.Unlock()
	waitFor(t, "a reading after the failure", func() bool { return f.count("worktree ps") > before })
	waitFor(t, "the failed watch to close", func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.notify == nil || opened > 1
	})
	readsAfter(t, f, "orchestration inbox", "a mail change after the failure", time.Second,
		func() { touch(t, dir, "orchestration.db-wal", time.Now().Add(2*time.Hour)) })
	// They are tried again later and work again.
	waitFor(t, "the notifications set up again", func() bool {
		mu.Lock()
		defer mu.Unlock()
		return opened == 2
	})
	setFor(t, &fallbackEvery, time.Hour)
	time.Sleep(50 * time.Millisecond)
	readsAfter(t, f, "worktree ps", "a notified change after the retry", 500*time.Millisecond,
		func() { appendData(t, dir, "agent-session-domain.db-wal") })
}

func TestNothingIsWatchedWithoutAPage(t *testing.T) {
	notifyOrSkip(t)
	s, f, dir := liveSource(t)
	c := collector.New(collector.Options{Source: s, Config: testSetup(t)})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { _ = c.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()

	// Before the first page: nothing watched, nothing read, whatever Orca
	// writes.
	appendData(t, dir, "agent-session-domain.db-wal")
	appendData(t, dir, "orchestration.db-wal")
	time.Sleep(150 * time.Millisecond)
	if n, w := len(f.Calls()), filewatch.Active(); n != 0 || w != 0 {
		t.Fatalf("before any page: %d commands, %d watches", n, w)
	}
	sub, err := c.Subscribe()
	if err != nil {
		t.Fatal(err)
	}
	settled(t, s, f)
	if w := filewatch.Active(); w != 1 {
		t.Errorf("%d watches while a page watches, want 1", w)
	}
	// After the last page: the watch is closed, and writes cause nothing.
	sub.Close()
	waitFor(t, "the watch to close", func() bool { return filewatch.Active() == 0 })
	s.mu.Lock()
	watching := s.watching || s.notify != nil
	s.mu.Unlock()
	if watching {
		t.Error("the source still watches after the last page left")
	}
	n := len(f.Calls())
	appendData(t, dir, "agent-session-domain.db-wal")
	replaceData(t, dir, "orchestration.db-wal")
	time.Sleep(200 * time.Millisecond)
	if m := len(f.Calls()); m != n {
		t.Errorf("%d commands ran after the last page left", m-n)
	}
	// A new page: watched again, and the change in between is found by
	// the reading after the pause.
	before := f.count("worktree ps --json --since 2d")
	sub, err = c.Subscribe()
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Close()
	waitFor(t, "the reading after the pause", func() bool { return f.count("worktree ps --json --since 2d") > before })
	waitFor(t, "the watch of the new page", func() bool { return filewatch.Active() == 1 })
}
