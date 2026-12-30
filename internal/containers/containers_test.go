package containers

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/config"
	"agentmonitor/internal/server"
	"agentmonitor/internal/source/demo"
)

func TestCandidates(t *testing.T) {
	e := fakeEnv("darwin")
	got := Candidates(*e, "")
	want := []Candidate{
		{RuntimeOrbStack, "/home/ada/.orbstack/run/docker.sock"},
		{RuntimeDockerDesktop, "/home/ada/.docker/run/docker.sock"},
		{RuntimeColima, "/home/ada/.colima/default/docker.sock"},
		{RuntimeColima, "/home/ada/.config/colima/default/docker.sock"},
	}
	if len(got) < len(want)+1 || !reflect.DeepEqual(got[:len(want)], want) {
		t.Fatalf("darwin candidates = %v", got)
	}
	if last := got[len(got)-1]; last.Path != "/var/run/docker.sock" || last.Runtime != RuntimeDocker {
		t.Errorf("last darwin candidate = %v", last)
	}

	// The configured socket is the only one.
	if got := Candidates(*e, "/srv/run/podman/podman.sock"); len(got) != 1 || got[0].Runtime != RuntimePodman {
		t.Errorf("configured = %v", got)
	}

}

// A unix DOCKER_HOST comes first; a network one is never used.
func TestCandidatesOfDockerHost(t *testing.T) {
	e := fakeEnv("darwin")
	e.Getenv = func(k string) string {
		return map[string]string{"DOCKER_HOST": "unix:///home/ada/.colima/work/docker.sock"}[k]
	}
	if got := Candidates(*e, ""); got[0].Path != "/home/ada/.colima/work/docker.sock" || got[0].Runtime != RuntimeColima {
		t.Errorf("DOCKER_HOST first: %v", got[0])
	}
	e.Getenv = func(k string) string { return map[string]string{"DOCKER_HOST": "tcp://192.0.2.1:2375"}[k] }
	for _, c := range Candidates(*e, "") {
		if strings.Contains(c.Path, "192.0.2.1") {
			t.Errorf("network DOCKER_HOST used: %v", c)
		}
	}

	// /var/run/docker.sock is named after where it points.
	e.Readlink = func(p string) (string, error) { return "/home/ada/.orbstack/run/docker.sock", nil }
	if rt := runtimeForPath(*e, "/var/run/docker.sock"); rt != RuntimeOrbStack {
		t.Errorf("symlink runtime = %s", rt)
	}

}

// Windows has no default sockets (named pipes are not spoken); Linux has its
// own.
func TestCandidatesOfOtherSystems(t *testing.T) {
	if got := Candidates(*fakeEnv("windows"), ""); len(got) != 0 {
		t.Errorf("windows candidates = %v", got)
	}
	lin := Candidates(*fakeEnv("linux"), "")
	var paths []string
	for _, c := range lin {
		paths = append(paths, c.Path)
	}
	if !strings.Contains(strings.Join(paths, " "), "/run/podman/podman.sock") || lin[0].Path != "/var/run/docker.sock" {
		t.Errorf("linux candidates = %v", paths)
	}
}

func TestInstalledAndAdvice(t *testing.T) {
	cases := []struct {
		goos  string
		files []string
		want  []string
		text  string
	}{
		{"darwin", []string{"/opt/homebrew/bin/colima"}, []string{RuntimeColima},
			"Colima is installed but not running. Start it (colima start) and this page fills in by itself."},
		{"darwin", []string{"/Applications/OrbStack.app", "/usr/local/bin/colima"}, []string{RuntimeOrbStack, RuntimeColima},
			"OrbStack is installed but not running. Open OrbStack (or run orb start) and this page fills in by itself."},
		{"darwin", []string{"/home/ada/Applications/Docker.app"}, []string{RuntimeDockerDesktop},
			"Docker Desktop is installed but not running. Open Docker Desktop and this page fills in by itself."},
		{"darwin", []string{"/usr/bin/podman"}, []string{RuntimePodman},
			"Podman is installed but its machine is not running. Start it (podman machine start) and this page fills in by itself."},
		{"linux", []string{"/usr/bin/podman"}, []string{RuntimePodman},
			"Podman is installed but its socket is not running. Start it (systemctl --user start podman.socket) and this page fills in by itself."},
		{"linux", []string{"/usr/bin/dockerd"}, []string{RuntimeDocker},
			"Docker is installed but not running. Start it (sudo systemctl start docker) and this page fills in by itself."},
		{"darwin", nil, nil,
			"No container runtime was found. Install Docker Desktop, OrbStack, Colima or Podman, or set containers.socket in the configuration."},
	}
	for _, c := range cases {
		e := fakeEnv(c.goos, c.files...)
		got := Installed(*e)
		if !reflect.DeepEqual(got, c.want) {
			t.Errorf("%v: installed = %v, want %v", c.files, got, c.want)
		}
		a := adviceDown(*e, "", got, "")
		if a.Text != c.text || a.Title != "No container runtime is running" {
			t.Errorf("%v: advice = %+v", c.files, a)
		}
		// "fills in by itself" is said exactly once, in the text or the hint.
		if n := strings.Count(a.Text+" "+a.Hint, "fills in by itself"); n != 1 {
			t.Errorf("%v: %d times \"fills in by itself\": %+v", c.files, n, a)
		}
	}
	if a := adviceDown(*fakeEnv("windows"), "", nil, ""); !strings.Contains(a.Text, "Windows") {
		t.Errorf("windows advice = %+v", a)
	}
	if a := adviceDown(*fakeEnv("darwin"), "/x.sock", nil, ""); !strings.Contains(a.Text, "containers.socket") {
		t.Errorf("configured advice = %+v", a)
	}
	// A configured socket in Colima's place, with Colima installed: the
	// same words as without a configured socket.
	if a := adviceDown(*fakeEnv("darwin"), "/home/ada/.colima/default/docker.sock", []string{RuntimeColima}, ""); a.Text != startHint("darwin", RuntimeColima) {
		t.Errorf("configured Colima advice = %+v", a)
	}
	if a := adviceDown(*fakeEnv("darwin"), "/home/ada/.colima/default/docker.sock", []string{RuntimeOrbStack}, ""); !strings.Contains(a.Text, "containers.socket") {
		t.Errorf("configured Colima advice without Colima = %+v", a)
	}
	if a := adviceDown(*fakeEnv("linux"), "", nil, RuntimeDocker); !strings.Contains(a.Text, "permission denied") {
		t.Errorf("denied advice = %+v", a)
	}
}

func TestFormatPortsAndStates(t *testing.T) {
	got := formatPorts([]apiPort{
		{IP: "0.0.0.0", PrivatePort: 80, PublicPort: 8080, Type: "tcp"},
		{IP: "::", PrivatePort: 80, PublicPort: 8080, Type: "tcp"},
		{IP: "127.0.0.1", PrivatePort: 5432, PublicPort: 5432, Type: "tcp"},
		{IP: "::1", PrivatePort: 53, PublicPort: 5353, Type: "udp"},
		{PrivatePort: 9000},
	})
	if strings.Join(got, ",") != "[::1]:5353→53/udp,127.0.0.1:5432→5432/tcp,8080→80/tcp,9000/tcp" {
		t.Errorf("ports = %v", got)
	}
	for raw, wantState := range map[string]string{"running": "running", "paused": "paused", "restarting": "restarting", "exited": "stopped", "created": "stopped", "dead": "stopped"} {
		if s := displayState(raw, ""); s != wantState {
			t.Errorf("%s -> %s", raw, s)
		}
	}
	if displayState("running", healthFromStatus("Up 3 minutes (unhealthy)")) != "unhealthy" || healthFromStatus("Up 1 second (health: starting)") != "starting" ||
		displayState("running", "starting") != "starting" || displayState("exited", "starting") != "stopped" {
		t.Error("health not read from the status")
	}
	if !freshStatus("Up Less than a second") || !freshStatus("Up 4 seconds") || freshStatus("Up 2 hours") {
		t.Error("freshStatus wrong")
	}
	if imageName("sha256:"+strings.Repeat("ab", 32)) != "sha256:abababababab" {
		t.Errorf("untagged image = %q", imageName("sha256:"+strings.Repeat("ab", 32)))
	}
}

// frame builds one multiplexed log frame.
func frame(stream byte, s string) []byte {
	var hdr [8]byte
	hdr[0] = stream
	binary.BigEndian.PutUint32(hdr[4:], uint32(min(len(s), math.MaxInt32)))
	return append(hdr[:], s...)
}

// trickle feeds data one byte per write, so frames and lines are split
// everywhere.
func trickle(data []byte) io.Reader {
	pr, pw := io.Pipe()
	go func() {
		for i := range data {
			if _, err := pw.Write(data[i : i+1]); err != nil {
				break // the reader closed
			}
		}
		_ = pw.Close()
	}()
	return pr
}

func TestReadLogsFrames(t *testing.T) {
	secret := "sk-" + strings.Repeat("Zx9", 14)
	var data []byte
	data = append(data, frame(1, "2026-12-07T08:00:00.123456789Z hello \x1b[32mworld\x1b[0m\n")...)
	// A token split across two frames, and a line split across them.
	data = append(data, frame(2, "2026-12-07T08:00:01Z key "+secret[:10])...)
	data = append(data, frame(2, secret[10:]+" done\n")...)
	data = append(data, frame(1, "progress 10%\rprogress 100%\r\n")...)
	data = append(data, frame(1, "no newline at the end")...)
	var got []LogLine
	if err := readLogs(trickle(data), func(l LogLine) { got = append(got, l) }); err != nil {
		t.Fatal(err)
	}
	if len(got) != 4 {
		t.Fatalf("lines = %+v", got)
	}
	if got[0].Text != "hello world" || got[0].Stream != "stdout" || got[0].Time != "2026-12-07T08:00:00.123456789Z" {
		t.Errorf("first = %+v", got[0])
	}
	if got[1].Stream != "stderr" || strings.Contains(got[1].Text, "Zx9Zx9") || !strings.Contains(got[1].Text, "[redacted]") || !strings.HasSuffix(got[1].Text, " done") {
		t.Errorf("secret line = %+v", got[1])
	}
	if got[2].Text != "progress 100%" || got[3].Text != "no newline at the end" || got[3].Time != "" {
		t.Errorf("redraw / tail = %+v %+v", got[2], got[3])
	}
}

func TestReadLogsRawAndLong(t *testing.T) {
	long := strings.Repeat("y", 20000)
	data := "2026-12-07T08:00:00Z plain tty line\x07\n" + long + "\nafter\n"
	var got []LogLine
	if err := readLogs(trickle([]byte(data)), func(l LogLine) { got = append(got, l) }); err != nil {
		t.Fatal(err)
	}
	if len(got) != 3 || got[0].Text != "plain tty line" || got[2].Text != "after" {
		t.Fatalf("raw lines = %d %+v", len(got), got[0])
	}
	if n := len([]rune(got[1].Text)); n != maxShownLine || !strings.HasSuffix(got[1].Text, "…") {
		t.Errorf("long line has %d runes", n)
	}
}

type harness struct {
	f   *fakeRuntime
	svc *Service
	srv *server.Server
	own string
}

func newHarness(t *testing.T, startRuntime bool, files ...string) *harness {
	t.Helper()
	f := newFake(t)
	if startRuntime {
		f.start()
	}
	// The fake's socket stands where Colima's would be; Colima is "installed".
	env := envWithSocket(f, append([]string{"/opt/homebrew/bin/colima"}, files...)...)
	svc := New(Options{Env: env, Interval: 30 * time.Millisecond, DownInterval: 30 * time.Millisecond, StatsInterval: 60 * time.Millisecond, KeepAlive: 50 * time.Millisecond})
	cfg, _ := config.Example("studio")
	coll := collector.New(collector.Options{Source: demo.New(1, time.Now()), Config: cfg, Version: "test"})
	srv, err := server.New(server.Options{Port: 0, Web: fstest.MapFS{"index.html": {Data: []byte("x")}}, Collector: coll})
	if err != nil {
		t.Fatal(err)
	}
	svc.Register(srv)
	go func() { _ = srv.Serve() }() // ends with the Shutdown below
	t.Cleanup(func() {
		_ = srv.Shutdown(context.Background())
		svc.Close()
	})
	return &harness{f: f, svc: svc, srv: srv, own: fmt.Sprintf("http://127.0.0.1:%d", srv.Port())}
}

func (h *harness) url(p string) string { return h.own + p }

func (h *harness) do(t *testing.T, method, p string, hdr map[string]string) (int, map[string]any) {
	t.Helper()
	req, _ := http.NewRequest(method, h.url(p), nil)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var body map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&body) // not every answer is JSON
	return resp.StatusCode, body
}

// sseReader reads named events from a stream.
type sseReader struct {
	resp   *http.Response
	events chan [2]string
}

func openSSE(t *testing.T, url string) *sseReader {
	t.Helper()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != 200 || !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("stream %s: %d %s", url, resp.StatusCode, resp.Header.Get("Content-Type"))
	}
	s := &sseReader{resp: resp, events: make(chan [2]string, 64)}
	go func() {
		defer close(s.events)
		sc := bufio.NewScanner(resp.Body)
		sc.Buffer(make([]byte, 1<<20), 1<<20)
		var ev, data string
		for sc.Scan() {
			line := sc.Text()
			switch {
			case strings.HasPrefix(line, "event: "):
				ev = line[7:]
			case strings.HasPrefix(line, "data: "):
				data = line[6:]
			case line == "" && ev != "":
				s.events <- [2]string{ev, data}
				ev, data = "", ""
			}
		}
	}()
	t.Cleanup(s.close)
	return s
}

func (s *sseReader) close() { s.resp.Body.Close() }

func (s *sseReader) next(t *testing.T, name string, within time.Duration) string {
	t.Helper()
	deadline := time.After(within)
	for {
		select {
		case e, ok := <-s.events:
			if !ok {
				t.Fatalf("stream ended while waiting for %q", name)
			}
			if e[0] == name {
				return e[1]
			}
		case <-deadline:
			t.Fatalf("no %q event within %v", name, within)
		}
	}
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	end := time.Now().Add(5 * time.Second)
	for time.Now().Before(end) {
		if cond() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func TestNothingReadWhileNobodyWatches(t *testing.T) {
	h := newHarness(t, true)
	time.Sleep(150 * time.Millisecond)
	if n := h.f.count(); n != 0 {
		t.Fatalf("%d runtime requests before anyone watched", n)
	}

	s := openSSE(t, h.url("/api/containers/stream"))
	var v View
	must(t, json.Unmarshal([]byte(s.next(t, EventContainers, 3*time.Second)), &v))
	if v.Status != "ok" || v.Runtime != RuntimeColima || len(v.Containers) != 3 {
		t.Fatalf("view = %+v", v)
	}
	waitFor(t, "a few readings", func() bool { return len(h.f.seen("GET /containers/json")) >= 3 })

	s.close()
	waitFor(t, "the watcher to leave", func() bool { return h.svc.Watchers() == 0 })
	time.Sleep(20 * time.Millisecond)
	before := h.f.count()
	time.Sleep(200 * time.Millisecond)
	if after := h.f.count(); after != before {
		t.Errorf("runtime still read after the last watcher left: %d -> %d", before, after)
	}
}

func TestViewContents(t *testing.T) {
	h := newHarness(t, true)
	h.f.mu.Lock()
	h.f.containers[1].Name = "db-password=hunter2hunter2"
	h.f.mu.Unlock()
	code, _ := h.do(t, "GET", "/api/containers", nil)
	if code != 200 {
		t.Fatalf("view: %d", code)
	}
	resp, _ := http.Get(h.url("/api/containers"))
	var v View
	must(t, json.NewDecoder(resp.Body).Decode(&v))
	resp.Body.Close()
	byName := map[string]Container{}
	for _, c := range v.Containers {
		byName[c.Name] = c
		if len(c.ID) != 12 {
			t.Errorf("id %q is not short", c.ID)
		}
	}
	checkViewRunning(t, byName["web"], byName["queue"])
	checkViewStopped(t, v)
}

// checkViewRunning checks what is shown of the two containers that run.
func checkViewRunning(t *testing.T, web, queue Container) {
	t.Helper()
	if web.State != "running" || web.Health != "healthy" || strings.Join(web.Ports, ",") != "8080→80/tcp" || web.StartedAt == nil || time.Since(*web.StartedAt) < time.Hour || web.Project != "demo" {
		t.Errorf("web = %+v", web)
	}
	if queue.State != "unhealthy" || strings.Join(queue.Ports, ",") != "127.0.0.1:5672→5672/tcp,15672/tcp" {
		t.Errorf("queue = %+v", queue)
	}
	if fmt.Sprint(web.Links) != "[8080]" || fmt.Sprint(queue.Links) != "[5672]" {
		t.Errorf("links: web %v, queue %v", web.Links, queue.Links)
	}
	checkViewDetails(t, web, queue)
}

// checkViewDetails checks what the runtime's details add to the two.
func checkViewDetails(t *testing.T, web, queue Container) {
	t.Helper()
	if web.Restarts != 3 || web.RestartedAt == nil || queue.Restarts != 0 || queue.RestartedAt != nil {
		t.Errorf("restarts: web %d %v, queue %d %v", web.Restarts, web.RestartedAt, queue.Restarts, queue.RestartedAt)
	}
	if web.ImageBuilt == nil || time.Since(*web.ImageBuilt) < 71*time.Hour || time.Since(*web.ImageBuilt) > 73*time.Hour || queue.ImageBuilt != nil {
		t.Errorf("image built: web %v, queue %v", web.ImageBuilt, queue.ImageBuilt)
	}
}

// checkViewStopped checks the stopped container: redacted and listed last.
func checkViewStopped(t *testing.T, v View) {
	t.Helper()
	var db *Container
	for i := range v.Containers {
		if strings.HasPrefix(v.Containers[i].Name, "db") {
			db = &v.Containers[i]
		}
	}
	if db == nil || db.State != "stopped" || db.RawState != "exited" || db.StartedAt != nil || strings.Contains(db.Name, "hunter2") {
		t.Errorf("db = %+v", db)
	}
	if v.Containers[len(v.Containers)-1].State != "stopped" {
		t.Error("stopped containers are not listed last")
	}
}

func TestRuntimeStartsLater(t *testing.T) {
	h := newHarness(t, false)
	s := openSSE(t, h.url("/api/containers/stream"))
	var v View
	must(t, json.Unmarshal([]byte(s.next(t, EventContainers, 3*time.Second)), &v))
	if v.Status != "down" || v.Advice == nil || v.Advice.Title != "No container runtime is running" ||
		v.Advice.Text != "Colima is installed but not running. Start it (colima start) and this page fills in by itself." ||
		v.Advice.Hint != "" {
		t.Fatalf("down view = %+v %+v", v, v.Advice)
	}
	h.f.start()
	must(t, json.Unmarshal([]byte(s.next(t, EventContainers, 3*time.Second)), &v))
	if v.Status != "ok" || len(v.Containers) != 3 {
		t.Fatalf("after start: %+v", v)
	}
	// It goes away again: the page says so.
	// (A view with CPU and memory of the last list may come first.)
	h.f.stop()
	for i := 0; i < 5 && v.Status == "ok"; i++ {
		must(t, json.Unmarshal([]byte(s.next(t, EventContainers, 3*time.Second)), &v))
	}
	if v.Status != "down" {
		t.Fatalf("after stop: %+v", v)
	}
}

func TestActionsNeedTheToken(t *testing.T) {
	h := newHarness(t, true)
	id := strings.Repeat("b2", 6)
	path := "/api/containers/" + id + "/start"
	for name, hdr := range map[string]map[string]string{
		"no token":      {"Origin": h.own},
		"wrong token":   {"Origin": h.own, server.TokenHeader: strings.Repeat("0", 64)},
		"foreign":       {"Origin": "https://evil.example", server.TokenHeader: h.srv.Token()},
		"no origin":     {server.TokenHeader: h.srv.Token()},
		"cross-site":    {"Origin": h.own, "Sec-Fetch-Site": "cross-site", server.TokenHeader: h.srv.Token()},
		"get, no token": nil,
	} {
		method := "POST"
		if hdr == nil {
			method = "GET"
		}
		if code, _ := h.do(t, method, path, hdr); code < 400 {
			t.Errorf("%s: %d", name, code)
		}
	}
	if n := h.f.count(); n != 0 {
		t.Fatalf("the runtime saw %d requests from refused actions", n)
	}

	ok := map[string]string{"Origin": h.own, "Sec-Fetch-Site": "same-origin", server.TokenHeader: h.srv.Token()}
	code, body := h.do(t, "POST", path, ok)
	if code != 200 || body["ok"] != true {
		t.Fatalf("start: %d %v", code, body)
	}
	if got := h.f.seen("POST "); len(got) != 1 || got[0] != "POST /containers/"+strings.Repeat("b2", 32)+"/start" {
		t.Errorf("runtime saw %v", got)
	}
	if code, body = h.do(t, "POST", "/api/containers/"+strings.Repeat("a1", 6)+"/start", ok); code != 200 {
		t.Errorf("already running counts as done: %d %v", code, body)
	}
	if code, _ = h.do(t, "POST", "/api/containers/"+strings.Repeat("a1", 6)+"/stop", ok); code != 200 {
		t.Errorf("stop: %d", code)
	}
	if code, _ = h.do(t, "POST", "/api/containers/"+strings.Repeat("c3", 6)+"/restart", ok); code != 200 {
		t.Errorf("restart: %d", code)
	}

	// Only listed containers, only the three verbs, only ids.
	before := len(h.f.seen("POST "))
	for _, p := range []string{
		"/api/containers/" + strings.Repeat("d4", 6) + "/start",
		"/api/containers/" + id + "/kill",
		"/api/containers/" + id + "/remove",
		"/api/containers/..%2F..%2Fimages/start",
		"/api/containers/" + strings.Repeat("b2", 32) + "/start",
		"/api/containers/WEB/start",
	} {
		if code, _ := h.do(t, "POST", p, ok); code < 400 {
			t.Errorf("%s: %d", p, code)
		}
	}
	if after := len(h.f.seen("POST ")); after != before {
		t.Errorf("refused actions reached the runtime: %v", h.f.seen("POST "))
	}
}

func TestLogsFollowAndRedact(t *testing.T) {
	h := newHarness(t, true)
	h.svc.current(context.Background(), "")
	s := openSSE(t, h.url("/api/containers/"+strings.Repeat("a1", 6)+"/logs"))
	var got struct{ Lines []LogLine }
	var all []LogLine
	for len(all) < 2 {
		must(t, json.Unmarshal([]byte(s.next(t, EventLines, 3*time.Second)), &got))
		all = append(all, got.Lines...)
	}
	if all[0].Text != "server listening on :80" || all[1].Stream != "stderr" || strings.Contains(all[1].Text, "Ab1Ab1") || !strings.Contains(all[1].Text, "[redacted]") {
		t.Errorf("tail = %+v", all)
	}
	h.f.logLines <- "a new line with Bearer abcdefghijklmnopqrstuvwxyz0123456789"
	must(t, json.Unmarshal([]byte(s.next(t, EventLines, 3*time.Second)), &got))
	if len(got.Lines) != 1 || !strings.HasPrefix(got.Lines[0].Text, "a new line with") || strings.Contains(got.Lines[0].Text, "abcdefghij") || got.Lines[0].Time == "" {
		t.Errorf("followed = %+v", got.Lines)
	}
	close(h.f.stopLogs)
	var end map[string]string
	must(t, json.Unmarshal([]byte(s.next(t, EventEnd, 3*time.Second)), &end))
	if !strings.Contains(end["text"], "ended") {
		t.Errorf("end = %v", end)
	}
}

func TestLogsOfUnknownContainer(t *testing.T) {
	h := newHarness(t, true)
	s := openSSE(t, h.url("/api/containers/"+strings.Repeat("e5", 6)+"/logs"))
	var end map[string]string
	must(t, json.Unmarshal([]byte(s.next(t, EventEnd, 3*time.Second)), &end))
	if !strings.Contains(end["text"], "not in the list") {
		t.Errorf("end = %v", end)
	}
	if got := h.f.seen("GET /containers/" + strings.Repeat("e5", 6)); len(got) != 0 {
		t.Errorf("runtime asked for an unlisted container: %v", got)
	}
	if code, _ := h.do(t, "GET", "/api/containers/not-an-id/logs", nil); code == 200 {
		// The stream answers 200 with an "end" event; the id never reaches the runtime.
		if got := h.f.seen("GET /containers/not"); len(got) != 0 {
			t.Errorf("bad id reached the runtime: %v", got)
		}
	}
}

// A server that stops while a log is opening says nothing about the log: a
// page takes the stream as lost and opens it again.
func TestServerStopWhileLogOpens(t *testing.T) {
	h := newHarness(t, true)
	h.f.mu.Lock()
	h.f.logHold = true
	h.f.mu.Unlock()
	id := strings.Repeat("a1", 32)
	s := openSSE(t, h.url("/api/containers/"+id[:12]+"/logs"))
	waitFor(t, "the runtime to be asked for the log", func() bool { return len(h.f.seen("GET /containers/"+id+"/logs")) == 1 })
	if err := h.srv.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	for {
		select {
		case e, ok := <-s.events:
			if !ok {
				return
			}
			if e[0] == EventEnd {
				t.Errorf("the stopping server ended the log: %s", e[1])
			}
		case <-time.After(5 * time.Second):
			t.Fatal("the stream stayed open")
		}
	}
}

func TestStreamLimit(t *testing.T) {
	h := newHarness(t, true)
	h.svc.opts.MaxStreams = 1
	openSSE(t, h.url("/api/containers/stream"))
	waitFor(t, "the first watcher", func() bool { return h.svc.Watchers() == 1 })
	if code, _ := h.do(t, "GET", "/api/containers/stream", nil); code != http.StatusServiceUnavailable {
		t.Errorf("second stream: %d", code)
	}
}

func TestHandlerWithoutServer(t *testing.T) {
	// The handlers also work behind a plain mux (for example in other tests).
	f := newFake(t)
	f.start()
	svc := New(Options{Socket: f.socket, Env: envWithSocket(f)})
	mux := http.NewServeMux()
	svc.Register(plainRegistrar{mux})
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("GET", "/api/containers", nil))
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"status":"ok"`) {
		t.Errorf("view: %d %s", w.Code, w.Body.String())
	}
}

type plainRegistrar struct{ mux *http.ServeMux }

func (p plainRegistrar) Handle(pattern string, h http.Handler)       { p.mux.Handle(pattern, h) }
func (p plainRegistrar) HandleAction(pattern string, h http.Handler) { p.mux.Handle(pattern, h) }

func TestPublishedTCP(t *testing.T) {
	got := publishedTCP([]apiPort{{PublicPort: 8080, Type: "tcp"}, {PublicPort: 8080, Type: "tcp", IP: "::"}, {PublicPort: 53, Type: "udp"}, {PrivatePort: 9, Type: "tcp"}, {PublicPort: 3000}, {PublicPort: 70000, Type: "tcp"}})
	if fmt.Sprint(got) != "[3000 8080]" {
		t.Errorf("publishedTCP = %v", got)
	}
}

// The refresh button: with a page open it makes a reading and says when;
// with none it reads nothing; it needs the session token.
func TestRefreshReadsNow(t *testing.T) {
	h := newHarness(t, true)
	hdr := map[string]string{"Origin": h.own, server.TokenHeader: h.srv.Token()}
	if code, _ := h.do(t, "POST", "/api/containers/refresh", map[string]string{"Origin": h.own}); code < 400 {
		t.Errorf("without the token: %d", code)
	}
	code, body := h.do(t, "POST", "/api/containers/refresh", hdr)
	if code != 200 || body["read"] != false {
		t.Fatalf("nobody watching: %d %v", code, body)
	}
	if n := h.f.count(); n != 0 {
		t.Fatalf("%d runtime requests with nobody watching", n)
	}
	s := openSSE(t, h.url("/api/containers/stream"))
	defer s.close()
	s.next(t, EventContainers, 3*time.Second)
	code, body = h.do(t, "POST", "/api/containers/refresh", hdr)
	if code != 200 || body["read"] != true || body["checkedAt"] == nil || body["serverTime"] == nil {
		t.Fatalf("watching: %d %v", code, body)
	}
}

// A log opened again asks the runtime for one line more than a first one.
func TestLogTailOfAResumedStream(t *testing.T) {
	h := newHarness(t, true)
	asked := func() []string {
		h.f.mu.Lock()
		defer h.f.mu.Unlock()
		return append([]string(nil), h.f.tailsAsked...)
	}
	url := h.url("/api/containers/" + strings.Repeat("a1", 6) + "/logs")
	openSSE(t, url)
	waitFor(t, "the first log", func() bool { return len(asked()) == 1 })
	openSSE(t, url+"?resume=1")
	waitFor(t, "the log opened again", func() bool { return len(asked()) == 2 })
	if got := strings.Join(asked(), " "); got != "200 201" {
		t.Errorf("tails asked = %s", got)
	}
}
