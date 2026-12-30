package v3

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"slices"
	"strings"
	"time"

	"agentmonitor/internal/redact"
	"agentmonitor/internal/runlimit"
	"agentmonitor/internal/work"
)

// maxOutput bounds what one run of asys may print.
const maxOutput = 8 << 20

// envKeep is what asys inherits besides the configured environment.
var envKeep = []string{"PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "USER", "LOGNAME"}

// runError is a failed run of asys, already worded for the page.
type runError struct {
	msg      string
	notFound bool // asys said the task, job or note does not exist
}

func (e *runError) Error() string { return e.msg }

func (s *Service) env() []string {
	var env []string
	for _, k := range envKeep {
		if v, ok := os.LookupEnv(k); ok {
			env = append(env, k+"="+v)
		}
	}
	for k, v := range s.o.Asys.Env {
		env = append(env, k+"="+v)
	}
	return env
}

type capBuf struct {
	buf  bytes.Buffer
	max  int
	over bool
}

func (c *capBuf) Write(p []byte) (int, error) {
	if room := c.max - c.buf.Len(); len(p) > room {
		c.over = true
		if room > 0 {
			c.buf.Write(p[:room])
		}
		return len(p), nil
	}
	return c.buf.Write(p)
}

func firstLine(b []byte) string {
	for _, l := range strings.Split(string(b), "\n") {
		if l = strings.TrimSpace(l); l != "" {
			return redact.Line(l, 300)
		}
	}
	return ""
}

// exitNotFound is asys's exit code for a thing it does not have.
const exitNotFound = 3

// missing reports whether asys, run with argv to show a task or a job, said
// that there is no such one: its exit code and the line that names the id
// asked for. Other words that read alike (a missing folder, interpreter or
// command) are failures.
func missing(argv []string, code int, stderr string) bool {
	if code != exitNotFound || len(argv) < 3 || argv[1] != "show" {
		return false
	}
	var want string
	switch argv[0] {
	case "task":
		want = "NOT FOUND: no task '" + argv[2] + "'"
	case "worker":
		want = "NOT FOUND: job " + argv[2]
	default:
		return false
	}
	return slices.Contains(strings.Split(stderr, "\n"), want)
}

// runJSON runs `asys <argv...>` and returns its standard output. The
// argument list is built by the monitor (fixed subcommands, checked ids and
// queries) and never goes through a shell; the program starts in "/" with a
// small environment plus the configured ASYS_* values, and is stopped when
// work.asys.timeout passes. Other endpoint files call it with their own argv.
func (s *Service) runJSON(parent context.Context, argv ...string) ([]byte, error) {
	if s.o.Asys.Bin == "" {
		return nil, &runError{msg: "agent-sys is not configured: set work.asys.bin"}
	}
	timeout := time.Duration(s.o.Asys.Timeout) * time.Second
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, s.o.Asys.Bin, argv...)
	cmd.Env = s.env()
	cmd.Dir = "/"
	out, errb := &capBuf{max: maxOutput}, &capBuf{max: 4096}
	cmd.Stdout, cmd.Stderr = out, errb
	cmd.WaitDelay = 2 * time.Second
	err := cmd.Run()
	if ctx.Err() == context.DeadlineExceeded {
		return nil, &runError{msg: fmt.Sprintf("agent-sys did not answer within %s", timeout)}
	}
	if parent.Err() != nil {
		return nil, parent.Err()
	}
	var ee *exec.ExitError
	if err != nil && !errors.As(err, &ee) {
		return nil, &runError{msg: "agent-sys could not be started: " + redact.Line(err.Error(), 200)}
	}
	if ee != nil {
		msg := firstLine(errb.buf.Bytes())
		if msg == "" {
			msg = fmt.Sprintf("agent-sys exited with code %d", ee.ExitCode())
		}
		return nil, &runError{msg: msg, notFound: missing(argv, ee.ExitCode(), errb.buf.String())}
	}
	if out.over {
		return nil, &runError{msg: fmt.Sprintf("agent-sys printed more than %d MB", maxOutput>>20)}
	}
	return out.buf.Bytes(), nil
}

type cached struct {
	at   time.Time
	body map[string]json.RawMessage
	// began is when its run started, by the machine's own clock: a change of
	// a file before it is in the answer.
	began time.Time
}

type call struct {
	done      chan struct{}
	started   bool // the run has begun; until then every request may join it
	waiters   int
	abandoned bool // every waiting request has left
	cancel    context.CancelFunc
	gen       uint64
	body      map[string]json.RawMessage
	at        time.Time
	began     time.Time
	err       error
}

// query runs asys with argv and returns the checked answer (one JSON
// object, schema 1, every text redacted) and when it was read. Answers are
// reused for ttl, and requests that arrive while a run is going share it, so
// polling pages cost one run.
func (s *Service) query(ctx context.Context, ttl time.Duration, argv ...string) (map[string]json.RawMessage, time.Time, error) {
	c, err := s.asked(ctx, ttl, argv...)
	return c.body, c.at, err
}

// asked is query with the time the run started.
func (s *Service) asked(ctx context.Context, ttl time.Duration, argv ...string) (cached, error) {
	at, byClick := ctx.Value(clickKey{}).(time.Time)
	key := strings.Join(argv, "\x00")
	now := s.o.Now()
	s.mu.Lock()
	if c, ok := s.cache[key]; ok && now.Sub(c.at) < ttl && now.Sub(c.at) >= 0 {
		s.mu.Unlock()
		return c, nil
	}
	prev := s.flight[key]
	// A run that started after the click is as new as what was clicked, though
	// the records changed since.
	if prev != nil && !prev.abandoned && (!prev.started || prev.gen == s.gen || byClick && prev.began.After(at)) {
		if byClick && !prev.started {
			runlimit.Click(s.command(argv)) // it waits for its turn
		}
		prev.waiters++
		s.mu.Unlock()
		return s.waitCall(ctx, key, prev)
	}
	fctx, cancel := context.WithCancel(context.Background())
	f := &call{done: make(chan struct{}), waiters: 1, cancel: cancel}
	s.flight[key] = f
	if byClick {
		runlimit.Click(s.command(argv))
	}
	s.mu.Unlock()
	// The run belongs to every waiting request, and stops once all have left.
	go s.fly(fctx, key, f, prev, argv)
	return s.waitCall(ctx, key, f)
}

// waitCall returns what f read, or ctx's error when the caller leaves first.
// When the last waiter leaves, f is stopped at once.
func (s *Service) waitCall(ctx context.Context, key string, f *call) (cached, error) {
	select {
	case <-f.done:
		return cached{at: f.at, body: f.body, began: f.began}, f.err
	case <-ctx.Done():
		s.mu.Lock()
		f.waiters--
		if f.waiters == 0 {
			f.abandoned = true
			if s.flight[key] == f {
				delete(s.flight, key)
			}
			f.cancel()
		}
		s.mu.Unlock()
		return cached{}, ctx.Err()
	}
}

// fly makes the run of f, hands its end to those waiting and keeps a good
// answer in the cache, unless the records changed while it ran.
func (s *Service) fly(ctx context.Context, key string, f, prev *call, argv []string) {
	defer f.cancel()
	// The run this one replaces ends first: one waits, however many changes
	// come.
	if prev != nil {
		select {
		case <-prev.done:
		case <-ctx.Done():
			s.mu.Lock()
			if s.flight[key] == f {
				delete(s.flight, key)
			}
			s.mu.Unlock()
			close(f.done)
			return
		}
	}
	body, err := s.answer(ctx, f, argv)
	at := s.o.Now()
	s.mu.Lock()
	f.body, f.at, f.err = body, at, err
	if s.flight[key] == f {
		delete(s.flight, key)
	}
	if err == nil && f.gen == s.gen {
		s.keep(key, cached{at: at, body: body, began: f.began})
	}
	s.mu.Unlock()
	close(f.done)
}

// command is what a run of argv is shared and paced by.
func (s *Service) command(argv []string) []string {
	return append([]string{s.o.Asys.Bin}, argv...)
}

// answer runs asys for f and checks what it printed; a failure is worded for
// the page and logged.
func (s *Service) answer(ctx context.Context, f *call, argv []string) (map[string]json.RawMessage, error) {
	raw, err := runlimit.DoContext(ctx, s.command(argv), 0, func(rctx context.Context) ([]byte, error) {
		s.mu.Lock()
		f.started, f.gen, f.began = true, s.gen, time.Now()
		s.mu.Unlock()
		return s.runJSON(rctx, argv...)
	})
	var body map[string]json.RawMessage
	if err == nil {
		body, _, err = work.Parse(schemed(argv, raw))
		if err != nil {
			err = &runError{msg: "agent-sys answered badly: " + redact.Line(err.Error(), 200)}
		}
	}
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		var re *runError
		if !errors.As(err, &re) {
			err = &runError{msg: redact.Line(err.Error(), 300)}
		}
		s.o.Log.Printf("v3: %s: %s", strings.Join(argv, " "), redact.Line(err.Error(), 300))
	}
	return body, err
}

// schemed adds the schema the checks ask for to the answer of a command that
// prints none: `worker list --json` prints {"jobs": [...]} alone.
func schemed(argv []string, raw []byte) []byte {
	if len(argv) < 2 || argv[0] != "worker" || argv[1] != "list" {
		return raw
	}
	if t := bytes.TrimSpace(raw); bytes.HasPrefix(t, []byte("{")) && !bytes.HasPrefix(t, []byte("{}")) {
		return append([]byte(`{"schema":1,`), t[1:]...)
	}
	return raw
}

// keep caches c under key; a full cache first drops what is a minute old. The
// caller holds s.mu.
func (s *Service) keep(key string, c cached) {
	if len(s.cache) > 64 {
		for k, old := range s.cache {
			if c.at.Sub(old.at) >= time.Minute {
				delete(s.cache, k)
			}
		}
	}
	s.cache[key] = c
}

// ask describes one GET endpoint.
type ask struct {
	argv []string
	ttl  time.Duration
	// demo returns the invented answer and its HTTP status (200, or 404 for
	// an unknown id); the answer of an error holds "error".
	demo func(now time.Time) (obj, int)
	// read, when set, sees every live answer.
	read func(body map[string]json.RawMessage)
	// names is the job or task whose answer may name reports: "documents" are
	// those of them that can be opened.
	names string
}

// respond answers w for a: the demo fixture in demo mode, else the checked
// JSON of asys with "source": "live" and "fresh_s" added; failures are
// {"error", "source"} with 503 (not configured), 404 (asys does not know
// the id) or 502 (anything else).
func (s *Service) respond(w http.ResponseWriter, r *http.Request, a ask) {
	if s.o.Demo {
		if a.demo == nil {
			writeJSON(w, http.StatusNotFound, obj{"error": "no demo data for this", "source": "demo"})
			return
		}
		o, code := a.demo(s.o.Now())
		o["source"] = "demo"
		if code == http.StatusOK {
			o["fresh_s"] = 0
			if a.names != "" {
				if body, err := rawOf(o); err == nil {
					addDocuments(o, s.openable(r.Context(), a.names, body))
				}
			}
		}
		writeJSON(w, code, o)
		return
	}
	if s.o.Asys.Bin == "" {
		writeJSON(w, http.StatusServiceUnavailable, obj{"error": "agent-sys is not configured: set work.asys.bin", "source": "off"})
		return
	}
	body, at, err := s.query(r.Context(), a.ttl, a.argv...)
	if err != nil {
		if r.Context().Err() != nil {
			return
		}
		writeJSON(w, codeOf(err), obj{"error": err.Error(), "source": "live"})
		return
	}
	if a.read != nil {
		a.read(body)
	}
	out := make(obj, len(body)+3)
	for k, v := range body {
		out[k] = v
	}
	if a.names != "" {
		addDocuments(out, s.openable(r.Context(), a.names, body))
	}
	out["source"] = "live"
	out["fresh_s"] = max(0, int64(s.o.Now().Sub(at)/time.Second))
	writeJSON(w, http.StatusOK, out)
}

// addDocuments names the reports that can be opened; the key is left out
// when there are none.
func addDocuments(o obj, names []string) {
	if len(names) > 0 {
		o["documents"] = names
	}
}

// codeOf is the HTTP status of a run that failed.
func codeOf(err error) int {
	var re *runError
	if errors.As(err, &re) && re.notFound {
		return http.StatusNotFound
	}
	return http.StatusBadGateway
}
