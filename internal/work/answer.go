package work

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"agentmonitor/internal/config"
)

// Limits of an answer and its run.
const (
	MaxOptionRunes = 200
	MaxWordsRunes  = 2000
	// MaxQuestionRunes bounds the words naming the question answered, which
	// may be longer than an answer and have several lines.
	MaxQuestionRunes = 10_000
	AnswerTimeout    = 20 * time.Second
	answerOutMax     = 64 << 10
	// JudgeAge is how old the reading an option is judged against may be.
	JudgeAge = 5 * time.Second
	// remoteFloor is the shortest time between two readings that remote
	// requests may ask for.
	remoteFloor = 2 * time.Second
)

var taskRe = regexp.MustCompile(`^T-[0-9]{1,12}$`)

// Answer is the owner's answer to a question of a task that needs them:
// one of the options the task offered and optionally their own words, or
// their own words alone (Option empty). Question is the question's words, which
// tell it from the task's others, and an answer to a question the task no longer
// asks is refused; without them it is the task's first. The answer command is
// told the question only where it has a {question} place.
type Answer struct {
	Task     string `json:"task"`
	Question string `json:"question,omitempty"`
	Option   string `json:"option,omitempty"`
	Words    string `json:"words,omitempty"`
}

// Result is what the page shows after an answer. Message is the first line
// the command wrote to stderr (a refusal reads "REFUSED: ..."), redacted.
// ExitCode is -1 when the command did not run or did not finish.
type Result struct {
	OK       bool   `json:"ok"`
	ExitCode int    `json:"exit_code"`
	Message  string `json:"message"`
}

// answerTemplate is the command the answer runs.
func (s *Service) answerTemplate() []string {
	if len(s.o.AnswerCommand) > 0 {
		return s.o.AnswerCommand
	}
	switch s.kind {
	case SourceDemo:
		return nil // simulated
	case SourceOff:
		return []string{} // refused
	}
	return config.DefaultWorkAnswer
}

// acceptsWords says whether the answer command has a place for the owner's
// words ({words}); when it has not they are dropped, and the page should
// not offer a words box.
func (s *Service) acceptsWords() bool {
	if s.kind == SourceOff {
		return false
	}
	t := s.answerTemplate()
	if t == nil {
		return true // the demo takes them (and ignores them)
	}
	for _, a := range t {
		if strings.Contains(a, "{words}") {
			return true
		}
	}
	return false
}

// check validates an answer; it returns the cleaned values or an HTTP
// status and a plain refusal.
func (s *Service) check(a Answer) (Answer, int, string) {
	if !taskRe.MatchString(a.Task) {
		return a, http.StatusBadRequest, "The task must be an id like T-12."
	}
	a.Option = strings.TrimSpace(a.Option)
	a.Words = strings.TrimSpace(a.Words)
	if why := s.refusal(a); why != "" {
		return a, http.StatusBadRequest, why
	}
	return a, 0, ""
}

// refusal says why a trimmed answer is not taken, or "".
func (s *Service) refusal(a Answer) string {
	switch {
	case a.Option == "" && a.Words == "":
		return "An answer needs an option or your own words."
	case a.Option == "" && !s.acceptsWords():
		return "This setup cannot pass your own words on, so choose an option."
	case a.Option != "" && !isText(a.Option, MaxOptionRunes, false):
		return fmt.Sprintf("The option must be one line of at most %d characters.", MaxOptionRunes)
	case strings.HasPrefix(a.Option, "-"):
		return "The option must not start with a dash."
	case !isText(a.Words, MaxWordsRunes, true):
		return fmt.Sprintf("The words must be text of at most %d characters.", MaxWordsRunes)
	case strings.HasPrefix(a.Words, "-"):
		return "The words must not start with a dash."
	case !isQuestion(a.Question):
		return fmt.Sprintf("The question must be text of at most %d characters.", MaxQuestionRunes)
	case !s.offers(a):
		return s.unoffered(a)
	}
	return ""
}

// unoffered says why an answer that the task's question does not take is refused.
func (s *Service) unoffered(a Answer) string {
	if _, found := s.needsOwner(a.Task, ""); !found {
		return a.Task + " is not waiting for an answer."
	}
	if _, found := s.needsOwner(a.Task, a.Question); !found {
		return a.Task + " no longer asks that question."
	}
	return a.Task + " does not offer that option."
}

// offers says whether the answer may answer its question: a task that needs the
// owner takes the options that question offers and any other takes none. Words
// alone need only that the question they name is still asked; naming none they
// pass. With no work feed the refusal is left to Answer.
func (s *Service) offers(a Answer) bool {
	options, found := s.needsOwner(a.Task, a.Question)
	switch {
	case !found && s.kind == SourceOff:
		return true
	case a.Option == "":
		return found || a.Question == ""
	}
	return found && slices.Contains(options, a.Option)
}

// isQuestion says whether q has the form of a question's words.
func isQuestion(q string) bool { return isText(q, MaxQuestionRunes, true) }

// isText says whether s is at most runes of UTF-8 with no control character,
// but for line ends and tabs where allowLayout.
func isText(s string, runes int, allowLayout bool) bool {
	return utf8.ValidString(s) && utf8.RuneCountInString(s) <= runes && !hasControl(s, allowLayout)
}

func hasControl(s string, allowLayout bool) bool {
	for _, r := range s {
		if r == 0x7f || (r < 0x20 && !(allowLayout && strings.ContainsRune("\r\n\t", r))) {
			return true
		}
	}
	return false
}

// forQuestion readies an answer for the command: where it has a {question}
// place, an answer that names none speaks of the task's first, and with no work
// feed the place is left empty, as no list says what was asked; where it has
// none, the answer to a task with several questions would not say which it
// answers, so it is not sent (code and why).
func (s *Service) forQuestion(tmpl []string, a Answer) (Answer, int, string) {
	var asked []string
	for _, n := range s.listed() {
		if n.Task == a.Task {
			words, _ := n.Question.(string)
			asked = append(asked, words)
		}
	}
	if !slices.ContainsFunc(tmpl, func(t string) bool { return strings.Contains(t, "{question}") }) {
		if len(asked) > 1 {
			return a, http.StatusConflict, a.Task + " asks more than one question and the answer command cannot say which one this answers, so it was not sent."
		}
		return a, 0, ""
	}
	switch {
	case s.kind == SourceOff:
		a.Question = ""
	case a.Question == "" && len(asked) > 0:
		a.Question = asked[0]
	}
	if strings.HasPrefix(a.Question, "-") {
		return a, http.StatusBadRequest, "The question starts with a dash, so it cannot be passed to the answer command."
	}
	return a, 0, ""
}

// Expand fills the placeholders {task}, {question}, {option} and {words} of a
// template (each value stays inside its own argument; a value is never read
// again for placeholders). Without words {words} becomes an empty string: an argument
// that is exactly {words} is still passed, as one empty argument, so the
// tool always sees the same argument list.
//
// An answer in the owner's own words has no option: every argument that holds
// {option} is left out, with the bare flag right before it (the default
// template then ends up as "--words <text> --as owner"), so the system never
// sees an option it was not given.
func Expand(tmpl []string, a Answer) []string {
	rep := strings.NewReplacer("{task}", a.Task, "{question}", a.Question, "{option}", a.Option, "{words}", a.Words)
	out := make([]string, 0, len(tmpl))
	for i, t := range tmpl {
		if a.Option == "" && strings.Contains(t, "{option}") {
			if i > 0 && len(out) > 0 && isBareFlag(tmpl[i-1]) { //nolint:gosec // i > 0 is asked first
				out = out[:len(out)-1]
			}
			continue
		}
		out = append(out, rep.Replace(t))
	}
	return out
}

// isBareFlag: a template argument that is a flag with no placeholder and no
// value of its own ("--option").
func isBareFlag(t string) bool {
	return strings.HasPrefix(t, "-") && !strings.Contains(t, "{") && !strings.Contains(t, "=")
}

// judge readies the reading an answer for task is judged against: the feed is
// read again when the last good reading is older than JudgeAge or does not
// list the task, which may have been asked since. One reading at a time answers
// all who asked before it began, and remote requests ask for one at most every
// remoteFloor. It reports whether there is a reading that is new enough.
func (s *Service) judge(ctx context.Context, task, question string, remote bool) bool {
	asked := s.judged.Load()
	s.came.Add(1)
	s.judgeMu.Lock()
	defer s.judgeMu.Unlock()
	_, found := s.needsOwner(task, question)
	due := !found || !s.newEnough()
	held := remote && s.o.Now().Sub(s.judgedAt) < remoteFloor
	if due && !held && s.judged.Load() == asked {
		s.judged.Add(1)
		s.judgedAt = s.o.Now()
		// Others wait for this reading, so it does not end with one request;
		// the command has its own timeout.
		s.Refresh(context.WithoutCancel(ctx))
	}
	return s.newEnough()
}

// newEnough says whether the last good reading is at most JudgeAge old.
func (s *Service) newEnough() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return !s.readAt.IsZero() && s.o.Now().Sub(s.readAt) <= JudgeAge
}

// Answer checks an answer and runs the configured answer command (never
// through a shell, with a timeout and capped output, in a small
// environment). It returns what the page shows and the HTTP status: the
// command's own refusal is an answer (200, ok false), not a failed request.
func (s *Service) Answer(ctx context.Context, a Answer) (Result, int) {
	return s.answer(ctx, a, false)
}

// unread says why an answer cannot be judged just now, or "": an option, and
// words for a named question, are judged against a new reading. None is made
// for a task or a question of the wrong form, which check refuses.
func (s *Service) unread(ctx context.Context, a Answer, remote bool) string {
	option := strings.TrimSpace(a.Option) != ""
	if !option && a.Question == "" || s.kind == SourceOff || !taskRe.MatchString(a.Task) || !isQuestion(a.Question) || s.judge(ctx, a.Task, a.Question, remote) {
		return ""
	}
	sent := "answer"
	if option {
		sent = "option"
	}
	return "The work feed could not be read just now, so the " + sent + " was not sent; try again in a moment."
}

// answer is Answer for a request that came from another device when remote.
func (s *Service) answer(ctx context.Context, a Answer, remote bool) (Result, int) {
	option := strings.TrimSpace(a.Option) != ""
	// With no feed there is nothing to judge an option against: only this
	// computer may then hand one to a configured command.
	if option && s.kind == SourceOff && remote && len(s.o.AnswerCommand) > 0 {
		return Result{ExitCode: -1, Message: "No work feed is set up to check the option against, so it is taken on this computer only."}, http.StatusForbidden
	}
	if why := s.unread(ctx, a, remote); why != "" {
		return Result{ExitCode: -1, Message: why}, http.StatusConflict
	}
	a, code, why := s.check(a)
	if code != 0 {
		return Result{ExitCode: -1, Message: why}, code
	}
	if !s.runMu.TryLock() {
		return Result{ExitCode: -1, Message: "Another answer is still running; try again in a moment."}, http.StatusConflict
	}
	defer s.runMu.Unlock()
	tmpl := s.answerTemplate()
	if tmpl != nil && len(tmpl) == 0 {
		return Result{ExitCode: -1, Message: "No work feed is set up (work.command or work.file), so there is nothing to answer."}, http.StatusConflict
	}
	if tmpl == nil {
		s.demo.answer(a.Task, a.Option)
		s.Poke()
		return Result{OK: true, Message: "Demo: " + a.Task + " is answered in the demo only; nothing else was changed."}, http.StatusOK
	}
	a, code, why = s.forQuestion(tmpl, a)
	if code != 0 {
		return Result{ExitCode: -1, Message: why}, code
	}
	res := runAnswer(ctx, Expand(tmpl, a), s.o.Env, s.o.AnswerTimeout)
	s.Poke() // the system changed (or refused): look again at once
	return res, http.StatusOK
}

func runAnswer(parent context.Context, argv []string, env []string, timeout time.Duration) Result {
	if len(argv) == 0 || argv[0] == "" {
		return Result{ExitCode: -1, Message: "The answer command is empty (check work.answer_command)."}
	}
	if timeout <= 0 {
		timeout = AnswerTimeout
	}
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Env = env
	cmd.Dir = os.TempDir()
	var out, errb = &capped{max: answerOutMax}, &capped{max: answerOutMax}
	cmd.Stdout, cmd.Stderr = out, errb
	cmd.WaitDelay = 2 * time.Second
	err := cmd.Run()
	if ctx.Err() == context.DeadlineExceeded {
		return Result{ExitCode: -1, Message: fmt.Sprintf("The answer command did not finish within %s.", timeout)}
	}
	if parent.Err() != nil {
		return Result{ExitCode: -1, Message: "The request was cancelled."}
	}
	var ee *exec.ExitError
	if err != nil && !errors.As(err, &ee) {
		return Result{ExitCode: -1, Message: "The answer command could not be started (check work.answer_command and the PATH of the monitor)."}
	}
	code := 0
	if ee != nil {
		code = ee.ExitCode()
	}
	msg := firstLine(errb.buf.Bytes())
	if msg == "" {
		msg = firstLine(out.buf.Bytes())
	}
	if msg == "" {
		if code == 0 {
			msg = "Answered."
		} else {
			msg = fmt.Sprintf("The answer command failed (exit code %d).", code)
		}
	}
	return Result{OK: code == 0, ExitCode: code, Message: msg}
}

// Answered reports whether the owner answered the question of task in the
// demo (the demo has no system behind it, so the v3 fixtures follow this).
// Always false outside the demo.
func (s *Service) Answered(task string) bool {
	if s.demo == nil {
		return false
	}
	s.demo.mu.Lock()
	defer s.demo.mu.Unlock()
	_, ok := s.demo.answered[task]
	return ok
}
