package main

import (
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

const (
	remoteHost  = "studio.example-tailnet.ts.net"
	remoteLogin = "owner@example.com"
)

// remoteDo sends what `tailscale serve` would forward to the remote port.
func remoteDo(t *testing.T, method string, port int, path, token, body string) (int, string) {
	t.Helper()
	r, _ := http.NewRequest(method, "http://127.0.0.1:"+strconv.Itoa(port)+path, strings.NewReader(body))
	r.Host = remoteHost
	r.Header.Set("Tailscale-User-Login", remoteLogin)
	r.Header.Set("X-Forwarded-For", "100.64.0.7")
	r.Header.Set("Sec-Fetch-Site", "same-origin")
	if method == "POST" {
		r.Header.Set("Origin", "https://"+remoteHost)
		r.Header.Set("X-Agent-Monitor-Token", token)
		r.Header.Set("Content-Type", "application/json")
	}
	resp, err := http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b)
}

// TestRemoteListenerOfTheRunningProgram starts the program with the tailnet
// mode on, a temporary work file and a stand-in answer command. The remote
// port reads and answers; the board, the queue and the container verbs are
// refused there and run nothing; the main port still takes the same writes.
func TestRemoteListenerOfTheRunningProgram(t *testing.T) {
	dir := isolate(t)
	state := filepath.Join(dir, "state.json")
	must(t, os.WriteFile(state, []byte(`{"schema":1,"generated_at":"2026-12-19T10:00:00Z","needs_owner":[{"task":"T-5","options":["Yes","No"]}]}`), 0o644))
	argsFile := filepath.Join(dir, "args")
	tool := filepath.Join(dir, "answer.sh")
	must(t, os.WriteFile(tool, []byte("#!/bin/sh\nprintf '%s|' \"$@\" >> "+argsFile+"\nexit 0\n"), 0o755))
	rport := freePort(t)
	cfg := filepath.Join(dir, "live.json")
	missing := filepath.ToSlash(filepath.Join(dir, "no-such-orca"))
	must(t, os.WriteFile(cfg, []byte(`{"version":1,"source":{"orcaCommand":"`+missing+`","botsDir":"`+filepath.ToSlash(filepath.Join(dir, "bots"))+`"},"bots":[{"id":"a","name":"A"}],`+
		`"work":{"file":"`+filepath.ToSlash(state)+`","interval":1,"answer_command":["`+filepath.ToSlash(tool)+`","answer","{task}","{option}"]},`+
		`"access":{"tailnet":true,"tailnet_logins":["`+remoteLogin+`"],"tailnet_host":"`+remoteHost+`","tailnet_port":`+strconv.Itoa(rport)+`}}`), 0o600))
	base, stop := startWith(t, "-config", cfg)
	defer stop()

	// Reads work on the remote port, with the same answer as the main port.
	code, body := remoteDo(t, "GET", rport, "/api/work", "", "")
	if code != 200 || !strings.Contains(body, `"T-5"`) {
		t.Fatalf("remote /api/work: %d %s", code, body)
	}
	tok := getJSON(t, base+"api/session")["token"].(string)
	if code, body := remoteDo(t, "GET", rport, "/api/session", "", ""); code != 200 || !strings.Contains(body, tok) {
		t.Errorf("remote /api/session: %d %s", code, body)
	}
	// The answer works there and runs the command once.
	if code, _ := remoteDo(t, "POST", rport, "/api/work/answer", tok, `{"task":"T-5","option":"No"}`); code != 200 {
		t.Errorf("remote answer: %d", code)
	}
	if b, _ := os.ReadFile(argsFile); string(b) != "answer|T-5|No|" {
		t.Errorf("the command got %q", b)
	}
	// Writes and log reads are refused and change nothing.
	for _, p := range []string{
		"POST /api/board/action", "POST /api/suites/action", "POST /api/suites/mode",
		"GET /api/suites/log", // the container routes are off here; the server tests cover them
	} {
		m, path, _ := strings.Cut(p, " ")
		if code, body := remoteDo(t, m, rport, path, tok, `{}`); code != 403 || !strings.Contains(body, "not available from this device") {
			t.Errorf("remote %s: %d %s", p, code, body)
		}
	}
	if b, _ := os.ReadFile(argsFile); string(b) != "answer|T-5|No|" {
		t.Errorf("a refused request ran a command: %q", b)
	}
	// The main port still takes everything: the same answer works there.
	if code, _ := postAnswer(t, base, tok, `{"task":"T-5","option":"Yes"}`); code != 200 {
		t.Errorf("main answer: %d", code)
	}
}

func TestRemotePortProblems(t *testing.T) {
	dir := isolate(t)
	cfg := filepath.Join(dir, "c.json")
	must(t, os.WriteFile(cfg, []byte(`{"version":1,"bots":[{"id":"a","name":"A"}],"access":{"tailnet":true,"tailnet_logins":["`+remoteLogin+`"],"tailnet_host":"`+remoteHost+`","tailnet_port":2000}}`), 0o600))
	var out, errb syncBuffer
	// The flag's port is below 1024: refused before anything starts.
	if code := run(t.Context(), []string{"-config", cfg, "-port", "0", "-tailnet-port", "80"}, &out, &errb); code != 1 || !strings.Contains(errb.String(), "remote port 80") {
		t.Errorf("flag port 80: %d %s", code, errb.String())
	}
	// The flag's port is the main port: refused.
	var same syncBuffer
	if code := run(t.Context(), []string{"-config", cfg, "-port", "2100", "-tailnet-port", "2100"}, &out, &same); code != 1 || !strings.Contains(same.String(), "is the main port") {
		t.Errorf("same port: %d %s", code, same.String())
	}
}

// TestTailnetPortWhileTheModeIsOff: a -tailnet-port that would be ignored is
// refused with a message that names the setting to change.
func TestTailnetPortWhileTheModeIsOff(t *testing.T) {
	dir := isolate(t)
	cfg := filepath.Join(dir, "c.json")
	must(t, os.WriteFile(cfg, []byte(`{"version":1,"bots":[{"id":"a","name":"A"}]}`), 0o600))
	var out, errb syncBuffer
	if code := run(t.Context(), []string{"-config", cfg, "-port", "0", "-tailnet-port", "2200"}, &out, &errb); code != 1 || !strings.Contains(errb.String(), "access.tailnet is off") {
		t.Errorf("flag with the mode off: %d %s", code, errb.String())
	}
}
