//go:build !windows

package v3

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"testing/fstest"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/config"
	"agentmonitor/internal/entities"
	"agentmonitor/internal/redact"
	"agentmonitor/internal/runlimit"
	"agentmonitor/internal/server"
	"agentmonitor/internal/source/demo"
)

// fakeAsys writes a fake asys program: it appends its argument list (one
// line per run) and ASYS_HOME to files, then runs body.
func fakeAsys(t *testing.T, body string) (bin, argvLog, envLog string) {
	t.Helper()
	dir := t.TempDir()
	bin, argvLog, envLog = filepath.Join(dir, "asys"), filepath.Join(dir, "argv.log"), filepath.Join(dir, "env.log")
	script := "#!/bin/sh\nprintf '%s\\n' \"$*\" >> " + argvLog + "\nprintf '%s|%s\\n' \"$ASYS_HOME\" \"$PWD\" >> " + envLog + "\n" + body + "\n"
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return
}

func runs(t *testing.T, logFile string) []string {
	t.Helper()
	b, err := os.ReadFile(logFile)
	if err != nil {
		return nil
	}
	return strings.Split(strings.TrimSuffix(string(b), "\n"), "\n")
}

func liveOpts(bin string) Options {
	return Options{Asys: config.Asys{Bin: bin, Env: map[string]string{"ASYS_HOME": "/tmp/asys-home"}, Timeout: 5}}
}

const okJSON = `{"schema":1,"generated_at":"2026-12-20T10:00:00Z","counts":{"active":1},"lanes":[],"future_key":{"a":[1,2]}}`

func TestLiveEndpointsRunFixedArgvWithTheConfiguredEnvironment(t *testing.T) {
	bin, argvLog, envLog := fakeAsys(t, "cat <<'EOF'\n"+okJSON+"\nEOF")
	_, ts := newServer(t, liveOpts(bin))
	for _, c := range []struct{ url, argv string }{
		{"/api/v3/pipeline", "pipeline --json"},
		{"/api/v3/task/T-12", "task show T-12 --json --with-md"},
		{"/api/v3/job/J-31", "worker show J-31 --json --with-files"},
	} {
		code, m := get(t, ts.URL+c.url)
		if code != 200 || m["source"] != "live" || m["fresh_s"] != float64(0) || m["schema"] != float64(1) || mp(m["future_key"]) == nil {
			t.Errorf("%s: %d %v", c.url, code, m)
		}
		if _, demo := m["lanes"].([]any); !demo && m["lanes"] == nil {
			t.Errorf("%s: lanes lost", c.url)
		}
		got := runs(t, argvLog)
		if len(got) == 0 || got[len(got)-1] != c.argv {
			t.Errorf("%s: argv %q, want %q", c.url, got, c.argv)
		}
	}
	for _, l := range runs(t, envLog) {
		if l != "/tmp/asys-home|/" {
			t.Errorf("env and directory of a run: %q", l)
		}
	}
}

func TestLiveInvalidIDsRunNothing(t *testing.T) {
	bin, argvLog, _ := fakeAsys(t, "echo '"+okJSON+"'")
	_, ts := newServer(t, liveOpts(bin))
	for _, u := range []string{
		"/api/v3/task/abc", "/api/v3/task/T-", "/api/v3/task/T-1;rm", "/api/v3/task/J-3", "/api/v3/task/T-1234567890123",
		"/api/v3/task/t-5", "/api/v3/task/T-%2e%2e", "/api/v3/job/T-1", "/api/v3/job/J-x", "/api/v3/job/J-1%20--evil", "/api/v3/job/--help",
	} {
		code, m := get(t, ts.URL+u)
		if code != 400 || m["error"] == nil {
			t.Errorf("%s: %d %v", u, code, m)
		}
	}
	if got := runs(t, argvLog); len(got) != 0 {
		t.Errorf("asys ran for a bad id: %q", got)
	}
}

func TestLiveNotConfigured(t *testing.T) {
	_, ts := newServer(t, Options{})
	for _, u := range []string{"/api/v3/pipeline", "/api/v3/task/T-1", "/api/v3/job/J-1"} {
		code, m := get(t, ts.URL+u)
		if code != 503 || m["error"] != "agent-sys is not configured: set work.asys.bin" || m["source"] != "off" {
			t.Errorf("%s: %d %v", u, code, m)
		}
		if m["lanes"] != nil || m["md"] != nil {
			t.Errorf("%s: live mode without asys served data: %v", u, m)
		}
	}
}

func TestLiveFailures(t *testing.T) {
	for name, c := range map[string]struct {
		body, want string
		code       int
	}{
		"exit code":     {"echo 'first line: the store is locked' >&2; echo 'second line' >&2; exit 3", "first line: the store is locked", 502},
		"no message":    {"exit 4", "exited with code 4", 502},
		"not json":      {"echo 'hello'", "not valid JSON", 502},
		"empty":         {"true", "empty", 502},
		"wrong schema":  {`echo '{"schema":2,"lanes":[]}'`, "schema", 502},
		"no schema":     {`echo '{"lanes":[]}'`, "schema", 502},
		"array":         {`echo '[1,2]'`, "JSON object", 502},
		"not found":     {`echo "NOT FOUND: no task 'T-7'" >&2; exit 3`, "no task 'T-7'", 404},
		"no python":     {"echo 'env: python3: No such file or directory' >&2; exit 127", "No such file", 502},
		"no command":    {"echo 'asys: line 9: git: command not found' >&2; exit 127", "command not found", 502},
		"no folder":     {"echo 'NOT FOUND: no directory /srv/asys/notes' >&2; exit 3", "no directory", 502},
		"another task":  {`echo "NOT FOUND: no task 'T-77'" >&2; exit 3`, "T-77", 502},
		"another exit":  {`echo "NOT FOUND: no task 'T-7'" >&2; exit 1`, "no task 'T-7'", 502},
		"redacted fail": {"echo 'cannot read ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789' >&2; exit 1", "cannot read", 502},
	} {
		bin, _, _ := fakeAsys(t, c.body)
		_, ts := newServer(t, liveOpts(bin))
		code, m := get(t, ts.URL+"/api/v3/task/T-7")
		msg, _ := m["error"].(string)
		if code != c.code || !strings.Contains(msg, c.want) || m["source"] != "live" {
			t.Errorf("%s: %d %v", name, code, m)
		}
		if strings.Contains(msg, "ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789") {
			t.Errorf("%s: secret in the error: %s", name, msg)
		}
		if m["lanes"] != nil || m["md"] != nil {
			t.Errorf("%s: data served with the error", name)
		}
	}
}

// A job that is not there is said so in the program's words for the job asked
// for, and in no others.
func TestLiveJobMissing(t *testing.T) {
	for body, want := range map[string]int{
		"echo 'NOT FOUND: job J-7' >&2; exit 3":                        404,
		"echo 'NOT FOUND: job J-70' >&2; exit 3":                       502,
		"echo 'NOT FOUND: job J-7' >&2; exit 1":                        502,
		"echo 'env: python3: No such file or directory' >&2; exit 127": 502,
		"echo 'worker: command not found' >&2; exit 127":               502,
	} {
		bin, _, _ := fakeAsys(t, body)
		_, ts := newServer(t, liveOpts(bin))
		if code, m := get(t, ts.URL+"/api/v3/job/J-7"); code != want {
			t.Errorf("%s: %d %v, want %d", body, code, m, want)
		}
	}
}

func TestLiveTimeoutStopsTheProgram(t *testing.T) {
	dir := t.TempDir()
	pidFile := filepath.Join(dir, "pid")
	bin, _, _ := fakeAsys(t, "echo $$ > "+pidFile+"\nexec sleep 300")
	o := liveOpts(bin)
	o.Asys.Timeout = 1
	_, ts := newServer(t, o)
	start := time.Now()
	code, m := get(t, ts.URL+"/api/v3/pipeline")
	if code != 502 || !strings.Contains(m["error"].(string), "did not answer within 1s") {
		t.Errorf("timeout: %d %v", code, m)
	}
	if time.Since(start) > 60*time.Second {
		t.Errorf("took %s", time.Since(start))
	}
	b, err := os.ReadFile(pidFile)
	if err != nil {
		t.Fatal(err)
	}
	var pid int
	_, _ = fmt.Sscan(string(b), &pid)
	deadline := time.Now().Add(3 * time.Second)
	for syscall.Kill(pid, 0) == nil && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
	}
	if syscall.Kill(pid, 0) == nil {
		_ = syscall.Kill(pid, syscall.SIGKILL)
		t.Error("the program was still running after the timeout")
	}
}

func TestLiveMissingProgram(t *testing.T) {
	_, ts := newServer(t, liveOpts("/nonexistent/asys"))
	code, m := get(t, ts.URL+"/api/v3/pipeline")
	if code != 502 || !strings.Contains(m["error"].(string), "could not be started") {
		t.Errorf("%d %v", code, m)
	}
}

func TestLiveCoalescesAndCaches(t *testing.T) {
	bin, argvLog, _ := fakeAsys(t, "sleep 0.4\necho '"+okJSON+"'")
	var mu sync.Mutex
	clock := fixedNow
	o := liveOpts(bin)
	o.Now = func() time.Time { mu.Lock(); defer mu.Unlock(); return clock }
	_, ts := newServer(t, o)
	var wg sync.WaitGroup
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if code, _ := get(t, ts.URL+"/api/v3/pipeline"); code != 200 {
				t.Errorf("code %d", code)
			}
		}()
	}
	wg.Wait()
	if n := len(runs(t, argvLog)); n != 1 {
		t.Fatalf("10 concurrent requests ran asys %d times", n)
	}
	// Within two seconds the answer is reused and says how old it is.
	mu.Lock()
	clock = clock.Add(1500 * time.Millisecond)
	mu.Unlock()
	_, m := get(t, ts.URL+"/api/v3/pipeline")
	if len(runs(t, argvLog)) != 1 || m["fresh_s"] != float64(1) {
		t.Errorf("cached: runs %d fresh_s %v", len(runs(t, argvLog)), m["fresh_s"])
	}
	mu.Lock()
	clock = clock.Add(2 * time.Second)
	mu.Unlock()
	runlimit.Hurry()
	_, m = get(t, ts.URL+"/api/v3/pipeline")
	if len(runs(t, argvLog)) != 2 || m["fresh_s"] != float64(0) {
		t.Errorf("after the ttl: runs %d fresh_s %v", len(runs(t, argvLog)), m["fresh_s"])
	}
	// Another task is another run; errors are not cached.
	runlimit.Hurry()
	get(t, ts.URL+"/api/v3/task/T-1")
	runlimit.Hurry()
	get(t, ts.URL+"/api/v3/task/T-2")
	if n := len(runs(t, argvLog)); n != 4 {
		t.Errorf("two tasks: %d runs in all", n)
	}
}

func TestLiveRedactsText(t *testing.T) {
	const secret = "ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789"
	const sha = "0123456789abcdef0123456789abcdef01234567"
	bin, _, _ := fakeAsys(t, `echo '{"schema":1,"md":"token `+secret+` and commit `+sha+`","log_tail":{"stdout":"AKIAABCDEFGHIJKLMNOP"}}'`) //gitleaks:allow
	_, ts := newServer(t, liveOpts(bin))
	res, err := http.Get(ts.URL + "/api/v3/job/J-1")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var sb strings.Builder
	buf := make([]byte, 4096)
	for {
		n, err := res.Body.Read(buf)
		sb.Write(buf[:n])
		if err != nil {
			break
		}
	}
	body := sb.String()
	if strings.Contains(body, secret) || strings.Contains(body, "AKIAABCDEFGHIJKLMNOP") || !strings.Contains(body, sha) { //gitleaks:allow
		t.Errorf("redaction: %s", body)
	}
}

// A review's badge and its note (what the review did not see) pass through
// every answer as they are, redacted like every other text.
func TestLiveCarriesTheReviewNote(t *testing.T) {
	const secret = "ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789"
	// Random-looking: the redaction policy would mask it, were it not a commit's.
	const sha = "9f3c1a7be04d52c8a6b1f7e30d94c2a5b8e1d6f0"
	if redact.String(sha) == sha {
		t.Fatal("the policy keeps this hash anyway: it tests no exemption")
	}
	for _, badge := range []string{"PARTIAL", "UNCHECKED"} {
		review := `{"badge":"` + badge + `","review":"R-1","note":"2 commits not seen, token ` + secret + `: ask with --base ` + sha + `"}`
		doc := `{"schema":1,"review":` + review + `,"review_receipt":` + review +
			`,"lanes":[{"name":"North","tasks":[{"task":"T-1","review":` + review + `,"steps":[]}]}]}`
		bin, _, _ := fakeAsys(t, "cat <<'EOF'\n"+doc+"\nEOF")
		s, ts := newServer(t, liveOpts(bin))
		check := func(where string, v any) {
			t.Helper()
			r := mp(v)
			note, _ := r["note"].(string)
			if r["badge"] != badge || !strings.HasPrefix(note, "2 commits not seen") || !strings.Contains(note, sha) || strings.Contains(note, secret) {
				t.Errorf("%s of a %s review: %v", where, badge, r)
			}
		}
		_, m := get(t, ts.URL+"/api/v3/task/T-1")
		check("the task's review", m["review"])
		check("the task's receipt", m["review_receipt"])
		_, m = get(t, ts.URL+"/api/v3/pipeline")
		check("the pipeline's task", mp(arr(mp(arr(m["lanes"])[0])["tasks"])[0])["review"])
		items, err := s.PipelineItems(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		var task map[string]any
		if err := json.Unmarshal(items[entities.Key{Kind: entities.KindTask, ID: "T-1"}].Make(), &task); err != nil {
			t.Fatal(err)
		}
		check("the task's record", task["review"])
	}
}

func TestLiveNeverServesDemoData(t *testing.T) {
	// Live with a program that answers little: nothing of the fixtures shows.
	bin, _, _ := fakeAsys(t, `echo '{"schema":1,"counts":{},"lanes":[]}'`)
	_, ts := newServer(t, liveOpts(bin))
	_, m := get(t, ts.URL+"/api/v3/pipeline?scale=15")
	if len(arr(m["lanes"])) != 0 || m["source"] != "live" {
		t.Errorf("live pipeline with scale: %v", m)
	}
	// And the demo's ids are not served by a live service without a program.
	_, ts = newServer(t, Options{})
	if c, m := get(t, ts.URL+"/api/v3/task/T-52"); c != 503 || m["md"] != nil {
		t.Errorf("live task without asys: %d", c)
	}
}

// The endpoints sit behind the server's Host and Origin checks like every
// other read.
func TestEndpointsAreBehindTheHostCheck(t *testing.T) {
	cfg, _ := config.Example("studio")
	coll := collector.New(collector.Options{Source: demo.New(1, time.Now()), Config: cfg, Version: "test", Interval: 50 * time.Millisecond})
	ctx, cancel := context.WithCancel(context.Background())
	go func() { _ = coll.Run(ctx) }()
	web := fstest.MapFS{"index.html": {Data: []byte("<!doctype html><title>t</title>")}}
	srv, err := server.New(server.Options{Port: 0, Web: web, Collector: coll})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cancel(); _ = srv.Shutdown(context.Background()) })
	bin, argvLog, _ := fakeAsys(t, "echo '"+okJSON+"'")
	New(liveOpts(bin)).Register(srv)
	do := func(target string, hdr map[string]string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", target, nil)
		r.Host = fmt.Sprintf("127.0.0.1:%d", srv.Port())
		for k, v := range hdr {
			if k == "Host" {
				r.Host = v
				continue
			}
			r.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		srv.Handler().ServeHTTP(w, r)
		return w
	}
	for _, u := range []string{"/api/v3/pipeline", "/api/v3/task/T-1", "/api/v3/job/J-1"} {
		if w := do(u, nil); w.Code != 200 {
			t.Errorf("%s: %d %s", u, w.Code, w.Body.String())
		}
		before := len(runs(t, argvLog))
		for name, hdr := range map[string]map[string]string{
			"foreign Host":      {"Host": "evil.example"},
			"foreign Origin":    {"Origin": "http://evil.example"},
			"cross-site fetch":  {"Sec-Fetch-Site": "cross-site"},
			"forwarded request": {"X-Forwarded-For": "10.0.0.2"},
		} {
			if w := do(u, hdr); w.Code == 200 {
				t.Errorf("%s with a %s: served", u, name)
			}
		}
		if len(runs(t, argvLog)) != before {
			t.Errorf("%s: asys ran for a refused request", u)
		}
	}
}
