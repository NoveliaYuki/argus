package work

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// Two questions of one task: an option is judged against the question it
// answers, and against the task's first without one.
func TestAnOptionIsJudgedAgainstItsOwnQuestion(t *testing.T) {
	state := filepath.Join(t.TempDir(), "state.json")
	if err := os.WriteFile(state, []byte(`{"schema":1,"needs_owner":[{"task":"T-1","question":"Left?","options":["Yes","No"]},{"task":"T-1","question":"Up?","options":["High","Low"]}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	s := New(Options{File: state})
	s.Refresh(context.Background())
	cases := []struct {
		question, option, refused string
	}{
		{"Up?", "Low", ""},
		{"Left?", "No", ""},
		{"", "Yes", ""},
		{"Up?", "Yes", "T-1 does not offer that option."},
		{"Left?", "Low", "T-1 does not offer that option."},
		{"", "Low", "T-1 does not offer that option."},
		{"Down?", "Yes", "T-1 no longer asks that question."},
	}
	for _, c := range cases {
		_, code, why := s.check(Answer{Task: "T-1", Question: c.question, Option: c.option})
		if why != c.refused || (code == http.StatusBadRequest) != (c.refused != "") {
			t.Errorf("%q to %q: %d %q, want %q", c.option, c.question, code, why, c.refused)
		}
	}
}

// The page names the question it answers, and the second one's option is taken.
func TestTheSecondQuestionOfATaskIsAnswered(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the invented answer command is true(1)")
	}
	state := filepath.Join(t.TempDir(), "state.json")
	if err := os.WriteFile(state, []byte(`{"schema":1,"needs_owner":[{"task":"T-1","question":"Left?","options":["Yes"]},{"task":"T-1","question":"Up?","options":["High","Low"]}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	s := New(Options{File: state, AnswerCommand: []string{"true", "{task}", "{question}", "{option}"}})
	s.Refresh(context.Background())
	w := httptest.NewRecorder()
	s.handleAnswer(w, httptest.NewRequest("POST", "/api/work/answer", strings.NewReader(`{"task":"T-1","question":"Up?","option":"Low"}`)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"ok":true`) {
		t.Errorf("answered %d %s", w.Code, w.Body)
	}
}

// A box that still shows a question answered elsewhere sends nothing to the one
// the task asked since, though that one offers the same options.
func TestAnAnswerToAQuestionNoLongerAskedIsNotSent(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the invented answer command is a shell line")
	}
	dir := t.TempDir()
	state, sent := filepath.Join(dir, "state.json"), filepath.Join(dir, "sent")
	ask := func(question string) {
		writeFile(t, state, `{"schema":1,"needs_owner":[{"task":"T-1","question":"`+question+`","options":["Yes","No"]}]}`)
	}
	now := time.Date(2026, 1, 10, 12, 0, 0, 0, time.UTC)
	s := New(Options{File: state, Now: func() time.Time { return now }, AnswerCommand: []string{"sh", "-c", `echo "$@" >>"$0"`, sent, "{task}", "{option}", "{words}"}})
	ask("Left?")
	s.Refresh(context.Background())
	ask("Up?")
	now = now.Add(time.Minute)
	for _, a := range []Answer{
		{Task: "T-1", Question: "Left?", Option: "Yes"},
		{Task: "T-1", Question: "Left?", Words: "Go left."},
	} {
		res, code := s.Answer(context.Background(), a)
		if code != http.StatusBadRequest || res.Message != "T-1 no longer asks that question." {
			t.Errorf("%+v: %d %q", a, code, res.Message)
		}
	}
	if b, err := os.ReadFile(sent); err == nil {
		t.Errorf("sent: %q", b)
	}
	// The one it asks now takes words alone, and so does a page that names none.
	for _, a := range []Answer{{Task: "T-1", Question: "Up?", Words: "Go up."}, {Task: "T-1", Words: "Go."}} {
		if res, code := s.Answer(context.Background(), a); code != http.StatusOK || !res.OK {
			t.Errorf("%+v: %d %q", a, code, res.Message)
		}
	}
}

// Words for a named question are not sent while it cannot be read whether the
// task still asks it.
func TestWordsForANamedQuestionWaitForAReading(t *testing.T) {
	state := filepath.Join(t.TempDir(), "state.json")
	writeFile(t, state, `{"schema":1,"needs_owner":[{"task":"T-1","question":"Left?"}]}`)
	now := time.Date(2026, 1, 10, 12, 0, 0, 0, time.UTC)
	s := New(Options{File: state, Now: func() time.Time { return now }, AnswerCommand: []string{"no-such-command", "{task}", "{option}", "{words}"}})
	s.Refresh(context.Background())
	writeFile(t, state, `{`)
	now = now.Add(time.Minute)
	res, code := s.Answer(context.Background(), Answer{Task: "T-1", Question: "Left?", Words: "Go."})
	if code != http.StatusConflict || res.Message != "The work feed could not be read just now, so the answer was not sent; try again in a moment." {
		t.Errorf("%d %q", code, res.Message)
	}
}

// Line ends as on Windows are taken in the words and in a listed question, which
// reaches the command as the feed lists it, and refused in an option.
func TestLineEndsAsOnWindows(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the invented answer command is a shell line")
	}
	dir := t.TempDir()
	state, sent := filepath.Join(dir, "state.json"), filepath.Join(dir, "sent")
	writeFile(t, state, `{"schema":1,"needs_owner":[{"task":"T-1","question":"Left?\r\nRight?","options":["Yes"]}]}`)
	s := New(Options{File: state, AnswerCommand: []string{"sh", "-c", `printf '%s|' "$@" >"$0"`, sent, "{task}", "{question}", "{option}", "{words}"}})
	s.Refresh(context.Background())
	listed := "Left?\r\nRight?"
	for _, c := range []struct {
		a             Answer
		code          int
		message, args string
	}{
		{Answer{Task: "T-1", Question: listed, Option: "Yes"}, http.StatusOK, "Answered.", "T-1|Left?\r\nRight?|Yes||"},
		{Answer{Task: "T-1", Question: listed, Option: "Yes", Words: "Go.\r\nNow."}, http.StatusOK, "Answered.", "T-1|Left?\r\nRight?|Yes|Go.\r\nNow.|"},
		{Answer{Task: "T-1", Question: listed, Option: "Y\res"}, http.StatusBadRequest, "The option must be one line of at most 200 characters.", ""},
	} {
		_ = os.Remove(sent)
		res, code := s.Answer(context.Background(), c.a)
		args, _ := os.ReadFile(sent)
		if code != c.code || res.Message != c.message || string(args) != c.args {
			t.Errorf("%q: %d %q sent %q, want %d %q sent %q", c.a, code, res.Message, args, c.code, c.message, c.args)
		}
	}
}

// A question of the wrong form is refused as such and no reading is made for
// it; one of the right form is judged, which this feed, never read, cannot do.
func TestAQuestionOfTheWrongFormAsksForNoReading(t *testing.T) {
	state := filepath.Join(t.TempDir(), "state.json")
	writeFile(t, state, `{`)
	s := New(Options{File: state, AnswerCommand: []string{"no-such-command", "{task}", "{option}", "{words}"}})
	refused := "The question must be text of at most 10000 characters."
	for _, c := range []struct {
		a        Answer
		code     int
		message  string
		readings uint64
	}{
		{Answer{Task: "T-1", Question: strings.Repeat("q", MaxQuestionRunes+1), Option: "Yes"}, http.StatusBadRequest, refused, 0},
		{Answer{Task: "T-1", Question: "Left?\x1b", Words: "Go."}, http.StatusBadRequest, refused, 0},
		{Answer{Task: "T-1", Question: "Left?", Words: "Go."}, http.StatusConflict, "The work feed could not be read just now, so the answer was not sent; try again in a moment.", 1},
	} {
		res, code := s.Answer(context.Background(), c.a)
		if code != c.code || res.Message != c.message || s.judged.Load() != c.readings {
			t.Errorf("%.20q: %d %q after %d readings, want %d %q after %d", c.a.Question, code, res.Message, s.judged.Load(), c.code, c.message, c.readings)
		}
	}
}

// The command says which question is answered where it has a {question} place;
// where it has none, a task with two questions is not answered at all.
func TestTheAnswerCommandSaysWhichQuestionIsAnswered(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the invented answer command is a shell line")
	}
	dir := t.TempDir()
	state := filepath.Join(dir, "state.json")
	writeFile(t, state, `{"schema":1,"needs_owner":[{"task":"T-1","question":"Left?","options":["Yes"]},{"task":"T-1","question":"Up?","options":["Yes"]},{"task":"T-2","question":"-v?"},{"task":"T-3","question":"Now?"}]}`)
	sent := filepath.Join(dir, "sent")
	command := func(places ...string) *Service {
		s := New(Options{File: state, AnswerCommand: append([]string{"sh", "-c", `printf '%s|' "$@" >"$0"`, sent}, places...)})
		s.Refresh(context.Background())
		return s
	}
	without := command("{task}", "{option}", "{words}")
	with := command("{task}", "{question}", "{option}", "{words}")
	several := "T-1 asks more than one question and the answer command cannot say which one this answers, so it was not sent."
	for _, c := range []struct {
		s             *Service
		a             Answer
		code          int
		message, args string
	}{
		{without, Answer{Task: "T-1", Question: "Up?", Option: "Yes"}, http.StatusConflict, several, ""},
		{without, Answer{Task: "T-1", Words: "Go."}, http.StatusConflict, several, ""},
		{without, Answer{Task: "T-3", Question: "Now?", Words: "Go."}, http.StatusOK, "Answered.", "T-3|Go.|"},
		{with, Answer{Task: "T-1", Question: "Up?", Option: "Yes"}, http.StatusOK, "Answered.", "T-1|Up?|Yes||"},
		{with, Answer{Task: "T-1", Words: "Go."}, http.StatusOK, "Answered.", "T-1|Left?|Go.|"},
		{with, Answer{Task: "T-2", Question: "-v?", Words: "Go."}, http.StatusBadRequest, "The question starts with a dash, so it cannot be passed to the answer command.", ""},
	} {
		_ = os.Remove(sent)
		res, code := c.s.Answer(context.Background(), c.a)
		args, _ := os.ReadFile(sent)
		if code != c.code || res.Message != c.message || string(args) != c.args {
			t.Errorf("%+v: %d %q sent %q, want %d %q sent %q", c.a, code, res.Message, args, c.code, c.message, c.args)
		}
	}
}

// The question's words are an input too: they are checked whether or not a feed
// lists them, and without one the command is not given them.
func TestTheQuestionsWordsAreChecked(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the invented answer command is a shell line")
	}
	dir := t.TempDir()
	state, sent := filepath.Join(dir, "state.json"), filepath.Join(dir, "sent")
	writeFile(t, state, `{"schema":1,"needs_owner":[{"task":"T-1","question":"Left?\nRight?","options":["Yes"]}]}`)
	command := []string{"sh", "-c", `printf '%s|' "$@" >"$0"`, sent, "{task}", "{question}", "{option}"}
	listing := New(Options{File: state, AnswerCommand: command})
	listing.Refresh(context.Background())
	none := New(Options{AnswerCommand: command})
	refused := "The question must be text of at most 10000 characters."
	for _, c := range []struct {
		s             *Service
		question      string
		code          int
		message, args string
	}{
		{none, strings.Repeat("q", 10_001), http.StatusBadRequest, refused, ""},
		{none, "Left?\nRight?", http.StatusOK, "Answered.", "T-1||Yes|"},
		{none, "Left?\r\n\tRight?", http.StatusOK, "Answered.", "T-1||Yes|"},
		{none, "Left?\x7f", http.StatusBadRequest, refused, ""},
		{none, "Left?\x1b", http.StatusBadRequest, refused, ""},
		{none, "Left?\xff", http.StatusBadRequest, refused, ""},
		{listing, "Left?\nRight?", http.StatusOK, "Answered.", "T-1|Left?\nRight?|Yes|"},
		{none, strings.Repeat("é", 10_000), http.StatusOK, "Answered.", "T-1||Yes|"},
		{none, "Left?", http.StatusOK, "Answered.", "T-1||Yes|"},
		{none, "-v?", http.StatusOK, "Answered.", "T-1||Yes|"},
	} {
		_ = os.Remove(sent)
		res, code := c.s.Answer(context.Background(), Answer{Task: "T-1", Question: c.question, Option: "Yes"})
		args, _ := os.ReadFile(sent)
		if code != c.code || res.Message != c.message || string(args) != c.args {
			t.Errorf("%.20q: %d %q sent %.40q, want %d %q sent %q", c.question, code, res.Message, args, c.code, c.message, c.args)
		}
	}
}
