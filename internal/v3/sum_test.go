//go:build !windows

package v3

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"agentmonitor/internal/entities"
	"agentmonitor/internal/push"
)

// answerFile makes an asys whose answer is the content of a file the test
// rewrites.
func answerFile(t *testing.T, text string) (bin, path, argvLog string) {
	t.Helper()
	path = filepath.Join(t.TempDir(), "answer.json")
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
	bin, argvLog, _ = fakeAsys(t, "cat '"+path+"'")
	return bin, path, argvLog
}

func setAnswer(t *testing.T, path, text string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

// handClock is the service's clock moved by hand: the answer kept for a few
// seconds expires when a test says so, not when the machine is fast enough.
type handClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *handClock) Now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.now }

func (c *handClock) Add(d time.Duration) { c.mu.Lock(); c.now = c.now.Add(d); c.mu.Unlock() }

func newHandClock() *handClock {
	return &handClock{now: time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)}
}

// kept tells whether the service holds an answer (a reading has finished).
func kept(s *Service) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.cache) > 0
}

// changeAfterFirstReading waits for the first reading to finish, writes the
// new answer and moves the clock past the kept one, so the next reading
// is the one that sees the change.
func changeAfterFirstReading(t *testing.T, s *Service, clk *handClock, path, text string) {
	t.Helper()
	if !waitFor(30*time.Second, func() bool { return kept(s) }) {
		t.Fatal("the first reading did not finish")
	}
	setAnswer(t, path, text)
	clk.Add(pipelineTTL + time.Second)
}

// readAgain moves the clock past the kept answer and waits until a reading
// made after that has finished.
func readAgain(t *testing.T, s *Service, clk *handClock) {
	t.Helper()
	clk.Add(pipelineTTL + time.Second)
	at := clk.Now()
	if !waitFor(30*time.Second, func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		for _, c := range s.cache {
			if c.at.Equal(at) {
				return true
			}
		}
		return false
	}) {
		t.Fatal("the timer did not read again")
	}
}

const pipeA = `{"schema":1,"generated_at":"2026-12-20T10:00:00Z","fresh_s":1,"counts":{"active":1},"lanes":[{"id":"a","age_s":5}]}`

func TestPipelineSumIgnoresTheClocksOnly(t *testing.T) {
	bin, path, _ := answerFile(t, pipeA)
	s := New(liveOpts(bin))
	ctx := context.Background()
	base, err := s.PipelineSum(ctx)
	if err != nil || len(base) != 64 {
		t.Fatalf("sum %q, %v", base, err)
	}
	// Only the clocks move (the cache is dropped as a watched file would).
	setAnswer(t, path, strings.NewReplacer("10:00:00Z", "10:30:00Z", `"fresh_s":1`, `"fresh_s":99`, `"age_s":5`, `"age_s":605`).Replace(pipeA))
	s.Invalidate()
	if got, _ := s.PipelineSum(ctx); got != base {
		t.Error("the sum moved with the clocks")
	}
	setAnswer(t, path, strings.Replace(pipeA, `"active":1`, `"active":2`, 1))
	s.Invalidate()
	if got, _ := s.PipelineSum(ctx); got == base {
		t.Error("the sum did not move with the counts")
	}
}

func TestPipelineSumOffDemoAndErrors(t *testing.T) {
	ctx := context.Background()
	if got, err := New(Options{}).PipelineSum(ctx); got != "off" || err != nil {
		t.Errorf("without asys: %q %v", got, err)
	}
	later := time.Now()
	for _, now := range []func() time.Time{func() time.Time { return later }, func() time.Time { return later.Add(time.Hour) }} {
		s := New(Options{Demo: true, Now: now})
		a, err := s.PipelineSum(ctx)
		if err != nil || len(a) != 64 {
			t.Fatalf("demo sum %q %v", a, err)
		}
		if b, _ := s.PipelineSum(ctx); a != b {
			t.Error("the demo sum is not stable")
		}
	}
	bin, _, _ := fakeAsys(t, "echo 'the store is locked' >&2; exit 3")
	if got, err := New(liveOpts(bin)).PipelineSum(ctx); err == nil || got != "" {
		t.Errorf("a failing asys: %q %v", got, err)
	}
}

type events struct {
	mu sync.Mutex
	n  int
}

func (e *events) emit(ev string, v any) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if ev != "pipeline" || v != nil {
		panic("pipeline stamp expected")
	}
	e.n++
}

func (e *events) count() int { e.mu.Lock(); defer e.mu.Unlock(); return e.n }

func waitFor(d time.Duration, f func() bool) bool {
	end := time.Now().Add(d)
	for time.Now().Before(end) {
		if f() {
			return true
		}
		time.Sleep(10 * time.Millisecond)
	}
	return f()
}

// A watcher without files runs the timer: it sends a stamp when the sum
// changed, never for the first reading or for a clock.
func TestPipelineTimerSendsOnlyWhenTheSumChanged(t *testing.T) {
	bin, path, _ := answerFile(t, pipeA)
	clk := newHandClock()
	o := liveOpts(bin)
	o.Now = clk.Now
	s := New(o)
	s.askedAt.Store(time.Now().Add(time.Hour).UnixNano()) // a page asks
	e := &events{}
	stop := s.Pipeline().Every(5 * time.Millisecond).Start(e.emit)
	defer stop()
	// The first reading is done and the timer has gone round again.
	changeAfterFirstReading(t, s, clk, path, strings.Replace(pipeA, "10:00:00Z", "11:00:00Z", 1))
	readAgain(t, s, clk)
	if e.count() != 0 {
		t.Fatalf("%d events for the first reading or a clock", e.count())
	}
	setAnswer(t, path, strings.Replace(pipeA, `"active":1`, `"active":3`, 1))
	clk.Add(pipelineTTL + time.Second)
	if !waitFor(30*time.Second, func() bool { return e.count() == 1 }) { // a hang guard
		t.Fatalf("%d events after a change, want 1", e.count())
	}
}

// With files followed the timer does not run (no run of asys without a
// change); a change of a file drops the cached answer and sends the stamp.
func TestPipelineFilesReplaceTheTimerAndDropTheCache(t *testing.T) {
	bin, _, argvLog := answerFile(t, pipeA)
	s := New(liveOpts(bin))
	dir := t.TempDir()
	watched := filepath.Join(dir, "tasks.md")
	if err := os.WriteFile(watched, []byte("1"), 0o644); err != nil {
		t.Fatal(err)
	}
	var before int
	var mu sync.Mutex
	f := &push.Files{Paths: []string{watched}, Before: func() { mu.Lock(); before++; mu.Unlock() }}
	w := s.Pipeline().Every(20 * time.Millisecond).Files(f)
	if f.Event != "pipeline" {
		t.Fatalf("the files' event is %q", f.Event)
	}
	e := &events{}
	stop := w.Start(e.emit)
	defer stop()
	if !f.Live() {
		t.Skip("no file-change notices here")
	}
	time.Sleep(200 * time.Millisecond)
	if n := len(runs(t, argvLog)); n != 0 {
		t.Fatalf("asys ran %d times while the files were followed and nothing changed", n)
	}
	// Fill the cache, then change the file: the next sum runs asys again.
	if _, err := s.PipelineSum(context.Background()); err != nil {
		t.Fatal(err)
	}
	filled := len(runs(t, argvLog))
	if err := os.WriteFile(watched, []byte("2"), 0o644); err != nil {
		t.Fatal(err)
	}
	if !waitFor(30*time.Second, func() bool { return e.count() == 1 }) {
		t.Fatalf("%d events after a file change", e.count())
	}
	mu.Lock()
	if before != 1 {
		t.Errorf("the previous Before ran %d times", before)
	}
	mu.Unlock()
	if _, err := s.PipelineSum(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := len(runs(t, argvLog)); got != filled+1 {
		t.Errorf("asys ran %d times, want %d: the cached answer was not dropped", got, filled+1)
	}
}

// When the files cannot be followed (Live is false) the timer is the
// fallback and the files' stop function is still called.
func TestPipelineFallsBackToTheTimerWhenFilesAreNotLive(t *testing.T) {
	bin, path, _ := answerFile(t, pipeA)
	clk := newHandClock()
	o := liveOpts(bin)
	o.Now = clk.Now
	s := New(o)
	s.askedAt.Store(time.Now().Add(time.Hour).UnixNano())
	// A budget of nothing: every folder is only polled, so Live stays false.
	f := &push.Files{Paths: []string{path}, Budget: push.NewBudget(0), Poll: time.Hour}
	e := &events{}
	stop := s.Pipeline().Every(5 * time.Millisecond).Files(f).Start(e.emit)
	defer stop()
	if f.Live() {
		t.Fatal("Live with a budget of nothing")
	}
	changeAfterFirstReading(t, s, clk, path, strings.Replace(pipeA, `"active":1`, `"active":9`, 1))
	if !waitFor(30*time.Second, func() bool { return e.count() >= 1 }) {
		t.Fatal("the timer fallback did not see the change")
	}
}

// A change made while nobody asks is told as soon as somebody asks again: a
// slow answer can leave a page that shows the pipeline without a request for
// longer than openFor.
func TestPipelineTimerTellsAChangeMadeWhileNobodyAsked(t *testing.T) {
	bin, path, _ := answerFile(t, pipeA)
	s := New(liveOpts(bin))
	ask := func() { s.askedAt.Store(time.Now().Add(time.Hour).UnixNano()) }
	ask()
	first := make(chan struct{}, 1)
	e := &events{}
	w := s.Pipeline().Every(5 * time.Millisecond).OnEntities(func([]string, map[entities.Key]entities.Item) {
		select {
		case first <- struct{}{}:
		default:
		}
	})
	stop := w.Start(e.emit)
	defer stop()
	select {
	case <-first:
	case <-time.After(30 * time.Second):
		t.Fatal("no first reading")
	}
	s.askedAt.Store(0)
	time.Sleep(200 * time.Millisecond) // the timer finds the gate closed
	setAnswer(t, path, strings.Replace(pipeA, `"active":1`, `"active":3`, 1))
	s.Invalidate()
	ask()
	if !waitFor(30*time.Second, func() bool { return e.count() == 1 }) {
		t.Fatalf("%d events after a change, want 1", e.count())
	}
}

func TestPipelineTimerRunsNothingUnasked(t *testing.T) {
	s := New(liveOpts("/no/such/asys"))
	w := s.Pipeline()
	if w.open() {
		t.Error("open with no request")
	}
	s.askedAt.Store(time.Now().UnixNano())
	if !w.open() {
		t.Error("closed just after a request")
	}
	s.askedAt.Store(time.Now().Add(-openFor).UnixNano())
	if w.open() {
		t.Error("still open long after the request")
	}
}
