package main

import (
	"context"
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

// startWith runs the program with args and returns its address and a stop
// function that fails the test when it does not stop.
func startWith(t *testing.T, args ...string) (string, func()) {
	t.Helper()
	ready := make(chan string, 1)
	onReady = func(u string) { ready <- u }
	ctx, cancel := context.WithCancel(context.Background())
	var out, errb syncBuffer
	done := make(chan int, 1)
	go func() { done <- run(ctx, append(args, "-port", "0", "-no-containers"), &out, &errb) }()
	var url string
	select {
	case url = <-ready:
	case code := <-done:
		cancel()
		t.Fatalf("serve exited early with %d: %s", code, errb.String())
	case <-time.After(5 * time.Second):
		cancel()
		t.Fatal("serve did not start")
	}
	return url, func() {
		http.DefaultClient.CloseIdleConnections()
		onReady = func(string) {}
		cancel()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Error("serve did not stop")
		}
	}
}

func getJSON(t *testing.T, url string) map[string]any {
	t.Helper()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	var v map[string]any
	if err := json.Unmarshal(b, &v); err != nil || resp.StatusCode != 200 {
		t.Fatalf("GET %s: %d %s", url, resp.StatusCode, b)
	}
	return v
}

func postAnswer(t *testing.T, base, token, body string) (int, map[string]any) {
	t.Helper()
	req, _ := http.NewRequest("POST", base+"api/work/answer", strings.NewReader(body))
	req.Header.Set("Origin", strings.TrimSuffix(base, "/"))
	req.Header.Set("X-Agent-Monitor-Token", token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var v map[string]any
	b, _ := io.ReadAll(resp.Body)
	must(t, json.Unmarshal(b, &v))
	return resp.StatusCode, v
}

func TestDemoModeServesTheWorkFeed(t *testing.T) {
	isolate(t)
	base, stop := startWith(t)
	defer stop()
	v := getJSON(t, base+"api/work")
	if v["schema"] != float64(1) || v["source"] != "demo" || v["error"] != "" {
		t.Fatalf("/api/work: %v", v)
	}
	if n, _ := v["needs_owner"].([]any); len(n) != 1 {
		t.Errorf("the demo's one question: %v", v["needs_owner"])
	}
	if h := getJSON(t, base+"api/session"); h["token"] == "" {
		t.Error("no session token")
	}
	// Demo answers are simulated: no command runs, the question goes away.
	tok := getJSON(t, base+"api/session")["token"].(string)
	code, res := postAnswer(t, base, tok, `{"task":"T-41","option":"Provider A"}`)
	if code != 200 || res["ok"] != true || !strings.Contains(fmt.Sprint(res["message"]), "emo") {
		t.Errorf("demo answer: %d %v", code, res)
	}
}

// A live setup: the feed is a file, the answer a fake command written by
// the test (never the real agent system's tool).
func TestLiveSetupWorkFileAndAnswerCommand(t *testing.T) {
	dir := isolate(t)
	state := filepath.Join(dir, "state.json")
	must(t, os.WriteFile(state, []byte(`{"schema":1,"generated_at":"2026-12-19T10:00:00Z","needs_owner":[{"task":"T-5","options":["Yes","No"]}]}`), 0o644))
	argsFile := filepath.Join(dir, "args")
	tool := filepath.Join(dir, "answer.sh")
	must(t, os.WriteFile(tool, []byte("#!/bin/sh\nprintf '%s|' \"$@\" > "+argsFile+"\necho 'REFUSED: no such task here' >&2\nexit 2\n"), 0o755))
	cfg := filepath.Join(dir, "live.json")
	missing := filepath.ToSlash(filepath.Join(dir, "no-such-orca"))
	must(t, os.WriteFile(cfg, []byte(`{"version":1,"source":{"orcaCommand":"`+missing+`","botsDir":"`+filepath.ToSlash(filepath.Join(dir, "bots"))+`"},"bots":[{"id":"a","name":"A"}],`+
		`"work":{"file":"`+filepath.ToSlash(state)+`","interval":1,"answer_command":["`+filepath.ToSlash(tool)+`","answer","{task}","{option}"]}}`), 0o600))
	base, stop := startWith(t, "-config", cfg)
	defer stop()

	v := getJSON(t, base+"api/work")
	if v["source"] != "file" || v["schema"] != float64(1) || v["error"] != "" {
		t.Fatalf("/api/work: %v", v)
	}
	tok := getJSON(t, base+"api/session")["token"].(string)
	code, res := postAnswer(t, base, tok, `{"task":"T-5","option":"No"}`)
	if code != 200 || res["ok"] != false || res["exit_code"] != float64(2) || res["message"] != "REFUSED: no such task here" {
		t.Errorf("answer: %d %v", code, res)
	}
	if b, _ := os.ReadFile(argsFile); string(b) != "answer|T-5|No|" {
		t.Errorf("the command got %q", b)
	}
	if code, _ := postAnswer(t, base, "wrong", `{"task":"T-5","option":"No"}`); code != 403 {
		t.Errorf("a wrong token: %d", code)
	}
}

// A live setup without a work section shows nothing invented.
func TestLiveSetupWithoutWorkSectionHasNoFeed(t *testing.T) {
	dir := isolate(t)
	cfg := filepath.Join(dir, "live.json")
	must(t, os.WriteFile(cfg, []byte(`{"version":1,"source":{"orcaCommand":"`+filepath.ToSlash(filepath.Join(dir, "no-such-orca"))+`","botsDir":"`+filepath.ToSlash(filepath.Join(dir, "bots"))+`"},"bots":[{"id":"a","name":"A"}]}`), 0o600))
	base, stop := startWith(t, "-config", cfg)
	defer stop()
	v := getJSON(t, base+"api/work")
	if v["source"] != "off" || v["schema"] != nil || !strings.Contains(fmt.Sprint(v["error"]), "work.command or work.file") {
		t.Errorf("/api/work: %v", v)
	}
}

// The Memory page's endpoints: invented notes in demo mode, a fake asys in a
// live setup, a refusal without work.asys, and the Host check on every one.
func TestMemoryEndpointsDemoLiveAndOff(t *testing.T) {
	isolate(t)
	checkDemoMemory(t)
	dir := isolate(t)
	live := checkLiveMemory(t, dir)
	checkMemoryOff(t, dir, live)
}

func checkDemoMemory(t *testing.T) {
	t.Helper()
	base, stop := startWith(t)
	g := getJSON(t, base+"api/v3/memory/graph")
	if g["origin"] != "demo" || len(g["nodes"].([]any)) < 60 {
		t.Fatalf("demo graph: %v", g["origin"])
	}
	id := g["nodes"].([]any)[0].(map[string]any)["id"].(string)
	if n := getJSON(t, base+"api/v3/memory/note/"+id); n["id"] != id || n["body"] == "" {
		t.Errorf("demo note: %v", n)
	}
	if s := getJSON(t, base+"api/v3/memory/search?q=retry"); len(s["results"].([]any)) == 0 {
		t.Error("demo search found nothing")
	}
	// A request that names another host is refused (DNS rebinding).
	for _, p := range []string{"graph", "note/" + id, "search?q=retry"} {
		req, _ := http.NewRequest("GET", base+"api/v3/memory/"+p, nil)
		req.Host = "evil.example"
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != 403 && resp.StatusCode != 421 {
			t.Errorf("%s with a foreign Host: %d", p, resp.StatusCode)
		}
	}
	stop()
}

// checkLiveMemory asks a live setup with a stand-in asys and returns the
// configuration's text, its closing brace left out.
func checkLiveMemory(t *testing.T, dir string) string {
	t.Helper()
	tool := filepath.Join(dir, "asys")
	must(t, os.WriteFile(tool, []byte("#!/bin/sh\necho \"$ASYS_HOME $*\" >> "+filepath.Join(dir, "calls")+"\ncase \"$2\" in graph) printf '%s' '{\"schema\":1,\"nodes\":[{\"id\":\"20261220-live-note-0001\"}],\"edges\":[],\"namespaces\":[]}';; esac\n"), 0o755))
	cfg := filepath.Join(dir, "live.json")
	missing := filepath.ToSlash(filepath.Join(dir, "no-such-orca"))
	live := `{"version":1,"source":{"orcaCommand":"` + missing + `","botsDir":"` + filepath.ToSlash(filepath.Join(dir, "bots")) + `"},"bots":[{"id":"a","name":"A"}]`
	must(t, os.WriteFile(cfg, []byte(live+`,"work":{"asys":{"bin":"`+filepath.ToSlash(tool)+`","env":{"ASYS_HOME":"/srv/x"}}}}`), 0o600))
	base, stop := startWith(t, "-config", cfg)
	g := getJSON(t, base+"api/v3/memory/graph")
	stop()
	if g["origin"] != "live" || len(g["nodes"].([]any)) != 1 {
		t.Fatalf("live graph: %v", g)
	}
	// The System page's reading at start runs beside it.
	b, _ := os.ReadFile(filepath.Join(dir, "calls"))
	var memory []string
	for l := range strings.Lines(string(b)) {
		if strings.Contains(l, " memory ") {
			memory = append(memory, strings.TrimSpace(l))
		}
	}
	if len(memory) != 1 || memory[0] != "/srv/x memory graph --json" {
		t.Errorf("asys was run as %q", b)
	}
	return live
}

// checkMemoryOff asks a live setup that names no asys.
func checkMemoryOff(t *testing.T, dir, live string) {
	t.Helper()
	off := filepath.Join(dir, "off.json")
	must(t, os.WriteFile(off, []byte(live+`}`), 0o600))
	base, stop := startWith(t, "-config", off)
	defer stop()
	resp, err := http.Get(base + "api/v3/memory/graph")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != 503 || !strings.Contains(string(b), "work.asys") || strings.Contains(string(b), "nodes") {
		t.Errorf("without work.asys: %d %s", resp.StatusCode, b)
	}
}
