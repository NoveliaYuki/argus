package collector

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"agentmonitor/internal/config"
)

func TestSetOnConfigReload(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")
	cfg := testConfig()
	cfg.AuthorMarks = map[string]config.AuthorMark{
		"North": {Shape: "triangle", Tone: "accent"},
	}
	writeConfig(t, path, cfg, 1)

	src := &fakeSource{obs: idleObs(start)}
	c := New(Options{
		Source:  src,
		Config:  cfg,
		Watcher: config.NewWatcher(path),
		Version: "test",
	})

	var calls []*config.Config
	c.SetOnConfigReload(func(reloaded *config.Config) {
		// Reads acquires c.mu, confirming the hook runs outside the lock.
		_ = c.Reads()
		calls = append(calls, reloaded)
	})

	// Unchanged config does not fire the callback.
	c.checkSettings()
	if len(calls) != 0 {
		t.Fatalf("unchanged config fired callback %d times, want 0", len(calls))
	}

	// Valid change fires the callback with the reloaded config.
	cfg2 := testConfig()
	cfg2.AuthorMarks = map[string]config.AuthorMark{
		"North": {Shape: "pentagon", Tone: "pink"},
	}
	writeConfig(t, path, cfg2, 2)
	c.checkSettings()
	if len(calls) != 1 {
		t.Fatalf("valid change fired callback %d times, want 1", len(calls))
	}
	if got := calls[0].AuthorMarks["North"]; got != (config.AuthorMark{Shape: "pentagon", Tone: "pink"}) {
		t.Errorf("reloaded AuthorMarks[North] = %+v, want pentagon/pink", got)
	}

	// Calling again without further change does not fire again.
	c.checkSettings()
	if len(calls) != 1 {
		t.Fatalf("second check without change fired callback %d times, want 1", len(calls))
	}

	// Invalid JSON does not fire the callback and records a config notice.
	if err := os.WriteFile(path, []byte("{not valid json"), 0o600); err != nil {
		t.Fatal(err)
	}
	touch(t, path, time.Now().Add(3*time.Hour))
	c.checkSettings()
	if len(calls) != 1 {
		t.Fatalf("invalid JSON fired callback %d times, want 1", len(calls))
	}
	hasConfigNotice := false
	for _, n := range c.Snapshot(context.Background()).State.Notices {
		if n.ID == "config" {
			hasConfigNotice = true
			break
		}
	}
	if !hasConfigNotice {
		t.Error("expected a config warning notice after invalid JSON")
	}

	// Valid JSON that fails validation does not fire the callback.
	cfgBad := testConfig()
	cfgBad.AuthorMarks = map[string]config.AuthorMark{
		"North": {Shape: "hexagon", Tone: "pink"},
	}
	writeConfig(t, path, cfgBad, 4)
	c.checkSettings()
	if len(calls) != 1 {
		t.Fatalf("invalid config fired callback %d times, want 1", len(calls))
	}

	// Valid change noticed through UITheme also fires the callback.
	cfg3 := testConfig()
	cfg3.AuthorMarks = map[string]config.AuthorMark{
		"North": {Shape: "diamond", Tone: "cyan"},
	}
	writeConfig(t, path, cfg3, 5)
	_ = c.UITheme()
	if len(calls) != 2 {
		t.Fatalf("valid change via UITheme fired callback %d times, want 2", len(calls))
	}
	if got := calls[1].AuthorMarks["North"]; got != (config.AuthorMark{Shape: "diamond", Tone: "cyan"}) {
		t.Errorf("UITheme reloaded AuthorMarks[North] = %+v, want diamond/cyan", got)
	}
}
