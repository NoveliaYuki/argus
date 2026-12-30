package orca

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"
)

// The real runner is tested with this test binary standing in for orca:
// started with fakeOrcaEnv set, TestMain behaves like a tiny orca instead
// of running the tests.
const fakeOrcaEnv = "AGENT_MONITOR_FAKE_ORCA"

func TestMain(m *testing.M) {
	switch os.Getenv(fakeOrcaEnv) {
	case "":
		os.Exit(m.Run())
	case "echo":
		// Print the arguments back, exactly as received.
		b, _ := json.Marshal(map[string]any{"ok": true, "result": map[string]any{"args": os.Args[1:]}})
		_, _ = os.Stdout.Write(b)
		os.Exit(0)
	case "sleep":
		time.Sleep(time.Minute)
		os.Exit(0)
	case "fail":
		fmt.Fprintln(os.Stderr, "runtime not reachable\nsecond line")
		os.Exit(3)
	case "flood":
		chunk := []byte(strings.Repeat("x", 1<<20))
		for i := 0; i < maxOutput>>20+2; i++ {
			_, _ = os.Stdout.Write(chunk)
		}
		os.Exit(0)
	}
	os.Exit(2)
}

func self(t *testing.T) string {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Skip("cannot find the test binary:", err)
	}
	return exe
}

func TestExecRunnerNoShell(t *testing.T) {
	exe := self(t)
	t.Setenv(fakeOrcaEnv, "echo")
	args := []string{"bot", "chats", "--bot", "Odd; echo $HOME `x` | y", "--json"}
	out, err := execRunner{}.Run(context.Background(), exe, args)
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		Result struct {
			Args []string `json:"args"`
		} `json:"result"`
	}
	if err := json.Unmarshal(out, &v); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	if strings.Join(v.Result.Args, "\x00") != strings.Join(args, "\x00") {
		t.Errorf("arguments changed on the way: %q", v.Result.Args)
	}
}

func TestExecRunnerTimeout(t *testing.T) {
	exe := self(t)
	t.Setenv(fakeOrcaEnv, "sleep")
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err := execRunner{}.Run(ctx, exe, []string{"bot", "list", "--json"})
	if err == nil {
		t.Fatal("no error from a hanging command")
	}
	// The command sleeps a minute: stopping before 45 s was the timeout's doing.
	if d := time.Since(start); d > 45*time.Second {
		t.Errorf("hanging command stopped only after %s", d)
	}
}

func TestExecRunnerFailure(t *testing.T) {
	exe := self(t)
	t.Setenv(fakeOrcaEnv, "fail")
	_, err := execRunner{}.Run(context.Background(), exe, []string{"bot", "list", "--json"})
	if err == nil || !strings.Contains(err.Error(), "runtime not reachable") || strings.Contains(err.Error(), "second line") {
		t.Errorf("error = %v", err)
	}
}

func TestExecRunnerOutputLimit(t *testing.T) {
	if testing.Short() {
		t.Skip("writes more than 32 MiB")
	}
	exe := self(t)
	t.Setenv(fakeOrcaEnv, "flood")
	_, err := execRunner{}.Run(context.Background(), exe, []string{"bot", "list", "--json"})
	if err == nil || !strings.Contains(err.Error(), "larger than") {
		t.Errorf("error = %v", err)
	}
}

func TestExecRunnerNotFound(t *testing.T) {
	_, err := execRunner{}.Run(context.Background(), "agent-monitor-no-such-orca-command", []string{"bot", "list", "--json"})
	if err != errNotFound {
		t.Errorf("error = %v", err)
	}
}
