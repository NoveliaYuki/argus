package orca

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/config"
)

// These tests drive the source the way the collector does while a page
// watches (Due every PollEvery, Read when it says so), on a fake clock and
// over a fake Orca data folder: commands run because files changed, not
// because time passed, and the slow readings keep their own intervals.

// fakeData makes an invented Orca data folder holding the watched files.
func fakeData(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	for name := range dataFiles {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

// touch changes a data file as a database write does: it grows and gets a
// new modification time.
func touch(t *testing.T, dir, name string, at time.Time) {
	t.Helper()
	p := filepath.Join(dir, name)
	f, err := os.OpenFile(p, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.Write([]byte("y")); err != nil {
		t.Fatal(err)
	}
	must(t, f.Close())
	if err := os.Chtimes(p, at, at); err != nil {
		t.Fatal(err)
	}
}

// isDue asks Due whether a reading is worth taking now.
func isDue(s *Source, now time.Time) bool {
	due, _ := s.Due(now)
	return due
}

// poller plays the collector's loop on a fake clock and records which
// command ran when.
type poller struct {
	t     *testing.T
	s     *Source
	f     *fakeRunner
	cfg   *config.Config
	start time.Time
	now   time.Time
	ran   []ran
	// at runs before each look, with the time since the start.
	at func(d time.Duration)
}

type ran struct {
	at  time.Duration
	cmd string // "wide", "narrow", "inbox", or the command
}

func newPoller(t *testing.T, dataDir string, idle bool) *poller {
	t.Helper()
	f := newFake(t)
	if idle {
		// The recorded picture with nothing running, so that a change is
		// read with the narrow window.
		data := string(f.answers["worktree ps --json --since 2d"])
		data = strings.ReplaceAll(data, `"working"`, `"done"`)
		data = strings.ReplaceAll(data, `"membership": "live"`, `"membership": "settled"`)
		f.answers["worktree ps --json --since 2d"] = []byte(data)
	}
	s := newSource("orca", f)
	s.data = newDataWatch(dataDir)
	return &poller{t: t, s: s, f: f, cfg: testSetup(t), start: base, now: base}
}

// run looks every PollEvery for d and, as the collector does, starts a
// reading whenever the source says so (again after each reading, since
// every reading reads one part).
func (p *poller) run(d time.Duration) {
	p.t.Helper()
	end := p.now.Add(d)
	for p.now.Before(end) {
		if p.at != nil {
			p.at(p.now.Sub(p.start))
		}
		for i := 0; i < 10 && isDue(p.s, p.now); i++ {
			n := len(p.f.Calls())
			read(p.t, p.s, p.cfg, p.now)
			for _, c := range p.f.Calls()[n:] {
				p.ran = append(p.ran, ran{p.now.Sub(p.start), short(c)})
			}
		}
		p.now = p.now.Add(PollEvery)
	}
}

func short(c string) string {
	switch {
	case c == "worktree ps --json --since 2d":
		return "wide"
	case strings.HasPrefix(c, "worktree ps"):
		return "narrow"
	case strings.HasPrefix(c, "orchestration inbox"):
		return "inbox"
	}
	return c
}

// times lists when a command ran, from a time on.
func (p *poller) times(cmd string, from time.Duration) []time.Duration {
	var out []time.Duration
	for _, r := range p.ran {
		if r.cmd == cmd && r.at >= from {
			out = append(out, r.at)
		}
	}
	return out
}

func (p *poller) at0(d time.Duration) []string {
	var out []string
	for _, r := range p.ran {
		if r.at == d {
			out = append(out, r.cmd)
		}
	}
	return out
}

func secs(ds []time.Duration) string {
	parts := make([]string, len(ds))
	for i, d := range ds {
		parts[i] = fmt.Sprintf("%g", d.Seconds())
	}
	return strings.Join(parts, " ")
}

func TestNothingChangesOnlyTheSafetyNetReads(t *testing.T) {
	p := newPoller(t, fakeData(t), true)
	p.run(2 * time.Minute)
	// The first reading takes everything; then, without a single change,
	// only the safety net: one command every 15 s, the full status and
	// the inbox by turns. Never a narrow reading (nothing changed).
	if got := secs(p.times("wide", 0)); got != "0 30 60 90" {
		t.Errorf("full status at %s s, want 0 30 60 90", got)
	}
	if got := secs(p.times("inbox", 0)); got != "0 15 45 75 105" {
		t.Errorf("inbox at %s s, want 0 15 45 75 105", got)
	}
	if n := len(p.times("narrow", 0)); n != 0 {
		t.Errorf("%d narrow readings without a change", n)
	}
	// Per idle minute (after the start): four commands of the two kinds.
	n := len(p.times("wide", time.Minute)) + len(p.times("inbox", time.Minute))
	if n != 4 {
		t.Errorf("%d commands in the second idle minute, want 4", n)
	}

	// Over an idle hour the slow commands (automations, run histories,
	// chats) take slots of the safety net instead of adding commands: never
	// more than one command per slot, and the two essential parts still
	// come round.
	p.run(58 * time.Minute)
	after := 2 * time.Second // the start's readings (chats of every bot) are over
	var all []time.Duration
	for _, r := range p.ran {
		if r.at >= after {
			all = append(all, r.at)
		}
	}
	for i := 1; i < len(all); i++ {
		if all[i]-all[i-1] < SafetyEvery {
			t.Fatalf("two commands %v apart at %v without a change", all[i]-all[i-1], all[i])
		}
	}
	if max := int(time.Hour / SafetyEvery); len(all) > max {
		t.Errorf("%d commands in an idle hour, at most %d", len(all), max)
	}
	for _, cmd := range []string{"wide", "inbox"} {
		ts := p.times(cmd, 0)
		for i := 1; i < len(ts); i++ {
			if gap := ts[i] - ts[i-1]; gap > 4*SafetyEvery {
				t.Errorf("%s readings %v apart at %v", cmd, gap, ts[i])
			}
		}
	}
	if p.f.count("automations list") < 20 {
		t.Errorf("the automations list ran only %d times in an hour", p.f.count("automations list"))
	}
}

func TestChangesAreReadAtTheNextLook(t *testing.T) {
	dir := fakeData(t)
	p := newPoller(t, dir, true)
	p.at = func(d time.Duration) {
		switch d {
		case 5 * time.Second: // just before the look at 5 s
			touch(t, dir, "agent-session-domain.db-wal", p.now)
		case 7*time.Second + 250*time.Millisecond:
			touch(t, dir, "orchestration.db-wal", p.now)
		case 9 * time.Second:
			touch(t, dir, "agent-session-domain.db", p.now)
			touch(t, dir, "orchestration.db", p.now)
		}
	}
	p.run(11 * time.Second)
	// A status change: only the status, with the narrow window, at the
	// next look; a mail change: only the inbox. No slow command rides
	// along, so the change is published as soon as its command answered.
	if got := p.at0(5 * time.Second); strings.Join(got, ",") != "narrow" {
		t.Errorf("at 5 s ran %v, want only the narrow status", got)
	}
	if got := p.at0(7250 * time.Millisecond); strings.Join(got, ",") != "inbox" {
		t.Errorf("at 7.25 s ran %v, want only the inbox", got)
	}
	// Both at once: each in a reading of its own (published as soon as its
	// own command answered), the mail first.
	if got := p.at0(9 * time.Second); strings.Join(got, ",") != "inbox,narrow" {
		t.Errorf("at 9 s ran %v, want both, once each", got)
	}
	// Nothing else ran after the start readings.
	for _, r := range p.ran {
		if r.at > 2*time.Second && r.at != 5*time.Second && r.at != 7250*time.Millisecond && r.at != 9*time.Second {
			t.Errorf("%s ran at %v without a change", r.cmd, r.at)
		}
	}
	if c := p.f.Calls(); !strings.HasPrefix(c[len(c)-1], "worktree ps --json --since 2m") {
		t.Errorf("narrow window: %q", c[len(c)-1])
	}
}

func TestSlowReadingsKeepTheirIntervals(t *testing.T) {
	dir := fakeData(t)
	p := newPoller(t, dir, true)
	// The session database changes every second, the mail database never.
	p.at = func(d time.Duration) {
		if d > 0 && d%time.Second == 0 {
			touch(t, dir, "agent-session-domain.db-wal", p.now)
		}
	}
	p.run(2 * time.Minute)
	// Every change is read once, at once; the full status still comes at
	// least every 30 s (here every 15 s: a change reading takes the full
	// window once half the interval has passed, at no extra cost) ...
	status := append(p.times("narrow", time.Second), p.times("wide", time.Second)...)
	if len(status) != 119 {
		t.Errorf("%d status readings for 119 changes", len(status))
	}
	wides := p.times("wide", 0)
	for i := 1; i < len(wides); i++ {
		if gap := wides[i] - wides[i-1]; gap > WideEvery || gap < WideEvery/2 {
			t.Errorf("full status readings %v apart (at %s)", gap, secs(wides))
			break
		}
	}
	// ... and the inbox, which never changed, keeps its safety interval
	// (beside the change readings: they do not wait for each other).
	inbox := p.times("inbox", 0)
	if got := secs(inbox); got != "0 15 45 75 105" {
		t.Errorf("inbox at %s s", got)
	}
	// The slow commands run only with the safety net's readings.
	slow := map[time.Duration]bool{}
	for _, r := range p.ran {
		if r.cmd == "wide" || r.cmd == "inbox" {
			slow[r.at] = true
		}
	}
	for _, r := range p.ran {
		if strings.HasPrefix(r.cmd, "automations") && !slow[r.at] {
			t.Errorf("%s ran with a change reading at %v", r.cmd, r.at)
		}
	}
}

func TestADatabaseWrittenAtEveryLook(t *testing.T) {
	// Orca writing its session database at every look costs at most one
	// status reading a second, and the other parts still come round.
	dir := fakeData(t)
	p := newPoller(t, dir, true)
	p.at = func(d time.Duration) {
		if d > 0 {
			touch(t, dir, "agent-session-domain.db-wal", p.now)
		}
	}
	p.run(5 * time.Minute)
	status := append(p.times("narrow", time.Second), p.times("wide", time.Second)...)
	if n := len(status); n > 300 || n < 280 {
		t.Errorf("%d status readings in 5 minutes of constant writes, want about one a second", n)
	}
	inbox := p.times("inbox", 0)
	for i := 1; i < len(inbox); i++ {
		if gap := inbox[i] - inbox[i-1]; gap > 3*SafetyEvery {
			t.Errorf("inbox readings %v apart at %v", gap, inbox[i])
		}
	}
	if n := p.f.count("automations list"); n < 2 {
		t.Errorf("the automations list ran %d times in 5 minutes", n)
	}
}

func TestBusyPictureReadsTheFullStatus(t *testing.T) {
	// While a bot works, a change is read with the full window: a session
	// or helper that ends may also vanish from the list.
	dir := fakeData(t)
	p := newPoller(t, dir, false)
	p.at = func(d time.Duration) {
		if d == 3*time.Second {
			touch(t, dir, "agent-session-domain.db-wal", p.now)
		}
	}
	p.run(4 * time.Second)
	if got := p.at0(3 * time.Second); strings.Join(got, ",") != "wide" {
		t.Errorf("at 3 s ran %v, want the full status", got)
	}
}

func TestWithoutDataFolderAFixedCadence(t *testing.T) {
	p := newPoller(t, filepath.Join(t.TempDir(), "no-such-folder"), true)
	p.run(6 * time.Second)
	if got := secs(p.times("wide", 0)); got != "0 1.5 3 4.5" {
		t.Errorf("full status at %s s, want every 1.5 s", got)
	}
	if got := secs(p.times("inbox", 0)); got != "0 1.5 3 4.5" {
		t.Errorf("inbox at %s s, want every 1.5 s", got)
	}
}

func TestReadingsOfOnePartNeverWaitForAnother(t *testing.T) {
	dir := fakeData(t)
	p := newPoller(t, dir, true)
	p.run(2 * time.Second)
	gate := make(chan struct{})
	p.f.set(func(f *fakeRunner) { f.gate = map[string]chan struct{}{"worktree ps": gate} })

	// A status reading hangs in its command.
	touch(t, dir, "agent-session-domain.db-wal", p.now)
	if !isDue(p.s, p.now) {
		t.Fatal("a change of the session database was not due")
	}
	statusDone := make(chan error, 1)
	go func() {
		_, err := p.s.Read(context.Background(), sourceRequest(p, p.now, false))
		statusDone <- err
	}()
	waitFor(t, "the status command", func() bool { return p.f.count("worktree ps") == 2 })

	// Meanwhile Due answers at once, and another change of the sessions
	// is read at once by a second command beside the running one (which
	// may have looked before the change); a third waits for them.
	p.now = p.now.Add(PollEvery)
	touch(t, dir, "agent-session-domain.db-wal", p.now)
	answered := make(chan bool, 1)
	go func() { answered <- isDue(p.s, p.now) }()
	select {
	case due := <-answered:
		if !due {
			t.Error("a change while a status reading ran was not due at once")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Due waited for the running reading")
	}
	secondDone := make(chan error, 1)
	go func() {
		_, err := p.s.Read(context.Background(), sourceRequest(p, p.now, false))
		secondDone <- err
	}()
	waitFor(t, "the second status command", func() bool { return p.f.count("worktree ps") == 3 })
	p.now = p.now.Add(PollEvery)
	touch(t, dir, "agent-session-domain.db-wal", p.now)
	p.s.mu.Lock()
	p.s.takeNotes(p.now)
	p.s.lookAtFiles(p.now)
	third := p.s.changeDue(laneStatus, p.now.Add(Settle))
	p.s.mu.Unlock()
	if third {
		t.Errorf("a third status reading was due while %d ran", LaneOverlap)
	}

	// A mail is read and kept at once, beside the hanging status reading.
	p.now = p.now.Add(PollEvery)
	touch(t, dir, "orchestration.db-wal", p.now)
	if !isDue(p.s, p.now) {
		t.Fatal("a change of the mail database was not due while the status was read")
	}
	inboxDone := make(chan error, 1)
	go func() {
		_, err := p.s.Read(context.Background(), sourceRequest(p, p.now, false))
		inboxDone <- err
	}()
	select {
	case err := <-inboxDone:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("the mail reading waited for the status reading")
	}
	if n := p.f.count("orchestration inbox --json --full --limit 10"); n != 1 {
		t.Errorf("the mail change ran %d small inbox readings, want 1", n)
	}

	// The status readings end; the change seen while two ran is read next.
	close(gate)
	for _, ch := range []chan error{statusDone, secondDone} {
		if err := <-ch; err != nil {
			t.Fatal(err)
		}
	}
	if !isDue(p.s, p.now.Add(time.Second)) {
		t.Error("the change seen while the status was read was not read again")
	}
}

func TestAnOlderAnswerNeverReplacesANewerOne(t *testing.T) {
	// Two readings of a lane ran side by side and the older one answered
	// last: its answer (and its failure) is dropped.
	s := newSource("orca", newFake(t))
	newer := &psResult{Worktrees: []psWorktree{{WorktreeID: "new", Bot: "Lumen"}}}
	older := &psResult{Worktrees: []psWorktree{{WorktreeID: "old", Bot: "Lumen"}}}
	s.keep(readPlan{status: true, wide: true}, &fetched{ps: newer}, base.Add(2*time.Second))
	if kept := s.keep(readPlan{status: true, wide: true}, &fetched{ps: older}, base.Add(time.Second)); kept.status {
		t.Error("a dropped answer still counts as a status reading")
	}
	if got := string(s.ps.Worktrees[0].WorktreeID); got != "new" {
		t.Errorf("the status is %q, want the newer answer", got)
	}
	s.keep(readPlan{status: true, wide: true}, &fetched{psErr: errors.New("invented failure")}, base.Add(time.Second))
	if s.lane[laneStatus].failed != nil {
		t.Error("an older reading's failure counted")
	}
	s.keep(readPlan{inbox: true, limit: InboxFew}, &fetched{inbox: &inboxResult{}}, base.Add(3*time.Second))
	s.keep(readPlan{inbox: true, limit: InboxFew}, &fetched{inboxErr: errors.New("invented failure")}, base.Add(time.Second))
	if s.lane[laneInbox].failed != nil {
		t.Error("an older inbox reading's failure counted")
	}
}

func TestDataFilesAreOnlyLookedAt(t *testing.T) {
	// Only the listed names, only regular files, never opened: a link or
	// a folder under a watched name is no data file.
	dir := t.TempDir()
	if _, err := statData(dir, "secret.key"); err == nil {
		t.Error("statData looked at a name that is not a data file")
	}
	must(t, os.Mkdir(filepath.Join(dir, "orchestration.db"), 0o700))
	if _, err := statData(dir, "orchestration.db"); err == nil {
		t.Error("a folder counted as a data file")
	}
	target := filepath.Join(dir, "elsewhere")
	must(t, os.WriteFile(target, []byte("x"), 0o600))
	if err := os.Symlink(target, filepath.Join(dir, "orchestration.db-wal")); err == nil {
		if _, err := statData(dir, "orchestration.db-wal"); err == nil {
			t.Error("a link counted as a data file")
		}
	}
}

func TestNarrowWindowAndMerge(t *testing.T) {
	for _, tc := range []struct {
		since time.Duration
		want  string
	}{{0, "2m"}, {20 * time.Second, "2m"}, {70 * time.Second, "3m"}, {10 * time.Minute, "11m"}} {
		if got := narrowWindow(tc.since); got != tc.want {
			t.Errorf("narrowWindow(%v) = %s, want %s", tc.since, got, tc.want)
		}
	}
	if err := Allowed(argsWorktreePS(narrowWindow(time.Hour))); err != nil {
		t.Errorf("a narrow window is not allowed: %v", err)
	}
	base := &psResult{
		Worktrees: []psWorktree{{WorktreeID: "a", Bot: "Lumen"}, {WorktreeID: "b", Bot: "Tide"}},
		OtherBots: []rosterEntry{{Name: "Lumen"}, {Name: "Tide"}},
	}
	narrow := &psResult{Worktrees: []psWorktree{{WorktreeID: "b", Bot: "Tide", BotHome: true}, {WorktreeID: "c", Bot: "Lumen"}}}
	got := mergePS(base, narrow)
	var ids []string
	for _, w := range got.Worktrees {
		ids = append(ids, string(w.WorktreeID))
	}
	if strings.Join(ids, ",") != "a,b,c" || !got.Worktrees[1].BotHome || len(got.OtherBots) != 2 {
		t.Errorf("merged = %+v", got)
	}
}

// statData looks at one of the data files.
func statData(dir, name string) (stamp, error) { return statWatched(dir, name, dataFiles) }
