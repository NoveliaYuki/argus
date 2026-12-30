package suites

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

var base = time.Date(2026, 12, 13, 10, 0, 0, 0, time.UTC)

func ts(min int) string { return base.Add(time.Duration(min) * time.Minute).Format(time.RFC3339) }

// An invented queue: two running, three waiting, a history with a red
// project that later turns green and one that stays red.
func queueJSON() string {
	return `{"version":1,"max_parallel":2,
"running":[
 {"id":"r1","project":"pond","commit":"0123456789abcdef0123","reason":"publish","queued":"` + ts(-10) + `","started":"` + ts(-8) + `","log":"r1.log"},
 {"id":"r2","project":"burrow","commit":"abc1234","reason":"manual","queued":"` + ts(-9) + `","started":"` + ts(-7) + `"}],
"waiting":[
 {"id":"w1","project":"pond","commit":"1111111","reason":"count","queued":"` + ts(-5) + `"},
 {"id":"w2","project":"meadow","commit":"2222222","reason":"idle","queued":"` + ts(-4) + `"},
 {"id":"w3","project":"burrow","commit":"3333333","reason":"nonsense","queued":` + "1765620000" + `}],
"history":[
 {"id":"h1","project":"pond","commit":"aaaaaaa","reason":"publish","queued":"` + ts(-100) + `","started":"` + ts(-99) + `","finished":"` + ts(-90) + `","result":"red"},
 {"id":"h2","project":"pond","commit":"bbbbbbb","reason":"publish","queued":"` + ts(-60) + `","started":"` + ts(-59) + `","finished":"` + ts(-50) + `","result":"green"},
 {"id":"h3","project":"burrow","commit":"ccccccc","reason":"idle","queued":"` + ts(-80) + `","started":"` + ts(-79) + `","finished":"` + ts(-70) + `","result":"red"},
 {"id":"h4","project":"burrow","commit":"ddddddd","reason":"idle","queued":"` + ts(-40) + `","started":"` + ts(-39) + `","finished":"` + ts(-30) + `","result":"cancelled"},
 {"id":"bad id","project":"x"}]}`
}

func setup(t *testing.T, queue string) (Settings, string) {
	t.Helper()
	dir := t.TempDir()
	if queue != "" {
		if err := os.WriteFile(filepath.Join(dir, QueueFile), []byte(queue), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return Settings{Dir: dir}, dir
}

func TestReadView(t *testing.T) {
	set, _ := setup(t, queueJSON())
	v, logs := read(set, base)
	if v.Problem != "" || v.Kind != "folder" || !v.WatchOnly || v.MaxParallel != 2 {
		t.Fatalf("%+v", v)
	}
	if len(v.Running) != 2 || len(v.Waiting) != 3 || len(v.History) != 4 {
		t.Fatalf("counts %d %d %d (an entry with a bad id is left out)", len(v.Running), len(v.Waiting), len(v.History))
	}
	if v.Running[0].Commit != "0123456789abcdef0123" || v.Running[1].Commit != "abc1234" {
		t.Fatalf("a validated hash is kept whole and never redacted: %q %q", v.Running[0].Commit, v.Running[1].Commit)
	}
	if !v.Running[0].HasLog || v.Running[1].HasLog || logs["r1"] != "r1.log" {
		t.Fatal("only the entry with a log has one")
	}
	if v.Waiting[2].Reason != "" || v.Waiting[2].Queued.Unix() != 1765620000 {
		t.Fatalf("an unknown reason is empty, Unix seconds are read: %+v", v.Waiting[2])
	}
	checkViewHistory(t, v)
}

// checkViewHistory checks the order, a duration and the reds of the invented
// queue's finished runs.
func checkViewHistory(t *testing.T, v View) {
	t.Helper()
	if v.History[0].ID != "h4" || v.History[1].ID != "h2" {
		t.Fatalf("history is newest finished first: %v", v.History)
	}
	if v.History[1].Seconds != 9*60 {
		t.Fatalf("duration %d", v.History[1].Seconds)
	}
	checkViewReds(t, v)
}

// checkViewReds checks which of the invented queue's projects are red.
func checkViewReds(t *testing.T, v View) {
	t.Helper()
	// pond: red then green -> not red; burrow: red then cancelled -> still red.
	if len(v.Red) != 1 || v.Red[0] != "burrow" {
		t.Fatalf("red until a later green run of that project: %v", v.Red)
	}
	if len(v.Reds) != 1 || v.Reds[0].Project != "burrow" || v.Reds[0].ID != "h3" || v.Reds[0].Commit != "ccccccc" {
		t.Fatalf("the red run is named: %+v", v.Reds)
	}
}

func TestReadProblems(t *testing.T) {
	cases := map[string]string{
		"missing file": "",
		"not json":     "{nope",
		"wrong shape":  `{"version":2}`,
	}
	for name, q := range cases {
		set, _ := setup(t, q)
		v, _ := read(set, base)
		if v.Problem == "" || len(v.Running)+len(v.Waiting)+len(v.History) != 0 || v.Kind != "folder" {
			t.Errorf("%s: want a problem and an empty queue: %+v", name, v)
		}
	}
	v, _ := read(Settings{Dir: filepath.Join(t.TempDir(), "gone")}, base)
	if !strings.Contains(v.Problem, "not found") {
		t.Errorf("a missing folder says so: %q", v.Problem)
	}
}

func TestBounds(t *testing.T) {
	var b strings.Builder
	b.WriteString(`{"version":1,"waiting":[`)
	for i := 0; i < MaxWaiting+50; i++ {
		if i > 0 {
			b.WriteString(",")
		}
		b.WriteString(`{"id":"w` + itoa(i) + `","project":"p"}`)
	}
	b.WriteString(`],"history":[`)
	for i := 0; i < 60; i++ {
		if i > 0 {
			b.WriteString(",")
		}
		b.WriteString(`{"id":"h` + itoa(i) + `","project":"p","result":"green","finished":"` + ts(i) + `"}`)
	}
	b.WriteString(`]}`)
	set, _ := setup(t, b.String())
	v, _ := read(set, base)
	if len(v.Waiting) != MaxWaiting || len(v.History) != HistoryPerProject {
		t.Fatalf("%d %d", len(v.Waiting), len(v.History))
	}
}

func itoa(i int) string { return strconv.Itoa(i) }

func TestCommitsAreNotSecrets(t *testing.T) {
	sha := "0123456789abcdef0123456789abcdef01234567"
	q := `{"version":1,"waiting":[{"id":"w1","project":"p","commit":"` + sha + `","note":"draft-7","card":"WAR-001"},{"id":"w2","project":"p","commit":"not a sha token=sk-abcdefghijklmnopqrstuvwxyz123456","card":"bad card!"}]}`
	set, _ := setup(t, q)
	v, _ := read(set, base)
	if v.Waiting[0].Commit != sha || v.Waiting[0].Note != "draft-7" || v.Waiting[0].Card != "WAR-001" {
		t.Fatalf("%+v", v.Waiting[0])
	}
	if strings.Contains(v.Waiting[1].Commit, "sk-abcdef") || v.Waiting[1].Card != "" {
		t.Fatalf("other text is still redacted, a bad card id is dropped: %+v", v.Waiting[1])
	}
}

func TestSubjects(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed")
	}
	repo := t.TempDir()
	git := func(args ...string) string {
		c := exec.Command("git", append([]string{"-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid"}, args...)...)
		out, err := c.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	git("init", "-q")
	git("commit", "-q", "--allow-empty", "-m", "Make the pads greener token=sk-abcdefghijklmnopqrstuvwxyz123456\n\nbody line")
	sha := git("rev-parse", "HEAD")
	q := `{"version":1,"waiting":[{"id":"w1","project":"pond","commit":"` + sha + `"},{"id":"w2","project":"other","commit":"` + sha + `"},{"id":"w3","project":"pond","commit":"deadbeefdeadbeef"}]}`
	set, _ := setup(t, q)
	set.Repos = map[string]string{"pond": repo}
	s := New(nil, nil, nil)
	s.Configure(set)
	s.scanNow(false)
	v := s.View()
	if v.Waiting[0].Subject == "" || !strings.HasPrefix(v.Waiting[0].Subject, "Make the pads greener") || strings.Contains(v.Waiting[0].Subject, "sk-abcdef") || strings.Contains(v.Waiting[0].Subject, "body") {
		t.Fatalf("the subject line is read and redacted: %q", v.Waiting[0].Subject)
	}
	if v.Waiting[0].Commit != sha {
		t.Fatal("the hash itself is not redacted")
	}
	if v.Waiting[1].Subject != "" || v.Waiting[2].Subject != "" {
		t.Fatalf("no clone or an unknown commit: no subject: %q %q", v.Waiting[1].Subject, v.Waiting[2].Subject)
	}
}

func TestWhyAndProjects(t *testing.T) {
	q := `{"version":1,"projects":["quiet","Pond"],"waiting":[{"id":"w1","project":"pond","why":{"kind":"env-retry","text":"Retry after the disk filled token=sk-abcdefghijklmnopqrstuvwxyz123456","draft":"draft-7","card":"WAR-001","after":"r1","of":"h1","merges":[{"sha":"0123456789ABCDEF0123","subject":"Greener pads","card":"PND-002"},{"sha":"nothex","subject":"x"}]}},{"id":"w2","project":"pond","why":{"kind":"bogus","text":""}},{"id":"w3","project":"pond","why":{"kind":"flaky-rerun","text":"Rerun of a flaky test","draft":"bad draft!"}}]}`
	set, _ := setup(t, q)
	v, _ := read(set, base)
	checkFullWhy(t, v.Waiting[0].Why)
	if v.Waiting[1].Why != nil || v.Waiting[2].Why == nil || v.Waiting[2].Why.Draft != "" {
		t.Fatalf("a why with no kind and no text is none; a bad draft id is dropped: %+v %+v", v.Waiting[1].Why, v.Waiting[2].Why)
	}
	if strings.Join(v.Projects, ",") != "Pond,quiet" && strings.Join(v.Projects, ",") != "pond,quiet" {
		t.Fatalf("every project with a suite or a run, once: %v", v.Projects)
	}
}

// checkFullWhy checks the why that has every field.
func checkFullWhy(t *testing.T, w *Why) {
	t.Helper()
	if w == nil || w.Kind != "env-retry" || strings.Contains(w.Text, "sk-abcdef") || w.Draft != "draft-7" || w.Card != "WAR-001" {
		t.Fatalf("%+v", w)
	}
	if w.After != "r1" || w.Of != "h1" || len(w.Merges) != 1 || w.Merges[0].SHA != "0123456789abcdef0123" || w.Merges[0].Card != "PND-002" {
		t.Fatalf("%+v", w)
	}
}

func TestRedactedAndBounded(t *testing.T) {
	q := `{"version":1,"waiting":[{"id":"w1","project":"p","commit":"token=sk-abcdefghijklmnopqrstuvwxyz123456 ` + strings.Repeat("x", 500) + `"}]}`
	set, _ := setup(t, q)
	v, _ := read(set, base)
	c := v.Waiting[0].Commit
	if strings.Contains(c, "sk-abcdef") || len([]rune(c)) > MaxFieldRunes {
		t.Fatalf("%q", c)
	}
}

func TestLogTail(t *testing.T) {
	set, dir := setup(t, `{"version":1,"running":[{"id":"r1","project":"p","log":"r1.log"},{"id":"r2","project":"p","log":"../../etc/hosts-missing"},{"id":"r3","project":"p"}]}`)
	big := strings.Repeat("0123456789 line of the invented suite\n", 2000) + "last line token=sk-abcdefghijklmnopqrstuvwxyz123456\n"
	if err := os.WriteFile(filepath.Join(dir, "r1.log"), []byte(big), 0o644); err != nil {
		t.Fatal(err)
	}
	s := New(nil, nil, nil)
	s.Configure(set)
	s.scanNow(false)
	text, trunc, err := s.LogTail("r1")
	if err != nil || !trunc || len(text) > MaxLogBytes || !strings.HasPrefix(text, "0123456789 line") || strings.Contains(text, "sk-abcdefgh") || !strings.Contains(text, "last line") {
		t.Fatalf("%v %v %d %q", err, trunc, len(text), text[:40])
	}
	if _, _, err := s.LogTail("r2"); err == nil || err == ErrNoLog {
		t.Fatalf("a missing file is reported: %v", err)
	}
	if _, _, err := s.LogTail("r3"); err != ErrNoLog {
		t.Fatalf("no log: %v", err)
	}
	if _, _, err := s.LogTail("nobody"); err != ErrNoLog {
		t.Fatalf("unknown entry: %v", err)
	}
}

func TestArgs(t *testing.T) {
	for _, c := range []struct {
		a    Action
		want string
	}{
		{Action{Action: "reorder", ID: "w2", Before: "w1"}, "reorder w2 --before w1"},
		{Action{Action: "reorder", ID: "w1", After: "w3"}, "reorder w1 --after w3"},
		{Action{Action: "reorder", ID: "w3", Top: true}, "reorder w3 --top"},
		{Action{Action: "reorder", ID: "w1", Bottom: true}, "reorder w1 --bottom"},
		{Action{Action: "cancel", ID: "r1"}, "cancel r1"},
	} {
		if got := strings.Join(Args(c.a), " "); got != c.want {
			t.Errorf("%q, want %q", got, c.want)
		}
	}
}

func TestRefusals(t *testing.T) {
	set, _ := setup(t, queueJSON())
	s := New(nil, nil, nil)
	s.Configure(set)
	s.scanNow(false)
	run := func(a Action) (Result, int) { return s.Run(context.Background(), a) }
	if r, code := run(Action{Action: "cancel", ID: "w1"}); code != 409 || !strings.Contains(r.Message, "watch-only") {
		t.Fatalf("without a command the queue is watch-only: %d %+v", code, r)
	}
	set.Command = "/nonexistent/queue-tool"
	s.Configure(set)
	s.scanNow(false)
	for name, a := range map[string]Action{
		"unknown action":     {Action: "rm", ID: "w1"},
		"shell in id":        {Action: "cancel", ID: "w1; rm -rf /"},
		"flag as id":         {Action: "cancel", ID: "--all"},
		"running reorder":    {Action: "reorder", ID: "r1", Top: true},
		"missing place":      {Action: "reorder", ID: "w1"},
		"two places":         {Action: "reorder", ID: "w1", Top: true, Bottom: true},
		"place is running":   {Action: "reorder", ID: "w1", Before: "r1"},
		"place is itself":    {Action: "reorder", ID: "w1", After: "w1"},
		"place with a shell": {Action: "reorder", ID: "w1", After: "w2 && id"},
		"history cancel":     {Action: "cancel", ID: "h1"},
		"unknown":            {Action: "cancel", ID: "zz"},
	} {
		if r, code := run(a); code < 400 || r.OK {
			t.Errorf("%s: want a refusal, got %d %+v", name, code, r)
		}
	}
	if r, code := run(Action{Action: "cancel", ID: "w1"}); code != 200 || r.OK || !strings.Contains(r.Message, "could not be started") {
		t.Fatalf("a tool that cannot start is an answer that says so: %d %+v", code, r)
	}
}

func fakeTool(t *testing.T, dir, body string) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the fake queue tool is a shell script")
	}
	p := filepath.Join(dir, "queue-tool")
	if err := os.WriteFile(p, []byte("#!/bin/sh\n"+body), 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestRunFakeTool(t *testing.T) {
	set, dir := setup(t, queueJSON())
	tooldir := t.TempDir()
	set.Command = fakeTool(t, tooldir, `
printf '%s\n' "$PWD|$*" >> "$PWD/calls.txt"
case "$2" in
  w3) echo '{"ok":false,"error":"w3 is locked by the owner"}'; exit 1;;
esac
echo '{"ok":true,"message":"done"}'
`)
	s := New(nil, nil, nil)
	s.Configure(set)
	s.scanNow(false)
	r, code := s.Run(context.Background(), Action{Action: "reorder", ID: "w2", Before: "w1"})
	if code != 200 || !r.OK || r.Message != "done" {
		t.Fatalf("%d %+v", code, r)
	}
	r, code = s.Run(context.Background(), Action{Action: "cancel", ID: "r2"})
	if code != 200 || !r.OK {
		t.Fatalf("%d %+v", code, r)
	}
	r, code = s.Run(context.Background(), Action{Action: "reorder", ID: "w3", Top: true})
	if code != 200 || r.OK || r.Message != "w3 is locked by the owner" {
		t.Fatalf("the tool's refusal decides and is shown: %d %+v", code, r)
	}
	b, _ := os.ReadFile(filepath.Join(dir, "calls.txt"))
	want := []string{"reorder w2 --before w1", "cancel r2", "reorder w3 --top"}
	lines := strings.Split(strings.TrimSpace(string(b)), "\n")
	if len(lines) != len(want) {
		t.Fatalf("%q", lines)
	}
	for i, l := range lines {
		cwd, args, _ := strings.Cut(l, "|")
		if args != want[i] {
			t.Errorf("call %d: %q, want %q", i, args, want[i])
		}
		if ev, _ := filepath.EvalSymlinks(dir); cwd != dir && cwd != ev {
			t.Errorf("the tool runs in the queue folder: %q", cwd)
		}
	}
}

func TestWatchAnnouncesChanges(t *testing.T) {
	set, dir := setup(t, `{"version":1,"waiting":[{"id":"w1","project":"p"}]}`)
	var mu sync.Mutex
	var got []View
	s := New(nil, nil, func(v View) {
		mu.Lock()
		got = append(got, v)
		mu.Unlock()
	})
	s.Configure(set)
	s.SetWatched(true)
	defer s.Close()
	wait := func(n int) {
		t.Helper()
		for i := 0; i < 100; i++ {
			mu.Lock()
			l := len(got)
			mu.Unlock()
			if l >= n {
				return
			}
			time.Sleep(50 * time.Millisecond)
		}
		t.Fatalf("expected %d announcements", n)
	}
	wait(1)
	// Whole at once, as the queue tool writes it: half a file would be announced too.
	path := filepath.Join(dir, QueueFile)
	must(t, os.WriteFile(path+".new", []byte(`{"version":1,"waiting":[{"id":"w2","project":"p"},{"id":"w1","project":"p"}]}`), 0o644))
	must(t, os.Rename(path+".new", path))
	wait(2)
	mu.Lock()
	last := got[len(got)-1]
	mu.Unlock()
	if len(last.Waiting) != 2 || last.Waiting[0].ID != "w2" || last.Rev < 2 || last.Kind != "folder" {
		t.Fatalf("%+v", last)
	}
}

func TestNothingReadWhileNobodyWatches(t *testing.T) {
	set, _ := setup(t, queueJSON())
	s := New(nil, nil, nil)
	s.Configure(set)
	if s.cancel != nil {
		t.Fatal("no loop without a page")
	}
	if v := s.Fresh(); len(v.Running) != 2 {
		t.Fatalf("a page's first snapshot reads once: %+v", v)
	}
	s2 := New(nil, nil, nil)
	if s2.Kind() != "" || len(s2.View().Waiting) != 0 {
		t.Fatal("no folder, no panel")
	}
}

func TestPowerFile(t *testing.T) {
	set, dir := setup(t, queueJSON())
	put := func(s string) Power {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, ModeFile), []byte(s), 0o644); err != nil {
			t.Fatal(err)
		}
		return readPower(dir)
	}
	if p := readPower(dir); p.Mode != "normal" || p.Effective != "normal" || p.Problem != "" || !p.Absent {
		t.Fatalf("an absent file is normal: %+v", p)
	}
	p := put(`{"mode":"auto","effective":"saver","since":"2026-12-13T14:02:00Z","by":"auto","reason":"on battery"}`)
	if p.Mode != "auto" || p.Effective != "saver" || p.Since.Hour() != 14 || p.By != "auto" || p.Reason != "on battery" {
		t.Fatalf("%+v", p)
	}
	checkPowerBounds(t, put)
	put(`{"mode":"saver","effective":"saver"}`)
	v, _ := read(set, base)
	if v.Power.Effective != "saver" || v.Problem != "" {
		t.Fatalf("the view carries the mode: %+v", v.Power)
	}
}

// A folder or a file that is not there is said to be absent, one that is there is not.
func TestPowerFileNotThere(t *testing.T) {
	_, dir := setup(t, queueJSON())
	if p := readPower(filepath.Join(dir, "gone")); p.Problem != "" || !p.Absent {
		t.Fatalf("a folder that is not there says nothing: %+v", p)
	}
	if err := os.WriteFile(filepath.Join(dir, ModeFile), []byte(`{"mode":"normal"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if p := readPower(dir); p.Absent {
		t.Fatalf("a file that is there is not absent: %+v", p)
	}
}

// checkPowerBounds checks the modes that are filled in, refused, redacted and
// too large; put writes mode.json and reads it.
func checkPowerBounds(t *testing.T, put func(string) Power) {
	t.Helper()
	if p := put(`{"mode":"saver"}`); p.Effective != "saver" {
		t.Fatalf("saver without effective is saving: %+v", p)
	}
	if p := put(`{"mode":"auto"}`); p.Effective != "normal" {
		t.Fatalf("auto without effective is normal: %+v", p)
	}
	for _, bad := range []string{`{"mode":"turbo"}`, `nonsense`} {
		if p := put(bad); p.Mode != "normal" || p.Problem == "" {
			t.Errorf("%s: want normal with a problem, got %+v", bad, p)
		}
	}
	if p := put(`{"mode":"saver","reason":"token=sk-abcdefghijklmnopqrstuvwxyz123456"}`); strings.Contains(p.Reason, "sk-abcdef") {
		t.Fatalf("redacted: %+v", p)
	}
	if p := put(`{"mode":"saver","reason":"` + strings.Repeat("x", MaxModeBytes) + `"}`); p.Problem == "" || p.Mode != "normal" {
		t.Fatalf("bounded: %+v", p)
	}
}

func TestPowerHistoryEntriesAreNotRuns(t *testing.T) {
	q := strings.Replace(queueJSON(), `"history":[`, `"history":[{"kind":"power","time":"`+ts(-1)+`","from":"normal","to":"saver","reason":"on battery"},{"kind":"power","id":"p1","project":"pond"},`, 1)
	set, _ := setup(t, q)
	v, _ := read(set, base)
	if v.Problem != "" || len(v.History) != 4 {
		t.Fatalf("power entries are not runs: %d %q", len(v.History), v.Problem)
	}
}

func TestModeThroughFakeTool(t *testing.T) {
	set, dir := setup(t, queueJSON())
	s := New(nil, nil, nil)
	s.Configure(set)
	if r, code := s.SetMode(context.Background(), "saver"); code != 409 || r.OK || !strings.Contains(r.Message, "watch-only") {
		t.Fatalf("without a command the switch is read-only: %d %+v", code, r)
	}
	set.Command = fakeTool(t, t.TempDir(), `
printf '%s\n' "$PWD|$*" >> "$PWD/calls.txt"
case "$2" in
  auto) echo "the battery gauge is not readable" >&2; exit 3;;
  normal) echo '{"mode":"normal","effective":"normal","since":"2026-12-13T14:05:00Z","by":"owner","reason":"asked"}';;
  *) echo '{"mode":"saver","effective":"saver","since":"2026-12-13T14:02:00Z","by":"owner","reason":"on battery"}';;
esac
`)
	s.Configure(set)
	r, code := s.SetMode(context.Background(), "saver")
	if code != 200 || !r.OK || r.Power == nil || r.Power.Effective != "saver" || r.Power.Reason != "on battery" {
		t.Fatalf("%d %+v", code, r)
	}
	checkModeAnswers(t, s)
	checkCalls(t, filepath.Join(dir, "calls.txt"), []string{"mode saver", "mode auto", "mode"})
}

// checkModeAnswers checks a refusal, an ask and a word that is not run.
func checkModeAnswers(t *testing.T, s *Service) {
	t.Helper()
	r, code := s.SetMode(context.Background(), "auto")
	if code != 200 || r.OK || r.Message != "the battery gauge is not readable" {
		t.Fatalf("a refusal is shown plainly: %d %+v", code, r)
	}
	if r, code = s.SetMode(context.Background(), ""); code != 200 || !r.OK || r.Power.Mode != "saver" {
		t.Fatalf("asking prints the mode: %d %+v", code, r)
	}
	if _, code = s.SetMode(context.Background(), "normal; rm -rf /"); code != 400 {
		t.Fatalf("only the three words run: %d", code)
	}
}

// checkCalls checks the arguments the invented tool wrote down, call by call.
func checkCalls(t *testing.T, path string, want []string) {
	t.Helper()
	b, err := os.ReadFile(path)
	must(t, err)
	got := strings.Split(strings.TrimSpace(string(b)), "\n")
	if len(got) != len(want) {
		t.Fatalf("%q", got)
	}
	for i, l := range got {
		if _, args, _ := strings.Cut(l, "|"); args != want[i] {
			t.Errorf("call %d: %q, want %q", i, args, want[i])
		}
	}
}

// waitForFile waits until the invented tool has written a file, which says it
// is running.
func waitForFile(t *testing.T, path string) {
	t.Helper()
	for range 500 {
		if _, err := os.Stat(path); err == nil {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("the tool never ran")
}

// Two windows ask for the mode at the same moment: the tool runs once and
// both have its answer.
func TestModeAsksAtOnceShareOneAnswer(t *testing.T) {
	set, dir := setup(t, queueJSON())
	set.Command = fakeTool(t, t.TempDir(), `
echo asked >> "$PWD/calls.txt"
while [ ! -e "$PWD/go" ]; do sleep 0.01; done
echo '{"mode":"saver","effective":"saver"}'
`)
	s := New(nil, nil, nil)
	s.Configure(set)
	type got struct {
		r    ModeResult
		code int
	}
	out := make(chan got, 3)
	ask := func(ctx context.Context) {
		r, code := s.SetMode(ctx, "")
		out <- got{r, code}
	}
	// The first asker leaves: the others still get the answer.
	first, leave := context.WithCancel(context.Background())
	go ask(first)
	waitForFile(t, filepath.Join(dir, "calls.txt"))
	go ask(context.Background())
	go ask(context.Background())
	time.Sleep(100 * time.Millisecond)
	// A change made meanwhile is not refused: it waits for the ask, and only
	// as long as its own request does.
	gone, cancel := context.WithCancel(context.Background())
	cancel()
	if r, code := s.SetMode(gone, "normal"); code != 409 || r.OK {
		t.Errorf("a change whose request is gone: %d %+v", code, r)
	}
	changed := make(chan got, 1)
	go func() {
		r, code := s.SetMode(context.Background(), "normal")
		changed <- got{r, code}
	}()
	select {
	case g := <-changed:
		t.Fatalf("a change while the mode is asked did not wait: %d %+v", g.code, g.r)
	case <-time.After(100 * time.Millisecond):
	}
	leave()
	time.Sleep(50 * time.Millisecond)
	if err := os.WriteFile(filepath.Join(dir, "go"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 3; i++ {
		if g := <-out; g.code != 200 || !g.r.OK || g.r.Power == nil || g.r.Power.Mode != "saver" {
			t.Errorf("answer %d: %d %+v", i, g.code, g.r)
		}
	}
	if g := <-changed; g.code != 200 || !g.r.OK {
		t.Errorf("the change that waited: %d %+v", g.code, g.r)
	}
	// Once for the three asks, once for the change.
	b, _ := os.ReadFile(filepath.Join(dir, "calls.txt"))
	if n := strings.Count(string(b), "asked"); n != 2 {
		t.Errorf("the tool ran %d times", n)
	}
}
