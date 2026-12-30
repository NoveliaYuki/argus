package work

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"agentmonitor/internal/config"
)

// recorder is a fake answer command: it writes its arguments, one per line,
// into a file, then prints and exits as told.
func recorder(t *testing.T, tail string) (tool, argsFile string) {
	t.Helper()
	argsFile = filepath.Join(t.TempDir(), "args")
	tool = fakeTool(t, "answer", `for a in "$@"; do printf '%s\n' "$a"; done > `+argsFile+"\n"+tail)
	return
}

func recorded(t *testing.T, file string) []string {
	t.Helper()
	b, err := os.ReadFile(file)
	if err != nil {
		return nil
	}
	return strings.Split(strings.TrimSuffix(string(b), "\n"), "\n")
}

// waitingFile is a feed in which the tasks wait for the owner, each offering
// the options.
func waitingFile(t *testing.T, options []string, tasks ...string) string {
	t.Helper()
	list := []map[string]any{}
	for _, task := range tasks {
		list = append(list, map[string]any{"task": task, "options": options})
	}
	b, err := json.Marshal(map[string]any{"schema": 1, "needs_owner": list})
	if err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(t.TempDir(), "state.json")
	writeFile(t, p, string(b))
	return p
}

func TestExpand(t *testing.T) {
	a := Answer{Task: "T-7", Option: "Ship it", Words: "and tell me when"}
	def := config.DefaultWorkAnswer
	if got, want := Expand(def, a), []string{"asys", "task", "answer", "T-7", "--option", "Ship it", "--words", "and tell me when", "--as", "owner"}; !reflect.DeepEqual(got, want) {
		t.Errorf("default template: %q", got)
	}
	withWords := []string{"x", "{task}", "--option={option}", "--words", "{words}", "--note=why: {words}"}
	if got, want := Expand(withWords, a), []string{"x", "T-7", "--option=Ship it", "--words", "and tell me when", "--note=why: and tell me when"}; !reflect.DeepEqual(got, want) {
		t.Errorf("with words: %q", got)
	}
	// No words: the argument that is just {words} stays, as one empty
	// argument after its flag; an argument that only holds {words} is empty
	// text around it.
	a.Words = ""
	if got, want := Expand(withWords, a), []string{"x", "T-7", "--option=Ship it", "--words", "", "--note=why: "}; !reflect.DeepEqual(got, want) {
		t.Errorf("without words: %q", got)
	}
	if got, want := Expand(def, a), []string{"asys", "task", "answer", "T-7", "--option", "Ship it", "--words", "", "--as", "owner"}; !reflect.DeepEqual(got, want) {
		t.Errorf("default template without words: %q", got)
	}
	// A value that looks like a placeholder is not expanded again.
	a = Answer{Task: "T-7", Option: "{words}", Words: "{task}"}
	if got := Expand([]string{"{option}", "{words}"}, a); !reflect.DeepEqual(got, []string{"{words}", "{task}"}) {
		t.Errorf("expanded twice: %q", got)
	}
}

// With no option every argument that holds {option} is left out, and the bare
// flag right before it; nothing else moves.
func TestExpandWithoutAnOption(t *testing.T) {
	a := Answer{Task: "T-7", Words: "my words"}
	cases := []struct {
		name string
		tmpl []string
		want []string
	}{
		{"the --option={option} form", []string{"x", "{task}", "--option={option}", "--words", "{words}"}, []string{"x", "T-7", "--words", "my words"}},
		{"a positional {option} with no flag before it", []string{"x", "{task}", "{option}", "--words", "{words}"}, []string{"x", "T-7", "--words", "my words"}},
		{"a positional {option} after a plain word", []string{"x", "answer", "{option}", "{words}"}, []string{"x", "answer", "my words"}},
		{"a bare flag that is not --option", []string{"x", "{task}", "--choice", "{option}", "--words", "{words}"}, []string{"x", "T-7", "--words", "my words"}},
		{"a bare flag with a value of its own stays", []string{"x", "--as", "owner", "{option}", "{words}"}, []string{"x", "--as", "owner", "my words"}},
		{"the option inside a longer argument", []string{"x", "--note=pick {option}", "{words}"}, []string{"x", "my words"}},
		{"{option} first in the template", []string{"{option}", "{task}"}, []string{"T-7"}},
	}
	for _, c := range cases {
		if got := Expand(c.tmpl, a); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
	// The same templates with an option keep every argument.
	a.Option = "Yes"
	if got, want := Expand([]string{"x", "--option={option}", "--choice", "{option}", "{option}"}, a), []string{"x", "--option=Yes", "--choice", "Yes", "Yes"}; !reflect.DeepEqual(got, want) {
		t.Errorf("with an option: %q", got)
	}
}

func TestAnswerRunsTheTemplateWithOneArgumentPerValue(t *testing.T) {
	tool, argsFile := recorder(t, `exit 0`)
	// The owner's words carry everything a shell would act on.
	mark := filepath.Join(t.TempDir(), "pwned")
	hostile := "x; touch " + mark + " $(id) `id` | cat && echo \"hi\" 'q' *\nsecond line"
	s := New(Options{File: waitingFile(t, []string{"Remove now"}, "T-12"), AnswerCommand: []string{tool, "answer", "{task}", "--option", "{option}", "--words", "{words}", "--as", "owner"}})
	res, code := s.Answer(context.Background(), Answer{Task: "T-12", Option: "Remove now", Words: hostile})
	if code != 200 || !res.OK || res.ExitCode != 0 || res.Message != "Answered." {
		t.Fatalf("answer: %d %+v", code, res)
	}
	want := []string{"answer", "T-12", "--option", "Remove now", "--words"}
	got := recorded(t, argsFile)
	// The words hold a newline, so they take two lines in the record.
	if len(got) < 8 || !reflect.DeepEqual(got[:5], want) || got[len(got)-2] != "--as" || got[len(got)-1] != "owner" {
		t.Fatalf("arguments: %q", got)
	}
	if joined := strings.Join(got[5:len(got)-2], "\n"); joined != hostile {
		t.Errorf("the words arrived changed: %q", joined)
	}
	if _, err := os.Stat(mark); err == nil {
		t.Fatal("the words were run by a shell")
	}
}

func TestAnswerReturnsTheCommandsOwnRefusal(t *testing.T) {
	tool, _ := recorder(t, `echo "REFUSED: T-12 is not waiting for the owner" >&2; echo "DO INSTEAD: check the status" >&2; exit 2`)
	feed := waitingFile(t, []string{"Yes"}, "T-12")
	s := New(Options{File: feed, AnswerCommand: []string{tool, "{task}", "{option}"}})
	res, code := s.Answer(context.Background(), Answer{Task: "T-12", Option: "Yes"})
	if code != 200 || res.OK || res.ExitCode != 2 || res.Message != "REFUSED: T-12 is not waiting for the owner" {
		t.Errorf("a refusal: %d %+v", code, res)
	}
	// Failure with no message at all, and a secret in the message.
	tool, _ = recorder(t, `exit 7`)
	s = New(Options{File: feed, AnswerCommand: []string{tool, "{task}", "{option}"}})
	if res, _ := s.Answer(context.Background(), Answer{Task: "T-12", Option: "Yes"}); res.OK || res.ExitCode != 7 || !strings.Contains(res.Message, "exit code 7") {
		t.Errorf("silent failure: %+v", res)
	}
	tool, _ = recorder(t, `echo "failed with password=hunter2hunter2" >&2; exit 1`)
	s = New(Options{File: feed, AnswerCommand: []string{tool, "{task}", "{option}"}})
	if res, _ := s.Answer(context.Background(), Answer{Task: "T-12", Option: "Yes"}); strings.Contains(res.Message, "hunter2") {
		t.Errorf("a secret in the message: %+v", res)
	}
}

func TestAnswerUsesTheDefaultCommandWhenAFeedIsSet(t *testing.T) {
	// With a feed and no answer_command the default argv starts with "asys";
	// put a fake asys first on a PATH the command runs with.
	dir := t.TempDir()
	argsFile := filepath.Join(dir, "args")
	if err := os.WriteFile(filepath.Join(dir, "asys"), []byte("#!/bin/sh\nfor a in \"$@\"; do printf '%s\\n' \"$a\"; done > "+argsFile+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	s := New(Options{File: waitingFile(t, []string{"Keep for one more month"}, "T-3"), Env: []string{"PATH=" + dir + ":/usr/bin:/bin"}})
	// exec.Command looks the name up in this process's PATH.
	t.Setenv("PATH", dir+":"+os.Getenv("PATH"))
	res, code := s.Answer(context.Background(), Answer{Task: "T-3", Option: "Keep for one more month"})
	if code != 200 || !res.OK {
		t.Fatalf("answer: %d %+v", code, res)
	}
	// No words were given: the tool still gets "--words" and one empty argument.
	want := []string{"task", "answer", "T-3", "--option", "Keep for one more month", "--words", "", "--as", "owner"}
	if got := recorded(t, argsFile); !reflect.DeepEqual(got, want) {
		t.Errorf("default command arguments: %q", got)
	}
	// With words they arrive in that place.
	if res, code := s.Answer(context.Background(), Answer{Task: "T-3", Option: "Keep for one more month", Words: "but tell the partners"}); code != 200 || !res.OK {
		t.Fatalf("answer with words: %d %+v", code, res)
	}
	want = []string{"task", "answer", "T-3", "--option", "Keep for one more month", "--words", "but tell the partners", "--as", "owner"}
	if got := recorded(t, argsFile); !reflect.DeepEqual(got, want) {
		t.Errorf("default command arguments with words: %q", got)
	}
}

// The default command, run for each way of answering: the option flag is
// there only when an option was chosen.
func TestAnswerWordsOnlyOptionOnlyAndBoth(t *testing.T) {
	dir := t.TempDir()
	argsFile := filepath.Join(dir, "args")
	if err := os.WriteFile(filepath.Join(dir, "asys"), []byte("#!/bin/sh\nfor a in \"$@\"; do printf '%s\\n' \"$a\"; done > "+argsFile+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	s := New(Options{File: waitingFile(t, []string{"Yes"}, "T-8"), Env: []string{"PATH=" + dir + ":/usr/bin:/bin"}})
	t.Setenv("PATH", dir+":"+os.Getenv("PATH"))
	cases := []struct {
		name string
		a    Answer
		want []string
	}{
		{"words only", Answer{Task: "T-8", Words: "  Do it, but not on Friday.  "}, []string{"task", "answer", "T-8", "--words", "Do it, but not on Friday.", "--as", "owner"}},
		{"option only", Answer{Task: "T-8", Option: "Yes"}, []string{"task", "answer", "T-8", "--option", "Yes", "--words", "", "--as", "owner"}},
		{"option and words", Answer{Task: "T-8", Option: "Yes", Words: "but quietly"}, []string{"task", "answer", "T-8", "--option", "Yes", "--words", "but quietly", "--as", "owner"}},
		{"words with a newline", Answer{Task: "T-8", Words: "one\ntwo"}, []string{"task", "answer", "T-8", "--words", "one", "two", "--as", "owner"}},
	}
	for _, c := range cases {
		_ = os.Remove(argsFile)
		if res, code := s.Answer(context.Background(), c.a); code != 200 || !res.OK {
			t.Errorf("%s: %d %+v", c.name, code, res)
			continue
		}
		if got := recorded(t, argsFile); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: arguments %q, want %q", c.name, got, c.want)
		}
	}
	// Nothing at all, or blanks only, is refused and the command does not run.
	_ = os.Remove(argsFile)
	for name, a := range map[string]Answer{
		"empty":       {Task: "T-8"},
		"blanks only": {Task: "T-8", Option: " ", Words: " \n\t "},
		"bad words":   {Task: "T-8", Words: "a\x1bb"},
		"long words":  {Task: "T-8", Words: strings.Repeat("w", MaxWordsRunes+1)},
		"flag words":  {Task: "T-8", Words: "--as bot"},
	} {
		if res, code := s.Answer(context.Background(), a); code != 400 || res.OK || res.ExitCode != -1 || res.Message == "" {
			t.Errorf("%s: %d %+v", name, code, res)
		}
	}
	if _, err := os.Stat(argsFile); err == nil {
		t.Fatal("the command ran for an answer that was refused")
	}
}

// Words alone need a place for them in the command; a command with no {words}
// would send an empty answer, so it is refused.
func TestAnswerWordsOnlyNeedsAPlaceForWords(t *testing.T) {
	tool, argsFile := recorder(t, `exit 0`)
	s := New(Options{Command: []string{"unused"}, AnswerCommand: []string{tool, "{task}", "{option}"}})
	if res, code := s.Answer(context.Background(), Answer{Task: "T-8", Words: "hello"}); code != 400 || res.OK {
		t.Errorf("words only without {words}: %d %+v", code, res)
	}
	if _, err := os.Stat(argsFile); err == nil {
		t.Fatal("the command ran")
	}
}

// With the snapshot listing the question, own words are not checked against the
// options (there is no option), and the demo takes them.
func TestAnswerWordsOnlyWithTheSnapshotAndTheDemo(t *testing.T) {
	dir := t.TempDir()
	snap := filepath.Join(dir, "state.json")
	writeFile(t, snap, `{"schema":1,"needs_owner":[{"task":"T-5","options":["Yes","No"]}]}`)
	tool, _ := recorder(t, `exit 0`)
	s := New(Options{File: snap, AnswerCommand: []string{tool, "{task}", "--option", "{option}", "--words", "{words}"}})
	s.Refresh(context.Background())
	if res, code := s.Answer(context.Background(), Answer{Task: "T-5", Words: "neither"}); code != 200 || !res.OK {
		t.Errorf("words only on a listed task: %d %+v", code, res)
	}
	demo := New(Options{Demo: true})
	if res, code := demo.Answer(context.Background(), Answer{Task: "T-41", Words: "my own answer"}); code != 200 || !res.OK || !demo.Answered("T-41") {
		t.Errorf("demo words only: %d %+v answered=%v", code, res, demo.Answered("T-41"))
	}
}

func TestAnswerValidation(t *testing.T) {
	tool, argsFile := recorder(t, `exit 0`)
	feed := waitingFile(t, []string{"Yes", strings.Repeat("é", MaxOptionRunes)}, "T-1", "T-123456789012")
	s := New(Options{File: feed, AnswerCommand: []string{tool, "{task}", "{option}", "{words}"}})
	long := strings.Repeat("a", MaxOptionRunes+1)
	cases := map[string]Answer{
		"empty task":         {Task: "", Option: "Yes"},
		"lower case task":    {Task: "t-1", Option: "Yes"},
		"task with a suffix": {Task: "T-1; ls", Option: "Yes"},
		"task with a flag":   {Task: "--as", Option: "Yes"},
		"task no number":     {Task: "T-", Option: "Yes"},
		"task too long":      {Task: "T-1234567890123", Option: "Yes"},
		"task with newline":  {Task: "T-1\n", Option: "Yes"},
		"no option":          {Task: "T-1", Option: "  "},
		"option too long":    {Task: "T-1", Option: long},
		"option a flag":      {Task: "T-1", Option: "--as"},
		"option newline":     {Task: "T-1", Option: "a\nb"},
		"option control":     {Task: "T-1", Option: "a\x00b"},
		"words too long":     {Task: "T-1", Option: "Yes", Words: strings.Repeat("w", MaxWordsRunes+1)},
		"words a flag":       {Task: "T-1", Option: "Yes", Words: "--as bot"},
		"words control":      {Task: "T-1", Option: "Yes", Words: "a\x1bb"},
		"words bad utf8":     {Task: "T-1", Option: "Yes", Words: "a\xffb"},
	}
	for name, a := range cases {
		res, code := s.Answer(context.Background(), a)
		if code != 400 || res.OK || res.ExitCode != -1 || res.Message == "" {
			t.Errorf("%s: %d %+v", name, code, res)
		}
	}
	if _, err := os.Stat(argsFile); err == nil {
		t.Fatal("the command ran for an invalid answer")
	}
	// The edges that are fine.
	for name, a := range map[string]Answer{
		"longest option":       {Task: "T-1", Option: strings.Repeat("é", MaxOptionRunes)},
		"words with newline":   {Task: "T-1", Option: "Yes", Words: "line one\nline two\twith a tab"},
		"a big task number":    {Task: "T-123456789012", Option: "Yes"},
		"words with a dash in": {Task: "T-1", Option: "Yes", Words: "go - but slowly"},
	} {
		if res, code := s.Answer(context.Background(), a); code != 200 || !res.OK {
			t.Errorf("%s: %d %+v", name, code, res)
		}
	}
}

// The option must be one that a waiting task offers.
func TestAnswerOptionMustBeOfferedByAWaitingTask(t *testing.T) {
	dir := t.TempDir()
	snap := filepath.Join(dir, "state.json")
	writeFile(t, snap, `{"schema":1,"needs_owner":[{"task":"T-5","options":["Yes","No"]}]}`)
	tool, argsFile := recorder(t, `exit 0`)
	s := New(Options{File: snap, AnswerCommand: []string{tool, "{task}", "{option}"}})
	s.Refresh(context.Background())
	if res, code := s.Answer(context.Background(), Answer{Task: "T-5", Option: "Maybe"}); code != 400 || res.OK || !strings.Contains(res.Message, "does not offer") {
		t.Errorf("an option not offered: %d %+v", code, res)
	}
	if _, err := os.Stat(argsFile); err == nil {
		t.Fatal("the command ran for an option that is not offered")
	}
	if res, code := s.Answer(context.Background(), Answer{Task: "T-5", Option: "No"}); code != 200 || !res.OK {
		t.Errorf("an offered option: %d %+v", code, res)
	}
	// A task that is not waiting takes no option.
	if err := os.Remove(argsFile); err != nil {
		t.Fatal(err)
	}
	if res, code := s.Answer(context.Background(), Answer{Task: "T-9", Option: "Anything"}); code != 400 || !strings.Contains(res.Message, "T-9 is not waiting") {
		t.Errorf("an unlisted task: %d %+v", code, res)
	}
	if _, err := os.Stat(argsFile); err == nil {
		t.Fatal("the command ran for a task that is not waiting")
	}
	// One asked since the last reading is read before it is refused.
	writeFile(t, snap, `{"schema":1,"needs_owner":[{"task":"T-9","options":["Anything"]}]}`)
	if res, code := s.Answer(context.Background(), Answer{Task: "T-9", Option: "Anything"}); code != 200 || !res.OK {
		t.Errorf("a task asked since the last reading: %d %+v", code, res)
	}
}

func TestAnswerCommandTimeoutAndMissingProgram(t *testing.T) {
	slow := fakeTool(t, "slow", `exec sleep 120`)
	feed := waitingFile(t, []string{"Yes"}, "T-1", "T-2")
	s := New(Options{File: feed, AnswerCommand: []string{slow, "{task}", "{option}"}, AnswerTimeout: 200 * time.Millisecond})
	start := time.Now()
	res, code := s.Answer(context.Background(), Answer{Task: "T-1", Option: "Yes"})
	if code != 200 || res.OK || res.ExitCode != -1 || !strings.Contains(res.Message, "did not finish within") || time.Since(start) > 60*time.Second {
		t.Errorf("a slow command: %d %+v after %v", code, res, time.Since(start))
	}
	s = New(Options{File: feed, AnswerCommand: []string{filepath.Join(t.TempDir(), "nope"), "{task}", "{option}"}})
	if res, _ := s.Answer(context.Background(), Answer{Task: "T-1", Option: "Yes"}); res.OK || res.ExitCode != -1 || !strings.Contains(res.Message, "could not be started") {
		t.Errorf("a missing program: %+v", res)
	}
}

func TestOneAnswerAtATime(t *testing.T) {
	slow := fakeTool(t, "slow", `sleep 1`)
	s := New(Options{File: waitingFile(t, []string{"Yes"}, "T-1", "T-2"), AnswerCommand: []string{slow, "{task}", "{option}"}})
	first := make(chan Result, 1)
	go func() { r, _ := s.Answer(context.Background(), Answer{Task: "T-1", Option: "Yes"}); first <- r }()
	time.Sleep(200 * time.Millisecond)
	res, code := s.Answer(context.Background(), Answer{Task: "T-2", Option: "Yes"})
	if code != 409 || res.OK {
		t.Errorf("the second answer: %d %+v", code, res)
	}
	if r := <-first; !r.OK {
		t.Errorf("the first answer: %+v", r)
	}
}

func TestAnsweredFollowsTheDemoAnswers(t *testing.T) {
	demo := New(Options{Demo: true})
	if demo.Answered("T-41") {
		t.Fatal("answered before any answer")
	}
	res, code := demo.Answer(context.Background(), Answer{Task: "T-41", Option: "Provider A"})
	if code != 200 || !res.OK {
		t.Fatalf("demo answer: %d %+v", code, res)
	}
	if !demo.Answered("T-41") || demo.Answered("T-47") {
		t.Errorf("Answered: T-41 %v, T-47 %v", demo.Answered("T-41"), demo.Answered("T-47"))
	}
	if New(Options{Command: []string{"x"}}).Answered("T-41") {
		t.Error("a live feed never reports demo answers")
	}
}

// An option is judged against a reading a few seconds old at most: a task that
// stopped waiting since an older one takes none, and neither does a feed that
// cannot be read.
func TestAnOptionIsNotJudgedByAnOldReading(t *testing.T) {
	snap := waitingFile(t, []string{"Yes"}, "T-1")
	tool, argsFile := recorder(t, `exit 0`)
	now := time.Now()
	s := New(Options{File: snap, AnswerCommand: []string{tool, "{task}", "{option}"}, Now: func() time.Time { return now }})
	s.Refresh(context.Background())
	writeFile(t, snap, `{"schema":1,"needs_owner":[]}`)
	now = now.Add(JudgeAge + time.Second)
	a := Answer{Task: "T-1", Option: "Yes"}
	if res, code := s.answer(context.Background(), a, true); code != 400 || !strings.Contains(res.Message, "not waiting") {
		t.Errorf("a task that left the list: %d %+v", code, res)
	}
	writeFile(t, snap, `{"schema":1,"needs_owner":[{"task":"T-1","options":["Yes"]}]}`)
	now = now.Add(JudgeAge + time.Second)
	s.Refresh(context.Background())
	writeFile(t, snap, `not a snapshot`)
	now = now.Add(JudgeAge + time.Second)
	if res, code := s.answer(context.Background(), a, false); code != 409 || !strings.Contains(res.Message, "could not be read") {
		t.Errorf("a feed that cannot be read: %d %+v", code, res)
	}
	if _, err := os.Stat(argsFile); err == nil {
		t.Fatal("the command ran")
	}
}

// Remote requests ask for a reading at most every remoteFloor.
func TestRemoteRequestsHaveAFloorBetweenReadings(t *testing.T) {
	var runs atomic.Int64
	now := time.Now()
	s := New(Options{Command: []string{"stand-in"}, Now: func() time.Time { return now }})
	s.command = func(context.Context) ([]byte, error) {
		runs.Add(1)
		return []byte(`{"schema":1}`), nil
	}
	s.read = s.command
	a := Answer{Task: "T-9", Option: "Yes"}
	for range 5 {
		if _, code := s.answer(context.Background(), a, true); code != 400 {
			t.Fatal(code)
		}
	}
	if n := runs.Load(); n != 1 {
		t.Errorf("%d readings for five remote requests", n)
	}
	now = now.Add(remoteFloor)
	_, _ = s.answer(context.Background(), a, true)
	_, _ = s.answer(context.Background(), a, false)
	if n := runs.Load(); n != 3 {
		t.Errorf("%d readings, want one more after the floor and one for this computer", n)
	}
}

// Those who ask together share one reading.
func TestRequestsAtTheSameTimeShareOneReading(t *testing.T) {
	var readings atomic.Int64
	s := New(Options{Command: []string{"stand-in"}})
	s.command = func(context.Context) ([]byte, error) {
		readings.Add(1)
		return []byte(`{"schema":1}`), nil
	}
	s.read = s.command
	const asking = 8
	// Held until all of them wait for it, so that each asked before the reading.
	s.judgeMu.Lock()
	release := sync.OnceFunc(s.judgeMu.Unlock)
	var all sync.WaitGroup
	defer all.Wait()
	defer release() // before the wait: nobody is left holding or held
	for range asking {
		all.Add(1)
		go func() {
			defer all.Done()
			// A task that is not listed is due for a reading every time.
			if _, code := s.Answer(context.Background(), Answer{Task: "T-9", Option: "Yes"}); code != 400 {
				t.Error(code)
			}
		}()
	}
	for limit := time.Now().Add(time.Minute); s.came.Load() < asking; time.Sleep(time.Millisecond) {
		if time.Now().After(limit) {
			t.Fatalf("%d of %d requests came", s.came.Load(), asking)
		}
	}
	release()
	all.Wait()
	if n := readings.Load(); n != 1 {
		t.Errorf("%d readings for %d requests at once", n, asking)
	}
}

// With a command and no feed, only this computer's request hands an option on.
func TestAnOptionWithoutAFeedIsTakenHereOnly(t *testing.T) {
	tool, argsFile := recorder(t, `exit 0`)
	s := New(Options{AnswerCommand: []string{tool, "{task}", "{option}"}})
	a := Answer{Task: "T-1", Option: "Yes"}
	if res, code := s.answer(context.Background(), a, true); code != 403 || res.OK {
		t.Errorf("a remote request: %d %+v", code, res)
	}
	if _, err := os.Stat(argsFile); err == nil {
		t.Fatal("the command ran for a remote request")
	}
	if res, code := s.Answer(context.Background(), a); code != 200 || !res.OK {
		t.Errorf("this computer: %d %+v", code, res)
	}
}
