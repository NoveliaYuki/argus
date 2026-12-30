package containers

import (
	"encoding/binary"
	"encoding/json"
	"io/fs"
	"math"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeRuntime is an invented container runtime: an HTTP server on a
// temporary unix socket that answers like the Docker Engine API. Tests
// never touch a real runtime.
type fakeRuntime struct {
	t      testing.TB
	dir    string
	socket string
	srv    *http.Server
	ln     net.Listener

	mu         sync.Mutex
	containers []fakeContainer
	requests   []string
	logLines   chan string // extra lines for followed logs
	tty        bool
	logTail    []string
	tailsAsked []string // the tail parameter of each followed log
	logFail    bool     // the log answers 500
	logHold    bool     // the log is asked for and not answered
	stopLogs   chan struct{}
	actDelay   time.Duration     // how long start, stop and restart take
	statsDelay time.Duration     // how long a stats answer takes
	statsFail  bool              // stats answer 500
	cpuTotals  map[string]uint64 // per container: CPU time handed out so far
	sysTotals  map[string]uint64 // per container: the computer's CPU time it was told
	listFail   bool              // the list answers 500 (pings still work)
}

type fakeContainer struct {
	ID, Name, Image, State, Status string
	Started                        time.Time
	Ports                          []apiPort
	Health                         string
	Project                        string // "" means "demo", "-" none
	ExitCode                       int    // what inspect says
	OOM                            bool   // inspect: killed for memory
	Restarts                       int    // inspect: restart count
	ImageBuilt                     string // the image's build time (RFC 3339), "" for none
}

// shortTemp makes a short temporary folder: unix socket paths are limited
// to about 104 bytes on macOS, which a TMPDIR of its own may already use up.
func shortTemp(t testing.TB) string {
	t.Helper()
	base := ""
	if len(os.TempDir()) > 60 {
		base = "/tmp"
	}
	dir, err := os.MkdirTemp(base, "amc")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return dir
}

func newFake(t testing.TB) *fakeRuntime {
	t.Helper()
	dir := shortTemp(t)
	// The socket stands where Colima's would be in an invented home folder.
	if err := os.MkdirAll(filepath.Join(dir, ".colima", "default"), 0o700); err != nil {
		t.Fatal(err)
	}
	f := &fakeRuntime{t: t, dir: dir, socket: filepath.Join(dir, ".colima", "default", "docker.sock"), logLines: make(chan string, 64), stopLogs: make(chan struct{})}
	now := time.Now().UTC()
	f.containers = []fakeContainer{
		{ID: strings.Repeat("a1", 32), Name: "web", Image: "invented/web:1.2", State: "running", Status: "Up 2 hours (healthy)", Started: now.Add(-2 * time.Hour),
			Ports:    []apiPort{{IP: "0.0.0.0", PrivatePort: 80, PublicPort: 8080, Type: "tcp"}, {IP: "::", PrivatePort: 80, PublicPort: 8080, Type: "tcp"}},
			Restarts: 3, ImageBuilt: now.Add(-72 * time.Hour).Format(time.RFC3339Nano)},
		{ID: strings.Repeat("b2", 32), Name: "db", Image: "invented/db:16", State: "exited", Status: "Exited (143) 3 hours ago"},
		{ID: strings.Repeat("c3", 32), Name: "queue", Image: "invented/queue", State: "running", Status: "Up 5 minutes (unhealthy)", Started: now.Add(-5 * time.Minute),
			Ports: []apiPort{{IP: "127.0.0.1", PrivatePort: 5672, PublicPort: 5672, Type: "tcp"}, {PrivatePort: 15672, Type: "tcp"}}},
	}
	f.logTail = []string{"server listening on :80", "token=ghp_" + strings.Repeat("Ab1", 12) + " loaded"}
	t.Cleanup(f.stop)
	return f
}

func (f *fakeRuntime) start() {
	f.t.Helper()
	ln, err := net.Listen("unix", f.socket)
	if err != nil {
		f.t.Fatal(err)
	}
	f.ln = ln
	f.srv = &http.Server{Handler: http.HandlerFunc(f.serve)}
	srv := f.srv
	go func() { _ = srv.Serve(ln) }() // ends with the Close of stop
}

func (f *fakeRuntime) stop() {
	if f.srv != nil {
		_ = f.srv.Close()
		f.srv = nil
	}
	_ = os.Remove(f.socket) // gone with the listener
}

func (f *fakeRuntime) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.requests)
}

func (f *fakeRuntime) seen(prefix string) []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []string
	for _, r := range f.requests {
		if strings.HasPrefix(r, prefix) {
			out = append(out, r)
		}
	}
	return out
}

func (f *fakeRuntime) find(id string) *fakeContainer {
	for i := range f.containers {
		if f.containers[i].ID == id {
			return &f.containers[i]
		}
	}
	return nil
}

func (f *fakeRuntime) serve(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	f.requests = append(f.requests, r.Method+" "+r.URL.Path)
	f.mu.Unlock()
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	switch {
	case r.URL.Path == "/_ping":
		w.Write([]byte("OK"))
	case r.Method == "GET" && r.URL.Path == "/containers/json":
		f.serveList(w)
	case len(parts) == 3 && parts[0] == "containers":
		f.serveContainer(w, r, parts[1], parts[2])
	case len(parts) == 3 && parts[0] == "images" && r.Method == "GET" && parts[2] == "json":
		f.serveImage(w, parts[1])
	default:
		pageNotFound(w)
	}
}

// serveContainer answers what is asked of one container.
func (f *fakeRuntime) serveContainer(w http.ResponseWriter, r *http.Request, id, verb string) {
	switch {
	case r.Method == "GET" && verb == "json":
		f.serveInspect(w, id)
	case r.Method == "GET" && verb == "stats":
		f.serveStats(w, r, id)
	case r.Method == "POST":
		f.serveAction(w, id, verb)
	case verb == "logs":
		f.serveLogs(w, r)
	default:
		pageNotFound(w)
	}
}

// pageNotFound answers as a runtime does for a path it does not know.
func pageNotFound(w http.ResponseWriter) {
	w.WriteHeader(404)
	w.Write([]byte(`{"message":"page not found"}`))
}

func (f *fakeRuntime) serveList(w http.ResponseWriter) {
	f.mu.Lock()
	if f.listFail {
		f.mu.Unlock()
		w.WriteHeader(500)
		w.Write([]byte(`{"message":"the list is broken"}`))
		return
	}
	list := []map[string]any{}
	for _, c := range f.containers {
		ports := c.Ports
		if ports == nil {
			ports = []apiPort{}
		}
		labels := map[string]string{"com.docker.compose.project": "demo"}
		switch c.Project {
		case "":
		case "-":
			labels = map[string]string{}
		default:
			labels["com.docker.compose.project"] = c.Project
		}
		list = append(list, map[string]any{"Id": c.ID, "Names": []string{"/" + c.Name}, "Image": c.Image, "State": c.State, "Status": c.Status,
			"Created": 1700000000, "ImageID": "sha256:" + c.ID, "Ports": ports, "Labels": labels})
	}
	f.mu.Unlock()
	_ = json.NewEncoder(w).Encode(list) // to a client that may have gone
}

func (f *fakeRuntime) serveInspect(w http.ResponseWriter, id string) {
	f.mu.Lock()
	c := f.find(id)
	var body map[string]any
	if c != nil {
		state := map[string]any{"Status": c.State, "StartedAt": c.Started.Format(time.RFC3339Nano), "ExitCode": c.ExitCode, "OOMKilled": c.OOM}
		if c.Health != "" {
			state["Health"] = map[string]any{"Status": c.Health}
		}
		body = map[string]any{"Id": c.ID, "RestartCount": c.Restarts, "State": state, "Config": map[string]any{"Tty": f.tty}}
	}
	f.mu.Unlock()
	if body == nil {
		w.WriteHeader(404)
		w.Write([]byte(`{"message":"No such container"}`))
		return
	}
	_ = json.NewEncoder(w).Encode(body)
}

func (f *fakeRuntime) serveImage(w http.ResponseWriter, image string) {
	f.mu.Lock()
	built := ""
	if c := f.find(strings.TrimPrefix(image, "sha256:")); c != nil {
		built = c.ImageBuilt
	}
	f.mu.Unlock()
	if built == "" {
		w.WriteHeader(404)
		w.Write([]byte(`{"message":"No such image"}`))
		return
	}
	_ = json.NewEncoder(w).Encode(map[string]any{"Created": built})
}

// serveAction starts, stops or restarts a container.
func (f *fakeRuntime) serveAction(w http.ResponseWriter, id, verb string) {
	f.mu.Lock()
	delay := f.actDelay
	f.mu.Unlock()
	time.Sleep(delay)
	f.mu.Lock()
	c := f.find(id)
	code := 204
	switch {
	case c == nil:
		code = 404
	case verb == "start" && c.State == "running":
		code = 304
	case verb == "start" || verb == "restart":
		c.State, c.Status, c.Started = "running", "Up Less than a second", time.Now().UTC()
	case verb == "stop":
		c.State, c.Status = "exited", "Exited (0) Less than a second ago"
	default:
		code = 404
	}
	f.mu.Unlock()
	w.WriteHeader(code)
	if code == 404 {
		w.Write([]byte(`{"message":"No such container"}`))
	}
}

// serveStats answers one stats sample. Every answer adds half a second of
// the container's CPU time and four seconds of the computer's (two
// cores), so the CPU use between two samples is exactly 25%. It uses
// 64 MiB of which 16 MiB is page cache, within a limit of 512 MiB; the
// "queue" container has no limit and its runtime fills in no previous
// sample.
func (f *fakeRuntime) serveStats(w http.ResponseWriter, r *http.Request, id string) {
	f.mu.Lock()
	delay, fail := f.statsDelay, f.statsFail
	f.mu.Unlock()
	select {
	case <-time.After(delay):
	case <-r.Context().Done():
		return
	}
	if fail {
		w.WriteHeader(500)
		w.Write([]byte(`{"message":"stats are broken"}`))
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	c := f.find(id)
	if c == nil || c.State != "running" && c.State != "paused" {
		w.WriteHeader(404)
		w.Write([]byte(`{"message":"not running"}`))
		return
	}
	if r.URL.Query().Get("stream") != "false" {
		w.WriteHeader(400)
		w.Write([]byte(`{"message":"the fake only answers one sample"}`))
		return
	}
	if f.cpuTotals == nil {
		f.cpuTotals, f.sysTotals = map[string]uint64{}, map[string]uint64{}
	}
	f.cpuTotals[id] += 500_000_000
	f.sysTotals[id] += 4_000_000_000
	limit := uint64(512 << 20)
	if c.Name == "queue" {
		limit = 1<<63 - 1
	}
	_ = json.NewEncoder(w).Encode(map[string]any{
		"cpu_stats": map[string]any{
			"cpu_usage":        map[string]any{"total_usage": f.cpuTotals[id]},
			"system_cpu_usage": f.sysTotals[id],
			"online_cpus":      2,
		},
		"precpu_stats": map[string]any{"cpu_usage": map[string]any{"total_usage": 0}},
		"memory_stats": map[string]any{"usage": 64 << 20, "limit": limit, "stats": map[string]any{"inactive_file": 16 << 20}},
	})
}

// serveLogs writes the tail, then follows extra lines, splitting frames
// and lines across writes like a real stream may.
func (f *fakeRuntime) serveLogs(w http.ResponseWriter, r *http.Request) {
	rc := http.NewResponseController(w)
	f.mu.Lock()
	f.tailsAsked = append(f.tailsAsked, r.URL.Query().Get("tail"))
	fail, hold := f.logFail, f.logHold
	f.mu.Unlock()
	if hold {
		<-r.Context().Done()
		return
	}
	if fail {
		w.WriteHeader(500)
		w.Write([]byte(`{"message":"the log is broken"}`))
		return
	}
	w.WriteHeader(200)
	ts := func(s string) string { return time.Now().UTC().Format(time.RFC3339Nano) + " " + s + "\n" }
	write := func(stream byte, s string) {
		if f.tty {
			w.Write([]byte(s))
			_ = rc.Flush() // a reader that went away is seen by its context
			return
		}
		var hdr [8]byte
		hdr[0] = stream
		binary.BigEndian.PutUint32(hdr[4:], uint32(min(len(s), math.MaxInt32)))
		frame := append(hdr[:], s...)
		// Write in three pieces: inside the header and inside the payload.
		for _, cut := range [][2]int{{0, 3}, {3, 8 + len(s)/2}, {8 + len(s)/2, len(frame)}} {
			w.Write(frame[cut[0]:cut[1]])
			_ = rc.Flush() // a reader that went away is seen by its context
		}
	}
	for i, l := range f.logTail {
		write(byte(1+i%2), ts(l))
	}
	if r.URL.Query().Get("follow") != "1" {
		return // a log read to its end, not followed
	}
	for {
		select {
		case <-r.Context().Done():
			return
		case <-f.stopLogs:
			return
		case l := <-f.logLines:
			write(1, ts(l))
		}
	}
}

// fakeEnv is an invented computer: only the listed files exist.
func fakeEnv(goos string, files ...string) *Env {
	set := map[string]bool{}
	for _, f := range files {
		set[f] = true
	}
	return &Env{
		GOOS:    goos,
		Home:    "/home/ada",
		TempDir: "/tmp/x",
		Getenv:  func(k string) string { return map[string]string{"PATH": "/usr/bin:/bin"}[k] },
		Stat: func(p string) (fs.FileInfo, error) {
			if set[p] {
				return os.Stat(os.TempDir())
			}
			return nil, fs.ErrNotExist
		},
		Readlink: func(string) (string, error) { return "", fs.ErrInvalid },
		Glob:     func(string) ([]string, error) { return nil, nil },
	}
}

// envWithSocket is an invented computer whose home folder is the fake
// runtime's folder, so its socket is found where Colima's usually is.
func envWithSocket(f *fakeRuntime, extra ...string) *Env {
	p := f.socket
	e := fakeEnv("darwin", extra...)
	e.Home = f.dir
	inner := e.Stat
	e.Stat = func(name string) (fs.FileInfo, error) {
		if name == p {
			return os.Stat(p)
		}
		return inner(name)
	}
	return e
}
