package main

import (
	"bytes"
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeLaunchctl stands in for launchctl: it remembers every call and keeps
// the one fact the service commands depend on, whether the service is
// loaded. No test ever runs the real launchctl.
type fakeLaunchctl struct {
	mu     sync.Mutex
	calls  []string
	loaded bool
	// failures maps a first argument ("bootstrap", "bootout", "kickstart")
	// to the error that call returns.
	failures map[string]error
	// printOut is what "print" says while the service is loaded.
	printOut string
	// stuck makes a bootout leave the service loaded (a slow shutdown).
	stuck bool
}

func (f *fakeLaunchctl) Run(args ...string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, strings.Join(args, " "))
	if err := f.failures[args[0]]; err != nil {
		return "launchctl said no", err
	}
	switch args[0] {
	case "print":
		if !f.loaded {
			return "Could not find service", errors.New("exit status 113")
		}
		return f.printOut, nil
	case "bootstrap":
		f.loaded = true
	case "bootout":
		f.loaded = f.stuck && f.loaded
	case "kickstart":
		if !f.loaded {
			return "Could not find service", errors.New("exit status 113")
		}
	}
	return "", nil
}

func (f *fakeLaunchctl) Calls() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.calls...)
}

// testHost is a macOS computer with Orca's command at /opt/test/bin/orca, a
// free port and a fake launchctl.
func testHost() (*host, *fakeLaunchctl) {
	ctl := &fakeLaunchctl{}
	return &host{
		goos:     "darwin",
		lookPath: func(string) (string, error) { return "/opt/test/bin/orca", nil },
		exe:      func() (string, error) { return "/opt/test/bin/agent-monitor", nil },
		ctl:      ctl,
		probe:    func(int) portState { return portFree },
		sleep:    func(time.Duration) {},
	}, ctl
}

// withHost makes the commands use h until the test ends.
func withHost(t *testing.T, h *host) {
	t.Helper()
	old := currentHost
	currentHost = func() *host { return h }
	t.Cleanup(func() { currentHost = old })
}

// setup runs a command of the program on the invented computer h, with a
// temporary home folder, and returns its exit code and both outputs.
func setup(t *testing.T, h *host, args ...string) (int, string, string) {
	t.Helper()
	withHost(t, h)
	var out, errb bytes.Buffer
	code := run(context.Background(), args, &out, &errb)
	return code, out.String(), errb.String()
}

func notFound(string) (string, error) { return "", errors.New("not found") }

func writeFile(t *testing.T, path, text string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestWithTildeWritesHomePathsGenerically(t *testing.T) {
	home := isolate(t)
	cases := []struct{ in, want string }{
		{filepath.Join(home, ".local", "bin", "orca"), "~/.local/bin/orca"},
		{home, "~"},
		{"/usr/local/bin/orca", "/usr/local/bin/orca"},
		{home + "-other/orca", home + "-other/orca"},
	}
	for _, c := range cases {
		if got := withTilde(c.in); got != c.want {
			t.Errorf("withTilde(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestSetupCommandLeavesOtherArgumentsToTheUsualCommands(t *testing.T) {
	for _, args := range [][]string{nil, {"serve"}, {"-port", "0"}, {"check"}, {"version"}} {
		if _, ok := setupCommand(args, nil, nil); ok {
			t.Errorf("setupCommand(%v) took the arguments", args)
		}
	}
}

func TestFindOrcaReportsTheCommandAndTheBotsFolder(t *testing.T) {
	home := isolate(t)
	h, _ := testHost()
	got := findOrca(h, nil)
	if got.Path != "/opt/test/bin/orca" || got.Command != "orca" {
		t.Errorf("command: %+v", got)
	}
	if got.BotsErr == nil || got.BotsDir != filepath.Join(home, ".orca", "bots") {
		t.Errorf("a missing bots folder should be an error at %s: %+v", filepath.Join(home, ".orca", "bots"), got)
	}
	if err := os.MkdirAll(got.BotsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	h.lookPath = notFound
	got = findOrca(h, nil)
	if got.Path != "" || got.BotsErr != nil {
		t.Errorf("no command, readable folder: %+v", got)
	}
}

func TestRealHostUsesTheRealComputer(t *testing.T) {
	h := realHost()
	if h.goos != runtime.GOOS {
		t.Errorf("goos = %q", h.goos)
	}
	if _, ok := h.ctl.(execLaunchctl); !ok || h.lookPath == nil || h.exe == nil || h.probe == nil || h.sleep == nil {
		t.Errorf("the real host is incomplete: %+v", h)
	}
}

func TestReasonsAreInPlainWords(t *testing.T) {
	if got := reasonOf(fs.ErrNotExist); got != "it does not exist" {
		t.Errorf("got %q", got)
	}
	if got := reasonOf(fs.ErrPermission); got != "permission denied" {
		t.Errorf("got %q", got)
	}
	if got := reasonOf(errors.New("disk on fire")); got != "disk on fire" {
		t.Errorf("got %q", got)
	}
}
