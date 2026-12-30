package work

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/config"
	"agentmonitor/internal/server"
	"agentmonitor/internal/source/demo"
)

// feedServer is the monitor's real server (its checks, its token) with the
// work feed registered on it.
func feedServer(t *testing.T, o Options) (*server.Server, *Service) {
	t.Helper()
	cfg, _ := config.Example("studio")
	coll := collector.New(collector.Options{Source: demo.New(1, time.Now()), Config: cfg, Version: "test", Interval: 50 * time.Millisecond})
	ctx, cancel := context.WithCancel(context.Background())
	go func() { _ = coll.Run(ctx) }()
	web := fstest.MapFS{"index.html": {Data: []byte("<!doctype html><title>t</title>")}}
	srv, err := server.New(server.Options{Port: 0, Web: web, Collector: coll})
	if err != nil {
		t.Fatal(err)
	}
	feed := New(o)
	feed.Register(srv)
	go feed.Run(ctx)
	t.Cleanup(func() { cancel(); _ = srv.Shutdown(context.Background()) })
	return srv, feed
}

func do(srv *server.Server, method, target, body string, hdr map[string]string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, target, strings.NewReader(body))
	r.Host = fmt.Sprintf("127.0.0.1:%d", srv.Port())
	for k, v := range hdr {
		r.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	srv.Handler().ServeHTTP(w, r)
	return w
}

func TestGetWorkServesTheDemoSnapshot(t *testing.T) {
	srv, _ := feedServer(t, Options{Demo: true})
	w := do(srv, "GET", "/api/work", "", nil)
	if w.Code != 200 || !strings.HasPrefix(w.Header().Get("Content-Type"), "application/json") || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("GET /api/work: %d %v", w.Code, w.Header())
	}
	var v map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
		t.Fatal(err)
	}
	if v["schema"] != float64(1) || v["source"] != "demo" || v["error"] != "" || v["fresh_s"] == nil || v["needs_owner"] == nil {
		t.Errorf("body: %v", v)
	}
	// Reading is a safe method: cross-site pages cannot read it either.
	if w := do(srv, "GET", "/api/work", "", map[string]string{"Sec-Fetch-Site": "cross-site"}); w.Code != 403 {
		t.Errorf("cross-site GET: %d", w.Code)
	}
	if w := do(srv, "GET", "/api/work", "", map[string]string{"Origin": "http://evil.example"}); w.Code != 403 {
		t.Errorf("foreign Origin GET: %d", w.Code)
	}
}

func TestAnswerEndpointAuthorisation(t *testing.T) {
	tool, argsFile := recorder(t, `echo "REFUSED: not now" >&2; exit 2`)
	srv, _ := feedServer(t, Options{File: waitingFile(t, []string{"Provider A"}, "T-41"), AnswerCommand: []string{tool, "{task}", "{option}"}})
	const body = `{"task":"T-41","option":"Provider A"}`
	origin := fmt.Sprintf("http://127.0.0.1:%d", srv.Port())
	token := srv.Token()
	good := map[string]string{"Origin": origin, server.TokenHeader: token, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json"}
	without := func(k string) map[string]string {
		h := map[string]string{}
		for kk, vv := range good {
			if kk != k {
				h[kk] = vv
			}
		}
		return h
	}
	with := func(k, v string) map[string]string {
		h := without(k)
		h[k] = v
		return h
	}
	refused := map[string]map[string]string{
		"no token":             without(server.TokenHeader),
		"a wrong token":        with(server.TokenHeader, strings.Repeat("0", len(token))),
		"an empty token":       with(server.TokenHeader, ""),
		"no Origin":            without("Origin"),
		"a foreign Origin":     with("Origin", "http://evil.example"),
		"another port":         with("Origin", "http://127.0.0.1:1"),
		"cross-site fetch":     with("Sec-Fetch-Site", "cross-site"),
		"same-site fetch":      with("Sec-Fetch-Site", "same-site"),
		"a foreign Host":       with("Host", "evil.example"),
		"a token, no anything": {server.TokenHeader: token},
	}
	for name, h := range refused {
		r := httptest.NewRequest("POST", "/api/work/answer", strings.NewReader(body))
		r.Host = fmt.Sprintf("127.0.0.1:%d", srv.Port())
		for k, v := range h {
			if k == "Host" {
				r.Host = v
				continue
			}
			r.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		srv.Handler().ServeHTTP(w, r)
		if w.Code < 400 || w.Code >= 500 {
			t.Errorf("%s: status %d", name, w.Code)
		}
	}
	if _, err := os.Stat(argsFile); err == nil {
		t.Fatal("the answer command ran for a refused request")
	}

	// The authorised request runs the command and returns its refusal line.
	w := do(srv, "POST", "/api/work/answer", body, good)
	var res Result
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &res) != nil || res.OK || res.ExitCode != 2 || res.Message != "REFUSED: not now" {
		t.Fatalf("the authorised answer: %d %s", w.Code, w.Body.String())
	}
	if got := recorded(t, argsFile); strings.Join(got, "|") != "T-41|Provider A" {
		t.Errorf("command arguments: %q", got)
	}
}

func TestAnswerEndpointInputs(t *testing.T) {
	tool, _ := recorder(t, `exit 0`)
	srv, _ := feedServer(t, Options{File: waitingFile(t, []string{"Yes"}, "T-1"), AnswerCommand: []string{tool, "{task}", "{option}"}})
	good := map[string]string{"Origin": fmt.Sprintf("http://127.0.0.1:%d", srv.Port()), server.TokenHeader: srv.Token()}
	for name, c := range map[string]struct {
		body string
		code int
	}{
		"an answer":        {`{"task":"T-1","option":"Yes","words":"ok"}`, 200},
		"not JSON":         {`nope`, 400},
		"an unknown field": {`{"task":"T-1","option":"Yes","as":"worker:J-1"}`, 400},
		"two documents":    {`{"task":"T-1","option":"Yes"}{"task":"T-2","option":"Yes"}`, 400},
		"a bad task":       {`{"task":"x","option":"Yes"}`, 400},
		"no option":        {`{"task":"T-1"}`, 400},
		"too large a body": {`{"task":"T-1","option":"Yes","words":"` + strings.Repeat("a", 70<<10) + `"}`, 413},
		"a number as task": {`{"task":1,"option":"Yes"}`, 400},
		"an array":         {`[]`, 400},
		"null":             {`null`, 400}, // the zero answer
	} {
		w := do(srv, "POST", "/api/work/answer", c.body, good)
		if w.Code != c.code {
			t.Errorf("%s: %d %s, want %d", name, w.Code, w.Body.String(), c.code)
		}
	}
	// Reading the endpoint with GET is not an answer.
	if w := do(srv, "GET", "/api/work/answer", "", nil); w.Code != 405 && w.Code != 404 {
		t.Errorf("GET answer: %d", w.Code)
	}
}

// The owner's own words with no option, through the real JSON decode and the
// body the browser sends (an empty option is sent as "" or left out).
func TestAnswerEndpointWordsOnly(t *testing.T) {
	tool, argsFile := recorder(t, `exit 0`)
	withWords := []string{tool, "{task}", "--option", "{option}", "--words", "{words}"}
	noWords := []string{tool, "{task}", "{option}"}
	cases := []struct {
		name string
		cmd  []string
		body string
		code int
		args string // the command's arguments when it ran
		msg  string // a part of the refusal message
	}{
		{"words only", withWords, `{"task":"T-9","words":"Do it on Monday"}`, 200, "T-9|--words|Do it on Monday", ""},
		{"an empty option and words", withWords, `{"task":"T-9","option":"","words":"Do it on Monday"}`, 200, "T-9|--words|Do it on Monday", ""},
		{"an option and words", withWords, `{"task":"T-9","option":"Yes","words":"but late"}`, 200, "T-9|--option|Yes|--words|but late", ""},
		{"words only, no place for words", noWords, `{"task":"T-9","option":"","words":"Do it on Monday"}`, 400, "", "cannot pass your own words on"},
		{"nothing", withWords, `{"task":"T-9","option":"","words":""}`, 400, "", "needs an option or your own words"},
		{"blanks", withWords, `{"task":"T-9","option":" ","words":"  "}`, 400, "", "needs an option or your own words"},
	}
	for _, c := range cases {
		_ = os.Remove(argsFile)
		srv, _ := feedServer(t, Options{File: waitingFile(t, []string{"Yes"}, "T-9"), AnswerCommand: c.cmd})
		good := map[string]string{"Origin": fmt.Sprintf("http://127.0.0.1:%d", srv.Port()), server.TokenHeader: srv.Token(), "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json"}
		w := do(srv, "POST", "/api/work/answer", c.body, good)
		var res Result
		if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
			t.Errorf("%s: the body is not a result: %s", c.name, w.Body.String())
			continue
		}
		if w.Code != c.code || res.OK != (c.code == 200) || !strings.Contains(res.Message, c.msg) {
			t.Errorf("%s: %d %+v, want %d", c.name, w.Code, res, c.code)
		}
		got := ""
		if b := recorded(t, argsFile); b != nil {
			got = strings.Join(b, "|")
		}
		if got != c.args {
			t.Errorf("%s: the command ran with %q, want %q", c.name, got, c.args)
		}
	}
}

func TestEndpointServesAFileAndItsFailure(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	writeFile(t, path, `{"schema":2}`)
	srv, _ := feedServer(t, Options{File: path})
	w := do(srv, "GET", "/api/work", "", nil)
	var v map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
		t.Fatal(err)
	}
	if w.Code != 200 || v["schema"] != nil || !strings.Contains(fmt.Sprint(v["error"]), "unsupported snapshot schema 2") || v["fresh_s"] != nil {
		t.Errorf("a snapshot of another schema: %d %v", w.Code, v)
	}
}

// remoteSides is the server with both its listeners and the feed on it, which
// does not run, so that only requests read the feed. post sends one answer
// from this computer, or over the tailnet when remote.
func remoteSides(t *testing.T, o Options) (s *Service, post func(remote bool, task string) (int, string)) {
	t.Helper()
	const login, host = "owner@example.test", "studio.example-tailnet.ts.net"
	cfg, _ := config.Example("studio")
	coll := collector.New(collector.Options{Source: demo.New(1, time.Now()), Config: cfg, Version: "test"})
	srv, err := server.New(server.Options{Web: fstest.MapFS{"index.html": {}}, Collector: coll,
		Remote: &server.Remote{Tailnet: &server.Tailnet{Logins: []string{login}, Host: host}}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = srv.Shutdown(context.Background()) })
	s = New(o)
	s.Register(srv)
	return s, func(remote bool, task string) (int, string) {
		r := httptest.NewRequest("POST", "/api/work/answer", strings.NewReader(`{"task":"`+task+`","option":"Yes"}`))
		h, origin := srv.Handler(), fmt.Sprintf("http://127.0.0.1:%d", srv.Port())
		r.Host = fmt.Sprintf("127.0.0.1:%d", srv.Port())
		if remote {
			h, origin, r.Host = srv.RemoteHandler(), "https://"+host, host
			r.Header.Set(server.IdentityHeader, login)
		}
		r.Header.Set("Origin", origin)
		r.Header.Set(server.TokenHeader, srv.Token())
		r.Header.Set("Sec-Fetch-Site", "same-origin")
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code, w.Body.String()
	}
}

// With no feed, an option from another device is refused by the handler.
func TestTheHandlerTakesNoOptionWithoutAFeedFromAfar(t *testing.T) {
	tool, argsFile := recorder(t, `exit 0`)
	_, post := remoteSides(t, Options{AnswerCommand: []string{tool, "{task}", "{option}"}})
	if code, body := post(true, "T-1"); code != 403 || !strings.Contains(body, "this computer only") {
		t.Errorf("a remote request: %d %s", code, body)
	}
	if _, err := os.Stat(argsFile); err == nil {
		t.Fatal("the command ran for a remote request")
	}
	if code, body := post(false, "T-1"); code != 200 {
		t.Errorf("this computer: %d %s", code, body)
	}
}

// Within the floor a remote request gets no new reading: while the last one
// failed it is refused, though this computer's request reads again and passes.
func TestTheHandlerHoldsRemoteReadingsToAFloor(t *testing.T) {
	const good = `{"schema":1,"needs_owner":[{"task":"T-1","options":["Yes"]}]}`
	tool, _ := recorder(t, `exit 0`)
	now := time.Now()
	s, post := remoteSides(t, Options{Command: []string{"stand-in"}, AnswerCommand: []string{tool, "{task}", "{option}"},
		Now: func() time.Time { return now }})
	said, readings := "not a snapshot", 0
	s.command = func(context.Context) ([]byte, error) {
		readings++
		return []byte(said), nil
	}
	s.read = s.command
	if code, body := post(true, "T-1"); code != 409 || !strings.Contains(body, "could not be read") {
		t.Errorf("a feed that cannot be read: %d %s", code, body)
	}
	said = good
	now = now.Add(remoteFloor / 2)
	if code, body := post(true, "T-1"); code != 409 || readings != 1 {
		t.Errorf("a remote request within the floor: %d %s, %d readings", code, body, readings)
	}
	if code, body := post(false, "T-1"); code != 200 || readings != 2 {
		t.Errorf("this computer within the floor: %d %s, %d readings", code, body, readings)
	}
	// A task that is not listed asks for a reading each time, but for the floor.
	now = now.Add(remoteFloor)
	for range 5 {
		if code, body := post(true, "T-9"); code != 400 {
			t.Errorf("a task that does not wait: %d %s", code, body)
		}
	}
	if readings != 3 {
		t.Errorf("%d readings, want one for the five remote requests", readings-2)
	}
}
