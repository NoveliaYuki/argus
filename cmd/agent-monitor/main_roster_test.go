package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const rosterCfg = `{"version":1,"source":{"kind":"demo"},"bots":[{"id":"a","name":"A"},{"id":"b","name":"B","parent":"a"}]}`

// A roster file beside the configuration: `check` counts its bots and says
// where they come from, and tells a problem with it; the program, started,
// says so too and still runs.
func TestCheckAndServeWithARoster(t *testing.T) {
	dir := isolate(t)
	cfg := filepath.Join(dir, "team.json")
	must(t, os.WriteFile(cfg, []byte(rosterCfg), 0o600))
	roster := filepath.Join(dir, "config.json")
	must(t, os.WriteFile(roster, []byte(`{"schema_version":1,"bots":[{"id":"c","name":"C","parent":"a","role":"release"}]}`), 0o600))

	code, out, _ := runCmd(t, "check", "-config", cfg)
	if code != 0 || !strings.Contains(out, "is valid: 3 bots") || !strings.Contains(out, "1 bot of them from the roster file "+roster) {
		t.Errorf("check: %d %q", code, out)
	}
	if _, out, _ := runCmd(t, "print", "-config", cfg); !strings.Contains(out, `"id": "c"`) {
		t.Errorf("print does not show the roster's bot: %q", out)
	}
	must(t, os.WriteFile(cfg, []byte(strings.Replace(rosterCfg, `"version":1,`, `"version":1,"roster":{"enabled":false},`, 1)), 0o600))
	if _, out, _ := runCmd(t, "check", "-config", cfg); !strings.Contains(out, "is valid: 2 bots") || strings.Contains(out, "roster file") {
		t.Errorf("switched off: %q", out)
	}

	// A named roster that is not there: said, not an error.
	must(t, os.WriteFile(cfg, []byte(strings.Replace(rosterCfg, `"version":1,`, `"version":1,"roster":{"file":"`+filepath.ToSlash(dir)+`/none.json"},`, 1)), 0o600))
	code, out, errs := runCmd(t, "check", "-config", cfg)
	if code != 0 || !strings.Contains(out, "is valid: 2 bots") || !strings.Contains(errs, "does not exist") {
		t.Errorf("missing roster: %d %q %q", code, out, errs)
	}

	// Started: the problem is told on stderr, and the bots of a good roster are logged.
	ready := make(chan string, 1)
	onReady = func(u string) { ready <- u }
	defer func() { onReady = func(string) {} }()
	for _, tc := range []struct{ roster, want string }{
		{`{"schema_version":1,"bots":[{"id":"c","name":"C","parent":"a"}]}`, "1 bot added from the roster file"},
		{`{"schema_version":1,"bots":[`, "has a problem"},
	} {
		must(t, os.WriteFile(cfg, []byte(rosterCfg), 0o600))
		must(t, os.WriteFile(roster, []byte(tc.roster), 0o600))
		ctx, cancel := context.WithCancel(context.Background())
		var o, e syncBuffer
		done := make(chan int, 1)
		go func() { done <- run(ctx, []string{"-config", cfg, "-port", "0", "-no-containers"}, &o, &e) }()
		select {
		case <-ready:
		case code := <-done:
			t.Fatalf("exited early with %d: %s", code, e.String())
		case <-time.After(5 * time.Second):
			t.Fatal("did not start")
		}
		cancel()
		<-done
		if !strings.Contains(e.String(), tc.want) {
			t.Errorf("stderr lacks %q: %q", tc.want, e.String())
		}
	}
}
