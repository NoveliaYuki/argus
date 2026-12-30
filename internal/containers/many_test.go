package containers

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// Tests of several runtimes (every Colima profile, OrbStack,
// Docker Desktop, Podman), many compose projects, health and exit codes,
// slow and failing runtimes. Every runtime is an invented one on a
// temporary unix socket inside an invented computer (ConfinedEnv), so no
// real runtime is ever looked at.

// fakeAt starts an invented runtime on a socket at rel inside root.
func fakeAt(t *testing.T, root, rel string, cs []fakeContainer) *fakeRuntime {
	t.Helper()
	p := filepath.Join(root, rel)
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		t.Fatal(err)
	}
	f := &fakeRuntime{t: t, dir: root, socket: p, logLines: make(chan string, 64), stopLogs: make(chan struct{}), containers: cs}
	f.start()
	t.Cleanup(f.stop)
	return f
}

// silentAt is a socket that takes connections and never answers.
func silentAt(t *testing.T, root, rel string) {
	t.Helper()
	p := filepath.Join(root, rel)
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("unix", p)
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var held []net.Conn
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			mu.Lock()
			held = append(held, c)
			mu.Unlock()
		}
	}()
	t.Cleanup(func() {
		_ = ln.Close()
		mu.Lock()
		for _, c := range held {
			_ = c.Close()
		}
		mu.Unlock()
	})
}

func id64(n int) string { return strings.Repeat(fmt.Sprintf("%04x", 0xa000+n), 16) }

// project makes n running containers of one compose project.
func project(name string, from, n int) []fakeContainer {
	var out []fakeContainer
	now := time.Now().UTC()
	for i := 0; i < n; i++ {
		out = append(out, fakeContainer{ID: id64(from + i), Name: fmt.Sprintf("%s-svc-%d", name, i+1), Image: "invented/" + name + ":1",
			State: "running", Status: "Up 3 hours (healthy)", Started: now.Add(-3 * time.Hour), Project: name})
	}
	return out
}

// muxFor serves a service on a plain mux (no request checks: they are
// tested elsewhere), returning its address.
func muxFor(t *testing.T, svc *Service) string {
	t.Helper()
	mux := http.NewServeMux()
	svc.Register(plainRegistrar{mux})
	ts := httptest.NewServer(mux)
	t.Cleanup(func() {
		ts.Close()
		svc.Close()
	})
	return ts.URL
}

func confined(t *testing.T, root string) *Env {
	t.Helper()
	e := ConfinedEnv(root, "")
	e.GOOS = "darwin"
	return &e
}

func viewOf(t *testing.T, s *sseReader) View {
	t.Helper()
	var v View
	if err := json.Unmarshal([]byte(s.next(t, EventContainers, 5*time.Second)), &v); err != nil {
		t.Fatal(err)
	}
	return v
}

func TestEndStateAndExitCodes(t *testing.T) {
	code := func(n int) *int { return &n }
	cases := []struct {
		raw         string
		code        *int
		oom, byHand bool
		want        string
	}{
		{"exited", code(0), false, false, "done"},
		{"exited", code(0), false, true, "stopped"}, // stopped from this program
		{"exited", code(2), false, false, "failed"},
		{"exited", code(1), false, true, "stopped"},
		{"exited", code(143), false, false, "stopped"}, // SIGTERM of a stop
		{"exited", code(137), false, false, "stopped"}, // SIGKILL after the grace time
		{"exited", code(130), false, false, "stopped"},
		{"exited", code(137), true, false, "failed"}, // killed for memory
		{"exited", nil, false, false, "stopped"},
		{"created", nil, false, false, "stopped"},
		{"dead", code(0), false, false, "failed"},
		{"removing", nil, false, false, "stopped"},
	}
	for _, c := range cases {
		if got := endState(c.raw, c.code, c.oom, c.byHand); got != c.want {
			t.Errorf("%s %v oom=%v byHand=%v: %s, want %s", c.raw, c.code, c.oom, c.byHand, got, c.want)
		}
	}
	for st, want := range map[string]int{"Exited (0) 3 hours ago": 0, "Exited (2) 5 minutes ago": 2, "exited (137) About a minute ago": 137, "Exited (-1) now": -1} {
		if got, ok := exitCodeFromStatus(st); !ok || got != want {
			t.Errorf("%q: %d %v", st, got, ok)
		}
	}
	for _, st := range []string{"Up 2 hours", "Created", "Exited", ""} {
		if _, ok := exitCodeFromStatus(st); ok {
			t.Errorf("%q has no code", st)
		}
	}
}

func TestConfinedEnvNeverLeavesItsRoot(t *testing.T) {
	root := shortTemp(t)
	outside := shortTemp(t)
	must(t, os.WriteFile(filepath.Join(outside, "docker.sock"), nil, 0o600))
	must(t, os.MkdirAll(filepath.Join(root, "home", ".docker", "run"), 0o700))
	// A link inside that leads out does not count.
	must(t, os.Symlink(filepath.Join(outside, "docker.sock"), filepath.Join(root, "home", ".docker", "run", "docker.sock")))
	for _, goos := range []string{"darwin", "linux"} {
		e := ConfinedEnv(root, "")
		e.GOOS = goos
		if e.getenv("DOCKER_HOST") != "" || e.getenv("PATH") != "" || e.getenv("COLIMA_HOME") != "" {
			t.Errorf("%s: environment variables seen", goos)
		}
		cands := Candidates(e, "")
		if len(cands) == 0 {
			t.Fatalf("%s: no candidates", goos)
		}
		for _, c := range cands {
			if e.exists(c.Path) {
				t.Errorf("%s: %s exists in an empty invented computer", goos, c.Path)
			}
			if !strings.HasPrefix(c.Path, root) && !strings.HasPrefix(c.Path, "/") {
				t.Errorf("%s: odd path %s", goos, c.Path)
			}
		}
		for _, p := range []string{"/var/run/docker.sock", "/run/docker.sock", "/opt/homebrew/bin/colima", "/usr/bin/podman", "/Applications/OrbStack.app", outside} {
			if e.exists(p) {
				t.Errorf("%s: %s is outside the root but exists", goos, p)
			}
		}
		if got := Installed(e); len(got) != 0 {
			t.Errorf("%s: installed = %v", goos, got)
		}
		if m := e.globAll("/var/run/*.sock"); len(m) != 0 {
			t.Errorf("%s: glob outside the root found %v", goos, m)
		}
	}
	// Inside the root, files count as usual.
	must(t, os.MkdirAll(filepath.Join(root, "home", ".local", "bin"), 0o700))
	must(t, os.WriteFile(filepath.Join(root, "home", ".local", "bin", "colima"), nil, 0o700))
	if got := Installed(ConfinedEnv(root, "")); !slices.Equal(got, []string{RuntimeColima}) {
		t.Errorf("installed inside = %v", got)
	}
}

func TestConfinedEnvSeesTheConfiguredSocketAlone(t *testing.T) {
	outside := shortTemp(t)
	sock, other := filepath.Join(outside, "docker.sock"), filepath.Join(outside, "other.sock")
	must(t, os.WriteFile(sock, nil, 0o600))
	must(t, os.WriteFile(other, nil, 0o600))
	e := ConfinedEnv(shortTemp(t), sock)
	if !e.exists(sock) || e.exists(other) || len(e.globAll(filepath.Join(outside, "*.sock"))) != 0 {
		t.Error("outside the root the configured socket, and only it, is to be seen")
	}
}

func TestColimaProfilesAndRuntimeNames(t *testing.T) {
	root := shortTemp(t)
	for _, p := range []string{"bench", "default", "zeta", "_lima", "bad name"} {
		must(t, os.MkdirAll(filepath.Join(root, "home", ".colima", p), 0o700))
		must(t, os.WriteFile(filepath.Join(root, "home", ".colima", p, "colima.yaml"), nil, 0o600))
	}
	e := confined(t, root)
	if got := ColimaProfiles(*e); !slices.Equal(got, []string{"default", "bench", "zeta"}) {
		t.Errorf("profiles = %v", got)
	}
	// No socket answers: the empty state names each profile and its command.
	a := adviceDown(*e, "", Installed(*e), "")
	want := "Colima profile 'default' is stopped: colima start\nColima profile 'bench' is stopped: colima start bench\nColima profile 'zeta' is stopped: colima start zeta"
	if a.Text != want || a.Hint != fillsIn {
		t.Errorf("advice = %+v", a)
	}

	// Sockets of three profiles and OrbStack: each its own runtime.
	for _, p := range []string{"bench", "default", "zeta"} {
		must(t, os.WriteFile(filepath.Join(root, "home", ".colima", p, "docker.sock"), nil, 0o600))
	}
	must(t, os.MkdirAll(filepath.Join(root, "home", ".orbstack", "run"), 0o700))
	must(t, os.WriteFile(filepath.Join(root, "home", ".orbstack", "run", "docker.sock"), nil, 0o600))
	cands := Candidates(*e, "")
	keys := runtimeKeys(*e, cands)
	var present []string
	for i, c := range cands {
		if e.exists(c.Path) {
			present = append(present, keys[i])
		}
	}
	if !slices.Equal(present, []string{"OrbStack", "Colima · default", "Colima · bench", "Colima · zeta"}) {
		t.Errorf("runtimes = %v (all: %v)", present, keys)
	}
	// A configured socket still wins.
	if got := Candidates(*e, filepath.Join(root, "home", ".colima", "bench", "docker.sock")); len(got) != 1 || runtimeKeys(*e, got)[0] != "Colima · bench" {
		t.Errorf("configured = %v", got)
	}
	// Two sockets that would have the same name get a number.
	if k := runtimeKeys(*e, []Candidate{{RuntimeDocker, "/a.sock"}, {RuntimeDocker, "/b.sock"}}); !slices.Equal(k, []string{"Docker", "Docker · 2"}) {
		t.Errorf("same names = %v", k)
	}
	// /var/run/docker.sock that links to a listed socket is not a second runtime.
	e2 := *fakeEnv("darwin")
	e2.Readlink = func(p string) (string, error) {
		if p == "/var/run/docker.sock" {
			return "/home/ada/.docker/run/docker.sock", nil
		}
		return "", os.ErrNotExist
	}
	for _, c := range Candidates(e2, "") {
		if c.Path == "/var/run/docker.sock" {
			t.Errorf("a link to Docker Desktop's socket is listed again")
		}
	}
}

func TestSeveralRuntimes(t *testing.T) {
	root := shortTemp(t)
	now := time.Now().UTC()
	orb := fakeAt(t, root, "home/.orbstack/run/docker.sock", []fakeContainer{
		{ID: id64(1), Name: "orb-web", Image: "invented/web:1", State: "running", Status: "Up 1 hour", Started: now.Add(-time.Hour)},
	})
	def := fakeAt(t, root, "home/.colima/default/docker.sock", []fakeContainer{
		{ID: id64(2), Name: "default-db", Image: "invented/db:1", State: "running", Status: "Up 1 hour", Started: now.Add(-time.Hour)},
	})
	bench := fakeAt(t, root, "home/.colima/bench/docker.sock", []fakeContainer{
		{ID: id64(3), Name: "bench-api", Image: "invented/api:1", State: "running", Status: "Up 1 hour", Started: now.Add(-time.Hour), Project: "shop"},
		{ID: id64(4), Name: "bench-migrate", Image: "invented/migrate:1", State: "exited", Status: "Exited (0) 2 minutes ago", Project: "shop"},
	})
	svc := New(Options{Env: confined(t, root), Interval: 40 * time.Millisecond, DownInterval: 40 * time.Millisecond, StatsInterval: 80 * time.Millisecond, KeepAlive: time.Second})
	base := muxFor(t, svc)
	time.Sleep(100 * time.Millisecond)
	for _, f := range []*fakeRuntime{orb, def, bench} {
		if n := f.count(); n != 0 {
			t.Fatalf("%s read before anyone watched: %d", f.socket, n)
		}
	}

	// Without a choice: the first that answers, and the list of all.
	s := openSSE(t, base+"/api/containers/stream")
	v := viewOf(t, s)
	if v.Status != "ok" || v.RuntimeKey != "OrbStack" || v.Runtime != "OrbStack" || !slices.Equal(v.Runtimes, []string{"OrbStack", "Colima · default", "Colima · bench"}) ||
		len(v.Containers) != 1 || v.Containers[0].Name != "orb-web" {
		t.Fatalf("default view = %+v", v)
	}
	s.close()
	checkChosenRuntime(t, svc, base, orb, def, bench)
}

// checkChosenRuntime follows a page that chose bench through reading, an
// action and bench going away.
func checkChosenRuntime(t *testing.T, svc *Service, base string, orb, def, bench *fakeRuntime) {
	t.Helper()
	// A page that chose bench: only bench is read; the others are only asked
	// whether they answer. Nothing is merged.
	waitFor(t, "the watcher to leave", func() bool { return svc.Watchers() == 0 })
	orbStats := len(orb.seen("GET /containers/" + id64(1) + "/stats"))
	s := openSSE(t, base+"/api/containers/stream?runtime="+url.QueryEscape("Colima · bench"))
	v := viewOf(t, s)
	// (OrbStack's list was asked once, when it was found, to be sure it can
	// show one; not again.)
	orbLists := len(orb.seen("GET /containers/json"))
	if v.RuntimeKey != "Colima · bench" || v.Runtime != "Colima · bench" || len(v.Containers) != 2 {
		t.Fatalf("bench view = %+v", v)
	}
	byName := map[string]Container{}
	for _, c := range v.Containers {
		byName[c.Name] = c
	}
	if byName["bench-migrate"].State != "done" || byName["bench-migrate"].ExitCode == nil || *byName["bench-migrate"].ExitCode != 0 {
		t.Errorf("one-shot job = %+v", byName["bench-migrate"])
	}
	waitFor(t, "a few readings of bench", func() bool { return len(bench.seen("GET /containers/json")) >= 3 })
	if n := len(orb.seen("GET /containers/json")); n != orbLists {
		t.Errorf("OrbStack's list was read while only bench is watched (%d -> %d)", orbLists, n)
	}
	if len(orb.seen("GET /_ping")) < 2 || len(orb.seen("GET /containers/"+id64(1)+"/stats")) != orbStats {
		t.Errorf("OrbStack: pings %d, stats %d -> %d", len(orb.seen("GET /_ping")), orbStats, len(orb.seen("GET /containers/"+id64(1)+"/stats")))
	}
	if len(bench.seen("GET /containers/"+id64(3)+"/stats")) == 0 {
		waitFor(t, "bench's numbers", func() bool { return len(bench.seen("GET /containers/"+id64(3)+"/stats")) > 0 })
	}

	checkActionsAndLoss(t, svc, base, s, orb, def, bench)
}

// checkActionsAndLoss stops a container of bench, then bench itself.
func checkActionsAndLoss(t *testing.T, svc *Service, base string, s *sseReader, orb, def, bench *fakeRuntime) {
	t.Helper()
	var v View
	// Actions and logs go to the runtime the container came from.
	code, _ := doJSON(t, "POST", base+"/api/containers/"+id64(3)[:12]+"/stop?runtime="+url.QueryEscape("Colima · bench"))
	if code != 200 || len(bench.seen("POST /containers/"+id64(3)+"/stop")) != 1 {
		t.Fatalf("stop on bench: %d %v", code, bench.seen("POST"))
	}
	if code, _ := doJSON(t, "POST", base+"/api/containers/"+id64(3)[:12]+"/start?runtime=OrbStack"); code != 404 {
		t.Errorf("a bench container through OrbStack: %d", code)
	}
	if len(orb.seen("POST")) != 0 || len(def.seen("POST")) != 0 {
		t.Errorf("other runtimes saw actions: %v %v", orb.seen("POST"), def.seen("POST"))
	}
	// The fake ends a stop with code 0, but it was stopped here: "Stopped".
	for {
		v = viewOf(t, s)
		if c := findC(v, "bench-api"); c != nil && c.RawState == "exited" {
			if c.State != "stopped" {
				t.Errorf("stopped from here shows %q", c.State)
			}
			break
		}
	}

	// A wanted runtime that stops answering: the page sees the first one.
	bench.stop()
	for i := 0; i < 20 && v.RuntimeKey == "Colima · bench"; i++ {
		v = viewOf(t, s)
	}
	if v.RuntimeKey != "OrbStack" || slices.Contains(v.Runtimes, "Colima · bench") {
		t.Errorf("after bench stopped: %+v", v)
	}
	s.close()
	waitFor(t, "the watcher to leave", func() bool { return svc.Watchers() == 0 })
	time.Sleep(60 * time.Millisecond)
	before := orb.count() + def.count()
	time.Sleep(250 * time.Millisecond)
	if after := orb.count() + def.count(); after != before {
		t.Errorf("runtimes read after the last watcher left: %d -> %d", before, after)
	}
}

func findC(v View, name string) *Container {
	for i := range v.Containers {
		if v.Containers[i].Name == name {
			return &v.Containers[i]
		}
	}
	return nil
}

func doJSON(t *testing.T, method, u string) (int, map[string]any) {
	t.Helper()
	req, _ := http.NewRequest(method, u, nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var body map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&body) // not every answer is JSON
	return resp.StatusCode, body
}

func TestManyProjectsHealthAndExitCodes(t *testing.T) {
	root := shortTemp(t)
	cs := manyContainers()
	fakeAt(t, root, "home/.colima/bench/docker.sock", cs)
	svc := New(Options{Env: confined(t, root), Interval: 40 * time.Millisecond, StatsInterval: 60 * time.Millisecond, KeepAlive: time.Second})
	base := muxFor(t, svc)
	s := openSSE(t, base+"/api/containers/stream")
	checkManyStates(t, viewWithNumbers(t, s, 31))
}

// manyContainers are the containers of an invented computer with many
// projects.
func manyContainers() []fakeContainer {
	// 14 projects of two containers, a shared one of three, and the odd
	// ones: 35 containers, 31 of them running (more than one stats round
	// or inspect batch of the old limits).
	var cs []fakeContainer
	for i := 0; i < 14; i++ {
		cs = append(cs, project(fmt.Sprintf("proj%02d", i), i*2, 2)...)
	}
	cs = append(cs, project("mocks", 40, 3)...)
	now := time.Now().UTC()
	cs = append(cs,
		fakeContainer{ID: id64(50), Name: "job-ok", Image: "invented/job:1", State: "exited", Status: "Exited (0) 1 minute ago", Project: "mocks"},
		fakeContainer{ID: id64(51), Name: "job-bad", Image: "invented/job:1", State: "exited", Status: "Exited (2) 1 minute ago", Project: "mocks"},
		fakeContainer{ID: id64(52), Name: "job-oom", Image: "invented/job:1", State: "exited", Status: "Exited (137) 1 minute ago", ExitCode: 137, OOM: true, Project: "mocks"},
		fakeContainer{ID: id64(53), Name: "svc-stopped", Image: "invented/job:1", State: "exited", Status: "Exited (137) 1 minute ago", ExitCode: 137, Project: "-"},
	)
	// Health values: unhealthy, starting, and one only the inspect tells.
	cs[0].Status, cs[1].Status = "Up 1 hour (unhealthy)", "Up 9 seconds (health: starting)"
	cs[2].Status, cs[2].Health = "Up 1 hour", "healthy"
	cs[3].Status = "Up 1 hour"
	cs[3].Started = now.Add(-time.Hour)
	return cs
}

// viewWithNumbers reads views until the containers that run have their
// numbers, or a time is up.
func viewWithNumbers(t *testing.T, s *sseReader, running int) View {
	t.Helper()
	var v View
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		v = viewOf(t, s)
		withCPU := 0
		for _, c := range v.Containers {
			if c.CPU != nil && c.Memory != nil && c.StartedAt != nil {
				withCPU++
			}
		}
		if withCPU == running {
			break
		}
	}
	return v
}

// checkManyStates checks the states, health, projects and order of the view of
// manyContainers.
func checkManyStates(t *testing.T, v View) {
	t.Helper()
	if len(v.Containers) != 35 || v.Runtime != "Colima · bench" {
		t.Fatalf("view: %d containers, runtime %q", len(v.Containers), v.Runtime)
	}
	for _, c := range v.Containers {
		if c.RawState == "running" && (c.CPU == nil || c.Memory == nil || c.StartedAt == nil) {
			t.Errorf("%s has no numbers or start time: %v %v %v", c.Name, c.CPU, c.Memory, c.StartedAt)
		}
	}
	states := map[string]string{}
	for _, c := range v.Containers {
		states[c.Name] = c.State
	}
	want := map[string]string{"proj00-svc-1": "unhealthy", "proj00-svc-2": "starting", "proj01-svc-1": "running", "job-ok": "done", "job-bad": "failed",
		"job-oom": "failed", "svc-stopped": "stopped", "mocks-svc-1": "running"}
	for n, st := range want {
		if states[n] != st {
			t.Errorf("%s: state %q, want %q", n, states[n], st)
		}
	}
	checkManyHealth(t, v)
	if c := findC(v, "job-bad"); c == nil || c.ExitCode == nil || *c.ExitCode != 2 {
		t.Errorf("job-bad = %+v", c)
	}
	checkManyOrder(t, v)
}

// checkManyHealth checks the health words of the view of manyContainers.
func checkManyHealth(t *testing.T, v View) {
	t.Helper()
	health := map[string]string{}
	for _, c := range v.Containers {
		health[c.Name] = c.Health
	}
	if health["proj00-svc-1"] != "unhealthy" || health["proj00-svc-2"] != "starting" || health["proj01-svc-1"] != "healthy" || health["mocks-svc-1"] != "healthy" ||
		health["proj01-svc-2"] != "" || health["job-ok"] != "" {
		t.Errorf("health = %v", health)
	}
}

// checkManyOrder checks the projects and that the ones that run come first.
func checkManyOrder(t *testing.T, v View) {
	t.Helper()
	projects := map[string]bool{}
	for _, c := range v.Containers {
		projects[c.Project] = true
	}
	if len(projects) != 16 { // 15 projects and the one without
		t.Errorf("%d projects: %v", len(projects), projects)
	}
	// Running ones first, then the others, each by name.
	last := v.Containers[len(v.Containers)-4:]
	if last[0].Name != "job-bad" || last[3].Name != "svc-stopped" {
		t.Errorf("order at the end: %s .. %s", last[0].Name, last[3].Name)
	}
}

func TestSlowAndFailingRuntimes(t *testing.T) {
	root := shortTemp(t)
	now := time.Now().UTC()
	// OrbStack takes connections but never answers; the default Colima
	// answers pings but its list fails; bench works.
	silentAt(t, root, "home/.orbstack/run/docker.sock")
	broken := fakeAt(t, root, "home/.colima/default/docker.sock", []fakeContainer{{ID: id64(1), Name: "x", Image: "invented/x", State: "running", Status: "Up 1 hour", Started: now}})
	broken.mu.Lock()
	broken.listFail = true
	broken.mu.Unlock()
	bench := fakeAt(t, root, "home/.colima/bench/docker.sock", []fakeContainer{{ID: id64(2), Name: "api", Image: "invented/api", State: "running", Status: "Up 1 hour", Started: now.Add(-time.Hour)}})
	svc := New(Options{Env: confined(t, root), Interval: 40 * time.Millisecond, DownInterval: 40 * time.Millisecond, KeepAlive: time.Second})
	base := muxFor(t, svc)
	start := time.Now()
	s := openSSE(t, base+"/api/containers/stream")
	v := viewOf(t, s)
	// The silent runtime never answers: a view at all means it did not hold
	// the list up beyond its ping limit; the margin is generous for load.
	if took := time.Since(start); took > pingTimeout+30*time.Second {
		t.Errorf("first view took %v with a silent runtime", took)
	}
	if v.RuntimeKey != "Colima · bench" || !slices.Equal(v.Runtimes, []string{"Colima · bench"}) || len(v.Containers) != 1 {
		t.Fatalf("view = %+v", v)
	}
	// It stays live: a change on bench shows within a couple of readings,
	// each held up at most by the silent runtime's time limit.
	bench.mu.Lock()
	bench.containers[0].State, bench.containers[0].Status = "exited", "Exited (3) Less than a second ago"
	bench.mu.Unlock()
	changed := time.Now()
	for {
		v = viewOf(t, s)
		if v.Containers[0].State == "failed" {
			break
		}
	}
	if took := time.Since(changed); took > 3*pingTimeout+30*time.Second {
		t.Errorf("a change took %v to show beside a silent runtime", took)
	}
	// The broken one recovers: it is offered again.
	broken.mu.Lock()
	broken.listFail = false
	broken.mu.Unlock()
	s.close()
	waitFor(t, "the watcher to leave", func() bool { return svc.Watchers() == 0 })
	s = openSSE(t, base+"/api/containers/stream?runtime="+url.QueryEscape("Colima · default"))
	v = viewOf(t, s)
	if v.RuntimeKey != "Colima · default" || !slices.Equal(v.Runtimes, []string{"Colima · default", "Colima · bench"}) {
		t.Errorf("after recovery: %+v", v)
	}
}

func TestProfilesStoppedEmptyState(t *testing.T) {
	root := shortTemp(t)
	must(t, os.MkdirAll(filepath.Join(root, "home", ".colima", "bench"), 0o700))
	must(t, os.WriteFile(filepath.Join(root, "home", ".colima", "bench", "colima.yaml"), nil, 0o600))
	svc := New(Options{Env: confined(t, root), Interval: 40 * time.Millisecond, DownInterval: 40 * time.Millisecond, KeepAlive: time.Second})
	base := muxFor(t, svc)
	s := openSSE(t, base+"/api/containers/stream")
	v := viewOf(t, s)
	if v.Status != "down" || v.Advice == nil || v.Advice.Text != "Colima profile 'bench' is stopped: colima start bench" ||
		v.Advice.Hint != fillsIn || v.Advice.Title != "No container runtime is running" {
		t.Fatalf("down view = %+v %+v", v, v.Advice)
	}
	// bench starts: the page fills in by itself.
	fakeAt(t, root, "home/.colima/bench/docker.sock", []fakeContainer{{ID: id64(9), Name: "api", Image: "invented/api", State: "running", Status: "Up 1 second", Started: time.Now()}})
	v = viewOf(t, s)
	if v.Status != "ok" || v.Runtime != "Colima · bench" {
		t.Errorf("after start: %+v", v)
	}
}
