package containers

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"
)

// updateGolden writes the golden files anew. They hold what this package
// answered before its functions were cut: write them again only for a change
// of behaviour that is meant.
var updateGolden = flag.Bool("update-golden", false, "write the golden files anew")

var timesRe = regexp.MustCompile(`\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)`)

func sameAsGolden(t *testing.T, name string, got []byte) {
	t.Helper()
	got = timesRe.ReplaceAll(got, []byte("TIME"))
	path := filepath.Join("testdata", name)
	if *updateGolden {
		must(t, os.MkdirAll("testdata", 0o755))
		must(t, os.WriteFile(path, got, 0o644))
		return
	}
	want, err := os.ReadFile(path)
	must(t, err)
	if !bytes.Equal(got, want) {
		t.Errorf("%s differs:\n%s", name, got)
	}
}

func must(t testing.TB, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func TestInstalledAnswersTheSame(t *testing.T) {
	files := []string{"/Applications/OrbStack.app", "/home/ada/Applications/Docker.app", "/Applications/Podman Desktop.app", "/opt/docker-desktop",
		"/usr/bin/orbctl", "/bin/orb", "/usr/local/bin/colima", "/home/ada/.local/bin/colima", "/opt/homebrew/bin/podman", "/usr/bin/dockerd",
		"/usr/bin/colima.exe", "/bin/podman.exe", "/opt/local/bin/orb"}
	var out bytes.Buffer
	for _, goos := range []string{"darwin", "linux", "windows"} {
		fmt.Fprintf(&out, "%s none: %q\n", goos, Installed(*fakeEnv(goos)))
		for _, f := range files {
			fmt.Fprintf(&out, "%s %s: %q\n", goos, f, Installed(*fakeEnv(goos, f)))
		}
		fmt.Fprintf(&out, "%s all: %q\n", goos, Installed(*fakeEnv(goos, files...)))
	}
	sameAsGolden(t, "installed.golden", out.Bytes())
}

func TestSamplesAnswerTheSame(t *testing.T) {
	at := time.Date(2026, 4, 1, 10, 0, 0, 0, time.UTC)
	raws := []string{
		`{}`,
		`{"cpu_stats":{"cpu_usage":{"total_usage":3000},"system_cpu_usage":9000,"online_cpus":2},"precpu_stats":{"cpu_usage":{"total_usage":1000},"system_cpu_usage":5000}}`,
		`{"cpu_stats":{"cpu_usage":{"total_usage":3000,"percpu_usage":[1,2,3,4]},"system_cpu_usage":9000},"precpu_stats":{}}`,
		`{"cpu_stats":{"cpu_usage":{"total_usage":900000000}}}`,
		`{"cpu_stats":{"cpu_usage":{"total_usage":100},"system_cpu_usage":9000,"online_cpus":2}}`,
		`{"cpu_stats":{"cpu_usage":{"total_usage":90000},"system_cpu_usage":9000,"online_cpus":2}}`,
		`{"memory_stats":{"usage":1000,"limit":5000,"stats":{"inactive_file":100}}}`,
		`{"memory_stats":{"usage":1000,"limit":1e19,"stats":{"total_inactive_file":200}}}`,
		`{"memory_stats":{"usage":1000,"limit":-1,"stats":{"inactive_file":2000}}}`,
		`{"memory_stats":{"usage":1e19}}`,
	}
	old := 33.3
	prevs := []statSample{
		{},
		{at: at.Add(-time.Second), cpuTotal: 1000, sysTotal: 5000, cpu: &old},
		{at: at.Add(-time.Second), cpuTotal: 500, cpu: &old},
		{at: at.Add(time.Second), cpuTotal: 500},
	}
	var out bytes.Buffer
	num := func(f *float64) string {
		if f == nil {
			return "-"
		}
		return fmt.Sprint(*f)
	}
	whole := func(u *uint64) string {
		if u == nil {
			return "-"
		}
		return fmt.Sprint(*u)
	}
	for i, r := range raws {
		var raw apiStats
		must(t, json.Unmarshal([]byte(r), &raw))
		for j, prev := range prevs {
			for _, have := range []bool{false, true} {
				s := sampleFrom(raw, prev, have, "s", at)
				fmt.Fprintf(&out, "%d %d %v: cpu %s mem %s limit %s totals %v %v %s\n", i, j, have, num(s.cpu), whole(s.mem), whole(s.limit), s.cpuTotal, s.sysTotal, s.started)
			}
		}
	}
	sameAsGolden(t, "samples.golden", out.Bytes())
}

// variants are invented containers of every shape the list can show.
func variants(now time.Time) []fakeContainer {
	id := func(n int) string { return strings.Repeat(fmt.Sprintf("%02x", n), 32) }
	up := now.Add(-2 * time.Hour)
	return []fakeContainer{
		{ID: id(1), Name: "web", Image: "invented/web:1", State: "running", Status: "Up 2 hours (healthy)", Started: up, Restarts: 2, ImageBuilt: "2026-01-02T03:04:05Z"},
		{ID: id(2), Name: "quiet-health", Image: "invented/q", State: "running", Status: "Up 2 hours", Started: up, Health: "unhealthy"},
		{ID: id(3), Name: "none-health", Image: "invented/q", State: "running", Status: "Up 4 seconds", Started: up, Health: "none"},
		{ID: id(4), Name: "paused", Image: "invented/p", State: "paused", Status: "Up 2 hours (Paused)", Started: up},
		{ID: id(5), Name: "looping", Image: "invented/l", State: "restarting", Status: "Restarting (1) 3 seconds ago", Started: up, Restarts: 9},
		{ID: id(6), Name: "clean", Image: "invented/c", State: "exited", Status: "Exited (0) 3 hours ago"},
		{ID: id(7), Name: "crashed", Image: "invented/c", State: "exited", Status: "Exited (2) 3 hours ago", Health: "unhealthy"},
		{ID: id(8), Name: "oom", Image: "invented/c", State: "exited", Status: "Exited (137) 3 hours ago", ExitCode: 137, OOM: true},
		{ID: id(9), Name: "killed", Image: "invented/c", State: "exited", Status: "Exited (137) 3 hours ago", ExitCode: 137},
		{ID: id(10), Name: "codeless", Image: "invented/c", State: "exited", Status: "Dead", ExitCode: 3},
		{ID: id(11), Name: "made", Image: "sha256:" + id(11), State: "created", Status: "Created", Project: "-"},
		{ID: "not-an-id", Name: "bad", Image: "x", State: "running", Status: "Up"},
		{ID: id(12), Name: "token=ghp_" + strings.Repeat("Ab1", 12), Image: "invented/s", State: "EXITED", Status: "Exited (143) 1 minute ago"},
	}
}

func TestReadingsAnswerTheSame(t *testing.T) {
	f := newFake(t)
	f.containers = variants(time.Now().UTC())
	f.start()
	svc := New(Options{Env: envWithSocket(f, "/opt/homebrew/bin/colima")})
	defer svc.Close()
	var out bytes.Buffer
	asked := 0
	reading := func(name string, want ...string) {
		w := svc.read(context.Background(), want)
		b, err := json.MarshalIndent(map[string]any{"ok": w.ok, "order": w.order, "lists": w.lists, "advice": w.advice}, "", " ")
		must(t, err)
		f.mu.Lock()
		requests := slices.Clone(f.requests[asked:])
		asked = len(f.requests)
		f.mu.Unlock()
		// The advice and the lists name the invented folder.
		text := strings.ReplaceAll(string(b), f.dir, "DIR")
		fmt.Fprintf(&out, "## %s\n%s\nrequests %q\n", name, text, requests)
	}
	change := func(do func()) {
		f.mu.Lock()
		defer f.mu.Unlock()
		do()
	}
	reading("first", "")
	reading("again, from what is kept", "")
	web, clean := strings.Repeat("01", 32), strings.Repeat("06", 32)
	svc.forget(web)
	svc.markStopped("Colima", web, true)
	reading("stopped here, still listed as running", "Colima")
	change(func() { f.containers[0].State, f.containers[0].Status = "exited", "Exited (143) now" })
	svc.markStopped("Colima", web, true)
	svc.markStopped("Colima", clean, true)
	reading("stopped here", "Colima")
	change(func() { f.containers[0].State, f.containers[0].Status = "running", "Up 1 second" })
	reading("runs again", "Colima")
	change(func() { f.containers = f.containers[:2] })
	reading("most went away", "nobody")
	reading("only asked whether it answers", "elsewhere")
	change(func() { f.listFail = true })
	reading("the list fails", "")
	change(func() { f.listFail = false })
	f.stop()
	reading("gone", "", "Colima")
	sameAsGolden(t, "readings.golden", out.Bytes())
}

func TestLogStreamsAnswerTheSame(t *testing.T) {
	f := newFake(t)
	f.start()
	svc := New(Options{Env: envWithSocket(f), MaxLogs: 2, KeepAlive: time.Hour})
	defer svc.Close()
	mux := http.NewServeMux()
	svc.Register(plainRegistrar{mux})
	srv := httptest.NewServer(mux)
	defer srv.Close()
	var out bytes.Buffer
	stamp := regexp.MustCompile(`"time":"[^"]*"`)
	ask := func(name, path string) {
		resp, err := http.Get(srv.URL + path)
		must(t, err)
		b, err := io.ReadAll(resp.Body)
		must(t, err)
		must(t, resp.Body.Close())
		fmt.Fprintf(&out, "## %s\n%d %s\n%s\n", name, resp.StatusCode, resp.Header.Get("Content-Type"), stamp.ReplaceAll(b, []byte(`"time":"T"`)))
	}
	web := "/api/containers/" + strings.Repeat("a1", 6) + "/logs"
	// The followed log ends when the runtime ends it.
	close(f.stopLogs)
	ask("tail and end", web)
	ask("resumed", web+"?resume=1")
	ask("unknown id", "/api/containers/"+strings.Repeat("ee", 6)+"/logs")
	ask("bad id", "/api/containers/zz/logs")
	f.mu.Lock()
	f.logTail = nil
	f.mu.Unlock()
	ask("empty log", web)
	f.mu.Lock()
	for i := range logBatch + 3 {
		f.logTail = append(f.logTail, fmt.Sprintf("line %d", i))
	}
	f.mu.Unlock()
	ask("more than a batch", web)
	f.mu.Lock()
	f.logFail = true
	asked := f.tailsAsked
	f.mu.Unlock()
	ask("the runtime refuses", web)
	svc.mu.Lock()
	svc.logs = 2
	svc.mu.Unlock()
	ask("too many streams", web)
	fmt.Fprintf(&out, "tails asked %q\n", asked)
	sameAsGolden(t, "logs.golden", out.Bytes())
}

func BenchmarkRead(b *testing.B) {
	f := newFake(b)
	f.containers = variants(time.Now().UTC())
	f.start()
	svc := New(Options{Env: envWithSocket(f)})
	defer svc.Close()
	b.ReportAllocs()
	for b.Loop() {
		svc.read(context.Background(), []string{""})
	}
}

func BenchmarkSample(b *testing.B) {
	var raw apiStats
	must(b, json.Unmarshal([]byte(`{"cpu_stats":{"cpu_usage":{"total_usage":3000},"system_cpu_usage":9000,"online_cpus":2},"precpu_stats":{"cpu_usage":{"total_usage":1000},"system_cpu_usage":5000},"memory_stats":{"usage":1000,"limit":5000,"stats":{"inactive_file":100}}}`), &raw))
	at := time.Now()
	b.ReportAllocs()
	for b.Loop() {
		sampleFrom(raw, statSample{}, false, "s", at)
	}
}
