package collector

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
)

// The logo's outfits reach the page as a feature of the
// snapshot: off by default, on with logo.outfits, and switched by a reload
// of the configuration with a fresh snapshot and no restart notice.
func TestLogoOutfitsFeature(t *testing.T) {
	c, _, _ := newTest(t)
	if c.Snapshot(context.Background()).App.Features.LogoOutfits {
		t.Fatal("outfits on without the setting")
	}

	dir := t.TempDir()
	path := filepath.Join(dir, "config.json")
	write := func(cfg *config.Config, ahead time.Duration) {
		b, _ := json.Marshal(cfg)
		if err := os.WriteFile(path, b, 0o600); err != nil {
			t.Fatal(err)
		}
		later := time.Now().Add(ahead)
		touch(t, path, later)
	}
	cfg := testConfig()
	write(cfg, time.Minute)
	c, _, clk := newTest(t, func(o *Options) { o.Config = cfg; o.Watcher = config.NewWatcher(path) })
	sub, _ := c.Subscribe()
	defer sub.Close()
	c.tickChecked()
	drain(sub)

	for i, want := range []bool{true, false} {
		next := testConfig()
		next.Logo.Outfits = want
		write(next, time.Duration(i+2)*time.Hour)
		clk.Add(time.Second)
		c.tickChecked()
		ms := drain(sub)
		if eventsNames(ms) != "snapshot" {
			t.Fatalf("reload %d published %s", i, eventsNames(ms))
		}
		var snap model.Snapshot
		unmarshal(t, ms[0].Data, &snap)
		if snap.App.Features.LogoOutfits != want || len(snap.State.Notices) != 0 {
			t.Fatalf("reload %d: outfits %v, notices %+v", i, snap.App.Features.LogoOutfits, snap.State.Notices)
		}
	}
}
