package work

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestClockKeyNamesOnlyTheFieldsThatFollowTheClock(t *testing.T) {
	for _, k := range []string{"generated_at", "fresh_s", "age_s", "log_age_s", "now"} {
		if !ClockKey(k) {
			t.Errorf("%q follows the clock", k)
		}
	}
	for _, k := range []string{"counts", "age", "ages", "planned", "age_s_x", ""} {
		if ClockKey(k) {
			t.Errorf("%q does not follow the clock", k)
		}
	}
}

func TestDropClocksRemovesThemEverywhereInPlace(t *testing.T) {
	var doc any
	in := `{"generated_at":"x","counts":{"planned":1,"fresh_s":3},
		"jobs":[{"id":"a","age_s":9,"state":"run"},{"id":"b","now":1}],"keep":[1,"two",null]}`
	if err := json.Unmarshal([]byte(in), &doc); err != nil {
		t.Fatal(err)
	}
	got := DropClocks(doc)
	var want any
	if err := json.Unmarshal([]byte(`{"counts":{"planned":1},"jobs":[{"id":"a","state":"run"},{"id":"b"}],"keep":[1,"two",null]}`), &want); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v\nwant %v", got, want)
	}
	if !reflect.DeepEqual(doc, want) {
		t.Error("the value was not changed in place")
	}
	if DropClocks("text") != "text" || DropClocks(nil) != nil {
		t.Error("a value that is no object or list stays as it is")
	}
}

// feedFile is a feed whose command prints a file, so a test changes the
// answer by writing it.
func feedFile(t *testing.T) (*Service, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "feed.json")
	writeFile(t, path, tiny)
	tool := fakeTool(t, "status", "cat '"+path+"'")
	return New(Options{Command: []string{tool}, Interval: 20 * time.Millisecond}), path
}

func readOnce(t *testing.T, s *Service) {
	t.Helper()
	s.Refresh(context.Background())
}

func TestSumMovesWithWhatThePageShowsAndNotWithTheClock(t *testing.T) {
	s, path := feedFile(t)
	readOnce(t, s)
	base := s.sum()
	if base == "" {
		t.Fatal("no sum")
	}
	// Only the clocks move.
	writeFile(t, path, strings.Replace(tiny, "10:00:00Z", "10:05:00Z", 1))
	readOnce(t, s)
	if s.sum() != base {
		t.Error("the sum moved with generated_at")
	}
	// What the page shows moves.
	writeFile(t, path, strings.Replace(tiny, `"planned":0`, `"planned":4`, 1))
	readOnce(t, s)
	changed := s.sum()
	if changed == base {
		t.Error("the sum did not move with the counts")
	}
	// An error is shown too.
	writeFile(t, path, "{ broken")
	readOnce(t, s)
	if s.sum() == changed {
		t.Error("the sum did not move with the error")
	}
}

type pushed struct {
	mu   sync.Mutex
	list []json.RawMessage
	kind []bool // true: the event carried the feed
}

func (p *pushed) emit(event string, v any) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if event != "work" {
		panic("event " + event)
	}
	raw, carried := v.(json.RawMessage)
	p.list = append(p.list, raw)
	p.kind = append(p.kind, carried)
}

func (p *pushed) count() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return len(p.list)
}

func (p *pushed) last() (json.RawMessage, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.list[len(p.list)-1], p.kind[len(p.kind)-1]
}

// The loop sends the feed itself when what the page shows changed, and
// nothing when only the clocks moved.
func TestStartSendsTheFeedOnlyWhenItChanged(t *testing.T) {
	s, path := feedFile(t)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()
	p := &pushed{}
	stop := s.Start(p.emit)
	defer stop()
	s.View(context.Background()) // a page asks for the feed

	// The first reading is sent once.
	waitBaseline(t, s)
	if !eventually(5*time.Second, func() bool { return p.count() == 1 }) {
		t.Fatalf("%d events for the first reading", p.count())
	}
	// Only a clock moves: still nothing, over several readings.
	writeFile(t, path, strings.Replace(tiny, "10:00:00Z", "10:09:00Z", 1))
	s.Poke()
	time.Sleep(200 * time.Millisecond)
	if p.count() != 1 {
		r, _ := p.last()
		t.Fatalf("%d events after a clock moved: %s", p.count(), r)
	}
	n := changeUntilSent(t, s, path, p, func(i int) string {
		return strings.Replace(tiny, `"planned":0`, `"planned":`+strconv.Itoa(7+i), 1)
	})
	if p.count() != 2 {
		t.Fatalf("%d events after a change, want 2", p.count())
	}
	raw, carried := p.last()
	if !carried || !strings.Contains(string(raw), `"planned":`+strconv.Itoa(7+n)) {
		t.Errorf("the event did not carry the feed: %v %s", carried, raw)
	}
	time.Sleep(150 * time.Millisecond)
	if p.count() != 2 {
		t.Errorf("%d events after one change", p.count())
	}
}

// A feed over MaxPushBytes is not sent whole: the event is a stamp (no
// payload) and the page fetches /api/work.
func TestStartSendsAStampForALargeFeed(t *testing.T) {
	s, path := feedFile(t)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()
	p := &pushed{}
	stop := s.Start(p.emit)
	defer stop()
	s.View(context.Background())
	waitBaseline(t, s)

	changeUntilSent(t, s, path, p, func(i int) string {
		return strings.Replace(tiny, `"needs_owner":[]`, `"needs_owner":[],"note":"`+strings.Repeat("x", MaxPushBytes)+strconv.Itoa(i)+`"`, 1)
	})
	if _, carried := p.last(); carried {
		t.Error("a feed over MaxPushBytes was sent whole")
	}
	if !strings.Contains(string(mustView(t, s)["note"]), "xxx") {
		t.Error("the large feed is not served by View")
	}
}

// changeUntilSent changes the feed (a new content on every try, written
// whole) until the loop of Start sends an event, and returns the number of
// the try that did. The loop takes the first feed it looks at as its
// baseline, and under load that can be the changed one: the next try is then
// a change against it. It gives up after 30 s.
func changeUntilSent(t *testing.T, s *Service, path string, p *pushed, content func(i int) string) int {
	t.Helper()
	before := p.count()
	end := time.Now().Add(30 * time.Second)
	for i := 0; time.Now().Before(end); i++ {
		tmp := path + ".tmp"
		writeFile(t, tmp, content(i))
		if err := os.Rename(tmp, path); err != nil {
			t.Fatal(err)
		}
		s.Poke()
		if eventually(2*time.Second, func() bool { return p.count() > before }) {
			return i
		}
	}
	t.Fatalf("no event after changing the feed: %s", mustView(t, s)["error"])
	return -1
}

// waitBaseline waits until the first reading is done and the loop of Start
// has looked at it (starting a command can take a while).
func waitBaseline(t *testing.T, s *Service) {
	t.Helper()
	if !eventually(5*time.Second, func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.reads > 0
	}) {
		t.Fatal("no first reading")
	}
	time.Sleep(100 * time.Millisecond)
}

func mustView(t *testing.T, s *Service) View {
	t.Helper()
	return s.View(context.Background())
}

// Stop ends the loop and may be called while no reading is waiting.
func TestStartStopsCleanly(t *testing.T) {
	s, _ := feedFile(t)
	stop := s.Start(func(string, any) {})
	stop()
}

// A command runs while a stream is held: every change is read and sent. With
// no stream nothing runs, not after a push either, until a request asks, and
// that request gets a reading of its own.
func TestAChangeIsReadExactlyWhileAStreamIsHeld(t *testing.T) {
	dir := t.TempDir()
	cmd := filepath.Join(dir, "feed")
	writeFile(t, cmd, "#!/bin/sh\nd=\"$(dirname \"$0\")\"\necho x >> \"$d/runs\"\necho \"{\\\"schema\\\":1,\\\"n\\\":$(wc -l < \"$d/runs\" | tr -d ' ')}\"\n")
	if err := os.Chmod(cmd, 0o755); err != nil {
		t.Fatal(err)
	}
	runs := func() int {
		b, _ := os.ReadFile(filepath.Join(dir, "runs"))
		return strings.Count(string(b), "\n")
	}
	s := New(Options{Command: []string{cmd}, Interval: time.Hour})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()
	s.Changed(time.Now())
	time.Sleep(200 * time.Millisecond)
	if n := runs(); n != 0 {
		t.Fatalf("%d runs with no stream and no request", n)
	}
	p := &pushed{}
	stop := s.Start(p.emit)
	for i := 1; i <= 3; i++ {
		if !eventually(10*time.Second, func() bool { return p.count() == i }) {
			t.Fatalf("%d events, want %d", p.count(), i)
		}
		if i < 3 {
			s.Changed(time.Now())
		}
	}
	stop()
	time.Sleep(100 * time.Millisecond)
	s.Changed(time.Now())
	time.Sleep(600 * time.Millisecond)
	if n := runs(); n != 3 {
		t.Fatalf("%d runs, want none after the last stream", n)
	}
	if v := s.View(ctx); string(v["n"]) != "4" {
		t.Errorf("a request without a stream got %s, want a reading of its own", v["n"])
	}
}

// sum is the fingerprint of the last reading.
func (s *Service) sum() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.last
}
