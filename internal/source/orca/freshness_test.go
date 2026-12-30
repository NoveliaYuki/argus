package orca

import (
	"path/filepath"
	"testing"
	"time"

	"agentmonitor/internal/model"
)

// maxDelay is the longest time between a file change and what a page sees.
const maxDelay = 200 * time.Millisecond

// readDelay is how long after change the command cmd ran again.
func readDelay(t *testing.T, f *fakeRunner, cmd string, change func()) time.Duration {
	t.Helper()
	before := f.count(cmd)
	start := time.Now()
	change()
	for f.count(cmd) == before {
		if time.Since(start) > 5*time.Second {
			t.Fatalf("%q did not run after the change", cmd)
		}
		time.Sleep(time.Millisecond)
	}
	return time.Since(start)
}

func TestDataDatabaseChangeIsReadWithinTheLimit(t *testing.T) {
	notifyOrSkip(t)
	setFor(t, &fallbackEvery, time.Hour)
	s, f, dir := liveSource(t)
	_, leave := watchWith(t, s)
	defer leave()
	settled(t, s, f)
	for _, c := range []struct{ file, cmd string }{
		{"agent-session-domain.db-wal", "worktree ps --json --since 2m"},
		{"orchestration.db-wal", "orchestration inbox --json --full --limit 10"},
	} {
		time.Sleep(150 * time.Millisecond)
		d := readDelay(t, f, c.cmd, func() { appendData(t, dir, c.file) })
		t.Logf("data db %-30s -> read after %v", c.file, d)
		if d > maxDelay {
			t.Errorf("%s: read after %v (limit %v)", c.file, d, maxDelay)
		}
	}
}

func TestBotFileChangeReachesThePageWithinTheLimit(t *testing.T) {
	notifyOrSkip(t)
	setFor(t, &fallbackEvery, time.Hour)
	setFor(t, &lookEvery, time.Hour)
	_, _, cfg, _, _, ch := everySource(t)
	start := time.Now()
	eventWithin(t, ch, model.HappenNote, "lumen", "a work note", maxDelay, func() {
		start = time.Now()
		writeFile(t, filepath.Join(cfg.BotsDir(), "lumen", "digest.md"), "## Checked the invented build\nAll green.\n")
	})
	d := time.Since(start)
	t.Logf("bot file digest.md -> note event after %v", d)
	if d > maxDelay {
		t.Errorf("the note event came after %v (limit %v)", d, maxDelay)
	}
}
