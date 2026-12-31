package main

// Acceptance proofs of the hard requirements that run in
// `make check`. They start the whole program in this process against
// invented data only. The idle CPU and the socket listing of a running
// binary are proven by scripts/acceptance-check.sh (`make acceptance`).

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
	"agentmonitor/internal/source"
	"agentmonitor/internal/source/demo"
)

// acceptOrcaEnv makes the test binary act as a tiny invented orca: it
// prints the answer files of the folder the variable names and notes every
// call in calls.log there (outside the bots folder).
const acceptOrcaEnv = "AGENT_MONITOR_ACCEPT_ORCA"

func TestMain(m *testing.M) {
	dir := os.Getenv(acceptOrcaEnv)
	if dir == "" {
		os.Exit(m.Run())
	}
	args := strings.Join(os.Args[1:], " ")
	f, err := os.OpenFile(filepath.Join(dir, "calls.log"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err == nil {
		fmt.Fprintln(f, args)
		if err := f.Close(); err != nil {
			os.Exit(4)
		}
	}
	name := ""
	switch {
	case strings.HasPrefix(args, "worktree ps "):
		name = "worktree-ps.json"
	case strings.HasPrefix(args, "orchestration inbox "):
		name = "inbox.json"
	case strings.HasPrefix(args, "automations list "):
		name = "automations-list.json"
	case strings.HasPrefix(args, "automations runs "):
		name = "automations-runs.json"
	case strings.HasPrefix(args, "bot chats "):
		name = "bot-chats.json"
	case strings.HasPrefix(args, "bot list "):
		name = "bot-list.json"
	default:
		fmt.Fprintln(os.Stderr, "unknown command")
		os.Exit(2)
	}
	b, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		os.Exit(3)
	}
	if _, err := os.Stdout.Write(b); err != nil {
		os.Exit(4)
	}
	os.Exit(0)
}

// Made-up secrets in the shapes the redaction step knows. They are glued
// together so that no scanner mistakes this file for a leak.
var madeUp = map[string]string{
	"openai":   "sk-" + "proj-" + "Q7wE9rT2yU4iO6pA8sD0fG1hJ3kL5zX",
	"github":   "gh" + "p_" + "Zq8Wx7Ec6Rv5Tb4Yn3Um2Il1Ok0Pj9Hg8Fd7",
	"slack":    "xo" + "xb-" + "2468013579-1357924680-InventedSlackTokenValue",
	"aws":      "AK" + "IA" + "QWERTYUIOPASDFGH",
	"jwt":      "eyJhbGciOiJIUzI1NiJ9" + ".eyJzdWIiOiJpbnZlbnRlZCJ9" + ".SW52ZW50ZWRTaWduYXR1cmVWYWx1ZQ",
	"password": "Sup3r" + "S3cretPw",
	"webhook":  "hooks.slack.com/services/" + "T0INVENT/B0INVENT/" + "Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2",
	"pemBody":  "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC" + "BKcwggSjAgEAAoIBAQDinventedkeybody",
	"envFile":  "ENV" + "FILE-NEVER-OPENED-0123456789abcdef",
}

// inventedSetup writes an invented bots folder, the invented orca answers
// (full of made-up secrets) and a configuration that uses them.
func inventedSetup(t *testing.T, dir string) (botsDir, orcaDir, cfgPath string) {
	t.Helper()
	botsDir = filepath.Join(dir, "bots")
	orcaDir = filepath.Join(dir, "orca")
	must(t, os.MkdirAll(orcaDir, 0o755))
	now := time.Now()
	ms := func(d time.Duration) int64 { return now.Add(-d).UnixMilli() }
	s := madeUp

	files := map[string]string{
		"lumen/bot.json":         `{"name":"Lumen","id":"inv-0001"}`,
		"lumen/digest.md":        "# Notes\n\n## 2026-12-07 08:10 Rotated the deploy key " + s["github"] + "\nDone.\n\n## 2026-12-07 08:20 Checked the build\nAll green.\n",
		"lumen/tasks.md":         "- [ ] tidy the dock\n",
		"lumen/SOUL.md":          "Be kind and brief.\n",
		"lumen/.env":             "API_TOKEN=" + s["envFile"] + "\n",
		"lumen/secret-notes.md":  s["envFile"] + "\n",
		"builder/bot.json":       `{"name":"Lumen-Builder","id":"inv-0002"}`,
		"builder/digest.md":      "## Started\nUsing password " + s["password"] + "\n",
		"builder/bugs.md":        "none\n",
		"builder/credentials.md": s["envFile"] + "\n",
	}
	for name, text := range files {
		p := filepath.Join(botsDir, filepath.FromSlash(name))
		must(t, os.MkdirAll(filepath.Dir(p), 0o755))
		if err := os.WriteFile(p, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	agent := func(session, prompt, last, tool, input string, started, updated time.Duration) map[string]any {
		return map[string]any{
			"paneKey": "pane-" + session, "parentPaneKey": nil, "orcaSessionId": session, "address": "orca_session_id:" + session,
			"state": "working", "agentType": "invented-agent", "stateStartedAt": ms(started), "updatedAt": ms(updated),
			"prompt": prompt, "lastAssistantMessage": last, "toolName": tool, "toolInput": input,
			"taskTitle": nil, "displayName": nil, "subagentObservation": "live",
			"subagents": []any{map[string]any{"id": "sub-1", "state": "working", "startedAt": ms(time.Minute), "agentType": "invented-helper",
				"description": "Searching with key " + s["aws"]}},
			"children": []any{},
		}
	}
	envelope := func(result any) string {
		b, _ := json.Marshal(map[string]any{"id": "inv", "ok": true, "result": result})
		return string(b)
	}
	answers := map[string]string{
		"worktree-ps.json": envelope(map[string]any{
			"worktrees": []any{
				map[string]any{"worktreeId": "folder:lumen", "parentWorktreeId": nil, "bot": "Lumen", "botHome": true,
					"workspaceKind": "folder-workspace", "status": "working", "lastActivityAt": ms(0),
					"agents": []any{agent("ses-lumen", "Deploy with "+s["openai"], "Posted to https://"+s["webhook"]+" and used Bearer "+s["jwt"],
						"Bash", "curl https://ada:"+s["password"]+"@example.invalid/x", 2*time.Minute, 5*time.Second)}},
				map[string]any{"worktreeId": "folder:builder", "parentWorktreeId": nil, "bot": "Lumen-Builder", "botHome": true,
					"workspaceKind": "folder-workspace", "status": "inactive", "lastActivityAt": ms(time.Hour),
					"agents": []any{map[string]any{"paneKey": "pane-b", "orcaSessionId": "ses-builder", "address": "orca_session_id:ses-builder",
						"state": "done", "stateStartedAt": ms(time.Hour), "updatedAt": ms(time.Hour),
						"lastAssistantMessage": "-----BEGIN PRIVATE KEY-----\n" + s["pemBody"] + "\n-----END PRIVATE KEY-----", "subagents": []any{}, "children": []any{}}}},
			},
			"otherBots":  []any{map[string]any{"id": "inv-0001", "name": "Lumen"}, map[string]any{"id": "inv-0002", "name": "Lumen-Builder"}},
			"totalCount": 2,
		}),
		"inbox.json": envelope(map[string]any{"count": 2, "messages": []any{
			map[string]any{"id": "msg_2", "from_handle": "orca_session_id:ses-builder", "to_handle": "orca_session_id:ses-lumen",
				"subject": "Which token: " + s["slack"] + "?", "body": "BODY " + s["github"], "type": "question", "thread_id": nil, "payload": nil,
				"created_at": now.Add(-20 * time.Second).UTC().Format(time.RFC3339)},
			map[string]any{"id": "msg_1", "from_handle": "orca_session_id:ses-lumen", "to_handle": "orca_session_id:ses-builder",
				"subject": "TASK: rotate " + s["openai"], "body": "BODY " + s["aws"], "type": "question", "thread_id": nil, "payload": nil,
				"created_at": now.Add(-40 * time.Second).UTC().Format(time.RFC3339)},
		}}),
		"automations-list.json": envelope(map[string]any{"automations": []any{
			map[string]any{"id": "job-1", "name": "Nightly sweep", "enabled": true, "bot": map[string]any{"botId": "inv-0001"},
				"rrule": "30 2 * * *", "timezone": "UTC", "lastRunAt": ms(6 * time.Hour), "nextRunAt": now.Add(18 * time.Hour).UnixMilli()}},
			"items": []any{}, "orphanCount": 0}),
		"automations-runs.json": envelope(map[string]any{"runs": []any{map[string]any{"id": "run-1", "automationId": "job-1", "status": "completed"}}}),
		"bot-chats.json":        envelope(map[string]any{"bot": "Lumen", "chats": []any{map[string]any{"id": "ses-lumen", "title": "home", "lastActivityAt": ms(0), "lastSaid": "Shared " + s["slack"]}}}),
		"bot-list.json":         envelope(map[string]any{"bots": []any{map[string]any{"id": "inv-0001", "name": "Lumen"}, map[string]any{"id": "inv-0002", "name": "Lumen-Builder"}}}),
	}
	for name, text := range answers {
		if err := os.WriteFile(filepath.Join(orcaDir, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	exe, err := os.Executable()
	if err != nil {
		t.Skip("cannot find the test binary:", err)
	}
	cfg := map[string]any{
		"version": 1,
		"source":  map[string]any{"kind": "orca", "botsDir": filepath.ToSlash(botsDir), "orcaCommand": filepath.ToSlash(exe)},
		// The only socket the containers section may try: one that does not
		// exist, so no real container runtime of this machine is touched.
		"containers": map[string]any{"socket": filepath.ToSlash(filepath.Join(dir, "no-runtime.sock"))},
		"bots": []any{
			map[string]any{"id": "lumen", "name": "Lumen", "role": "lead"},
			map[string]any{"id": "builder", "name": "Lumen-Builder", "parent": "lumen", "role": "builder"},
		},
	}
	b, _ := json.MarshalIndent(cfg, "", "  ")
	cfgPath = filepath.Join(dir, "config.json")
	must(t, os.WriteFile(cfgPath, b, 0o600))
	return botsDir, orcaDir, cfgPath
}

// fingerprint lists every file and folder under dir with its kind, mode,
// size, modification time and content hash.
func fingerprint(t *testing.T, dir string) map[string]string {
	t.Helper()
	out := map[string]string{}
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(dir, p)
		v := fmt.Sprintf("%s %d %d", info.Mode(), info.Size(), info.ModTime().UnixNano())
		if info.Mode().IsRegular() {
			b, err := os.ReadFile(p)
			if err != nil {
				return err
			}
			h := sha256.Sum256(b)
			v += " " + hex.EncodeToString(h[:])
		}
		out[rel] = v
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// startServe runs the program in this process and returns its address.
func startServe(t *testing.T, args ...string) (url string, stop func() (int, string)) {
	t.Helper()
	ready := make(chan string, 1)
	onReady = func(u string) { ready <- u }
	ctx, cancel := context.WithCancel(context.Background())
	var out syncBuffer
	done := make(chan int, 1)
	go func() { done <- run(ctx, append([]string{"-port", "0"}, args...), &out, &out) }()
	select {
	case url = <-ready:
	case code := <-done:
		t.Fatalf("serve exited early with %d: %s", code, out.String())
	case <-time.After(10 * time.Second):
		t.Fatal("serve did not start")
	}
	stopped := false
	stop = func() (int, string) {
		if stopped {
			return 0, out.String()
		}
		stopped = true
		cancel()
		defer func() { onReady = func(string) {} }()
		select {
		case code := <-done:
			return code, out.String()
		case <-time.After(10 * time.Second):
			t.Fatal("serve did not stop")
		}
		return -1, ""
	}
	t.Cleanup(func() { stop() })
	return url, stop
}

// streamReader keeps an event stream open and collects what it says.
type streamReader struct {
	mu   sync.Mutex
	buf  strings.Builder
	resp *http.Response
}

func openStream(t *testing.T, url string) *streamReader {
	t.Helper()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != 200 {
		t.Fatalf("stream %s: %s", url, resp.Status)
	}
	s := &streamReader{resp: resp}
	go func() {
		r := bufio.NewReader(resp.Body)
		for {
			line, err := r.ReadString('\n')
			s.mu.Lock()
			s.buf.WriteString(line)
			s.mu.Unlock()
			if err != nil {
				return
			}
		}
	}()
	t.Cleanup(func() { resp.Body.Close() })
	return s
}

func (s *streamReader) String() string { s.mu.Lock(); defer s.mu.Unlock(); return s.buf.String() }

func get(t *testing.T, url string) string {
	t.Helper()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return string(b)
}

func countCalls(orcaDir, prefix string) int {
	b, _ := os.ReadFile(filepath.Join(orcaDir, "calls.log"))
	n := 0
	for _, l := range strings.Split(string(b), "\n") {
		if strings.HasPrefix(l, prefix) {
			n++
		}
	}
	return n
}

// TestAcceptanceReadOnlyAndRedacted runs the live source against an
// invented bots folder and an invented orca, with a page watching, for
// several readings. It proves:
//   - no file or folder under the bots folder was created, changed, moved
//     or deleted (content, size, mode and time are the same);
//   - only the allowed read-only orca commands ran;
//   - none of the made-up secrets reaches the page (stream, snapshot),
//     the program's own output or the history file beside the
//     configuration, while "[redacted]" does.
func TestAcceptanceReadOnlyAndRedacted(t *testing.T) {
	dir := isolate(t)
	botsDir, orcaDir, cfgPath := inventedSetup(t, dir)
	t.Setenv(acceptOrcaEnv, orcaDir)
	before := fingerprint(t, botsDir)
	// File times older than now, so that a change would show even on file
	// systems with coarse time stamps.
	time.Sleep(20 * time.Millisecond)

	url, stop := startServe(t, "-config", cfgPath)
	stream := openStream(t, url+"api/stream")
	deadline := time.Now().Add(20 * time.Second)
	for countCalls(orcaDir, "worktree ps") < 3 && time.Now().Before(deadline) {
		time.Sleep(100 * time.Millisecond)
	}
	if n := countCalls(orcaDir, "worktree ps"); n < 3 {
		t.Fatalf("only %d readings in 20 seconds", n)
	}
	snapshot := get(t, url+"api/snapshot")
	extra := get(t, url+"api/prdrafts") + get(t, url+"api/containers")
	time.Sleep(300 * time.Millisecond)
	code, logs := stop()
	if code != 0 {
		t.Errorf("exit code %d", code)
	}
	seen := stream.String() + snapshot + extra + logs

	seen += checkRedactedRecord(t, cfgPath)

	checkUntouched(t, botsDir, before)

	checkOrcaCalls(t, orcaDir)

	checkRedacted(t, snapshot, seen)
}

// checkRedactedRecord returns the history file beside the
// configuration, which must hold redacted lines.
func checkRedactedRecord(t *testing.T, cfgPath string) string {
	t.Helper()
	// The history file lies beside the configuration,
	// holds the history's lines and is redacted like everything else.
	record, err := os.ReadFile(config.ActivityLogPath(cfgPath))
	if err != nil {
		t.Fatalf("the history file: %v", err)
	}
	if !strings.Contains(string(record), `"format":"agent-monitor activity log"`) || !strings.Contains(string(record), "[redacted]") {
		t.Errorf("the record holds no redacted lines:\n%s", record)
	}
	return string(record)
}

// checkUntouched compares the bots folder with its fingerprint from before.
func checkUntouched(t *testing.T, botsDir string, before map[string]string) {
	t.Helper()
	after := fingerprint(t, botsDir)
	var changed []string
	for k, v := range before {
		if after[k] != v {
			changed = append(changed, k)
		}
	}
	for k := range after {
		if _, ok := before[k]; !ok {
			changed = append(changed, k+" (new)")
		}
	}
	sort.Strings(changed)
	if len(changed) > 0 {
		t.Errorf("the monitor changed the bots folder: %v", changed)
	}
}

func checkOrcaCalls(t *testing.T, orcaDir string) {
	t.Helper()
	// Only the allowed commands, never one that sends or changes anything.
	allowed := regexp.MustCompile(`^(worktree ps --json --since (2d|[0-9]+m)|orchestration inbox --json --full --limit 60|automations list --json|automations runs --id [A-Za-z0-9-]+ --json|bot chats --bot [A-Za-z0-9 -]+ --json|bot list --json)$`)
	calls, _ := os.ReadFile(filepath.Join(orcaDir, "calls.log"))
	for _, l := range strings.Split(strings.TrimSpace(string(calls)), "\n") {
		if !allowed.MatchString(l) {
			t.Errorf("orca was run with %q", l)
		}
	}
}

// checkRedacted looks for the secrets in the snapshot and in all that was
// seen of the program.
func checkRedacted(t *testing.T, snapshot, seen string) {
	t.Helper()
	// The picture is the invented one: proof that the secrets went through.
	var snap model.Snapshot
	if err := json.Unmarshal([]byte(snapshot), &snap); err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	if snap.State.Status["lumen"].State != model.StateWorking || snap.State.Status["builder"].State != model.StateWaiting {
		t.Errorf("states: %+v", snap.State.Status)
	}
	if !strings.Contains(seen, "[redacted]") {
		t.Error("nothing was redacted: the invented secrets did not reach the program")
	}
	// The places the secrets took: activity, last said, notes, helpers, subjects.
	lumen := snap.State.Status["lumen"]
	where := map[string]string{
		"activity":  lumen.Activity,
		"last said": lumen.LastSaid,
		"notes":     strings.Join(lumen.Notes, " | "),
		"helpers":   strings.Join(lumen.HelperInfo, " | "),
	}
	var subjects []string
	for _, e := range snap.Events {
		subjects = append(subjects, e.Subject)
	}
	where["subjects"] = strings.Join(subjects, " | ")
	for k, v := range where {
		if !strings.Contains(v, "[redacted]") {
			t.Errorf("%s does not show a redacted secret: %q", k, v)
		}
	}
	for name, secret := range madeUp {
		if strings.Contains(seen, secret) {
			t.Errorf("made-up %s secret reached the page or the log", name)
		}
	}
	if strings.Contains(seen, "BODY ") {
		t.Error("a mail body reached the page")
	}
}

// TestAcceptanceDemoWithoutOrca: the demo runs with no orca anywhere on the
// PATH and no configuration, and streams invented activity.
// The demo's activity is a function of the clock and has quiet stretches
// of up to about a minute, so the program's clock starts at the next moment
// when its demo sends mail soon (see busyMoment), not at whatever the real
// time happens to be.
func TestAcceptanceDemoWithoutOrca(t *testing.T) {
	dir := isolate(t)
	empty := filepath.Join(dir, "empty-path")
	must(t, os.MkdirAll(empty, 0o755))
	t.Setenv("PATH", empty)
	t.Cleanup(func() { now = time.Now })
	for _, args := range [][]string{nil, {"-example", "studio"}} {
		example := config.ExampleStudio
		if len(args) == 2 {
			example = args[1]
		}
		cfg, _ := config.Example(example)
		shift := time.Until(busyMoment(t, cfg))
		now = func() time.Time { return time.Now().Add(shift) }
		url, stop := startServe(t, args...)
		stream := openStream(t, url+"api/stream")
		deadline := time.Now().Add(15 * time.Second)
		for !strings.Contains(stream.String(), "event: activity") && time.Now().Before(deadline) {
			time.Sleep(100 * time.Millisecond)
		}
		var snap model.Snapshot
		must(t, json.Unmarshal([]byte(get(t, url+"api/snapshot")), &snap))
		code, out := stop()
		if !snap.App.Demo || len(snap.Bots) < 6 || code != 0 {
			t.Errorf("%v: demo %v, %d bots, exit %d\n%s", args, snap.App.Demo, len(snap.Bots), code, out)
		}
		if !strings.Contains(stream.String(), "event: activity") {
			t.Errorf("%v: no invented activity streamed", args)
		}
		now = time.Now
	}
}

// busyMoment returns the first moment from now on after which the demo of
// cfg sends mail soon and often: at three or more different times between
// 2 and 14 seconds later. A program whose clock starts there logs live
// activity within the test's 15 seconds even when it takes a few seconds
// to start.
func busyMoment(t *testing.T, cfg *config.Config) time.Time {
	t.Helper()
	base := time.Now().Truncate(demo.Tick)
	src := demo.New(cfg.Seed(), base)
	for k := 0; k < 1800; k++ { // four hours of demo slots
		at := base.Add(time.Duration(k) * demo.Tick)
		obs, err := src.Read(context.Background(), source.Request{Now: at.Add(20 * time.Second), Config: cfg})
		if err != nil {
			t.Fatal(err)
		}
		times := map[int64]bool{}
		for _, m := range obs.Mails {
			if d := m.Time.Sub(at); d > 2*time.Second && d <= 14*time.Second {
				times[m.Time.UnixMilli()] = true
			}
		}
		if len(times) >= 3 {
			return at
		}
	}
	t.Fatal("the demo sends no burst of mail in four hours")
	return time.Time{}
}

// TestAcceptanceLoopbackAndRequestChecks: the running program listens on
// 127.0.0.1 only and refuses foreign Host and Origin headers.
// The server package tests the same rules one by one.
func TestAcceptanceLoopbackAndRequestChecks(t *testing.T) {
	isolate(t)
	url, _ := startServe(t, "-example", "solo")
	if !strings.HasPrefix(url, "http://127.0.0.1:") {
		t.Fatalf("address %s", url)
	}
	_, port, _ := net.SplitHostPort(strings.TrimSuffix(strings.TrimPrefix(url, "http://"), "/"))

	addrs, _ := net.InterfaceAddrs()
	tried := 0
	for _, a := range addrs {
		ipn, ok := a.(*net.IPNet)
		if !ok || ipn.IP.IsLoopback() || ipn.IP.IsLinkLocalUnicast() {
			continue
		}
		tried++
		if c, err := net.DialTimeout("tcp", net.JoinHostPort(ipn.IP.String(), port), time.Second); err == nil {
			t.Errorf("the monitor answers on %s", ipn.IP)
			must(t, c.Close())
		}
	}
	if c, err := net.DialTimeout("tcp", net.JoinHostPort("::1", port), time.Second); err == nil {
		t.Error("the monitor answers on ::1")
		must(t, c.Close())
	}
	t.Logf("checked %d other addresses", tried)

	do := func(method, path string, hdr map[string]string) int {
		req, _ := http.NewRequest(method, url+strings.TrimPrefix(path, "/"), strings.NewReader("{}"))
		for k, v := range hdr {
			if k == "Host" {
				req.Host = v
			} else {
				req.Header.Set(k, v)
			}
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_, err = io.Copy(io.Discard, resp.Body)
		must(t, err)
		resp.Body.Close()
		if v := resp.Header.Get("Access-Control-Allow-Origin"); v != "" {
			t.Errorf("%s %s: CORS header %q", method, path, v)
		}
		return resp.StatusCode
	}
	origin := strings.TrimSuffix(url, "/")
	cases := []struct {
		name   string
		method string
		path   string
		hdr    map[string]string
		want   int
	}{
		{"own page", "GET", "/", nil, 200},
		{"rebinding host", "GET", "/api/snapshot", map[string]string{"Host": "attacker.example:" + port}, 421},
		{"right name, wrong port", "GET", "/", map[string]string{"Host": "127.0.0.1:1"}, 421},
		{"foreign origin reading", "GET", "/api/snapshot", map[string]string{"Origin": "http://attacker.example"}, 403},
		{"cross-site fetch", "GET", "/api/snapshot", map[string]string{"Sec-Fetch-Site": "cross-site"}, 403},
		{"foreign origin acting", "POST", "/api/containers/abc/stop", map[string]string{"Origin": "http://attacker.example"}, 403},
		{"action without origin", "POST", "/api/containers/abc/stop", nil, 403},
		{"action without token", "POST", "/api/containers/abc/stop", map[string]string{"Origin": origin}, 403},
	}
	for _, c := range cases {
		if got := do(c.method, c.path, c.hdr); got != c.want {
			t.Errorf("%s: %s %s answered %d, want %d", c.name, c.method, c.path, got, c.want)
		}
	}
}

// repoRoot is the repository's root, seen from this package's folder (the
// tests that read the tree or its documents start there).
const repoRoot = "../.."

// TestNoOutboundCode is the static half of "no outbound connection":
// only two places of the program may open a connection at all, the
// container client (a local unix socket, never a network address) and the
// optional weather mood (off by default). The socket listing of a running
// binary is checked by scripts/acceptance-check.sh.
func TestNoOutboundCode(t *testing.T) {
	dialing := regexp.MustCompile(`\bnet\.Dial|\.DialContext\(|\bhttp\.(Get|Post|Head|PostForm)\(|http\.DefaultClient|http\.DefaultTransport|&http\.Client\{|http\.Client\{|&http\.Transport\{|tls\.Dial|net\.Listen\(|\.Listen\("`)
	allowed := map[string]string{
		"internal/containers/client.go": "the container runtime's local unix socket",
		"internal/stacks/detect.go":     "a port probe of this computer's own loopback address (Add from repository)",
		"internal/weather/weather.go":   "the optional weather mood",
		"internal/avatar/avatar.go":     "the owner's GitHub picture (prDrafts.author)",
		"internal/v3/expenses/fx.go":    "the standalone expenses CLI's daily cached ECB/Frankfurter FX lookup (never called by the monitor server)",
		"internal/server/server.go":     "the listener on 127.0.0.1",
		"internal/server/remote.go":     "the remote listener on 127.0.0.1",
		"cmd/agent-monitor/doctor.go":   "doctor's probe of the configured port on 127.0.0.1",
	}
	found := scanForDialing(t, dialing, allowed)
	if !found["internal/containers/client.go"] || !found["internal/server/server.go"] {
		t.Errorf("the scan did not find the known places (%v): is the pattern still right?", found)
	}
	b, _ := os.ReadFile(filepath.Join(repoRoot, "internal/containers/client.go"))
	for _, m := range regexp.MustCompile(`Dial\w*\([^)]*\)`).FindAll(b, -1) {
		if !strings.Contains(string(m), `"unix"`) {
			t.Errorf("container client dials something else than a unix socket: %s", m)
		}
	}
}

// scanForDialing reports every source file of the module that matches
// dialing and is not allowed to, and returns those that match.
func scanForDialing(t *testing.T, dialing *regexp.Regexp, allowed map[string]string) map[string]bool {
	t.Helper()
	found := map[string]bool{}
	err := filepath.WalkDir(repoRoot, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() && (strings.HasPrefix(d.Name(), ".") && p != repoRoot) {
			return filepath.SkipDir
		}
		// A folder with its own go.mod is another module (app/): this rule is
		// about the main module; app/internal/guard holds the app's.
		if d.IsDir() && p != repoRoot {
			if _, err := os.Stat(filepath.Join(p, "go.mod")); err == nil {
				return filepath.SkipDir
			}
		}
		if d.IsDir() || !strings.HasSuffix(p, ".go") || strings.HasSuffix(p, "_test.go") {
			return nil
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		if dialing.Match(b) {
			p, _ = filepath.Rel(repoRoot, p)
			p = filepath.ToSlash(p)
			if _, ok := allowed[p]; !ok {
				t.Errorf("%s may open a connection; only %v may", p, allowed)
			}
			found[p] = true
		}
		return nil
	})
	must(t, err)
	return found
}
