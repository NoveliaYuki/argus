package stacks

import (
	"bufio"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// The tests use fake git and docker programs (shell scripts on a PATH of
// their own); the real ones, the network and the container runtime are
// never touched.

type muxReg struct{ *http.ServeMux }

func (m muxReg) Handle(p string, h http.Handler)       { m.ServeMux.Handle(p, h) }
func (m muxReg) HandleAction(p string, h http.Handler) { m.ServeMux.Handle(p, h) }

type env struct {
	t     *testing.T
	dir   string // the stacks folder
	repos string // fixtures: <owner>-<repo> folders the fake git copies
	log   string // what the fake programs were asked
	svc   *Service
	srv   *httptest.Server
	busy  map[int]bool
}

func newEnv(t *testing.T) *env {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the fake programs are shell scripts")
	}
	root := t.TempDir()
	e := &env{t: t, dir: filepath.Join(root, "stacks"), repos: filepath.Join(root, "repos"), log: filepath.Join(root, "calls.log"), busy: map[int]bool{}}
	bin := filepath.Join(root, "bin")
	for _, d := range []string{e.repos, bin} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	git := `#!/bin/sh
echo "git $*" >> "$FAKE_LOG"
case "$1" in
clone)
  for a in "$@"; do dest="$a"; done
  name=$(basename "$dest")
  if [ ! -d "$FAKE_REPOS/$name" ]; then echo "fatal: repository not found" >&2; exit 128; fi
  mkdir -p "$dest" && cp -R "$FAKE_REPOS/$name/." "$dest"
  echo "Cloning into '$dest'..."
  ;;
pull) echo "Already up to date." ;;
esac
`
	docker := `#!/bin/sh
echo "docker $*" >> "$FAKE_LOG"
echo "compose says: $*"
if [ -f "$FAKE_LOG.fail" ]; then echo "boom" >&2; exit 3; fi
if [ -n "$FAKE_SLEEP" ]; then sleep "$FAKE_SLEEP"; fi
`
	for n, body := range map[string]string{"git": git, "docker": docker} {
		if err := os.WriteFile(filepath.Join(bin, n), []byte(body), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("FAKE_LOG", e.log)
	t.Setenv("FAKE_REPOS", e.repos)
	e.svc = New(Options{Enabled: true, Dir: e.dir, Git: filepath.Join(bin, "git"), Docker: filepath.Join(bin, "docker"), PortBusy: func(p int) bool { return e.busy[p] }})
	mux := http.NewServeMux()
	e.svc.Register(muxReg{mux})
	e.srv = httptest.NewServer(mux)
	t.Cleanup(func() { e.srv.Close(); e.svc.Close() })
	return e
}

func (e *env) repo(name string, files map[string]string) {
	e.t.Helper()
	for rel, body := range files {
		p := filepath.Join(e.repos, name, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			e.t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			e.t.Fatal(err)
		}
	}
}

func (e *env) post(path string, body any) (int, map[string]any) {
	e.t.Helper()
	b, _ := json.Marshal(body)
	resp, err := http.Post(e.srv.URL+path, "application/json", strings.NewReader(string(b)))
	if err != nil {
		e.t.Fatal(err)
	}
	defer resp.Body.Close()
	// A refusal by the router is not JSON; an answer of 200 must be.
	var out map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil && resp.StatusCode == 200 {
		e.t.Fatalf("%s: %v", path, err)
	}
	return resp.StatusCode, out
}

func (e *env) get(path string, into any) int {
	e.t.Helper()
	resp, err := http.Get(e.srv.URL + path)
	if err != nil {
		e.t.Fatal(err)
	}
	defer resp.Body.Close()
	if into != nil && resp.StatusCode == 200 {
		must(e.t, json.NewDecoder(resp.Body).Decode(into))
	}
	return resp.StatusCode
}

// patience is how long an operation's end is waited for. It only ends a
// broken run: a slow machine takes what it takes.
const patience = 2 * time.Minute

// wait reads an operation's stream to its end and returns the output and
// the result.
func (e *env) wait(op string) (lines []string, ok bool, text string) {
	e.t.Helper()
	resp, err := http.Get(e.srv.URL + "/api/stacks/ops/" + op + "/stream")
	if err != nil {
		e.t.Fatal(err)
	}
	defer resp.Body.Close()
	sc := bufio.NewScanner(resp.Body)
	var event string
	deadline := time.AfterFunc(patience, func() { resp.Body.Close() })
	defer deadline.Stop()
	for sc.Scan() {
		l := sc.Text()
		switch {
		case strings.HasPrefix(l, "event: "):
			event = l[7:]
		case strings.HasPrefix(l, "data: "):
			var d struct {
				Lines []string `json:"lines"`
				Ok    bool     `json:"ok"`
				Text  string   `json:"text"`
			}
			must(e.t, json.Unmarshal([]byte(l[6:]), &d))
			if event == "output" {
				lines = append(lines, d.Lines...)
			}
			if event == "done" {
				return lines, d.Ok, d.Text
			}
		}
	}
	e.t.Fatal("the stream ended without a result")
	return
}

func (e *env) calls() string {
	b, _ := os.ReadFile(e.log)
	return string(b)
}

func (e *env) add(url string) string {
	e.t.Helper()
	code, out := e.post("/api/stacks/add", map[string]string{"url": url})
	if code != 200 {
		e.t.Fatalf("add %s: %d %v", url, code, out)
	}
	op, _ := out["op"].(string)
	if op == "" {
		e.t.Fatalf("add %s: no operation: %v", url, out)
	}
	if _, ok, text := e.wait(op); !ok {
		e.t.Fatalf("clone failed: %s", text)
	}
	return out["name"].(string)
}

const webCompose = `# a web app
name: Shop
x-common: &common
  restart: unless-stopped
services:
  web:
    <<: *common
    build: .
    image: invented/web
    ports:
      - "8080:80"
      - "127.0.0.1:9090:90/tcp"
    environment:
      - API_KEY=${API_KEY}
      - MODE=${MODE:-fast}
    profiles: ["debug"]
  db:
    image: postgres:16
    ports: ["${DB_PORT:-5432}:5432"]
    environment:
      POSTGRES_PASSWORD: ${DB_PASSWORD:?needs a password}
`

func TestParseRepoRejects(t *testing.T) {
	s := New(Options{Hosts: []string{"git.example.org"}})
	good := map[string]string{
		"https://github.com/acme/shop":            "https://github.com/acme/shop",
		"https://GitHub.com/acme/shop.git":        "https://github.com/acme/shop",
		"https://github.com/acme/shop/":           "https://github.com/acme/shop",
		"https://git.example.org/team/app-server": "https://git.example.org/team/app-server",
		"  https://github.com/Acme/Shop.Name_1  ": "https://github.com/Acme/Shop.Name_1",
	}
	for in, want := range good {
		_, _, got, err := s.parseRepo(in)
		if err != nil || got != want {
			t.Errorf("%q: got %q, %v; want %q", in, got, err, want)
		}
	}
	for _, in := range []string{
		"", "git@github.com:acme/shop.git", "ssh://git@github.com/acme/shop", "file:///etc", "/etc/passwd", "http://github.com/acme/shop",
		"https://evil.example/acme/shop", "https://user:pw@github.com/acme/shop", "https://github.com:8443/acme/shop",
		"https://github.com/acme", "https://github.com/acme/shop/tree/main", "https://github.com/acme/shop?x=1", "https://github.com/acme/shop#frag",
		"https://github.com/../shop", "https://github.com/acme/..", "https://github.com/-x/shop", "https://github.com/acme/sh op", "ext::sh -c id",
		"https://github.com.evil.example/acme/shop", "https://github.com/acme/shop\n--upload-pack=x",
	} {
		if _, _, got, err := s.parseRepo(in); err == nil {
			t.Errorf("%q should be refused, got %q", in, got)
		}
	}
}

func TestYAMLSubset(t *testing.T) {
	v, err := parseYAML(webCompose)
	if err != nil {
		t.Fatal(err)
	}
	top := asMap(v)
	svc := asMap(asMap(top["services"])["web"])
	if asString(svc["restart"]) != "unless-stopped" {
		t.Errorf("merge key not applied: %v", svc)
	}
	if got := asList(svc["ports"]); len(got) != 2 || asString(got[1]) != "127.0.0.1:9090:90/tcp" {
		t.Errorf("ports: %v", got)
	}
	if got := asList(svc["profiles"]); len(got) != 1 || asString(got[0]) != "debug" {
		t.Errorf("flow list: %v", got)
	}
	env := asMap(asMap(asMap(top["services"])["db"])["environment"])
	if asString(env["POSTGRES_PASSWORD"]) != "${DB_PASSWORD:?needs a password}" {
		t.Errorf("env: %v", env)
	}
	// Block scalars, flow maps, comments, quotes.
	v, err = parseYAML("a: |\n  one\n  two\nb: {x: 1, \"y\": 'it''s'}  # note\nc:\n- 1\n- k: v\n  m: n\n")
	if err != nil {
		t.Fatal(err)
	}
	m := asMap(v)
	if asString(m["a"]) != "one\ntwo" || asString(asMap(m["b"])["y"]) != "it's" || len(asList(m["c"])) != 2 || asString(asMap(asList(m["c"])[1])["m"]) != "n" {
		t.Errorf("parsed: %#v", m)
	}
	for _, bad := range []string{"a:\n\tb: 1\n", "a: *nope\n", "a: [1, 2\n", "x: &r\n  y: *r2\n"} {
		if _, err := parseYAML(bad); err == nil {
			t.Errorf("%q should not parse", bad)
		}
	}
}

func TestDetection(t *testing.T) {
	e := newEnv(t)
	e.busy[8080] = true
	e.repo("acme-shop", map[string]string{
		"docker-compose.yml":                webCompose,
		".env.example":                      "API_KEY=changeme\nMODE=slow\nDB_PORT=5433\n",
		"deploy/compose.prod.yml":           "services:\n  x:\n    image: x\n",
		"compose.dev.yml":                   "services:\n  d:\n    image: d\n",
		"notes/compose.txt":                 "not yaml compose",
		"node_modules/p/docker-compose.yml": "services:\n  n:\n    image: n\n",
		"a/b/c/d/e/compose.yaml":            "services:\n  deep:\n    image: d\n",
		"app/api/docker-compose.yaml":       "services:\n  api:\n    image: a\n",
	})
	name := e.add("https://github.com/acme/shop")
	if name != "acme-shop" {
		t.Fatalf("name %q", name)
	}
	var d Detection
	if code := e.get("/api/stacks/"+name+"/detect", &d); code != 200 {
		t.Fatalf("detect: %d", code)
	}
	checkComposeList(t, d)
	checkVars(t, d.Composes[0])
	checkServices(t, d.Composes[0])
}

// checkComposeList checks which compose files were found, their order, and
// what is said of the best one.
func checkComposeList(t *testing.T, d Detection) {
	t.Helper()
	var paths []string
	for _, c := range d.Composes {
		paths = append(paths, c.Path)
	}
	want := []string{"docker-compose.yml", "compose.dev.yml", "deploy/compose.prod.yml", "app/api/docker-compose.yaml"}
	if strings.Join(paths, ",") != strings.Join(want, ",") {
		t.Fatalf("compose files %v, want %v", paths, want)
	}
	best := d.Composes[0]
	if !best.Best || d.Composes[1].Best {
		t.Errorf("only the first is the best")
	}
	if best.Project != "shop" || best.EnvFile != ".env.example" {
		t.Errorf("project %q env %q", best.Project, best.EnvFile)
	}
}

// checkVars checks what is sent about the variables the best file reads.
func checkVars(t *testing.T, best ComposeFile) {
	t.Helper()
	vars := map[string]Var{}
	for _, v := range best.Vars {
		vars[v.Name] = v
	}
	if !vars["API_KEY"].Secret || !vars["API_KEY"].HasDefault || vars["API_KEY"].Default != "" {
		t.Errorf("API_KEY must be a secret whose default is not sent: %+v", vars["API_KEY"])
	}
	if vars["MODE"].Default != "slow" || vars["MODE"].Secret {
		t.Errorf("MODE takes the example file's value: %+v", vars["MODE"])
	}
	if !vars["DB_PASSWORD"].Secret || !vars["DB_PASSWORD"].Required {
		t.Errorf("DB_PASSWORD: %+v", vars["DB_PASSWORD"])
	}
}

// checkServices checks the services of the best file, their ports and the
// profiles.
func checkServices(t *testing.T, best ComposeFile) {
	t.Helper()
	var web, db ComposeService
	for _, s := range best.Services {
		if s.Name == "web" {
			web = s
		} else {
			db = s
		}
	}
	if !web.Build || len(web.Ports) != 2 || web.Ports[0].Host != 8080 || !web.Ports[0].Busy || web.Ports[1].Busy || web.Ports[1].IP != "127.0.0.1" || web.Ports[1].Proto != "tcp" {
		t.Errorf("web: %+v", web)
	}
	if !web.Ports[0].Editable {
		t.Errorf("a literal port is editable")
	}
	checkPortAndProfiles(t, db, best.Profiles)
}

// checkPortAndProfiles checks the port made by a variable, and the profiles.
func checkPortAndProfiles(t *testing.T, db ComposeService, profiles []string) {
	t.Helper()
	if len(db.Ports) != 1 || db.Ports[0].Host != 5433 || db.Ports[0].Editable {
		t.Errorf("a port made by a variable follows the variable, and is not editable: %+v", db.Ports)
	}
	if len(profiles) != 1 || profiles[0] != "debug" {
		t.Errorf("profiles %v", profiles)
	}
}

func TestDockerfileOnlyAndNothing(t *testing.T) {
	e := newEnv(t)
	e.repo("acme-tool", map[string]string{"Dockerfile": "FROM scratch\nEXPOSE 3000/tcp 3001\n"})
	e.repo("acme-docs", map[string]string{"README.md": "hello"})
	var d Detection
	e.add("https://github.com/acme/tool")
	e.get("/api/stacks/acme-tool/detect", &d)
	if len(d.Composes) != 0 || d.Dockerfile == nil || len(d.Dockerfile.Ports) != 2 || d.Dockerfile.Ports[0] != 3000 {
		t.Errorf("dockerfile only: %+v", d)
	}
	e.add("https://github.com/acme/docs")
	d = Detection{}
	e.get("/api/stacks/acme-docs/detect", &d)
	if len(d.Composes) != 0 || d.Dockerfile != nil {
		t.Errorf("nothing: %+v", d)
	}
	// Run a Dockerfile build: a generated compose file, one service.
	code, out := e.post("/api/stacks/acme-tool/run", RunRequest{Project: "tool", Dockerfile: true, Port: 4000})
	if code != 200 {
		t.Fatalf("run: %d %v", code, out)
	}
	if _, ok, text := e.wait(out["op"].(string)); !ok {
		t.Fatalf("build: %s", text)
	}
	gen, _ := os.ReadFile(filepath.Join(e.dir, "acme-tool.generated.yaml"))
	if !strings.Contains(string(gen), `"4000:3000"`) || !strings.Contains(string(gen), "build:") {
		t.Errorf("generated file:\n%s", gen)
	}
	if !strings.Contains(e.calls(), "docker compose -p tool -f "+filepath.Join(e.dir, "acme-tool.generated.yaml")+" up -d --build") {
		t.Errorf("calls:\n%s", e.calls())
	}
	if code, _ := e.post("/api/stacks/acme-docs/run", RunRequest{Project: "docs", Dockerfile: true}); code != 400 {
		t.Errorf("nothing to build: %d", code)
	}
}

func TestCloneArgumentsAndRefusals(t *testing.T) {
	e := newEnv(t)
	e.repo("acme-shop", map[string]string{"compose.yaml": "services:\n  a:\n    image: a\n"})
	code, out := e.post("/api/stacks/add", map[string]string{"url": "https://github.com/acme/shop", "ref": "v1.2"})
	if code != 200 {
		t.Fatal(code, out)
	}
	e.wait(out["op"].(string))
	want := "git clone --depth 1 --branch v1.2 -- https://github.com/acme/shop " + filepath.Join(e.dir, "acme-shop")
	if !strings.Contains(e.calls(), want) {
		t.Errorf("clone call:\n%s\nwant %s", e.calls(), want)
	}
	// Already there: Update is offered, nothing is cloned again.
	code, out = e.post("/api/stacks/add", map[string]string{"url": "https://github.com/acme/shop"})
	if code != 200 || out["exists"] != true || out["op"] != nil {
		t.Errorf("existing: %d %v", code, out)
	}
	for _, c := range []struct{ url, ref string }{
		{"git@github.com:acme/shop.git", ""}, {"file:///tmp/x", ""}, {"http://github.com/acme/shop", ""},
		{"https://github.com/acme/other", "--upload-pack=x"}, {"https://github.com/acme/other", "a..b"}, {"https://github.com/acme/other", "x y"},
	} {
		if code, out := e.post("/api/stacks/add", map[string]string{"url": c.url, "ref": c.ref}); code != 400 {
			t.Errorf("%v should be refused: %d %v", c, code, out)
		}
	}
	code, out = e.post("/api/stacks/add", map[string]string{"url": "https://github.com/acme/missing"})
	if code != 200 {
		t.Fatal(code, out)
	}
	if _, ok, _ := e.wait(out["op"].(string)); ok {
		t.Errorf("clone of a missing repository must fail")
	}
	if _, err := os.Stat(filepath.Join(e.dir, "acme-missing")); err == nil {
		t.Errorf("the failed clone's folder was left")
	}
	// A folder this program did not make is left alone.
	must(t, os.MkdirAll(filepath.Join(e.dir, "acme-mine"), 0o755))
	if code, _ := e.post("/api/stacks/add", map[string]string{"url": "https://github.com/acme/mine"}); code != 409 {
		t.Errorf("foreign folder: %d", code)
	}
}

func TestRunWritesEnvAndOverride(t *testing.T) {
	e := newEnv(t)
	e.repo("acme-shop", map[string]string{"docker-compose.yml": webCompose, ".env.example": "API_KEY=examplekey123\nMODE=slow\n"})
	name := e.add("https://github.com/acme/shop")
	secret := "s3cr3t-value-for-the-test"
	req := RunRequest{
		Project: "shop", Compose: "docker-compose.yml", Services: []string{"web"}, Profiles: []string{"debug"},
		Vars:  map[string]string{"API_KEY": "", "DB_PASSWORD": secret, "MODE": "it's \"quoted\" $x"},
		Ports: []PortChange{{Service: "web", Port: "80/tcp", Host: 8081}},
	}
	code, out := e.post("/api/stacks/"+name+"/run", req)
	if code != 200 {
		t.Fatalf("run: %d %v", code, out)
	}
	lines, ok, text := e.wait(out["op"].(string))
	if !ok {
		t.Fatalf("build failed: %s", text)
	}
	if strings.Contains(strings.Join(lines, "\n"), secret) {
		t.Errorf("a secret reached the output")
	}
	checkEnvFile(e, name, secret)
	checkRunFiles(e, name)
	checkSavedStack(e, secret)
	checkRunRefusals(e, name)
}

// checkEnvFile checks the .env a run wrote: its mode and its lines.
func checkEnvFile(e *env, name, secret string) {
	t := e.t
	t.Helper()
	envPath := filepath.Join(e.dir, name, ".env")
	fi, err := os.Stat(envPath)
	if err != nil {
		t.Fatal(err)
	}
	if fi.Mode().Perm() != 0o600 {
		t.Errorf(".env mode %v", fi.Mode().Perm())
	}
	envText, err := os.ReadFile(envPath)
	must(t, err)
	for _, w := range []string{"DB_PASSWORD='" + secret + "'", "API_KEY='examplekey123'", `MODE="it's \"quoted\" \$x"`} {
		if !strings.Contains(string(envText), w) {
			t.Errorf(".env lacks %s:\n%s", w, envText)
		}
	}
}

// checkRunFiles checks the override a run wrote, the command it ran, and
// that the repository's compose file is as it was.
func checkRunFiles(e *env, name string) {
	t := e.t
	t.Helper()
	over, err := os.ReadFile(filepath.Join(e.dir, name+".override.yaml"))
	must(t, err)
	if !strings.Contains(string(over), `"8081:80"`) || !strings.Contains(string(over), `"127.0.0.1:9090:90/tcp"`) || !strings.Contains(string(over), "!override") {
		t.Errorf("override:\n%s", over)
	}
	root := filepath.Join(e.dir, name)
	wantCall := "docker compose -p shop -f " + filepath.Join(root, "docker-compose.yml") + " -f " + filepath.Join(e.dir, name+".override.yaml") + " --profile debug up -d --build web"
	if !strings.Contains(e.calls(), wantCall) {
		t.Errorf("calls:\n%s\nwant %s", e.calls(), wantCall)
	}
	if b, _ := os.ReadFile(filepath.Join(root, "docker-compose.yml")); string(b) != webCompose {
		t.Errorf("the repository's compose file was changed")
	}
}

// checkSavedStack checks that the listing knows what ran, and no secret.
func checkSavedStack(e *env, secret string) {
	t := e.t
	t.Helper()
	var list struct {
		Stacks []Stack `json:"stacks"`
	}
	e.get("/api/stacks", &list)
	if len(list.Stacks) != 1 || !list.Stacks[0].Ran || list.Stacks[0].Project != "shop" || list.Stacks[0].Compose != "docker-compose.yml" {
		t.Errorf("stacks: %+v", list.Stacks)
	}
	if strings.Contains(mustJSON(list), secret) {
		t.Errorf("a secret is in the stack list")
	}
}

// checkRunRefusals checks that a request naming an unknown service, profile,
// variable, file, port or project name is refused.
func checkRunRefusals(e *env, name string) {
	t := e.t
	t.Helper()
	bads := []RunRequest{
		{Project: "shop", Compose: "docker-compose.yml", Services: []string{"nope"}},
		{Project: "shop", Compose: "docker-compose.yml", Profiles: []string{"nope"}},
		{Project: "shop", Compose: "docker-compose.yml", Vars: map[string]string{"EVIL": "1"}},
		{Project: "shop", Compose: "../x.yml"},
		{Project: "shop", Compose: "docker-compose.yml", Ports: []PortChange{{Service: "db", Port: "5432/tcp", Host: 9000}}},
		{Project: "shop", Compose: "docker-compose.yml", Ports: []PortChange{{Service: "web", Port: "80/tcp", Host: 70000}}},
		{Project: "Bad Name!", Compose: "docker-compose.yml"},
		{Project: "", Compose: "docker-compose.yml"},
	}
	for i, b := range bads {
		if code, out := e.post("/api/stacks/"+name+"/run", b); code != 400 {
			t.Errorf("bad request %d accepted: %d %v", i, code, out)
		}
	}
}

func mustJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func TestManageStack(t *testing.T) {
	e := newEnv(t)
	e.repo("acme-shop", map[string]string{"compose.yaml": "services:\n  web:\n    image: w\n"})
	name := e.add("https://github.com/acme/shop")
	checkBeforeBuild(e, name)
	checkVerbs(e, name)
	checkRemoval(e, name)
	for _, n := range []string{"nope", "..", "a%2Fb"} {
		if code, _ := e.post("/api/stacks/"+n+"/stop", nil); code != 404 && code != 400 {
			t.Errorf("%q: %d", n, code)
		}
	}
}

// checkBeforeBuild checks what update and stop answer before any build.
func checkBeforeBuild(e *env, name string) {
	t := e.t
	t.Helper()
	code, out := e.post("/api/stacks/"+name+"/update", nil)
	if code != 200 {
		t.Fatal(code, out)
	}
	lines, ok, _ := e.wait(out["op"].(string))
	if !ok || !strings.Contains(strings.Join(lines, "\n"), "not built yet") {
		t.Errorf("update before a build: %v", lines)
	}
	if code, out := e.post("/api/stacks/"+name+"/stop", nil); code != 200 {
		t.Fatal(code, out)
	} else if _, ok, text := e.wait(out["op"].(string)); ok {
		t.Errorf("stop of an unbuilt stack should explain: %q", text)
	}
}

// checkVerbs builds the stack, then checks update, stop and start and the
// commands they run.
func checkVerbs(e *env, name string) {
	t := e.t
	t.Helper()
	code, out := e.post("/api/stacks/"+name+"/run", RunRequest{Project: "shop", Compose: "compose.yaml"})
	if code != 200 {
		t.Fatal(code, out)
	}
	if _, ok, text := e.wait(out["op"].(string)); !ok {
		t.Fatal(text)
	}
	for _, verb := range []string{"update", "stop", "start"} {
		code, out := e.post("/api/stacks/"+name+"/"+verb, nil)
		if code != 200 {
			t.Fatal(verb, code, out)
		}
		if _, ok, text := e.wait(out["op"].(string)); !ok {
			t.Fatalf("%s: %s", verb, text)
		}
	}
	calls := e.calls()
	f := filepath.Join(e.dir, name, "compose.yaml")
	for _, w := range []string{"git pull --ff-only", "docker compose -p shop -f " + f + " up -d --build", "docker compose -p shop -f " + f + " stop", "docker compose -p shop -f " + f + " start"} {
		if !strings.Contains(calls, w) {
			t.Errorf("calls lack %q:\n%s", w, calls)
		}
	}
}

// checkRemoval checks that remove takes the containers, and the volumes and
// the folder only when asked.
func checkRemoval(e *env, name string) {
	t := e.t
	t.Helper()
	f := filepath.Join(e.dir, name, "compose.yaml")
	code, out := e.post("/api/stacks/"+name+"/remove", verbRequest{})
	if code != 200 {
		t.Fatal(code, out)
	}
	e.wait(out["op"].(string))
	if !strings.Contains(e.calls(), "-f "+f+" down\n") || strings.Contains(e.calls(), "--volumes") {
		t.Errorf("down without volumes expected:\n%s", e.calls())
	}
	if _, err := os.Stat(filepath.Join(e.dir, name)); err != nil {
		t.Errorf("the folder must stay without the second confirmation")
	}
	code, out = e.post("/api/stacks/"+name+"/remove", verbRequest{RemoveFolder: true, Volumes: true})
	if code != 200 {
		t.Fatal(code, out)
	}
	if _, ok, text := e.wait(out["op"].(string)); !ok {
		t.Fatal(text)
	}
	if !strings.Contains(e.calls(), "down --volumes") {
		t.Errorf("volumes were ticked:\n%s", e.calls())
	}
	if _, err := os.Stat(filepath.Join(e.dir, name)); err == nil {
		t.Errorf("the folder should be gone")
	}
	if _, err := os.Stat(e.metaPath(name)); err == nil {
		t.Errorf("the stack's file should be gone")
	}
}

func (e *env) metaPath(name string) string { return e.svc.metaPath(name) }

// A request whose body does not decode whole runs nothing: no command, and
// the folder and the stack's file stay.
func TestABodyThatDoesNotDecodeRunsNothing(t *testing.T) {
	e := newEnv(t)
	e.repo("acme-shop", map[string]string{"compose.yaml": "services:\n  web:\n    image: w\n"})
	name := e.add("https://github.com/acme/shop")
	before := e.calls()
	bodies := []string{"", "not json", "null", "[]", `{"removeFolder":true`, `{"removeFolder":true,"volumes":1}`,
		`{"removeFolder":true} junk`, `{"removeFolder":true}}`, `{"removeFolder":true,"force":true}`}
	paths := []string{"/api/stacks/" + name + "/remove", "/api/stacks/" + name + "/run", "/api/stacks/add"}
	for _, path := range paths {
		for _, body := range bodies {
			e.refused(path, body)
		}
	}
	if got := e.calls(); got != before {
		t.Errorf("commands ran:\n%s", strings.TrimPrefix(got, before))
	}
	for _, p := range []string{filepath.Join(e.dir, name), e.metaPath(name)} {
		if _, err := os.Stat(p); err != nil {
			t.Error(err)
		}
	}
}

// refused posts a body and wants it answered 400; an operation it started
// anyway is waited for, so that its commands are seen.
func (e *env) refused(path, body string) {
	e.t.Helper()
	resp, err := http.Post(e.srv.URL+path, "application/json", strings.NewReader(body))
	if err != nil {
		e.t.Fatal(err)
	}
	defer resp.Body.Close()
	var out struct{ Op string }
	_ = json.NewDecoder(resp.Body).Decode(&out)
	if resp.StatusCode != http.StatusBadRequest {
		e.t.Errorf("%s %q: %d", path, body, resp.StatusCode)
	}
	if out.Op != "" {
		e.wait(out.Op)
	}
}

func TestOneOperationPerStackAndCancel(t *testing.T) {
	e := newEnv(t)
	e.repo("acme-shop", map[string]string{"compose.yaml": "services:\n  web:\n    image: w\n"})
	name := e.add("https://github.com/acme/shop")
	t.Setenv("FAKE_SLEEP", "120") // cancelled long before: see the limit below
	code, out := e.post("/api/stacks/"+name+"/run", RunRequest{Project: "shop", Compose: "compose.yaml"})
	if code != 200 {
		t.Fatal(code, out)
	}
	op := out["op"].(string)
	if code, _ := e.post("/api/stacks/"+name+"/stop", nil); code != 409 {
		t.Errorf("a second operation on the stack: %d", code)
	}
	var list struct {
		Stacks []Stack `json:"stacks"`
	}
	e.get("/api/stacks", &list)
	if len(list.Stacks) != 1 || list.Stacks[0].Op != op {
		t.Errorf("the listing names the running operation: %+v", list.Stacks)
	}
	if code, _ := e.post("/api/stacks/ops/"+op+"/cancel", nil); code != 200 {
		t.Errorf("cancel: %d", code)
	}
	start := time.Now()
	_, ok, text := e.wait(op)
	if ok || text != "Cancelled." || time.Since(start) > 90*time.Second {
		t.Errorf("cancelled: ok=%v %q after %v", ok, text, time.Since(start))
	}
	t.Setenv("FAKE_SLEEP", "")
	must(t, os.WriteFile(e.log+".fail", nil, 0o644))
	code, out = e.post("/api/stacks/"+name+"/start", nil)
	if code != 200 {
		t.Fatal(code, out)
	}
	_, ok, text = e.wait(out["op"].(string))
	if ok || !strings.Contains(text, "exit code 3") {
		t.Errorf("failure: ok=%v %q", ok, text)
	}
}

// The list of ports is bounded: at most 64 fields are read, and only port
// numbers among them are looked at.
func TestPortsAreBounded(t *testing.T) {
	e := newEnv(t)
	var asked []int
	e.svc.opts.PortBusy = func(p int) bool {
		asked = append(asked, p)
		return false
	}
	ask := func(query string) map[string]bool {
		out := map[string]bool{}
		asked = nil
		if code := e.get("/api/stacks/ports?p="+query, &out); code != 200 {
			t.Fatalf("%.40q: %d", query, code)
		}
		return out
	}
	hostile := "0,-1,65536,99999999999999999999,0x50,7%3B8,..%2F1,,%00,1e3"
	if out := ask(hostile + ",1,65535"); len(out) != 2 || !slices.Equal(asked, []int{1, 65535}) {
		t.Errorf("only port numbers are looked at: %v, asked %v", out, asked)
	}
	if out := ask(strings.Repeat("x,", 63) + "7000,7001"); len(out) != 1 || !slices.Equal(asked, []int{7000}) {
		t.Errorf("fields past the 64th are left: %v, asked %v", out, asked)
	}
	var many []string
	for p := 7000; p < 7500; p++ {
		many = append(many, strconv.Itoa(p))
	}
	if out := ask(strings.Join(many, ",")); len(out) != 64 || len(asked) != 64 {
		t.Errorf("a long list: %d answers, %d looked at", len(out), len(asked))
	}
}

func TestDisabledAndPorts(t *testing.T) {
	s := New(Options{Enabled: false, Dir: t.TempDir()})
	mux := http.NewServeMux()
	s.Register(muxReg{mux})
	srv := httptest.NewServer(mux)
	defer srv.Close()
	resp, _ := http.Get(srv.URL + "/api/stacks")
	b, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if !strings.Contains(string(b), `"enabled":false`) {
		t.Errorf("disabled: %s", b)
	}
	resp, _ = http.Post(srv.URL+"/api/stacks/add", "application/json", strings.NewReader(`{"url":"https://github.com/a/b"}`))
	resp.Body.Close()
	if resp.StatusCode != 404 && resp.StatusCode != 405 {
		t.Errorf("a disabled feature has no action endpoints: %d", resp.StatusCode)
	}
	e := newEnv(t)
	e.busy[7000] = true
	var got map[string]bool
	e.get("/api/stacks/ports?p=7000,7001,x", &got)
	if !got["7000"] || got["7001"] || len(got) != 2 {
		t.Errorf("ports: %v", got)
	}
}
