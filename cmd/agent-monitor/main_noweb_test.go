package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The data routes (docs/NO-WEB.md): every one of these answers the same with
// and without -no-web.
var dataGets = []string{
	"api/health", "api/session", "api/state", "api/snapshot", "api/work", "api/prdrafts", "api/containers", "api/stacks",
	"api/stacks/ports?p=7842", "api/stacks/nosuch/detect", "api/activity/older", "api/v3/pipeline", "api/v3/task/none", "api/v3/job/none", "api/v3/document/none", "api/v3/documents/none", "api/v3/usage", "api/v3/system",
	"api/v3/reports/weeks", "api/v3/reports/weeks/2026-03-02", "api/v3/reports/failures", "api/v3/reports/checks",
	"api/v3/memory/graph", "api/v3/memory/note/none", "api/v3/memory/search?q=a",
	"api/prdrafts/draft/none", "api/prdrafts/draft/none/source", "api/prdrafts/draft/none/refs",
	"api/board/card", "api/suites/log", "api/avatar/author.png", "api/nothing-here", "api/dev/version",
	"theme/bundle.json", "theme/theme.css", "theme/pics/none.png", "theme/other",
}

var dataStreams = []string{"api/stream", "api/prdrafts/stream", "api/containers/stream"}

// browserGets are the browser's own files: 404 with -no-web.
var browserGets = []string{
	"", "index.html", "favicon.svg", "manifest.webmanifest", "app/main.js", "app/app.css",
	"icons/icon-192.png", "vendor/katex/fonts/KaTeX_Main-Regular.woff2", "v3/agents.js",
	"frames/mermaid.html",
}

func fetch(t *testing.T, url string) (int, string) {
	t.Helper()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b)
}

// firstMessage reads a stream up to its first "data:" line.
func firstMessage(t *testing.T, url string) string {
	t.Helper()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("%s: status %d", url, resp.StatusCode)
	}
	got := make(chan string, 1)
	go func() {
		sc := bufio.NewScanner(resp.Body)
		sc.Buffer(make([]byte, 1<<20), 8<<20)
		for sc.Scan() {
			if strings.HasPrefix(sc.Text(), "data:") {
				got <- sc.Text()
				return
			}
		}
		got <- ""
	}()
	select {
	case s := <-got:
		return s
	case <-time.After(5 * time.Second):
		t.Fatalf("%s: no first message", url)
	}
	return ""
}

// volatile names the only fields blanked before two answers are compared:
// they change between two calls (or between two runs of the demo).
//   - serverTime, generated_at, last_run, checkedAt, changedAt, updatedAt: the clock when
//     the answer was made or the data last changed.
//   - done_at, changed, created: times the demo sources count from the start of each run.
//   - generated_age_s, fresh_s, age_s: ages counted from the clock.
//   - token: the session token, generated once per run.
//   - epoch, rev, server_time: the run's id, the message count and its clock.
var volatile = map[string]bool{
	"serverTime": true, "generated_at": true, "last_run": true,
	"checkedAt": true, "changedAt": true, "updatedAt": true, "done_at": true, "changed": true, "created": true,
	"generated_age_s": true, "fresh_s": true, "age_s": true, "token": true,
	"epoch": true, "rev": true, "server_time": true,
}

// blank decodes a JSON body, replaces the value of every volatile field by
// null and encodes it again (a body that is not JSON is returned as it is).
func blank(body string) string {
	dec := json.NewDecoder(strings.NewReader(body))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return body
	}
	var walk func(any) any
	walk = func(x any) any {
		switch x := x.(type) {
		case map[string]any:
			for k, e := range x {
				if volatile[k] {
					x[k] = nil
				} else {
					x[k] = walk(e)
				}
			}
		case []any:
			for i, e := range x {
				x[i] = walk(e)
			}
		}
		return x
	}
	b, _ := json.Marshal(walk(v))
	return string(b)
}

type answer struct {
	code int
	body string
}

// firstDiff shows the neighbourhood of the first byte where two bodies differ.
func firstDiff(a, b string) string {
	i := 0
	for i < len(a) && i < len(b) && a[i] == b[i] {
		i++
	}
	cut := func(s string) string { return s[max(0, i-50):min(len(s), i+50)] }
	return fmt.Sprintf("at byte %d: %q against %q", i, cut(a), cut(b))
}

// post sends a POST the way the page does: the origin and the session token.
func post(t *testing.T, base, path, token, body string) answer {
	t.Helper()
	req, _ := http.NewRequest("POST", base+path, strings.NewReader(body))
	req.Header.Set("Origin", strings.TrimSuffix(base, "/"))
	req.Header.Set("X-Agent-Monitor-Token", token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return answer{resp.StatusCode, blank(string(b))}
}

// dataPosts are the writing routes, each sent with the
// session token. Nothing real changes: the demo source simulates the answer,
// the container socket does not exist and the stack is unknown.
var dataPosts = []struct{ path, body string }{
	{"api/work/answer", `{"task":"T-41","option":"Provider A"}`},
	{"api/suites/mode", `{"mode":"normal"}`},
	{"api/containers/refresh", ``},
	{"api/prdrafts/refresh", ``},
	{"api/stacks/nosuch/run", `{}`},
	{"api/stacks/add", `{"url":"not a url"}`},
}

// noWebConfig is a demo setup with the stacks route on, a container socket
// that does not exist, a stacks folder inside the test's temporary home and a
// queue tool that is a stub script (it runs nothing and exits 0).
func noWebConfig(t *testing.T, dir string) string {
	t.Helper()
	sock := filepath.ToSlash(filepath.Join(dir, "no-runtime.sock"))
	stacks := filepath.ToSlash(filepath.Join(dir, "stacks"))
	cfg := filepath.Join(dir, "noweb.json")
	tool := filepath.ToSlash(filepath.Join(dir, "queue-tool.sh"))
	if err := os.WriteFile(tool, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	text := `{"version":1,"source":{"kind":"demo"},"containers":{"socket":"` + sock + `","stacks":{"enabled":true,"dir":"` + stacks + `"}},"suites":{"dir":"` + filepath.ToSlash(dir) + `","command":"` + tool + `"},"bots":[{"id":"a","name":"A"}]}`
	if err := os.WriteFile(cfg, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	return cfg
}

func TestNoWeb(t *testing.T) {
	dir := isolate(t)
	cfg := noWebConfig(t, dir)
	// A fixed clock, so that the two runs of the demo read the same moment.
	now = func() time.Time { return time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC) }
	t.Cleanup(func() { now = time.Now })
	base, baseStreams := demoAnswers(t, cfg)
	off, offStreams := demoAnswers(t, cfg, "-no-web")
	if len(baseStreams) != len(dataStreams) {
		t.Fatalf("streams that answered 200 without the flag: %v", baseStreams)
	}
	checkSameData(t, base, off)
	// The routes under test must really answer: not all of them a 404.
	for _, k := range []string{"api/session", "api/snapshot", "api/work", "api/stacks/ports?p=7842", "POST api/work/answer", "POST api/suites/mode", "POST api/containers/refresh", "POST api/prdrafts/refresh"} {
		if c := base[k].code; c != 200 {
			t.Errorf("%s without the flag: %d %.100q, want 200", k, c, base[k].body)
		}
	}
	if c := base["POST wrong token"].code; c != 403 {
		t.Errorf("a wrong token: %d, want 403", c)
	}
	for p, ok := range baseStreams {
		if !ok || !offStreams[p] {
			t.Errorf("stream /%s: first message without %v, with -no-web %v", p, ok, offStreams[p])
		}
	}
	checkWebGone(t, base, off)
}

// demoAnswers runs the demo of cfg and returns what its addresses answer and
// which streams start with a message.
func demoAnswers(t *testing.T, cfg string, args ...string) (map[string]answer, map[string]bool) {
	t.Helper()
	url, stop := serveFor(t, append([]string{"-config", cfg}, args...)...)
	defer stop()
	got := map[string]answer{}
	for _, p := range dataGets {
		c, b := fetch(t, url+p)
		got[p] = answer{c, blank(b)}
	}
	for _, p := range browserGets {
		c, b := fetch(t, url+p)
		got["web:"+p] = answer{c, b}
	}
	var session struct{ Token string }
	_, b := fetch(t, url+"api/session")
	if err := json.Unmarshal([]byte(b), &session); err != nil || session.Token == "" {
		t.Fatalf("api/session gave no token: %q", b)
	}
	for _, p := range dataPosts {
		got["POST "+p.path] = post(t, url, p.path, session.Token, p.body)
	}
	got["POST wrong token"] = post(t, url, "api/work/answer", "wrong", dataPosts[0].body)
	streams := map[string]bool{}
	for _, p := range dataStreams {
		if c, _ := fetchHead(t, url+p); c == 200 {
			streams[p] = strings.HasPrefix(firstMessage(t, url+p), "data:")
		}
	}
	return got, streams
}

// checkSameData compares every data answer of the two runs, status and body
// (volatile fields blanked).
func checkSameData(t *testing.T, base, off map[string]answer) {
	t.Helper()
	keys := append([]string{}, dataGets...)
	for _, p := range dataPosts {
		keys = append(keys, "POST "+p.path)
	}
	keys = append(keys, "POST wrong token")
	for _, k := range keys {
		if base[k] != off[k] {
			t.Errorf("%s differs with -no-web: %d, want %d; first difference: %s", k, off[k].code, base[k].code, firstDiff(off[k].body, base[k].body))
		}
	}
}

func checkWebGone(t *testing.T, base, off map[string]answer) {
	t.Helper()
	// Every browser path: it exists without the flag, and is an empty 404 with it.
	for _, p := range browserGets {
		if a := base["web:"+p]; a.code != 200 || a.body == "" {
			t.Errorf("GET /%s without the flag: %d %.40q, want 200 with content", p, a.code, a.body)
		}
		if a := off["web:"+p]; a.code != 404 || a.body != "" {
			t.Errorf("GET /%s with -no-web: %d %.60q, want an empty 404", p, a.code, a.body)
		}
	}
}

// fetchHead is a GET that closes at once: the status of a stream.
func fetchHead(t *testing.T, url string) (int, string) {
	t.Helper()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	return resp.StatusCode, ""
}

func TestNoWebEnvAndWebDir(t *testing.T) {
	isolate(t)
	t.Setenv(noWebEnv, "1")
	// -web-dir is ignored, even a folder that does not exist.
	url, stop := serveFor(t, "-web-dir", t.TempDir()+"/missing")
	defer stop()
	if c, b := fetch(t, url); c != 404 || b != "" {
		t.Errorf("GET / with the variable: %d %.40q", c, b)
	}
	if c, _ := fetch(t, url+"api/health"); c != 200 {
		t.Errorf("GET /api/health: %d", c)
	}
	if c, _ := fetch(t, url+"api/dev/version"); c != 404 {
		t.Errorf("GET /api/dev/version: %d, want 404", c)
	}
}

func TestNoWebPrintCheckUsage(t *testing.T) {
	isolate(t)
	var out, errb bytes.Buffer
	if code := run0(t, []string{"print", "-example", "solo", "-no-web"}, &out, &errb); code != 0 {
		t.Fatalf("print: %d %s", code, errb.String())
	}
	if !strings.Contains(errb.String(), "-no-web") || !strings.HasPrefix(strings.TrimSpace(out.String()), "{") {
		t.Errorf("print: stderr %q", errb.String())
	}
	out.Reset()
	errb.Reset()
	if code := run0(t, []string{"print", "-example", "solo"}, &out, &errb); code != 0 || strings.Contains(errb.String(), "-no-web") {
		t.Errorf("print without the flag: %d %q", code, errb.String())
	}
	out.Reset()
	errb.Reset()
	if code := run0(t, []string{"check", "-example", "solo", "-no-web"}, &out, &errb); code != 0 || !strings.Contains(out.String(), "-no-web") {
		t.Errorf("check: %d %q %q", code, out.String(), errb.String())
	}
	out.Reset()
	t.Setenv(noWebEnv, "1")
	if code := run0(t, []string{"check", "-example", "solo"}, &out, &errb); code != 0 || !strings.Contains(out.String(), "-no-web") {
		t.Errorf("check with the variable: %d %q", code, out.String())
	}
	if !strings.Contains(usage, "-no-web") || !strings.Contains(usage, "AGENT_MONITOR_NO_WEB") {
		t.Error("usage does not describe -no-web")
	}
}

func run0(t *testing.T, args []string, out, errb io.Writer) int {
	t.Helper()
	return run(t.Context(), args, out, errb)
}
