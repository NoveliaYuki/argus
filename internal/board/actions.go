package board

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// The limits of a run of the board tool.
const (
	RunTimeout = 20 * time.Second
	OutputMax  = 64 << 10
)

// Action is one change the owner asks for: reorder a card in
// To do, put a card on hold (with a reason), take it off hold, move it to
// another column, or reject it (with the reason why).
type Action struct {
	// Action is "reorder", "hold", "release", "move" or "reject".
	Action  string `json:"action"`
	Project string `json:"project"`
	Card    string `json:"card"`
	// Reorder: exactly one of Before, After (another card of To do), First
	// or Last.
	Before string `json:"before"`
	After  string `json:"after"`
	First  bool   `json:"first"`
	Last   bool   `json:"last"`
	// Hold, move and reject: why (required to put a card on hold or to
	// reject it, optional to move one to Done).
	Reason string `json:"reason"`
	// Move: the column the card goes to (todo, in-progress, on-hold or done), or
	// "backlog" to put a card of To do in its project's backlog; "todo" for a
	// card in the backlog takes it out again (its status stays To do).
	Status string `json:"status"`
}

// Result is the answer to an action: the board tool's own
// answer, in plain words.
type Result struct {
	OK      bool   `json:"ok"`
	Message string `json:"message"`
}

// ErrNotFound is returned for a card the board does not hold.
var ErrNotFound = errors.New("the board does not hold that card")

// A refusal before anything runs: the status code to answer with.
type refusal struct {
	status int
	msg    string
}

func (r refusal) Error() string { return r.msg }

// Args is the argument list of the board tool for an action: fixed words
// and the validated values, in this order:
//
//	--board <folder> --as owner --json <reorder|hold|release|move|reject> <card> [...]
//
// A move names the column after the card ("backlog" for the backlog, "todo" to
// leave it; the board tool decides what each word does). The reason (hold, reject, and a
// move that has one) is one argument "--reason=<text>" so that a text that
// starts with a dash can never be taken for an option. Nothing goes
// through a shell.
func Args(dir string, a Action) []string {
	args := []string{"--board", dir, "--as", "owner", "--json", a.Action, a.Card}
	switch a.Action {
	case "reorder":
		switch {
		case a.Before != "":
			args = append(args, "--before", a.Before)
		case a.After != "":
			args = append(args, "--after", a.After)
		case a.First:
			args = append(args, "--first")
		default:
			args = append(args, "--last")
		}
	case "hold", "reject":
		args = append(args, "--reason="+a.Reason)
	case "move":
		args = append(args, a.Status)
		if a.Reason != "" {
			args = append(args, "--reason="+a.Reason)
		}
	}
	return args
}

// check validates an action against the board as it is now.
func (s *Service) check(a *Action) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.set.Kind != KindFolder || s.set.Command == "" {
		return refusal{409, "The board is watch-only: no board command is configured (board.command)."}
	}
	rules := map[string]func(*Action, Card, finder) error{
		"reorder": checkReorder, "hold": checkHold, "release": checkRelease, "move": checkMove, "reject": checkReject,
	}
	rule, known := rules[a.Action]
	if !known {
		return refusal{400, "The action must be reorder, hold, release, move or reject."}
	}
	project := a.Project
	find := func(id string) (Card, bool) {
		for _, c := range s.view.Cards {
			if sameCard(c.ID, id) && (project == "" || strings.EqualFold(c.Project, project)) {
				return c, true
			}
		}
		return Card{}, false
	}
	if !idRe.MatchString(a.Card) {
		return refusal{400, "That is not a card id."}
	}
	c, ok := find(a.Card)
	if !ok {
		return refusal{404, "The board does not hold the card " + a.Card + " (it may have just moved; the board is shown again)."}
	}
	a.Project, a.Card = c.Project, c.ID // the card as its file writes it
	project = c.Project
	return rule(a, c, find)
}

// finder looks up a card of the project an action is about.
type finder func(id string) (Card, bool)

// checkReorder: a card of To do to one place among the others.
func checkReorder(a *Action, c Card, find finder) error {
	if c.Status != StatusTodo {
		return refusal{409, a.Card + " is not in To do, so it cannot be reordered."}
	}
	places := 0
	for _, set := range []bool{a.Before != "", a.After != "", a.First, a.Last} {
		if set {
			places++
		}
	}
	if places != 1 {
		return refusal{400, "A reorder names exactly one place: before a card, after a card, first or last."}
	}
	if c.Backlog {
		return refusal{409, a.Card + " is in the backlog, so it cannot be reordered in To do."}
	}
	for _, other := range []string{a.Before, a.After} {
		if other == "" {
			continue
		}
		o, ok := find(other)
		if !idRe.MatchString(other) || !ok || !sameColumn(c, o) {
			return refusal{400, "The place must be another card of the same To do column."}
		}
		if a.Before == other {
			a.Before = o.ID
		} else {
			a.After = o.ID
		}
	}
	return nil
}

// sameColumn reports whether o is another card of c's To do column.
func sameColumn(c, o Card) bool {
	return o.Status == StatusTodo && !o.Backlog && strings.EqualFold(o.Project, c.Project) && !sameCard(o.ID, c.ID)
}

// reasonText folds the reason into one line and refuses one that is too long.
func (a *Action) reasonText() error {
	a.Reason = oneLine(a.Reason)
	if utf8.RuneCountInString(a.Reason) > MaxHoldRunes {
		return refusal{400, fmt.Sprintf("The reason is longer than %d characters.", MaxHoldRunes)}
	}
	return nil
}

func checkHold(a *Action, c Card, _ finder) error {
	if why := WorkflowRefusal(c.Status, StatusOnHold); why != "" {
		return refusal{409, why}
	}
	if err := a.reasonText(); err != nil {
		return err
	}
	if a.Reason == "" {
		return refusal{400, "A hold needs a reason."}
	}
	return nil
}

func checkMove(a *Action, c Card, _ finder) error {
	if why := MoveRefusal(c, a.Status); why != "" {
		return refusal{409, why}
	}
	if err := a.reasonText(); err != nil {
		return err
	}
	if a.Status == StatusOnHold && a.Reason == "" {
		return refusal{400, "Putting a card on hold needs a reason."}
	}
	if a.Status != StatusOnHold && a.Status != StatusDone {
		a.Reason = ""
	}
	return nil
}

func checkRelease(a *Action, c Card, _ finder) error {
	if c.Status != StatusOnHold {
		return refusal{409, a.Card + " is not on hold."}
	}
	return nil
}

func checkReject(a *Action, c Card, _ finder) error {
	if c.Status == StatusDone {
		return refusal{409, "Done is final."}
	}
	if err := a.reasonText(); err != nil {
		return err
	}
	if a.Reason == "" {
		return refusal{400, "A rejection needs a reason."}
	}
	a.Status = ""
	return nil
}

// WorkflowRefusal is the owner's workflow for moving a card to another column:
// every change of status is allowed except To do to On hold, To do to Done, On
// hold to Done, and anything out of Done (done is final). It returns why a
// move is not allowed, "" when it is (or when the status is not a column).
func WorkflowRefusal(from, to string) string {
	switch to {
	case StatusTodo, StatusInProgress, StatusOnHold, StatusDone:
	default:
		return "That is not a column of the board."
	}
	switch {
	case from == StatusDone:
		return "Done is final."
	case from == to:
		return "The card is already there."
	case from == StatusTodo && (to == StatusOnHold || to == StatusDone):
		return "Put a To do card in progress first."
	case from == StatusOnHold && to == StatusDone:
		return "A card goes to Done only from In progress."
	}
	return ""
}

// MoveRefusal says why the card may not be moved to the column (or to the
// backlog), in the words of the board tool, "" when it may. The two moves
// of the backlog keep the status To do: "backlog" takes a card of To do (not
// code red, not there already) into it, "todo" takes a card out of it. A card
// in the backlog goes to no other column before it is out of it.
func MoveRefusal(c Card, to string) string {
	switch {
	case to == StatusBacklog:
		switch {
		case c.Status != StatusTodo:
			return c.ID + " is " + strings.ToLower(columnWords[c.Status]) + ": only a card in To do goes to the backlog."
		case c.CodeRed:
			return c.ID + " is code red: code red is always in To do, never in the backlog."
		case c.Backlog:
			return c.ID + " is already in the backlog."
		}
		return ""
	case c.Backlog && to == StatusTodo:
		return ""
	case c.Backlog:
		return c.ID + " is in the backlog: move it to To do first."
	}
	return WorkflowRefusal(c.Status, to)
}

// oneLine folds a typed reason into one line without control characters.
func oneLine(s string) string {
	s = strings.ToValidUTF8(s, "")
	s = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return ' '
		}
		return r
	}, s)
	return strings.Join(strings.Fields(s), " ")
}

// Run does an action through the board tool and returns the tool's answer
// and the HTTP status to give. One run at a time.
func (s *Service) Run(ctx context.Context, a Action) (Result, int) {
	if err := s.check(&a); err != nil {
		var r refusal
		if errors.As(err, &r) {
			return Result{Message: clean(r.msg, 400)}, r.status
		}
		return Result{Message: err.Error()}, 400
	}
	if !s.runMu.TryLock() {
		return Result{Message: "Another change is still running; try again in a moment."}, 409
	}
	defer s.runMu.Unlock()
	s.mu.Lock()
	command, dir := s.set.Command, s.set.Dir
	s.mu.Unlock()
	res := runTool(ctx, command, dir, Args(dir, a))
	s.poke() // look at the board at once: the tool wrote to it
	if res.OK {
		return res, 200
	}
	return res, 200 // the tool's refusal is an answer, not a failure of the request
}

var envKeep = []string{"PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "USER", "LOGNAME", "SystemRoot", "USERPROFILE", "APPDATA", "TEMP", "TMP"}

// runTool runs the board tool with an argument list (never a shell), a
// timeout and capped output, in a small environment, and words its answer.
func runTool(parent context.Context, command, dir string, args []string) Result {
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
		return Result{Message: fmt.Sprintf("The board tool did not answer within %d seconds, so nothing was changed that it did not finish.", int(RunTimeout/time.Second))}
	}
	if parent.Err() != nil {
		return Result{Message: "The request was cancelled."}
	}
	var ee *exec.ExitError
	started := err == nil || errors.As(err, &ee)
	if !started {
		return Result{Message: "The board tool could not be started (check board.command)."}
	}
	code := 0
	if ee != nil {
		code = ee.ExitCode()
	}
	msg, ok := answer(out.Bytes())
	switch {
	case msg == "" && code != 0:
		msg = firstLine(errb.Bytes())
		if msg == "" {
			msg = firstLine(out.Bytes())
		}
		if msg == "" {
			msg = fmt.Sprintf("The board tool refused (exit code %d).", code)
		}
	case msg == "" && code == 0:
		msg = "Done."
	}
	return Result{OK: code == 0 && ok, Message: clean(msg, 400)}
}

// answer reads the tool's JSON answer: {"ok": true|false, "error": "...",
// "message": "..."}. ok is false only when the tool said so; msg is its
// words.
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
	dec := json.NewDecoder(bytes.NewReader(b))
	if err := dec.Decode(&v); err != nil {
		return "", true
	}
	ok = v.OK == nil || *v.OK
	if e := flatten(v.Error); e != "" {
		return e, ok
	}
	return flatten(v.Message), ok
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

// IsWindows is for tests that need to skip.
var IsWindows = runtime.GOOS == "windows"

// Detail returns one card whole, read again from its file now (bounded and
// redacted). The path comes from the scan, never from the request.
func (s *Service) Detail(project, id string) (Detail, error) {
	s.mu.Lock()
	sc, demo, bots := s.sc, s.demo, s.set.Bots
	s.mu.Unlock()
	s.scanMu.Lock()
	defer s.scanMu.Unlock()
	switch {
	case demo != nil:
		return demo.detail(s.now(), project, id, bots)
	case sc == nil:
		return Detail{}, ErrNotFound
	}
	rel, ok := sc.paths[project+"/"+cardKey(id)]
	if !ok {
		return Detail{}, ErrNotFound
	}
	id = strings.TrimSuffix(rel[strings.LastIndexByte(rel, '/')+1:], ".md") // the card as its file names it
	c := sc.read(rel, project, id)
	if c.card == nil {
		return Detail{}, fmt.Errorf("the card cannot be read: %s", c.err)
	}
	if c.p == nil {
		return Detail{}, ErrNotFound
	}
	card := *c.card
	sc.decorate(&card, c.p, bots)
	d := Detail{Card: card, Words: c.p.words(), Sections: c.p.optional(), Summary: c.p.summary(), Criteria: c.p.criteria(),
		OutOfScope: c.p.items("scope"), Notes: c.p.items("notes"), Proof: c.p.items("proof"), Review: c.p.items("review"),
		History: c.p.items("history"), Moves: sc.eventsOf(id)}
	if d.Words == nil {
		d.Words = []Words{}
	}
	if d.Criteria == nil {
		d.Criteria = []Criterion{}
	}
	if len(d.Moves) > 100 {
		d.Moves = d.Moves[len(d.Moves)-100:]
	}
	return d, nil
}
