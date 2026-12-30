package collector

import (
	"context"
	"testing"

	"agentmonitor/internal/suites"
)

// The power switch (features.powerMode) is offered only where the queue tool
// exists: the page then never asks the server for a mode that is refused.
func TestPowerModeFeature(t *testing.T) {
	c, _, _ := newTest(t)
	if c.Snapshot(context.Background()).App.Features.PowerMode {
		t.Fatal("power mode on without a queue")
	}
	for _, tc := range []struct {
		name         string
		dir, command string
		service      bool
		want         bool
	}{
		{"queue folder and command", "/tmp/queue", "/tmp/queue/tool", true, true},
		{"watch-only: no command", "/tmp/queue", "", true, false},
		{"no folder", "", "/tmp/queue/tool", true, false},
		{"no queue service", "/tmp/queue", "/tmp/queue/tool", false, false},
	} {
		cfg := testConfig()
		cfg.Suites.Dir, cfg.Suites.Command = tc.dir, tc.command
		c, _, _ := newTest(t, func(o *Options) {
			o.Config = cfg
			if tc.service {
				o.Suites = suites.New(nil, nil, nil)
			}
		})
		if got := c.Snapshot(context.Background()).App.Features.PowerMode; got != tc.want {
			t.Errorf("%s: powerMode = %v, want %v", tc.name, got, tc.want)
		}
	}
}
