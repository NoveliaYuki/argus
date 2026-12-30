package work

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// fakeTool writes an executable shell script into a temporary folder (never
// the real agent system's tool) and returns its path.
func fakeTool(t *testing.T, name, body string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(p, []byte("#!/bin/sh\n"+body+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

func writeFile(t *testing.T, path, data string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(data), 0o644); err != nil {
		t.Fatal(err)
	}
}

const tiny = `{"schema":1,"generated_at":"2026-12-19T10:00:00Z","counts":{"planned":0},"needs_owner":[]}`

func field(t *testing.T, v View, k string) string {
	t.Helper()
	raw, ok := v[k]
	if !ok {
		t.Fatalf("the view has no %q: %v", k, v)
	}
	return string(raw)
}

func TestParse(t *testing.T) {
	good, gen, err := Parse([]byte("\xef\xbb\xbf " + tiny + "\n"))
	if err != nil || len(good) != 4 || gen.Year() != 2026 {
		t.Fatalf("a good snapshot: %v %v %v", good, gen, err)
	}
	bad := map[string]string{
		"empty":         "",
		"not JSON":      "hello",
		"text after":    tiny + " x",
		"an array":      "[1]",
		"no schema":     `{"counts":{}}`,
		"schema two":    `{"schema":2}`,
		"schema zero":   `{"schema":0}`,
		"schema string": `{"schema":"1"}`,
		"schema 1.5":    `{"schema":1.5}`,
	}
	for name, in := range bad {
		if _, _, err := Parse([]byte(in)); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
	_, _, err = Parse([]byte(`{"schema":2}`))
	if err == nil || !strings.Contains(err.Error(), "schema 2") || !strings.Contains(err.Error(), "schema 1 only") {
		t.Errorf("the schema refusal is not clear: %v", err)
	}
}

func TestParseRedactsTextButKeepsFullCommitHashes(t *testing.T) {
	sha := strings.Repeat("ab12", 10)
	in := `{"schema":1,"workers":{"running":[{"last_note":"used token=hunter2hunter2 for the push","job":"J-1"}]},"done":[{"delivered":"` + sha + `"}]}`
	snap, _, err := Parse([]byte(in))
	if err != nil {
		t.Fatal(err)
	}
	all, _ := json.Marshal(snap)
	if strings.Contains(string(all), "hunter2") {
		t.Errorf("a secret reached the view: %s", all)
	}
	if !strings.Contains(string(all), sha) || !strings.Contains(string(all), `"J-1"`) {
		t.Errorf("the redaction removed too much: %s", all)
	}
}

// A command that prints a snapshot: the feed serves it, then keeps the last
// good one with the error while the command fails, and recovers.
func TestCommandKeepsLastGoodAndRecordsTheError(t *testing.T) {
	dir := t.TempDir()
	mode := filepath.Join(dir, "mode")
	writeFile(t, mode, "good")
	tool := fakeTool(t, "status", `m=$(cat `+mode+`)
case "$m" in
good) cat <<'EOF2'
`+tiny+`
EOF2
;;
fail) echo "REFUSED: the ledger is locked" >&2; echo "second line" >&2; exit 3;;
schema) echo '{"schema":2}';;
junk) echo 'not json';;
esac`)
	clock := time.Date(2026, 12, 19, 10, 0, 30, 0, time.UTC)
	s := New(Options{Command: []string{tool, "status", "--json"}, Now: func() time.Time { return clock }})
	if s.Kind() != SourceCommand {
		t.Fatalf("kind %q", s.Kind())
	}
	s.Refresh(context.Background())
	v := s.View(context.Background())
	if field(t, v, "schema") != "1" || field(t, v, "error") != `""` || field(t, v, "fresh_s") != "0" || field(t, v, "source") != `"command"` {
		t.Fatalf("a good reading: %v", v)
	}
	if field(t, v, "generated_age_s") != "30" {
		t.Errorf("generated_age_s = %s", field(t, v, "generated_age_s"))
	}

	for _, c := range []struct{ mode, want string }{
		{"fail", "code 3: REFUSED: the ledger is locked"},
		{"schema", "unsupported snapshot schema 2"},
		{"junk", "not valid JSON"},
	} {
		writeFile(t, mode, c.mode)
		clock = clock.Add(10 * time.Second)
		s.Refresh(context.Background())
		v = s.View(context.Background())
		if !strings.Contains(field(t, v, "error"), c.want) {
			t.Errorf("%s: error = %s, want it to contain %q", c.mode, field(t, v, "error"), c.want)
		}
		if strings.Contains(field(t, v, "error"), "second line") {
			t.Errorf("%s: more than the first stderr line: %s", c.mode, field(t, v, "error"))
		}
		// The last good snapshot is still served, and its age grows.
		if field(t, v, "schema") != "1" || field(t, v, "counts") == "" {
			t.Errorf("%s: the last good snapshot was lost: %v", c.mode, v)
		}
	}
	if field(t, v, "fresh_s") != "30" {
		t.Errorf("fresh_s after three failed readings = %s, want 30", field(t, v, "fresh_s"))
	}

	writeFile(t, mode, "good")
	s.Refresh(context.Background())
	v = s.View(context.Background())
	if field(t, v, "error") != `""` || field(t, v, "fresh_s") != "0" {
		t.Errorf("no recovery: %v", v)
	}
}

func TestCommandWithoutAnySnapshotYet(t *testing.T) {
	s := New(Options{Command: []string{fakeTool(t, "bad", `echo "no database" >&2; exit 1`)}})
	s.Refresh(context.Background())
	v := s.View(context.Background())
	if _, has := v["schema"]; has {
		t.Errorf("a snapshot from nowhere: %v", v)
	}
	if field(t, v, "fresh_s") != "null" || !strings.Contains(field(t, v, "error"), "no database") {
		t.Errorf("view: %v", v)
	}
}

func TestCommandTimeoutAndMissingProgram(t *testing.T) {
	slow := New(Options{Command: []string{fakeTool(t, "slow", `exec sleep 120`)}, Timeout: 200 * time.Millisecond})
	start := time.Now()
	slow.Refresh(context.Background())
	if !strings.Contains(field(t, slow.View(context.Background()), "error"), "did not answer within") || time.Since(start) > 60*time.Second {
		t.Errorf("a slow command: %v after %v", slow.View(context.Background()), time.Since(start))
	}
	gone := New(Options{Command: []string{filepath.Join(t.TempDir(), "no-such-tool")}})
	gone.Refresh(context.Background())
	if !strings.Contains(field(t, gone.View(context.Background()), "error"), "could not be started") {
		t.Errorf("a missing program: %v", gone.View(context.Background()))
	}
}

func TestCommandIsNotRunThroughAShell(t *testing.T) {
	dir := t.TempDir()
	mark := filepath.Join(dir, "pwned")
	tool := fakeTool(t, "status", `echo '`+tiny+`'`)
	s := New(Options{Command: []string{tool, "; touch " + mark, "$(touch " + mark + ")"}})
	s.Refresh(context.Background())
	if _, err := os.Stat(mark); err == nil {
		t.Fatal("an argument was run by a shell")
	}
}

func TestFileSourceFollowsChanges(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	writeFile(t, path, tiny)
	// The interval is an hour: only the file's change can make a second reading.
	s := New(Options{File: path, Interval: time.Hour, FilePoll: 10 * time.Millisecond})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()

	v := s.View(ctx)
	if s.Kind() != SourceFile || field(t, v, "source") != `"file"` || !strings.Contains(field(t, v, "counts"), `"planned":0`) {
		t.Fatalf("first reading: %v", v)
	}
	writeFile(t, path, strings.Replace(tiny, `"planned":0`, `"planned":7`, 1)+"\n")
	if !eventually(2*time.Second, func() bool {
		return strings.Contains(field(t, s.View(ctx), "counts"), `"planned":7`)
	}) {
		t.Fatal("the change of the file was not picked up")
	}
	// A broken file: the last good snapshot stays, the error says why.
	writeFile(t, path, "{ broken")
	if !eventually(2*time.Second, func() bool {
		v := s.View(ctx)
		return strings.Contains(field(t, v, "error"), "not valid JSON") && strings.Contains(field(t, v, "counts"), `"planned":7`)
	}) {
		t.Fatal("a broken file was not reported with the last good snapshot kept")
	}
	// A file that is gone.
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if !eventually(2*time.Second, func() bool {
		return strings.Contains(field(t, s.View(ctx), "error"), "cannot be read")
	}) {
		t.Fatal("a missing file was not reported")
	}
}

// The freshness table says when the feed's content last changed: a reading
// that differs only in its clocks, or follows an error with the same content,
// is no change.
func TestOnCheckSaysWhenTheContentChanged(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	var seen []bool
	s := New(Options{File: path, OnCheck: func(changed bool) { seen = append(seen, changed) }})
	read := func(content string) {
		writeFile(t, path, content)
		s.Refresh(context.Background())
	}
	other := strings.Replace(tiny, `"planned":0`, `"planned":7`, 1)
	read(tiny)
	read(tiny)
	read(strings.Replace(tiny, "{", `{"now":"2001-02-03T04:05:06Z",`, 1))
	read("{ broken")
	read(tiny)
	read(other)
	read(other)
	want := []bool{true, false, false, false, true, false}
	if fmt.Sprint(seen) != fmt.Sprint(want) {
		t.Errorf("OnCheck saw %v, want %v", seen, want)
	}
}

func eventually(d time.Duration, f func() bool) bool {
	end := time.Now().Add(d)
	for time.Now().Before(end) {
		if f() {
			return true
		}
		time.Sleep(10 * time.Millisecond)
	}
	return false
}

// Nobody looks, nothing is read: without a stream only a request reads.
func TestReadsOnlyWhileSomebodyLooks(t *testing.T) {
	dir := t.TempDir()
	counter := filepath.Join(dir, "count")
	tool := fakeTool(t, "status", `echo x >> `+counter+`; echo '`+tiny+`'`)
	count := func() int {
		b, _ := os.ReadFile(counter)
		return strings.Count(string(b), "x")
	}
	s := New(Options{Command: []string{tool}, Interval: 20 * time.Millisecond})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()

	time.Sleep(200 * time.Millisecond)
	if n := count(); n != 0 {
		t.Fatalf("%d readings with nobody looking", n)
	}
	// Somebody looks, as a page does: again and again.
	if !eventually(5*time.Second, func() bool { s.View(ctx); return count() >= 3 }) {
		t.Fatalf("only %d readings while somebody looks", count())
	}
	time.Sleep(700 * time.Millisecond) // past the rest of a reading that waits
	settled := count()
	time.Sleep(250 * time.Millisecond)
	if n := count(); n != settled {
		t.Errorf("readings went on after the last request: %d -> %d", settled, n)
	}
	// A new request wakes it again.
	if !eventually(5*time.Second, func() bool { s.View(ctx); return count() > settled+1 }) {
		t.Error("a new request did not start the readings again")
	}
}

func TestNothingConfiguredInALiveSetup(t *testing.T) {
	s := New(Options{})
	if s.Kind() != SourceOff {
		t.Fatalf("kind %q", s.Kind())
	}
	s.Refresh(context.Background())
	v := s.View(context.Background())
	if field(t, v, "source") != `"off"` || !strings.Contains(field(t, v, "error"), "work.command or work.file") {
		t.Errorf("view: %v", v)
	}
	res, code := s.Answer(context.Background(), Answer{Task: "T-1", Option: "Yes"})
	if code != 409 || res.OK {
		t.Errorf("an answer with no feed: %d %+v", code, res)
	}
}

// demoSections are the parts of the demo's view the test reads.
type demoSections struct {
	Counts     map[string]int `json:"counts"`
	NeedsOwner []struct {
		Task, Question, Recommendation, Since string
		Options                               []string
	} `json:"needs_owner"`
	Coordinators []struct {
		Name   string
		Active []struct {
			Task    string
			Review  struct{ Badge string }
			Workers []struct{ Job, Status string }
		}
		Stalled []struct{ Task, Reason string }
		Waiting []struct{ Task, Kind, Wake string }
		Planned []struct {
			Task      string
			Ready     bool
			BlockedBy []string `json:"blocked_by"`
		}
		DoneRecent []struct {
			Task           string
			NoReviewReason *string `json:"no_review_reason"`
		} `json:"done_recent"`
	}
	Workers struct {
		Running []struct{ Job string }
		Queued  []struct{ Job string }
		Deaths  []struct {
			Job, Status, Cause string
			CauseClass         string `json:"cause_class"`
		} `json:"recent_deaths"`
	}
	Reviews []struct{ Review, Badge string }
	Vault   struct {
		Pending []struct {
			Request string
			Tier    int
		}
		Passes []struct{ Pass string }
	}
	Usage struct {
		Today struct {
			ByBot map[string]map[string]int `json:"by_bot"`
		}
	}
	Memory struct{ Recent []struct{ ID, Kind string } }
}

// Counts the demo snapshot says must agree with its lists, whatever is
// edited in the fixture.
func TestDemoSnapshotExercisesEverySection(t *testing.T) {
	now := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	s := New(Options{Demo: true, Now: func() time.Time { return now }})
	if s.Kind() != SourceDemo {
		t.Fatalf("kind %q", s.Kind())
	}
	s.Refresh(context.Background())
	v := s.View(context.Background())
	if field(t, v, "schema") != "1" || field(t, v, "error") != `""` || field(t, v, "generated_age_s") != "0" {
		t.Fatalf("view: %v", v)
	}
	raw, _ := json.Marshal(v)
	var d demoSections
	if err := json.Unmarshal(raw, &d); err != nil {
		t.Fatal(err)
	}
	badges := checkDemoCoordinators(t, &d)
	for _, b := range []string{"VERIFIED", "STALE", "FIX_NEEDED", "PROVISIONAL", "NONE"} {
		if !badges[b] {
			t.Errorf("no active task shows the review badge %s", b)
		}
	}
	checkDemoLists(t, &d)
	// Times follow the clock: nothing of the fixture is left unreplaced.
	if strings.Contains(string(raw), "{{") || !strings.Contains(string(raw), "2026-12-19T") {
		t.Errorf("the fixture's times are not filled in")
	}
}

func checkDemoCoordinators(t *testing.T, d *demoSections) map[string]bool {
	t.Helper()
	var active, stalled, waiting, planned, done int
	badges := map[string]bool{}
	blocked, noReason := false, false
	for _, c := range d.Coordinators {
		for _, a := range c.Active {
			active++
			badges[a.Review.Badge] = true
		}
		stalled += len(c.Stalled)
		waiting += len(c.Waiting)
		planned += len(c.Planned)
		done += len(c.DoneRecent)
		for _, p := range c.Planned {
			blocked = blocked || (!p.Ready && len(p.BlockedBy) > 0)
		}
		for _, x := range c.DoneRecent {
			noReason = noReason || x.NoReviewReason != nil
		}
	}
	causes := deathCauses(t, d)
	want := map[string]int{"planned": planned, "active": active, "stalled": stalled, "waiting": waiting, "needs_owner": len(d.NeedsOwner),
		"done_24h": done, "workers_running": len(d.Workers.Running), "workers_queued": len(d.Workers.Queued), "deaths_24h": len(d.Workers.Deaths)}
	checkSectionCounts(t, d.Counts, want)
	if len(d.Coordinators) < 3 || stalled == 0 || waiting == 0 || !blocked || !noReason || len(causes) < 3 {
		t.Errorf("a section is thin: coordinators %d stalled %d waiting %d blocked %v noReason %v causes %v", len(d.Coordinators), stalled, waiting, blocked, noReason, causes)
	}
	return badges
}

func checkSectionCounts(t *testing.T, counts, want map[string]int) {
	t.Helper()
	for k, n := range want {
		if counts[k] != n {
			t.Errorf("counts.%s = %d but the lists hold %d", k, counts[k], n)
		}
	}
}

func deathCauses(t *testing.T, d *demoSections) map[string]bool {
	t.Helper()
	causes := map[string]bool{}
	for _, x := range d.Workers.Deaths {
		causes[x.CauseClass] = true
		if x.Cause == "" || (x.Status != "died" && x.Status != "failed") {
			t.Errorf("a death without cause or status: %+v", x)
		}
	}
	return causes
}

func checkDemoLists(t *testing.T, d *demoSections) {
	t.Helper()
	reviewBadges := map[string]bool{}
	for _, r := range d.Reviews {
		reviewBadges[r.Badge] = true
	}
	for _, b := range []string{"VERIFIED", "STALE", "FIX_NEEDED", "PROVISIONAL"} {
		if !reviewBadges[b] {
			t.Errorf("the reviews list has no %s", b)
		}
	}
	for _, n := range d.NeedsOwner {
		if len(n.Options) < 2 || n.Recommendation == "" || n.Question == "" {
			t.Errorf("a question without options or recommendation: %+v", n)
		}
	}
	tiers := map[int]bool{}
	for _, p := range d.Vault.Pending {
		tiers[p.Tier] = true
	}
	if len(d.Vault.Pending) != 1 || len(d.Vault.Passes) == 0 || len(tiers) != 1 {
		t.Errorf("vault: %+v", d.Vault)
	}
	if len(d.Usage.Today.ByBot) < 3 || len(d.Memory.Recent) < 3 {
		t.Errorf("usage %d memory %d", len(d.Usage.Today.ByBot), len(d.Memory.Recent))
	}
}

func TestDemoAnswerTakesTheQuestionOut(t *testing.T) {
	s := New(Options{Demo: true})
	s.Refresh(context.Background())
	if _, found := s.needsOwner("T-41", ""); !found {
		t.Fatal("the demo has no T-41 question")
	}
	// An option the question does not offer is refused even in the demo.
	if _, code := s.Answer(context.Background(), Answer{Task: "T-41", Option: "Whatever"}); code != 400 {
		t.Errorf("a made-up option: %d", code)
	}
	res, code := s.Answer(context.Background(), Answer{Task: "T-41", Option: "Provider A"})
	if code != 200 || !res.OK || !strings.Contains(res.Message, "demo") && !strings.Contains(res.Message, "Demo") {
		t.Fatalf("answer: %d %+v", code, res)
	}
	s.Refresh(context.Background())
	if _, found := s.needsOwner("T-41", ""); found {
		t.Error("the answered question is still asked")
	}
	if !strings.Contains(field(t, s.View(context.Background()), "counts"), `"needs_owner":0`) {
		t.Errorf("counts: %s", field(t, s.View(context.Background()), "counts"))
	}
}

// Without a stream every request waits for a fresh reading: it never gets an old snapshot as if it were current.
func TestFirstRequestAfterIdleGetsAFreshReading(t *testing.T) {
	dir := t.TempDir()
	counter := filepath.Join(dir, "count")
	// Every reading prints how many readings there were so far.
	tool := fakeTool(t, "status", `echo x >> `+counter+`; n=$(wc -l < `+counter+`| tr -d ' ')
echo '{"schema":1,"counts":{"planned":'$n'}}'`)
	s := New(Options{Command: []string{tool}, Interval: time.Hour})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()

	planned := func() string {
		v := s.View(ctx)
		var c struct{ Planned int }
		if err := json.Unmarshal(v["counts"], &c); err != nil {
			t.Error(err)
		}
		return field(t, v, "fresh_s") + "/" + strconv.Itoa(c.Planned)
	}
	if got := planned(); got != "0/1" {
		t.Fatalf("first request: %s, want a fresh first reading (0/1)", got)
	}
	start := time.Now()
	if got := planned(); got != "0/2" {
		t.Errorf("the second request got %s, want a fresh second reading (0/2)", got)
	}
	if time.Since(start) > 30*time.Second { // the loop's interval is an hour: only a hang guard
		t.Errorf("the wait took %v", time.Since(start))
	}
}

func TestViewTellsWhetherWordsAreTaken(t *testing.T) {
	view := func(o Options) string {
		s := New(o)
		s.Refresh(context.Background())
		return field(t, s.View(context.Background()), "answer_words")
	}
	file := filepath.Join(t.TempDir(), "s.json")
	writeFile(t, file, tiny)
	for name, c := range map[string]struct {
		o    Options
		want string
	}{
		"demo":                  {Options{Demo: true}, "true"},
		"the default command":   {Options{File: file}, "true"},
		"a template with words": {Options{File: file, AnswerCommand: []string{"x", "{task}", "{option}", "--words", "{words}"}}, "true"},
		"a template without":    {Options{File: file, AnswerCommand: []string{"x", "{task}", "{option}"}}, "false"},
		"nothing configured":    {Options{}, "false"},
	} {
		if got := view(c.o); got != c.want {
			t.Errorf("%s: answer_words = %s, want %s", name, got, c.want)
		}
	}
}
