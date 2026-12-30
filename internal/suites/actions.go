package suites

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"time"

	"agentmonitor/internal/redact"
)

// The limits of a run of the queue tool.
const (
	RunTimeout = 20 * time.Second
	OutputMax  = 64 << 10
)

// A refusal before anything runs: the status code to answer with.
type refusal struct {
	status int
	msg    string
}

func (r refusal) Error() string { return r.msg }

// Args is the argument list of the queue tool for an action: fixed words
// and the validated ids, in this order:
//
//	reorder <id> --before <id> | --after <id> | --top | --bottom
//	cancel <id>
//
// Nothing goes through a shell; the tool runs in the queue folder.
func Args(a Action) []string {
	args := []string{a.Action, a.ID}
	if a.Action == "reorder" {
		switch {
		case a.Before != "":
			args = append(args, "--before", a.Before)
		case a.After != "":
			args = append(args, "--after", a.After)
		case a.Top:
			args = append(args, "--top")
		default:
			args = append(args, "--bottom")
		}
	}
	return args
}

// check validates an action against the queue as it is now.
func (s *Service) check(a *Action) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.set.Dir == "" || s.set.Command == "" {
		return refusal{409, "The test queue is watch-only: no queue command is configured (suites.command)."}
	}
	switch a.Action {
	case "reorder", "cancel":
	default:
		return refusal{400, "The action must be reorder or cancel."}
	}
	if !idRe.MatchString(a.ID) {
		return refusal{400, "That is not an entry id."}
	}
	if a.Action == "reorder" {
		return s.checkReorderLocked(a)
	}
	return s.checkCancelLocked(a)
}

func (s *Service) waitingLocked(id string) bool {
	return slices.ContainsFunc(s.view.Waiting, func(e Entry) bool { return e.ID == id })
}

// checkReorderLocked validates where a waiting entry is to go.
func (s *Service) checkReorderLocked(a *Action) error {
	if !s.waitingLocked(a.ID) {
		return refusal{409, a.ID + " is not waiting any more, so it cannot be reordered (the queue is shown again)."}
	}
	n := 0
	for _, set := range []bool{a.Before != "", a.After != "", a.Top, a.Bottom} {
		if set {
			n++
		}
	}
	if n != 1 {
		return refusal{400, "A reorder names exactly one place: before an entry, after an entry, top or bottom."}
	}
	for _, other := range []string{a.Before, a.After} {
		if other == "" {
			continue
		}
		if !idRe.MatchString(other) || other == a.ID || !s.waitingLocked(other) {
			return refusal{400, "The place must be another waiting entry."}
		}
	}
	return nil
}

// checkCancelLocked validates that the entry is still there to be cancelled.
func (s *Service) checkCancelLocked(a *Action) error {
	running := slices.ContainsFunc(s.view.Running, func(e Entry) bool { return e.ID == a.ID })
	if !s.waitingLocked(a.ID) && !running {
		return refusal{409, a.ID + " is neither waiting nor running any more, so it cannot be cancelled."}
	}
	return nil
}

// Run does an action through the queue tool and returns the tool's answer
// and the HTTP status to give. One run at a time.
func (s *Service) Run(ctx context.Context, a Action) (Result, int) {
	if err := s.check(&a); err != nil {
		var r refusal
		if errors.As(err, &r) {
			return Result{Message: r.msg}, r.status
		}
		return Result{Message: err.Error()}, 400
	}
	if !s.lockForChange(ctx) {
		return Result{Message: "Another change is still running; try again in a moment."}, 409
	}
	defer s.runMu.Unlock()
	s.mu.Lock()
	command, dir := s.set.Command, s.set.Dir
	s.mu.Unlock()
	res := runTool(ctx, command, dir, Args(a))
	s.poke()        // look at the queue at once: the tool wrote to it
	return res, 200 // the tool's refusal is an answer, not a failure of the request
}

var envKeep = []string{"PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "USER", "LOGNAME", "SystemRoot", "USERPROFILE", "APPDATA", "TEMP", "TMP"}

// execTool runs the queue tool with an argument list (never a shell), a
// timeout and capped output, in a small environment. fail is non-empty when
// the tool did not run to an exit (words for the page).
func execTool(parent context.Context, command, dir string, args []string) (stdout, stderr []byte, code int, fail string) {
	ctx, cancel := context.WithTimeout(parent, RunTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, command, args...)
	cmd.Dir = dir
	for _, k := range envKeep {
		if v, ok := os.LookupEnv(k); ok {
			cmd.Env = append(cmd.Env, k+"="+v)
		}
	}
	cmd.Stdin = nil
	var out, errb capped
	cmd.Stdout, cmd.Stderr = &out, &errb
	cmd.WaitDelay = 2 * time.Second
	err := cmd.Run()
	if ctx.Err() == context.DeadlineExceeded {
		return nil, nil, 0, fmt.Sprintf("The queue tool did not answer within %d seconds, so nothing was changed that it did not finish.", int(RunTimeout/time.Second))
	}
	if parent.Err() != nil {
		return nil, nil, 0, "The request was cancelled."
	}
	var ee *exec.ExitError
	if err != nil && !errors.As(err, &ee) {
		return nil, nil, 0, "The queue tool could not be started (check suites.command)."
	}
	if ee != nil {
		code = ee.ExitCode()
	}
	return out.Bytes(), errb.Bytes(), code, ""
}

// runTool runs the queue tool and words its answer.
func runTool(parent context.Context, command, dir string, args []string) Result {
	stdout, stderr, code, fail := execTool(parent, command, dir, args)
	if fail != "" {
		return Result{Message: fail}
	}
	msg, ok := answer(stdout)
	switch {
	case msg == "" && code != 0:
		msg = firstLine(stderr)
		if msg == "" {
			msg = firstLine(stdout)
		}
		if msg == "" {
			msg = fmt.Sprintf("The queue tool refused (exit code %d).", code)
		}
	case msg == "" && code == 0:
		msg = "Done."
	}
	return Result{OK: code == 0 && ok, Message: redact.Line(msg, 400)}
}

// ModeArgs is the argument list for the power mode: `mode` asks, `mode
// normal|saver|auto` sets (anything else is not run).
func ModeArgs(mode string) ([]string, bool) {
	switch mode {
	case "":
		return []string{"mode"}, true
	case "normal", "saver", "auto":
		return []string{"mode", mode}, true
	}
	return nil, false
}

// SetMode asks the queue tool for the power mode ("" only asks) and returns
// what it printed (the mode it now has) or its refusal, with the HTTP status.
// Asks made at once share one run of the tool and its answer.
func (s *Service) SetMode(ctx context.Context, mode string) (ModeResult, int) {
	args, ok := ModeArgs(mode)
	if !ok {
		return ModeResult{Message: "The mode must be normal, saver or auto."}, 400
	}
	s.mu.Lock()
	command, dir := s.set.Command, s.set.Dir
	s.mu.Unlock()
	if dir == "" || command == "" {
		return ModeResult{Message: "The test queue is watch-only: no queue command is configured (suites.command)."}, 409
	}
	if mode == "" {
		return s.askMode(ctx, command, dir, args)
	}
	if !s.lockForChange(ctx) {
		return modeBusy()
	}
	defer s.runMu.Unlock()
	return s.runMode(ctx, command, dir, args)
}

func modeBusy() (ModeResult, int) {
	return ModeResult{Message: "Another change is still running; try again in a moment."}, 409
}

// modeRead is one ask of the mode on its way.
type modeRead struct {
	done chan struct{}
	res  ModeResult
	code int
}

// lockForChange takes runMu for a change. Only another change refuses it: an
// ask of the mode on its way is waited for, for as long as the request is.
func (s *Service) lockForChange(ctx context.Context) bool {
	for {
		s.readMu.Lock()
		locked, ask := s.runMu.TryLock(), s.reading
		s.readMu.Unlock()
		if locked || ask == nil {
			return locked
		}
		select {
		case <-ask.done:
		case <-ctx.Done():
			return false
		}
	}
}

// askMode answers who asks while an ask is on its way with that one's answer.
func (s *Service) askMode(ctx context.Context, command, dir string, args []string) (ModeResult, int) {
	s.readMu.Lock()
	if r := s.reading; r != nil {
		s.readMu.Unlock()
		<-r.done
		return r.res, r.code
	}
	if !s.runMu.TryLock() {
		s.readMu.Unlock()
		return modeBusy()
	}
	r := &modeRead{done: make(chan struct{})}
	s.reading = r
	s.readMu.Unlock()
	defer func() {
		// Gone before a change can start: no later ask gets an older mode.
		// Both at once: a change never finds the lock held and no ask.
		s.readMu.Lock()
		s.reading = nil
		s.runMu.Unlock()
		s.readMu.Unlock()
		close(r.done)
	}()
	// Not under one asker's request: the answer is everyone's.
	r.res, r.code = s.runMode(context.WithoutCancel(ctx), command, dir, args)
	return r.res, r.code
}

// runMode runs the queue tool for the mode; the caller holds runMu.
func (s *Service) runMode(ctx context.Context, command, dir string, args []string) (ModeResult, int) {
	stdout, stderr, code, fail := execTool(ctx, command, dir, args)
	s.poke()
	if fail != "" {
		return ModeResult{Message: fail}, 200
	}
	if code != 0 {
		msg, _ := answer(stdout)
		if msg == "" {
			msg = firstLine(stderr)
		}
		if msg == "" {
			msg = firstLine(stdout)
		}
		if msg == "" {
			msg = fmt.Sprintf("The queue tool refused (exit code %d).", code)
		}
		return ModeResult{Message: redact.Line(msg, 400)}, 200
	}
	p, perr := parsePower(bytes.TrimSpace(stdout))
	if perr != "" {
		return ModeResult{Message: "The queue tool answered, but not with a mode: " + perr}, 200
	}
	return ModeResult{OK: true, Power: &p}, 200
}

// answer reads the tool's JSON answer: {"ok": true|false, "error": "...",
// "message": "..."}. ok is false only when the tool said so.
func answer(b []byte) (msg string, ok bool) {
	b = bytes.TrimSpace(b)
	if len(b) == 0 {
		return "", true
	}
	var v struct {
		OK      *bool           `json:"ok"`
		Error   json.RawMessage `json:"error"`
		Message json.RawMessage `json:"message"`
	}
	if err := json.NewDecoder(bytes.NewReader(b)).Decode(&v); err != nil {
		return "", true
	}
	ok = v.OK == nil || *v.OK
	if e := flatten(v.Error); e != "" {
		return e, ok
	}
	return flatten(v.Message), ok
}

func flatten(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	var m struct {
		Message string `json:"message"`
	}
	if json.Unmarshal(raw, &m) == nil {
		return m.Message
	}
	return ""
}

func firstLine(b []byte) string {
	for _, l := range strings.Split(string(b), "\n") {
		if l = strings.TrimSpace(l); l != "" {
			return l
		}
	}
	return ""
}

// capped keeps the first OutputMax bytes written and drops the rest.
type capped struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (c *capped) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if room := OutputMax - c.buf.Len(); room > 0 {
		if len(p) > room {
			c.buf.Write(p[:room])
		} else {
			c.buf.Write(p)
		}
	}
	return len(p), nil
}

func (c *capped) Bytes() []byte {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]byte(nil), c.buf.Bytes()...)
}

// Router is what the queue registers its endpoints on (the program's
// server).
type Router interface {
	Handle(pattern string, h http.Handler)
	HandleAction(pattern string, h http.Handler)
}

// Register adds the queue's endpoints:
//
//	GET  /api/suites/log?id=<id>   the tail of an entry's log (read only)
//	POST /api/suites/action        the owner's reorder and cancel (with the
//	                               session token)
//	POST /api/suites/mode          {"mode":"normal|saver|auto"} sets the power
//	                               mode ("" only asks), same token
func (s *Service) Register(r Router) {
	r.Handle("GET /api/suites/log", http.HandlerFunc(s.handleLog))
	r.HandleAction("POST /api/suites/action", http.HandlerFunc(s.handleAction))
	r.HandleAction("POST /api/suites/mode", http.HandlerFunc(s.handleMode))
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	b, err := json.Marshal(v)
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	w.Write(b)
}

func (s *Service) handleLog(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	if !idRe.MatchString(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "id must be an entry id"})
		return
	}
	text, truncated, err := s.LogTail(id)
	switch {
	case errors.Is(err, ErrNoLog):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "that entry has no log"})
	case err != nil:
		writeJSON(w, http.StatusUnprocessableEntity, map[string]string{"error": redact.Line(err.Error(), 300)})
	default:
		writeJSON(w, http.StatusOK, map[string]any{"id": id, "text": text, "truncated": truncated})
	}
}

func (s *Service) handleAction(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(r.Body)
	if err != nil {
		writeJSON(w, http.StatusRequestEntityTooLarge, Result{Message: "The request is too large."})
		return
	}
	var a Action
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&a); err != nil {
		writeJSON(w, http.StatusBadRequest, Result{Message: "The request is not the owner's action (action, id and where to)."})
		return
	}
	res, code := s.Run(r.Context(), a)
	writeJSON(w, code, res)
}

func (s *Service) handleMode(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(io.LimitReader(r.Body, 4096))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, ModeResult{Message: "The request cannot be read."})
		return
	}
	var req struct {
		Mode string `json:"mode"`
	}
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, ModeResult{Message: "The request is not a power mode (mode: normal, saver or auto)."})
		return
	}
	res, code := s.SetMode(r.Context(), req.Mode)
	writeJSON(w, code, res)
}
