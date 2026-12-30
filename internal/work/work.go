// Package work is the work feed of the agent system. It reads the
// agent system's state snapshot (schema 1, the output of `asys status
// --json`) either by running a configured command or by reading a
// configured file, keeps the last good one with the time it was read and the
// last error, serves it at GET /api/work, and carries the owner's answer to
// a question back to the system (POST /api/work/answer, see answer.go).
//
// It reads only while somebody looks: from when a stream opens until the last
// one closes (Start), and once for a request that comes without a stream.
// Without a configured command or file it serves an invented demo snapshot
// (demo.go).
package work

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"agentmonitor/internal/latest"
	"agentmonitor/internal/redact"
	"agentmonitor/internal/runlimit"
)

// SchemaVersion is the only snapshot schema this program reads.
const SchemaVersion = 1

// Limits and defaults.
const (
	DefaultInterval = 5 * time.Second
	DefaultTimeout  = 10 * time.Second
	DefaultFilePoll = time.Second
	// MaxSnapshotBytes bounds a snapshot (command output or file).
	MaxSnapshotBytes = 8 << 20
	firstWait        = 3 * time.Second
)

// Source kinds, as served in the "source" field.
const (
	SourceDemo    = "demo"
	SourceCommand = "command"
	SourceFile    = "file"
	// SourceOff: a live setup with no work.command or work.file.
	SourceOff = "off"
)

// Options configure a Service.
type Options struct {
	// Command is the argument list whose output is the snapshot; File is a
	// file that holds it. Both empty: the demo snapshot when Demo is set,
	// else no feed ("off").
	Command []string
	File    string
	// Demo: the monitor runs on its invented data, so the feed may too.
	Demo bool
	// Interval between readings while somebody looks (default 5 s); Timeout
	// of one run of Command (default 10 s).
	Interval, Timeout time.Duration
	// AnswerCommand is the argument template of the owner's answer (see
	// config.DefaultWorkAnswer). Empty in demo mode: answers are simulated.
	AnswerCommand []string
	// AnswerTimeout bounds one run of the answer command (default 20 s).
	AnswerTimeout time.Duration
	// FilePoll: how often a file is looked at for a change between two
	// readings (default one second).
	FilePoll time.Duration
	// Env is the environment of the commands run (nil: a small one built
	// from this process's, see CommandEnv).
	Env []string
	// Log receives the problems of the feed (it should redact).
	Log *log.Logger
	// Now is the clock (default time.Now).
	Now func() time.Time
	// Covered, when set, tells that file watches follow what Command reads.
	Covered func() bool
	// OnCard is called after a reading that changed what is said about the
	// feed itself: its error, whether file watches set its interval, or that
	// there is a reading at all.
	OnCard func()
	// OnCheck is called after every reading that worked; changed says that it
	// read something else than the one before (the first one does).
	OnCheck func(changed bool)
}

// Service is the work feed.
type Service struct {
	o    Options
	kind string
	read func(ctx context.Context) ([]byte, error)
	// command is one run of the work command (a test puts a stand-in here).
	command func(ctx context.Context) ([]byte, error)

	order  latest.Order // of the readings
	mu     sync.Mutex
	snap   map[string]json.RawMessage // the last good snapshot, redacted
	genAt  time.Time                  // its generated_at (zero: unknown)
	readAt time.Time                  // when it was read
	errMsg string                     // the last reading's error, "" after a good one
	reads  int                        // attempts so far
	done   chan struct{}              // closed (and replaced) after each attempt

	last    string        // fingerprint of the last reading
	content string        // fingerprint of the last reading that worked
	changes uint64        // readings that differed from the one before
	card    string        // see Options.OnCard
	step    time.Duration // see toldLocked
	// readFor are the questions of the diagram the feed was read again for, and
	// drawn those of the diagram's last reading (see Asked).
	readFor map[question]bool
	drawn   map[question]bool
	opened  int // reads when the stream opened

	running atomic.Bool // Run is looping
	open    atomic.Bool // a stream is held (Start)
	force   atomic.Bool // something changed: read again, if a stream is held
	asked   atomic.Bool // a request without a stream: read once

	key       atomic.Pointer[[]string] // see ShareKey
	changedAt atomic.Int64             // the last change known of (unix nanoseconds)
	took      atomic.Int64             // how long the run that answered the last reading took
	poke      chan struct{}

	runMu sync.Mutex // one answer at a time
	// The readings that judging an option asks for (see judge): one at a time,
	// their count, and when the last one began (under judgeMu).
	judgeMu  sync.Mutex
	judged   atomic.Uint64
	judgedAt time.Time
	came     atomic.Uint64 // requests that have noted the count and want the lock
	demo     *demoState
}

// New prepares the feed; Run starts it.
func New(o Options) *Service {
	if o.Interval <= 0 {
		o.Interval = DefaultInterval
	}
	if o.Timeout <= 0 {
		o.Timeout = DefaultTimeout
	}
	if o.FilePoll <= 0 {
		o.FilePoll = DefaultFilePoll
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Log == nil {
		o.Log = log.New(io.Discard, "", 0)
	}
	if o.Env == nil {
		o.Env = CommandEnv()
	}
	s := &Service{o: o, done: make(chan struct{}), poke: make(chan struct{}, 1)}
	switch {
	case len(o.Command) > 0:
		s.kind = SourceCommand
		s.command = func(ctx context.Context) ([]byte, error) {
			return runCommand(ctx, o.Command, o.Timeout, o.Env)
		}
		s.read = func(ctx context.Context) ([]byte, error) {
			key := s.key.Load()
			if key == nil {
				own := append([]string{"work"}, o.Command...)
				key = &own
			}
			wait := runlimit.First(ctx)            // every page shows the feed
			if at := s.changedAt.Load(); at != 0 { // a run that saw the last change will do
				wait = runlimit.Since(wait, time.Unix(0, at))
			}
			// The run may be one another part of the program started.
			var began atomic.Pointer[time.Time] // atomic: it may be told after we left
			wait = runlimit.OnStart(wait, func(at time.Time) { began.Store(&at) })
			out, err := runlimit.Do(wait, runlimit.Key(o.Env, *key...), 0, func() ([]byte, error) {
				return s.command(context.WithoutCancel(ctx))
			})
			if at := began.Load(); at != nil && ctx.Err() == nil {
				s.took.Store(int64(time.Since(*at)))
			}
			return out, err
		}
	case o.File != "":
		s.kind = SourceFile
		s.read = func(context.Context) ([]byte, error) { return readFile(o.File) }
	case !o.Demo:
		s.kind = SourceOff
		s.read = func(context.Context) ([]byte, error) {
			return nil, errors.New("no work feed is set up: set work.command or work.file in the configuration")
		}
	default:
		s.kind = SourceDemo
		s.demo = newDemoState(o.Now())
		s.read = func(context.Context) ([]byte, error) { return s.demo.snapshot(o.Now()) }
	}
	return s
}

// ShareKey names the question the command answers, for runlimit: another part
// of the program that asks it shares the runs. Without it the runs are the
// feed's own.
func (s *Service) ShareKey(key []string) { s.key.Store(&key) }

// Kind is "demo", "command", "file" or "off".
func (s *Service) Kind() string { return s.kind }

// Interval is the time between readings.
func (s *Service) Interval() time.Duration { return s.o.Interval }

// envKeep is what the commands inherit: enough to find the program and the
// agent system's own home, nothing else.
var envKeep = []string{"PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "USER", "LOGNAME", "ASYS_HOME"}

// CommandEnv is the small environment the feed's commands run in.
func CommandEnv() []string {
	var env []string
	for _, k := range envKeep {
		if v, ok := os.LookupEnv(k); ok {
			env = append(env, k+"="+v)
		}
	}
	return env
}

// capped keeps at most max bytes and remembers that more came.
type capped struct {
	buf  bytes.Buffer
	max  int
	over bool
}

func (c *capped) Write(p []byte) (int, error) {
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

// runCommand runs argv (never through a shell) and returns its output.
func runCommand(parent context.Context, argv []string, timeout time.Duration, env []string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Env = env
	cmd.Dir = os.TempDir()
	out, errb := &capped{max: MaxSnapshotBytes}, &capped{max: 4096}
	cmd.Stdout, cmd.Stderr = out, errb
	cmd.WaitDelay = 2 * time.Second
	err := cmd.Run()
	if ctx.Err() == context.DeadlineExceeded {
		return nil, fmt.Errorf("the command did not answer within %s", timeout)
	}
	if parent.Err() != nil {
		return nil, parent.Err()
	}
	var ee *exec.ExitError
	if err != nil && !errors.As(err, &ee) {
		return nil, fmt.Errorf("the command could not be started: %s", redact.Line(err.Error(), 200))
	}
	if ee != nil {
		msg := firstLine(errb.buf.Bytes())
		if msg == "" {
			msg = "no message"
		}
		return nil, fmt.Errorf("the command exited with code %d: %s", ee.ExitCode(), msg)
	}
	if out.over {
		return nil, fmt.Errorf("the command printed more than %d MB", MaxSnapshotBytes>>20)
	}
	return out.buf.Bytes(), nil
}

// readFile reads the snapshot file (a regular file, size limited).
func readFile(path string) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, fmt.Errorf("the snapshot file cannot be read: %s", redact.Line(err.Error(), 200))
	}
	defer func() { _ = f.Close() }()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		return nil, errors.New("the snapshot file is not a regular file")
	}
	b, err := io.ReadAll(io.LimitReader(f, MaxSnapshotBytes+1))
	if err != nil {
		return nil, fmt.Errorf("the snapshot file cannot be read: %s", redact.Line(err.Error(), 200))
	}
	if len(b) > MaxSnapshotBytes {
		return nil, fmt.Errorf("the snapshot file is larger than %d MB", MaxSnapshotBytes>>20)
	}
	return b, nil
}

// fileSig tells whether the file changed (size and modification time).
func fileSig(path string) string {
	st, err := os.Stat(path)
	if err != nil {
		return "missing"
	}
	return fmt.Sprintf("%d/%d", st.Size(), st.ModTime().UnixNano())
}

// ErrSchema is wrapped by the error for a snapshot of another schema.
var ErrSchema = errors.New("unsupported snapshot schema")

var sha40 = regexp.MustCompile(`\b[0-9a-f]{40}\b`)

// redactText cleans one string of the snapshot; a full git commit hash is
// not a secret here and stays (the redaction policy would mask it).
func redactText(s string) string {
	locs := sha40.FindAllStringIndex(s, -1)
	if len(locs) == 0 {
		return redact.String(s)
	}
	var b strings.Builder
	prev := 0
	for _, l := range locs {
		b.WriteString(redact.String(s[prev:l[0]]))
		b.WriteString(s[l[0]:l[1]])
		prev = l[1]
	}
	b.WriteString(redact.String(s[prev:]))
	return b.String()
}

func redactValue(v any) any {
	switch x := v.(type) {
	case string:
		return redactText(x)
	case []any:
		for i := range x {
			x[i] = redactValue(x[i])
		}
	case map[string]any:
		for k := range x {
			x[k] = redactValue(x[k])
		}
		redact.Keys(x, redactText)
	}
	return v
}

// Parse checks a snapshot: one JSON object whose "schema" is 1. It returns
// the object with every text and name passed through the redaction step, and
// its generated_at (zero when missing or not a time).
func Parse(data []byte) (map[string]json.RawMessage, time.Time, error) {
	data = bytes.TrimPrefix(bytes.TrimSpace(data), []byte("\xef\xbb\xbf"))
	if len(data) == 0 {
		return nil, time.Time{}, errors.New("the snapshot is empty")
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var top any
	if err := dec.Decode(&top); err != nil {
		return nil, time.Time{}, fmt.Errorf("the snapshot is not valid JSON: %s", redact.Line(err.Error(), 160))
	}
	if dec.More() {
		return nil, time.Time{}, errors.New("the snapshot is not valid JSON: text after the document")
	}
	obj, ok := top.(map[string]any)
	if !ok {
		return nil, time.Time{}, errors.New("the snapshot must be a JSON object")
	}
	sv, ok := obj["schema"]
	if !ok {
		return nil, time.Time{}, fmt.Errorf("%w: the snapshot has no \"schema\" field (this monitor reads schema %d)", ErrSchema, SchemaVersion)
	}
	if n, isNum := sv.(json.Number); !isNum || n.String() != fmt.Sprint(SchemaVersion) {
		return nil, time.Time{}, fmt.Errorf("%w %s: this monitor reads schema %d only", ErrSchema, redact.Line(fmt.Sprint(sv), 40), SchemaVersion)
	}
	redactValue(obj)
	out := make(map[string]json.RawMessage, len(obj))
	for k, v := range obj {
		b, err := json.Marshal(v)
		if err != nil {
			return nil, time.Time{}, fmt.Errorf("the snapshot cannot be used: %s", redact.Line(err.Error(), 160))
		}
		out[k] = b
	}
	var gen time.Time
	if g, ok := obj["generated_at"].(string); ok {
		gen, _ = time.Parse(time.RFC3339, g)
	}
	return out, gen, nil
}

// Refresh takes one reading now.
func (s *Service) Refresh(ctx context.Context) {
	n := s.order.Begin()
	data, err := s.read(ctx)
	var snap map[string]json.RawMessage
	var gen time.Time
	if err == nil {
		snap, gen, err = Parse(data)
	}
	if err != nil && ctx.Err() != nil {
		return // the program is stopping
	}
	s.order.Keep(n, func() { s.keep(snap, gen, err) })
}

// keep stores the result of a reading.
func (s *Service) keep(snap map[string]json.RawMessage, gen time.Time, err error) {
	now := s.o.Now()
	s.mu.Lock()
	if err != nil {
		snap = s.snap // the last good one stays
	}
	s.mu.Unlock()
	msg := ""
	if err != nil {
		msg = redact.Line(err.Error(), 400)
	}
	sum := fingerprint(snap, msg) // outside the lock; readings are kept one at a time
	moved := false
	defer func() { // after the unlock: the new state is what is asked for
		if moved && s.o.OnCard != nil {
			s.o.OnCard()
		}
	}()
	s.mu.Lock()
	defer s.mu.Unlock()
	defer func() {
		// Not Every() itself: what it measures moves with each run.
		card := fmt.Sprint(s.errMsg, "\x00", s.watched(), s.readAt.IsZero(), s.toldLocked())
		moved, s.card = card != s.card, card
	}()
	if sum != s.last {
		s.last = sum
		s.changes++
	}
	s.reads++
	if err != nil {
		if msg != s.errMsg {
			s.o.Log.Printf("work feed: %s", msg)
		}
		s.errMsg = msg
	} else {
		s.snap, s.genAt, s.readAt, s.errMsg = snap, gen, now, ""
		// Without an error the sum is the content alone (clocks aside), so an
		// error in between does not count as a change of it.
		changed := sum != s.content
		s.content = sum
		if s.o.OnCheck != nil {
			s.o.OnCheck(changed)
		}
	}
	close(s.done) // wakes the requests that wait for this reading
	s.done = make(chan struct{})
}

// Changed says that a file the command reads changed at the time at. While a
// stream is held it is read again, by a reading that starts after the change.
func (s *Service) Changed(at time.Time) {
	if at.IsZero() {
		at = time.Now()
	}
	for n := at.UnixNano(); ; { // never back: two may tell of changes
		old := s.changedAt.Load()
		if n <= old || s.changedAt.CompareAndSwap(old, n) {
			break
		}
	}
	s.wake()
}

// Poke makes the loop read again at once (after an answer, for instance).
func (s *Service) Poke() { s.Changed(time.Now()) }

func (s *Service) wake() {
	s.force.Store(true)
	s.nudge()
}

func (s *Service) nudge() {
	select {
	case s.poke <- struct{}{}:
	default:
	}
}

// SafetyEvery is how often, at the least, the command runs while file watches
// follow what it reads and a stream is held. A change of a file makes it run at
// once; this is for what no watch tells: what moves with the clock, or in a
// reviewed repository. A slow command runs less often, at most a tenth of the
// time.
const SafetyEvery = 5 * time.Second

// Every is the time between two readings that nothing asked for.
func (s *Service) Every() time.Duration {
	if s.watched() {
		return max(SafetyEvery, 10*time.Duration(s.took.Load()))
	}
	return s.o.Interval
}

// toldLocked is Every() as the pages are told it. While watched it goes in
// whole steps of SafetyEvery, up at once and down only when a run is a second
// clear of the step below, so that runs that vary a little tell nothing.
func (s *Service) toldLocked() time.Duration {
	if !s.watched() {
		s.step = 0
		return s.o.Interval
	}
	need := 10 * time.Duration(s.took.Load())
	next := max(SafetyEvery, (need + SafetyEvery - 1).Truncate(SafetyEvery))
	if next > s.step || need <= next-time.Second {
		s.step = next
	}
	return s.step
}

// watched tells that file watches follow what the command reads.
func (s *Service) watched() bool {
	return s.kind == SourceCommand && s.o.Covered != nil && s.o.Covered()
}

// Run is the loop; it returns when ctx ends. It reads only while a stream is
// held or a request waits (see the package comment).
func (s *Service) Run(ctx context.Context) {
	s.running.Store(true)
	defer s.running.Store(false)
	var last time.Time
	var sig string
	for {
		open := s.open.Load()
		if s.due(open, last, sig) {
			if s.kind == SourceFile {
				sig = fileSig(s.o.File)
			}
			s.Refresh(ctx)
			last = s.o.Now()
		}
		if !open {
			last = time.Time{}
		}
		if !s.sleep(ctx, open, last) {
			return
		}
	}
}

// due says whether the loop has to read now, and takes up what was asked for.
// last is the reading before (zero: none since the stream opened), sig the
// file's state at it.
func (s *Service) due(open bool, last time.Time, sig string) bool {
	asked, forced := s.asked.Swap(false), s.force.Swap(false)
	every := s.Every()
	if asked || open && (forced || last.IsZero() || s.o.Now().Sub(last) >= every) {
		return true
	}
	return open && s.kind == SourceFile && fileSig(s.o.File) != sig
}

// sleep waits for a poke or, while a stream is held, for the next reading's
// time; false says that ctx ended.
func (s *Service) sleep(ctx context.Context, open bool, last time.Time) bool {
	var tick <-chan time.Time
	if open {
		// Due one Every() after the last reading, which that reading has
		// just set: not a full step from here.
		step := s.Every() - s.o.Now().Sub(last)
		if s.kind == SourceFile {
			step = min(step, s.o.FilePoll)
		}
		timer := time.NewTimer(step)
		defer timer.Stop()
		tick = timer.C
	}
	select {
	case <-ctx.Done():
		return false
	case <-s.poke:
	case <-tick:
	}
	return true
}

// View is the feed as GET /api/work serves it.
type View map[string]json.RawMessage

// View returns the snapshot's fields with the feed's own:
//
//	source           "demo", "command", "file" or "off" (nothing configured)
//	interval_s       seconds between readings (in steps of 5 while watched)
//	fresh_s          seconds since the last good reading (null: none yet)
//	generated_age_s  seconds since the snapshot's own generated_at (null: unknown)
//	error            the last reading's error, "" after a good one
//
// Without a good snapshot only these fields are present (no "schema").
//
//	answer_words     whether the answer command takes the owner's words
//	                 ({words} in work.answer_command); without it they are dropped
//
// With a stream held the feed is kept current, so the view is what is held;
// without one the request has it read once. Either way, when nothing was read
// since the stream opened, or without a stream, the request waits (at most
// three seconds) for a reading instead of returning an old snapshot as if it
// were current.
func (s *Service) View(ctx context.Context) View {
	s.mu.Lock()
	reads, done, opened := s.reads, s.done, s.opened
	s.mu.Unlock()
	open := s.open.Load()
	if !open {
		s.asked.Store(true)
		s.nudge()
	}
	if reads == 0 || s.running.Load() && (!open || reads == opened) {
		select {
		case <-done:
		case <-time.After(firstWait):
		case <-ctx.Done():
		}
	}
	return s.view()
}

// view is what is held now. It asks for nothing.
func (s *Service) view() View {
	s.mu.Lock()
	defer s.mu.Unlock()
	v := View{}
	for k, raw := range s.snap {
		v[k] = raw
	}
	num := func(n int64) json.RawMessage { return json.RawMessage(fmt.Sprint(n)) }
	str := func(x string) json.RawMessage { b, _ := json.Marshal(x); return b }
	now := s.o.Now()
	v["source"] = str(s.kind)
	v["interval_s"] = num(int64(s.toldLocked() / time.Second))
	v["error"] = str(s.errMsg)
	v["answer_words"] = json.RawMessage(fmt.Sprint(s.acceptsWords()))
	v["fresh_s"] = json.RawMessage("null")
	v["generated_age_s"] = json.RawMessage("null")
	if !s.readAt.IsZero() {
		v["fresh_s"] = num(max(0, int64(now.Sub(s.readAt)/time.Second)))
		if !s.genAt.IsZero() {
			v["generated_age_s"] = num(max(0, int64(now.Sub(s.genAt)/time.Second)))
		}
	}
	return v
}

// listedQuestion is a question as a snapshot lists it.
type listedQuestion struct {
	Task     string `json:"task"`
	Question any    `json:"question"`
	Options  any    `json:"options"`
	Since    any    `json:"since"`
}

// listed are the questions of the last snapshot, in its order.
func (s *Service) listed() (out []listedQuestion) {
	s.mu.Lock()
	raw := s.snap["needs_owner"]
	s.mu.Unlock()
	var list []json.RawMessage
	if json.Unmarshal(raw, &list) != nil {
		return nil
	}
	// Written by hand, so read one by one: an entry or an option of another
	// kind costs no other question the check of its answer.
	for _, e := range list {
		var n listedQuestion
		if json.Unmarshal(e, &n) == nil {
			out = append(out, n)
		}
	}
	return out
}

// needsOwner returns the options the last snapshot offers for a question of a
// task that needs the owner: the one in these words, or with question "" the
// task's first (found false when the snapshot does not list it).
func (s *Service) needsOwner(task, question string) (options []string, found bool) {
	for _, n := range s.listed() {
		if n.Task == task && (question == "" || n.Question == question) {
			return optionWords(n.Options), true
		}
	}
	return nil, false
}

// optionWords are the options as the page says them (web/v3/shapes.js): a text,
// a number or a yes or no; anything else is none.
func optionWords(v any) (words []string) {
	list, _ := v.([]any)
	for _, o := range list {
		switch x := o.(type) {
		case string:
			words = append(words, x)
		case float64:
			// JSON spells a number as the page does, but for the sign of a zero.
			n, _ := json.Marshal(x + 0)
			words = append(words, string(n))
		case bool:
			words = append(words, strconv.FormatBool(x))
		}
	}
	return words
}
