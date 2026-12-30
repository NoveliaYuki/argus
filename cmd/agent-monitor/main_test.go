package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
)

// isolate points every configuration location at a temporary folder, so
// tests never look at a real user's files.
func isolate(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(dir, "xdg"))
	t.Setenv("AppData", filepath.Join(dir, "appdata"))
	t.Setenv("AGENT_MONITOR_CONFIG", "")
	t.Setenv("AGENT_MONITOR_PORT", "")
	t.Setenv(noWebEnv, "")
	t.Setenv("DOCKER_HOST", "")
	t.Setenv("ASYS_HOME", "") // never the real work system's home
	return dir
}

func runCmd(t *testing.T, args ...string) (int, string, string) {
	t.Helper()
	var out, errb bytes.Buffer
	code := run(context.Background(), args, &out, &errb)
	return code, out.String(), errb.String()
}

func TestEmbeddedWeb(t *testing.T) {
	data, err := fs.ReadFile(webFS(), "index.html")
	if err != nil {
		t.Fatalf("index.html not embedded: %v", err)
	}
	if len(bytes.TrimSpace(data)) == 0 {
		t.Error("index.html is empty")
	}
}

// TestExampleItemsExist checks that built-in examples load their empty
// built-in theme cleanly with HasSlimes() == false and no dangling items.
func TestExampleItemsExist(t *testing.T) {
	for _, name := range config.ExampleNames() {
		cfg, _ := config.Example(name)
		pack, err := loadTheme(cfg)
		if err != nil {
			t.Fatalf("example %q: its theme: %v", name, err)
		}
		if pack.HasSlimes() {
			t.Errorf("example %q: built-in theme %q must report HasSlimes() == false", name, pack.Theme.Name)
		}
		for _, b := range cfg.Bots {
			look := cfg.ItemOf(b, pack.Theme)
			if look != "" {
				for _, item := range strings.Split(look, config.ItemSeparator) {
					if _, ok := pack.Theme.Item(item); !ok {
						t.Errorf("example %q: bot %q wears %q (look %q), which its theme %q does not have", name, b.ID, item, look, pack.Theme.Name)
					}
				}
			}
		}
	}
}

// TestPagesHaveNoInlineScripts keeps the pages compatible with the strict
// Content-Security-Policy: no inline scripts and no inline event handlers.
func TestPagesHaveNoInlineScripts(t *testing.T) {
	inlineScript := regexp.MustCompile(`(?i)<script(?:\s[^>]*)?>`)
	handler := regexp.MustCompile(`(?i)<[^>]+\son[a-z]+\s*=`)
	err := fs.WalkDir(webFS(), ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(p, ".html") {
			return err
		}
		data, err := fs.ReadFile(webFS(), p)
		if err != nil {
			return err
		}
		for _, tag := range inlineScript.FindAll(data, -1) {
			if !bytes.Contains(bytes.ToLower(tag), []byte("src=")) {
				t.Errorf("%s: inline script %q", p, tag)
			}
		}
		if m := handler.Find(data); m != nil {
			t.Errorf("%s: inline event handler in %q", p, m)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestSchemaAndVersion(t *testing.T) {
	isolate(t)
	code, out, _ := runCmd(t, "schema")
	var v map[string]any
	if code != 0 || json.Unmarshal([]byte(out), &v) != nil || v["title"] == nil {
		t.Fatalf("schema: %d %q", code, out)
	}
	if code, out, _ := runCmd(t, "version"); code != 0 || !strings.HasPrefix(out, "agent-monitor ") {
		t.Errorf("version: %d %q", code, out)
	}
	if code, out, _ := runCmd(t, "help"); code != 0 || !strings.Contains(out, "Usage") {
		t.Errorf("help: %d", code)
	}
	if code, _, errs := runCmd(t, "frobnicate"); code != 2 || !strings.Contains(errs, "unknown command") {
		t.Errorf("unknown: %d %q", code, errs)
	}
	if code, _, _ := runCmd(t, "check", "extra"); code != 2 {
		t.Errorf("extra argument: %d", code)
	}
	if code, _, _ := runCmd(t, "check", "-bogus"); code != 2 {
		t.Errorf("bad flag: %d", code)
	}
}

func TestCheck(t *testing.T) {
	dir := isolate(t)
	good := filepath.Join(dir, "good.json")
	must(t, os.WriteFile(good, []byte(`{"version":1,"source":{"kind":"demo"},"bots":[{"id":"a","name":"A"},{"id":"b","name":"B","parent":"a","team":"t"}]}`), 0o600))
	bad := filepath.Join(dir, "bad.json")
	must(t, os.WriteFile(bad, []byte(`{"version":1,"bots":[{"id":"a","name":"A","colour":"red"},{"id":"b","name":"B","parent":"zz"}]}`), 0o600))

	code, out, _ := runCmd(t, "check", "-config", good)
	if code != 0 || !strings.Contains(out, "is valid: 2 bots, 1 team,") {
		t.Errorf("good: %d %q", code, out)
	}
	code, _, errs := runCmd(t, "check", "-config", bad)
	if code != 1 || !strings.Contains(errs, `unknown setting "colour"`) || !strings.Contains(errs, "  - ") {
		t.Errorf("bad: %d %q", code, errs)
	}
	code, _, errs = runCmd(t, "check")
	if code != 1 || !strings.Contains(errs, "no configuration file") {
		t.Errorf("no file: %d %q", code, errs)
	}
	t.Setenv("AGENT_MONITOR_CONFIG", good)
	if code, _, _ := runCmd(t, "check"); code != 0 {
		t.Errorf("env: %d", code)
	}
	if code, out, _ := runCmd(t, "check", "-example", "solo"); code != 0 || !strings.Contains(out, `1 bot, 0 teams, data source "demo", theme "Default" (built-in)`) {
		t.Errorf("example: %d %q", code, out)
	}
	if code, out, _ := runCmd(t, "check", "-example", "studio"); code != 0 || !strings.Contains(out, `7 bots, 1 team, 3 projects, data source "demo", theme "Example" (built-in)`) {
		t.Errorf("studio example: %d %q", code, out)
	}
}

func TestCheckCountsTwoTeams(t *testing.T) {
	path := filepath.Join(t.TempDir(), "two.json")
	two := `{"version":1,"bots":[{"id":"a","name":"Alder"},{"id":"b","name":"Birch","parent":"a","team":"x"},{"id":"c","name":"Cedar","parent":"a","team":"y"}]}`
	if err := os.WriteFile(path, []byte(two), 0o600); err != nil {
		t.Fatal(err)
	}
	if code, out, errs := runCmd(t, "check", "-config", path); code != 0 || !strings.Contains(out, ": 3 bots, 2 teams, ") {
		t.Errorf("two teams: %d %q %q", code, out, errs)
	}
}

func TestCheckCountsOneProject(t *testing.T) {
	path := filepath.Join(t.TempDir(), "one.json")
	one := `{"version":1,"projects":[{"key":"x"}],"bots":[{"id":"a","name":"Alder"},{"id":"b","name":"Birch","parent":"a"},{"id":"c","name":"Cedar","parent":"a","project":"x"}]}`
	if err := os.WriteFile(path, []byte(one), 0o600); err != nil {
		t.Fatal(err)
	}
	if code, out, errs := runCmd(t, "check", "-config", path); code != 0 || !strings.Contains(out, ", 1 project, ") {
		t.Errorf("one project: %d %q %q", code, out, errs)
	}
}

// check validates the theme pack too: its problems, the emblems the
// projects name and the items the bots name that it does not have fail the
// check.
func TestCheckTheme(t *testing.T) {
	dir := isolate(t)
	pack := filepath.Join(dir, "pack")
	must(t, os.MkdirAll(pack, 0o755))
	must(t, os.WriteFile(filepath.Join(pack, "theme.json"), []byte(`{"format":"agent-monitor-theme/1","name":"Mine","extends":"default",
	  "items":{"pin-badge":{"kind":"worn","parts":[{"drawing":"pin.svg"}]},"plain":{"kind":"worn","parts":[{"drawing":"pin.svg"}]}},
	  "looks":{"emblems":["pin-badge"]},"logo":{"item":"plain"}}`), 0o644))
	must(t, os.WriteFile(filepath.Join(pack, "pin.svg"), []byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><circle r="2"/></svg>`), 0o644))
	cfg := func(name, themeSetting, emblem string) string {
		p := filepath.Join(dir, name)
		must(t, os.WriteFile(p, []byte(`{"version":1,"source":{"kind":"demo"},`+themeSetting+`"projects":[{"key":"x","emblem":"`+emblem+`"}],
		  "bots":[{"id":"a","name":"A"},{"id":"b","name":"B","parent":"a","project":"x","role":"builder"}]}`), 0o600))
		return p
	}
	good := cfg("good.json", `"theme":{"dir":"`+filepath.ToSlash(pack)+`"},`, "pin-badge")
	code, out, errs := runCmd(t, "check", "-config", good)
	if code != 0 || !strings.Contains(out, `theme "Mine" from `) {
		t.Errorf("good: %d %q %q", code, out, errs)
	}
	code, out, _ = runCmd(t, "print", "-config", good)
	if code != 0 || !strings.Contains(out, `"item": "pin-badge"`) || !strings.Contains(out, `"dir": "`) {
		t.Errorf("print:%d\n%s", code, out)
	}
	checkUnknownParts(t, dir, pack, cfg)
	checkBrokenPack(t, pack, good)
	checkBuiltinPacks(t, cfg)
}

// checkUnknownParts names an emblem and an item the pack does not have.
func checkUnknownParts(t *testing.T, dir, pack string, cfg func(name, themeSetting, emblem string) string) {
	t.Helper()
	other := cfg("other.json", `"theme":{"dir":"`+filepath.ToSlash(pack)+`"},`, "rocket")
	code, _, errs := runCmd(t, "check", "-config", other)
	if code != 1 || !strings.Contains(errs, `projects[0] ("x").emblem: "rocket" is not an emblem of the theme "Mine"; choose one of: pin-badge`) {
		t.Errorf("emblem: %d %q", code, errs)
	}
	// An item a bot names that the theme does not have: the
	// bot, the name and the names the pack has.
	ghost := filepath.Join(dir, "ghost.json")
	must(t, os.WriteFile(ghost, []byte(`{"version":1,"source":{"kind":"demo"},"theme":{"dir":"`+filepath.ToSlash(pack)+`"},
	  "bots":[{"id":"a","name":"A","item":"plain+ghost-hat"}]}`), 0o600))
	code, _, errs = runCmd(t, "check", "-config", ghost)
	if code != 1 || !strings.Contains(errs, `bots[0] ("a").item: "ghost-hat" is not an item of the theme "Mine"; choose one of: `) ||
		!strings.Contains(errs, "pin-badge") || !strings.Contains(errs, "plain") || strings.Contains(errs, `"plain" is not`) {
		t.Errorf("item: %d %q", code, errs)
	}
}

// checkBrokenPack breaks the pack of the configuration good.
func checkBrokenPack(t *testing.T, pack, good string) {
	t.Helper()
	must(t, os.WriteFile(filepath.Join(pack, "pin.svg"), []byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><script/></svg>`), 0o644))
	code, _, errs := runCmd(t, "check", "-config", good)
	if code != 1 || !strings.Contains(errs, "The theme in "+filepath.ToSlash(pack)+" has a problem:") || !strings.Contains(errs, "pin.svg: line 1: <script> is not allowed") {
		t.Errorf("broken pack: %d %q", code, errs)
	}
	// print still works, with the default theme's looks.
	code, out, errs := runCmd(t, "print", "-config", good)
	if code != 0 || !strings.Contains(errs, "has a problem, so the looks below come from the built-in default theme") || !strings.Contains(out, `"bots"`) {
		t.Errorf("print with a broken pack: %d %q\n%s", code, errs, out)
	}
}

func checkBuiltinPacks(t *testing.T, cfg func(name, themeSetting, emblem string) string) {
	t.Helper()
	ex := cfg("ex.json", `"theme":{"builtin":"example"},`, "")
	if code, out, errs := runCmd(t, "check", "-config", ex); code != 0 || !strings.Contains(out, `theme "Example" (built-in)`) {
		t.Errorf("built-in: %d %q %q", code, out, errs)
	}
	bad := cfg("bad.json", `"theme":{"builtin":"nope"},`, "")
	if code, _, errs := runCmd(t, "check", "-config", bad); code != 1 || !strings.Contains(errs, `theme.builtin: "nope" is not a built-in theme; choose one of: default, example`) {
		t.Errorf("unknown built-in: %d %q", code, errs)
	}
}

func TestPrint(t *testing.T) {
	dir := isolate(t)
	f := filepath.Join(dir, "c.json")
	must(t, os.WriteFile(f, []byte(`{"version":1,"source":{"botsDir":"`+filepath.ToSlash(filepath.Join(dir, "bots"))+`"},"bots":[{"id":"a","name":"A","description":"key ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789"}]}`), 0o600))
	code, out, _ := runCmd(t, "print", "-config", f)
	if code != 0 || strings.Contains(out, "ghp_") || strings.Contains(out, dir) || !strings.Contains(out, `"botsDir": "~/bots"`) || !strings.Contains(out, `"builtin": "default"`) {
		t.Errorf("print: %d\n%s", code, out)
	}
}

type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}
func (s *syncBuffer) String() string { s.mu.Lock(); defer s.mu.Unlock(); return s.b.String() }

func TestServeDemo(t *testing.T) {
	isolate(t)
	ready := make(chan string, 1)
	onReady = func(u string) { ready <- u }
	defer func() { onReady = func(string) {} }()

	ctx, cancel := context.WithCancel(context.Background())
	var out, errb syncBuffer
	done := make(chan int, 1)
	go func() { done <- run(ctx, []string{"-port", "0", "-no-containers"}, &out, &errb) }()

	var url string
	select {
	case url = <-ready:
	case code := <-done:
		t.Fatalf("serve exited early with %d: %s", code, errb.String())
	case <-time.After(5 * time.Second):
		t.Fatal("serve did not start")
	}
	if !strings.HasPrefix(url, "http://127.0.0.1:") || strings.HasSuffix(url, ":7842/") {
		t.Fatalf("url = %s", url)
	}
	if !strings.Contains(out.String(), "demo mode") {
		t.Errorf("demo mode not announced: %q", out.String())
	}

	checkIndexPage(t, url)

	snap := checkDemoSnapshot(t, url)
	checkRefresh(t, url)
	checkDemoTheme(t, url, snap, out.String())

	// A connection the client opened but never used would hold the
	// server's shutdown for 5 s.
	http.DefaultClient.CloseIdleConnections()
	cancel()
	select {
	case code := <-done:
		if code != 0 {
			t.Errorf("exit code %d: %s", code, errb.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("serve did not stop")
	}
}

func checkIndexPage(t *testing.T, url string) {
	t.Helper()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || !strings.Contains(string(body), "<title>Argus</title>") || resp.Header.Get("Content-Type") != "text/html; charset=utf-8" {
		t.Errorf("index: %d %q", resp.StatusCode, resp.Header.Get("Content-Type"))
	}
}

// checkDemoSnapshot returns the snapshot of the demo, checked.
func checkDemoSnapshot(t *testing.T, url string) model.Snapshot {
	t.Helper()
	resp, err := http.Get(url + "api/snapshot")
	if err != nil {
		t.Fatal(err)
	}
	var snap model.Snapshot
	must(t, json.NewDecoder(resp.Body).Decode(&snap))
	resp.Body.Close()
	if !snap.App.Demo || len(snap.Bots) != 7 || snap.App.Example != "studio" || snap.App.Features.Containers {
		t.Errorf("snapshot app = %+v, bots %d", snap.App, len(snap.Bots))
	}
	return snap
}

// checkDemoTheme checks the demo's theme: in the snapshot, as served and in
// what the program said.
func checkDemoTheme(t *testing.T, url string, snap model.Snapshot, said string) {
	t.Helper()
	if th := snap.App.Theme; th.Builtin != "example" || th.Name != "Example" || th.ID == "" || th.Problem != "" {
		t.Errorf("snapshot theme = %+v", th)
	}
	resp, err := http.Get(url + "theme/bundle.json")
	if err != nil {
		t.Fatal(err)
	}
	var bundle struct {
		ID string `json:"id"`
	}
	raw, _ := io.ReadAll(resp.Body)
	err = json.Unmarshal(raw, &bundle)
	resp.Body.Close()
	if err != nil || resp.StatusCode != 200 || bundle.ID != snap.App.Theme.ID {
		t.Errorf("bundle: %d id %q, snapshot id %q (%v)", resp.StatusCode, bundle.ID, snap.App.Theme.ID, err)
	}
	if !strings.Contains(said, `Theme: "Example" (built-in).`) {
		t.Errorf("theme not announced: %q", said)
	}
}

// TestServeLiveWithoutOrca starts the live source with an orca command that
// does not exist: the monitor must still start, answer, and say calmly that
// the data is delayed.
func TestServeLiveWithoutOrca(t *testing.T) {
	dir := isolate(t)
	live := filepath.Join(dir, "live.json")
	missing := filepath.ToSlash(filepath.Join(dir, "no-such-orca"))
	bots := filepath.ToSlash(filepath.Join(dir, "bots"))
	must(t, os.WriteFile(live, []byte(`{"version":1,"source":{"orcaCommand":"`+missing+`","botsDir":"`+bots+`"},"bots":[{"id":"a","name":"A"}]}`), 0o600))

	ready := make(chan string, 1)
	onReady = func(u string) { ready <- u }
	defer func() { onReady = func(string) {} }()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var out, errb syncBuffer
	done := make(chan int, 1)
	go func() { done <- run(ctx, []string{"-config", live, "-port", "0", "-no-containers"}, &out, &errb) }()
	var url string
	select {
	case url = <-ready:
	case code := <-done:
		t.Fatalf("serve exited early with %d: %s", code, errb.String())
	case <-time.After(5 * time.Second):
		t.Fatal("serve did not start")
	}
	resp, err := http.Get(url + "api/snapshot")
	if err != nil {
		t.Fatal(err)
	}
	var snap model.Snapshot
	must(t, json.NewDecoder(resp.Body).Decode(&snap))
	resp.Body.Close()
	if snap.App.Source != "orca" || snap.App.Demo || !snap.State.Delayed {
		t.Errorf("snapshot: source %q demo %v delayed %v", snap.App.Source, snap.App.Demo, snap.State.Delayed)
	}
	cancel()
	select {
	case code := <-done:
		if code != 0 {
			t.Errorf("exit code %d: %s", code, errb.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("serve did not stop")
	}
}

func TestServeBadConfig(t *testing.T) {
	dir := isolate(t)
	bad := filepath.Join(dir, "bad.json")
	must(t, os.WriteFile(bad, []byte(`{"version":1}`), 0o600))
	code, _, errs := runCmd(t, "serve", "-config", bad, "-port", "0")
	if code != 1 || !strings.Contains(errs, "problem") {
		t.Errorf("bad config: %d %q", code, errs)
	}
	if code, _, _ := runCmd(t, "-example", "solo", "-port", "-5"); code != 1 {
		t.Errorf("bad port: %d", code)
	}
}

// serveBriefly starts the program with args, waits until it listens, and
// stops it again; it returns what it printed.
func serveBriefly(t *testing.T, args ...string) string {
	t.Helper()
	ready := make(chan string, 1)
	onReady = func(u string) { ready <- u }
	defer func() { onReady = func(string) {} }()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var out, errb syncBuffer
	done := make(chan int, 1)
	go func() { done <- run(ctx, append(args, "-port", "0", "-no-containers"), &out, &errb) }()
	select {
	case <-ready:
	case code := <-done:
		t.Fatalf("serve exited early with %d: %s", code, errb.String())
	case <-time.After(5 * time.Second):
		t.Fatal("serve did not start")
	}
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("serve did not stop")
	}
	return out.String()
}

// recordFiles lists every history file, and its lock, under dir.
func recordFiles(t *testing.T, dir string) []string {
	t.Helper()
	var found []string
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err == nil && strings.Contains(d.Name(), "activity-log.jsonl") {
			found = append(found, p)
		}
		return nil
	})
	must(t, err)
	return found
}

// TestActivityLogRecordWhere: the history file
// lies beside the configuration file for the live source, and there is
// none when the setting turns it off, for the demo source, for a built-in
// example or in demo mode.
func TestActivityLogRecordWhere(t *testing.T) {
	dir := isolate(t)
	missing := filepath.ToSlash(filepath.Join(dir, "no-such-orca"))
	bots := filepath.ToSlash(filepath.Join(dir, "bots"))
	write := func(name, extra string) string {
		sub := filepath.Join(dir, strings.TrimSuffix(name, ".json"))
		must(t, os.MkdirAll(sub, 0o700))
		p := filepath.Join(sub, name)
		must(t, os.WriteFile(p, []byte(`{"version":1,`+extra+`"source":{"orcaCommand":"`+missing+`","botsDir":"`+bots+`"},"bots":[{"id":"a","name":"A"}]}`), 0o600))
		return p
	}

	on := write("team.json", "")
	out := serveBriefly(t, "-config", on)
	want := filepath.Join(filepath.Dir(on), "team.activity-log.jsonl")
	if got := recordFiles(t, filepath.Dir(on)); len(got) != 2 || got[0] != want || got[1] != want+".lock" {
		t.Errorf("record files beside the configuration: %v, want %s and its lock", got, want)
	}
	if !strings.Contains(out, "History file: kept in "+want) {
		t.Errorf("the output does not say where the record is: %q", out)
	}

	off := write("off.json", `"activityLog":{"record":false},`)
	serveBriefly(t, "-config", off)
	if got := recordFiles(t, filepath.Dir(off)); len(got) != 0 {
		t.Errorf("the record is off, but there are %v", got)
	}

	demo := filepath.Join(dir, "demo", "demo.json")
	must(t, os.MkdirAll(filepath.Dir(demo), 0o700))
	must(t, os.WriteFile(demo, []byte(`{"version":1,"source":{"kind":"demo"},"bots":[{"id":"a","name":"A"}]}`), 0o600))
	serveBriefly(t, "-config", demo)
	if got := recordFiles(t, filepath.Dir(demo)); len(got) != 0 {
		t.Errorf("the demo source keeps no record, but there are %v", got)
	}

	before := recordFiles(t, dir)
	serveBriefly(t, "-example", "studio")
	serveBriefly(t) // no configuration file: demo mode
	if got := recordFiles(t, dir); len(got) != len(before) {
		t.Errorf("a built-in example or demo mode made %v", got)
	}
}

// TestWebDirServesFromDisk: -web-dir serves the folder given instead of the
// embedded copy, and an edit shows on the next request.
func TestWebDirServesFromDisk(t *testing.T) {
	isolate(t)
	web := t.TempDir()
	write := func(name, data string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(web, name), []byte(data), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("index.html", "<!doctype html><html><head><title>dev page one</title></head><body></body></html>")
	ready := make(chan string, 1)
	onReady = func(u string) { ready <- u }
	defer func() { onReady = func(string) {} }()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var out, errb syncBuffer
	done := make(chan int, 1)
	go func() { done <- run(ctx, []string{"-port", "0", "-no-containers", "-web-dir", web}, &out, &errb) }()
	var url string
	select {
	case url = <-ready:
	case code := <-done:
		t.Fatalf("serve exited early with %d: %s", code, errb.String())
	case <-time.After(5 * time.Second):
		t.Fatal("serve did not start")
	}
	get := func() (string, string) {
		resp, err := http.Get(url)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return string(b), resp.Header.Get("Cache-Control")
	}
	body, cc := get()
	if !strings.Contains(body, "dev page one") || cc != "no-store" {
		t.Errorf("first: %q Cache-Control %q", body, cc)
	}
	write("index.html", "<!doctype html><html><head><title>dev page two</title></head><body></body></html>")
	if body, _ = get(); !strings.Contains(body, "dev page two") {
		t.Errorf("the edit did not show: %q", body)
	}
	// The live-reload endpoint exists in this mode (and only in it).
	if resp, err := http.Get(url + "api/dev/version"); err != nil || resp.StatusCode != 200 {
		t.Errorf("-web-dir: no version endpoint (%v)", err)
	} else {
		resp.Body.Close()
	}
	if !strings.Contains(out.String(), web) {
		t.Errorf("the mode is not announced: %q", out.String())
	}
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("serve did not stop")
	}
}

// TestNoLiveReloadInTheProduct: the built program holds none of the live
// reload and, run without -web-dir, serves none of it.
func TestNoLiveReloadInTheProduct(t *testing.T) {
	checkNoLiveReloadEmbedded(t)

	isolate(t)
	ready := make(chan string, 1)
	onReady = func(u string) { ready <- u }
	defer func() { onReady = func(string) {} }()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var out, errb syncBuffer
	done := make(chan int, 1)
	go func() { done <- run(ctx, []string{"-port", "0", "-no-containers"}, &out, &errb) }()
	var url string
	select {
	case url = <-ready:
	case code := <-done:
		t.Fatalf("serve exited early with %d: %s", code, errb.String())
	case <-time.After(5 * time.Second):
		t.Fatal("serve did not start")
	}
	checkNoLiveReloadServed(t, url)
	cancel()
	select {
	case <-done:
	case <-time.After(20 * time.Second):
		t.Fatal("serve did not stop")
	}
}

func checkNoLiveReloadEmbedded(t *testing.T) {
	t.Helper()
	if _, err := fs.Stat(webFS(), "dev/livereload.js"); err == nil {
		t.Error("the embedded web folder holds dev/livereload.js")
	}
	err := fs.WalkDir(webFS(), ".", func(p string, d fs.DirEntry, err error) error {
		if err == nil && strings.HasPrefix(p, "dev/") {
			t.Errorf("the embedded web folder holds %s", p)
		}
		if err == nil && !d.IsDir() && (strings.HasSuffix(p, ".js") || strings.HasSuffix(p, ".html")) {
			b, _ := fs.ReadFile(webFS(), p)
			if strings.Contains(string(b), "api/dev/version") {
				t.Errorf("%s mentions the dev version endpoint", p)
			}
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

func checkNoLiveReloadServed(t *testing.T, url string) {
	t.Helper()
	for _, p := range []string{"api/dev/version", "dev/livereload.js"} {
		resp, err := http.Get(url + p)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != 404 {
			t.Errorf("without -web-dir, GET %s answered %d", p, resp.StatusCode)
		}
	}
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	page, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if strings.Contains(string(page), "livereload") {
		t.Error("the product's page carries the live reload script")
	}
}

func TestWebDirRefusals(t *testing.T) {
	isolate(t)
	empty := t.TempDir()
	file := filepath.Join(t.TempDir(), "f")
	must(t, os.WriteFile(file, []byte("x"), 0o644))
	for name, dir := range map[string]string{"missing": filepath.Join(empty, "nope"), "no index": empty, "a file": file} {
		code, _, errs := runCmd(t, "-port", "0", "-no-containers", "-web-dir", dir)
		if code != 1 || !strings.Contains(errs, "-web-dir") {
			t.Errorf("%s: code %d, stderr %q", name, code, errs)
		}
	}
}

type pressed struct {
	OK      bool
	Sources []struct{ Name, Error string }
}

// errorOf returns why the source name failed, and whether it is listed.
func (p pressed) errorOf(name string) (string, bool) {
	for _, s := range p.Sources {
		if s.Name == name {
			return s.Error, true
		}
	}
	return "", false
}

// pressRefresh presses the Refresh button of the server at url.
func pressRefresh(t *testing.T, url string) (got pressed) {
	t.Helper()
	resp, err := http.Get(url + "api/session")
	if err != nil {
		t.Fatal(err)
	}
	var session struct{ Token string }
	must(t, json.NewDecoder(resp.Body).Decode(&session))
	resp.Body.Close()
	r, _ := http.NewRequest("POST", url+"api/refresh", nil)
	r.Header.Set("Origin", strings.TrimSuffix(url, "/"))
	r.Header.Set("X-Agent-Monitor-Token", session.Token)
	resp, err = http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if err := json.NewDecoder(resp.Body).Decode(&got); err != nil || resp.StatusCode != 200 {
		t.Fatalf("refresh: %d %v", resp.StatusCode, err)
	}
	return got
}

// checkRefresh presses Refresh on a demo server: every source it has is read
// again and none fails.
func checkRefresh(t *testing.T, url string) {
	t.Helper()
	got := pressRefresh(t, url)
	for _, want := range []string{"bots", "work", "drafts", "memory", "usage", "system", "pipeline"} {
		if _, ok := got.errorOf(want); !ok {
			t.Errorf("refresh read no %s: %+v", want, got)
		}
	}
	if !got.OK {
		t.Errorf("refresh is not ok: %+v", got)
	}
}
