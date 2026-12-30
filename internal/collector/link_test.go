//go:build !windows

package collector

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"agentmonitor/internal/config"
)

// A configuration file that is a link: an edit of its target is applied.
func TestAnEditOfALinkedConfigurationIsSeen(t *testing.T) {
	target := filepath.Join(t.TempDir(), "real.json")
	path := filepath.Join(t.TempDir(), "config.json")
	cfg := testConfig()
	cfg.Source.Kind = config.SourceOrca
	cfg.Source.RefreshSeconds = 15
	writeConfig(t, target, cfg, 1)
	if err := os.Symlink(target, path); err != nil {
		t.Fatal(err)
	}
	src := &refreshSource{trigSource: trigSource{fakeSource: fakeSource{obs: idleObs(start)}}}
	c := New(Options{Source: src, Config: cfg, Watcher: config.NewWatcher(path), Version: "test", Heartbeat: 10 * time.Second})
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
	time.Sleep(100 * time.Millisecond)

	cfg2 := testConfig()
	cfg2.Source.Kind = config.SourceOrca
	cfg2.Source.RefreshSeconds = 2
	writeConfig(t, target, cfg2, 2)
	waitUntil(t, "the new interval", func() bool {
		got := src.sets()
		return len(got) > 0 && got[len(got)-1] == 2*time.Second
	})
}
