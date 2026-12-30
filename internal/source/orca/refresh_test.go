package orca

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/filewatch"
)

// These tests prove source.refreshSeconds on a fake clock: the
// interval drives the safety net's readings, a new interval applies at
// once, and the collector is told an interval no shorter than SafetyEvery.

// every lists when any of cmds ran, from a time on.
func (p *poller) every(from time.Duration, cmds ...string) []time.Duration {
	var ts []time.Duration
	for _, r := range p.ran {
		for _, c := range cmds {
			if r.cmd == c && r.at >= from {
				ts = append(ts, r.at)
			}
		}
	}
	return ts
}

func TestRefreshDrivesTheSafetyNet(t *testing.T) {
	for _, tc := range []struct {
		refresh time.Duration
		perMin  int
	}{{2 * time.Second, 30}, {5 * time.Second, 12}, {15 * time.Second, 4}, {60 * time.Second, 1}} {
		p := newPoller(t, fakeData(t), true)
		// No bots whose chats or jobs take slots: only the two essential
		// parts come round.
		p.cfg.Bots = p.cfg.Bots[:1]
		p.s.SetRefresh(tc.refresh)
		p.run(6 * time.Minute)
		from := 2 * time.Minute
		var got []time.Duration
		for _, r := range p.ran {
			if r.at >= from {
				got = append(got, r.at)
			}
		}
		// One command per slot, never more: the full status and the inbox
		// by turns, now and then a slow command (automations) instead.
		if len(got) < tc.perMin*4-2 || len(got) > tc.perMin*4+1 {
			t.Errorf("refresh %v: %d commands in four idle minutes, want about %d", tc.refresh, len(got), tc.perMin*4)
		}
		for i := 1; i < len(got); i++ {
			if gap := got[i] - got[i-1]; gap < tc.refresh || gap > tc.refresh+PollEvery {
				t.Errorf("refresh %v: commands %v apart at %v", tc.refresh, gap, got[i])
				break
			}
		}
		// Each essential part comes round every two slots, three when a
		// slow command took one.
		for _, cmd := range []string{"wide", "inbox"} {
			ts := p.times(cmd, from)
			if len(ts) < tc.perMin {
				t.Errorf("refresh %v: %s read %d times in four minutes", tc.refresh, cmd, len(ts))
			}
			for i := 1; i < len(ts); i++ {
				if gap := ts[i] - ts[i-1]; gap > 3*tc.refresh+PollEvery {
					t.Errorf("refresh %v: %s readings %v apart", tc.refresh, cmd, gap)
				}
			}
		}
		if n := len(p.times("narrow", 0)); n != 0 {
			t.Errorf("refresh %v: %d narrow readings without a change", tc.refresh, n)
		}
	}
}

func TestANewRefreshAppliesAtOnce(t *testing.T) {
	p := newPoller(t, fakeData(t), true)
	p.cfg.Bots = p.cfg.Bots[:1]
	p.run(time.Minute) // default: a slot every 15 s
	if n := len(p.every(30*time.Second, "wide", "inbox")); n > 3 {
		t.Fatalf("%d commands in 30 s at the default interval", n)
	}
	// As on a reload of the configuration: from the next slot on, one
	// every 2 s.
	p.s.SetRefresh(2 * time.Second)
	switched := p.now.Sub(p.start)
	p.run(20 * time.Second)
	got := p.every(switched, "wide", "inbox")
	if len(got) < 8 {
		t.Fatalf("%d commands in the 20 s after the switch to 2 s: %s", len(got), secs(got))
	}
	if first := got[0] - switched; first > 2*time.Second+PollEvery {
		t.Errorf("the first reading came %v after the switch", first)
	}
	// And back to a long interval.
	p.s.SetRefresh(60 * time.Second)
	back := p.now.Sub(p.start)
	p.run(2 * time.Minute)
	if n := len(p.every(back+5*time.Second, "wide", "inbox")); n > 3 {
		t.Errorf("%d commands in two minutes at 60 s", n)
	}
}

func TestIntervalIsNeverShorterThanTheDefault(t *testing.T) {
	s := newSource("orca", newFake(t))
	for _, tc := range []struct{ set, want time.Duration }{
		{time.Second, SafetyEvery}, {2 * time.Second, SafetyEvery}, {15 * time.Second, SafetyEvery},
		{45 * time.Second, 45 * time.Second}, {10 * time.Minute, 10 * time.Minute},
	} {
		s.SetRefresh(tc.set)
		if got := s.Interval(); got != tc.want {
			t.Errorf("refresh %v: Interval() = %v, want %v", tc.set, got, tc.want)
		}
	}
}

func TestNewTakesRefreshFromTheConfiguration(t *testing.T) {
	cfg := testSetup(t)
	cfg.Source.RefreshSeconds = 2
	s := New(cfg)
	s.mu.Lock()
	got, folders := s.refresh, len(s.folders)
	s.mu.Unlock()
	if got != 2*time.Second {
		t.Errorf("refresh %v, want 2s", got)
	}
	// The bots' folders are known before the first page arrives, so that
	// the first watch follows them; nothing was read for it.
	if folders != len(cfg.Bots) {
		t.Errorf("%d folders known, want %d", folders, len(cfg.Bots))
	}
	cfg.Source.RefreshSeconds = 0
	if New(cfg).slot() != SafetyEvery {
		t.Error("the default interval is not SafetyEvery")
	}
}

func TestScheduleChangeReadsTheJobsAtOnce(t *testing.T) {
	// A write of a profile database (as when Orca records a job's run)
	// makes the automations list due at once, in a reading of its own; it
	// runs nothing else.
	dir := fakeData(t)
	prof := filepath.Join(dir, profilesDir, "default")
	if err := os.MkdirAll(prof, 0o700); err != nil {
		t.Fatal(err)
	}
	for name := range profileFiles {
		if err := os.WriteFile(filepath.Join(prof, name), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	p := newPoller(t, dir, true)
	p.s.data.findProfiles()
	touches := map[time.Duration]bool{20 * time.Second: true, 100 * time.Second: true}
	p.at = func(d time.Duration) {
		if touches[d] {
			delete(touches, d)
			touch(t, prof, "profile-state.db-wal", base.Add(d+time.Hour))
		}
	}
	// Every write is read at once, whether a run was expected or not (a
	// run started by hand is recorded the same way), in a reading of its
	// own that runs nothing else.
	p.run(120 * time.Second)
	for _, at := range []time.Duration{20 * time.Second, 100 * time.Second} {
		got := p.at0(at + PollEvery)
		if len(got) == 0 {
			got = p.at0(at)
		}
		if len(got) != 1 || got[0] != "automations list --json" {
			t.Errorf("after the profile database changed at %v ran %q, want only the automations list", at, got)
		}
	}
}

func TestALinkedBotFolderIsFollowed(t *testing.T) {
	// A configured bot folder may be a link to a folder elsewhere: it is
	// followed itself, not only through its parent.
	notifyOrSkip(t)
	s, _, _ := liveSource(t)
	cfg := testSetup(t)
	real := filepath.Join(t.TempDir(), "elsewhere")
	if err := os.Mkdir(real, 0o700); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(cfg.BotsDir(), "ghost")
	if err := os.Symlink(real, link); err != nil {
		t.Skip("no links here")
	}
	s.ensureFolders(cfg)
	stop := s.Watch(func() {})
	defer stop()
	s.mu.Lock()
	followed := s.followed[link]
	s.mu.Unlock()
	if !followed {
		t.Error("the linked bot folder is not followed")
	}
}

func TestWatchHealthNamesWhatIsPolled(t *testing.T) {
	s := newSource("orca", newFake(t))
	s.data = newDataWatch(fakeData(t))
	cfg := testSetup(t)
	s.ensureFolders(cfg)
	if ok, _ := s.WatchHealth(); ok {
		t.Error("notified while nobody watches")
	}
	setFor(t, &openWatch, func([]filewatch.Folder, func(string, string), func(error)) (*filewatch.Watch, error) {
		return nil, filewatch.ErrUnsupported
	})
	stop := s.Watch(func() {})
	s.mu.Lock()
	s.data.poll()
	s.mu.Unlock()
	ok, polled := s.WatchHealth()
	stop()
	if ok || len(polled) != 1 || !strings.Contains(polled[0], "no file-change notifications") {
		t.Errorf("without notifications: %v %q", ok, polled)
	}
}
