package activity

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
)

var names = map[string]string{"lead": "Lumen", "builder": "Lumen-Builder", "rev": "Lumen-Reviewer", "boss": "Conductor"}

func name(id string) string {
	if n, ok := names[id]; ok {
		return n
	}
	return id
}

func TestMailSentences(t *testing.T) {
	ph := config.DefaultMailPhrases
	q, ho, st := model.MailQuestion, model.MailHandoff, model.MailStatus
	ok, back := model.VerdictApprove, model.VerdictSendBack
	cases := []struct {
		name                string
		mail                model.Mail
		kind, text, subject string
	}{
		// Every kind of the default table, sent as a question (as bots do),
		// as a handoff and without a type: the subject decides.
		{"task question", model.Mail{From: "lead", To: "builder", Type: q, Subject: "TASK: add the activity dock"}, model.KindTask, "Lumen delivered a task to Lumen-Builder", "add the activity dock"},
		{"task handoff", model.Mail{From: "lead", To: "builder", Type: ho, Subject: "TASK: add the dock"}, model.KindTask, "Lumen delivered a task to Lumen-Builder", "add the dock"},
		{"route", model.Mail{From: "boss", To: "lead", Type: q, Subject: "ROUTE - request from the owner"}, model.KindRoute, "Conductor routed a request to Lumen", "request from the owner"},
		{"review", model.Mail{From: "lead", To: "rev", Type: q, Subject: "[REVIEW] commit abc1234"}, model.KindReview, "Lumen asked Lumen-Reviewer to review a change", "commit abc1234"},
		{"cleanup", model.Mail{From: "lead", To: "builder", Type: q, Subject: "CLEANUP: old branches"}, model.KindMail, "Lumen asked Lumen-Builder to clean up", "old branches"},
		{"report", model.Mail{From: "builder", To: "lead", Type: ho, Subject: "REPORT: nightly build"}, model.KindReport, "Lumen-Builder reported back to Lumen", "nightly build"},
		{"question", model.Mail{From: "builder", To: "lead", Type: q, Subject: "QUESTION: which port?"}, model.KindQuestion, "Lumen-Builder asked Lumen a question", "which port?"},
		{"answer", model.Mail{From: "lead", To: "builder", Subject: "ANSWER: port 8080"}, model.KindReport, "Lumen answered Lumen-Builder", "port 8080"},
		{"fyi", model.Mail{From: "boss", To: "lead", Type: ho, Subject: "FYI new release"}, model.KindMail, "Conductor sent a note to Lumen", "new release"},
		{"bare prefix", model.Mail{From: "boss", To: "lead", Type: q, Subject: "TASK"}, model.KindTask, "Conductor delivered a task to Lumen", ""},

		// A verdict in a request is ignored: review requests quote both.
		{"review request quoting verdicts", model.Mail{From: "lead", To: "rev", Type: q, Subject: "REVIEW: commit abc1234", Verdict: back}, model.KindReview, "Lumen asked Lumen-Reviewer to review a change", "commit abc1234"},
		{"task quoting a verdict", model.Mail{From: "lead", To: "builder", Type: q, Subject: "TASK: fix it", Verdict: ok}, model.KindTask, "Lumen delivered a task to Lumen-Builder", "fix it"},

		// Replies report back; review replies with a verdict approve or send back.
		{"task reply", model.Mail{From: "builder", To: "lead", Type: st, Subject: "Re: TASK: add the dock", ReplyTo: "m1"}, model.KindReport, "Lumen-Builder reported back to Lumen", "add the dock"},
		{"reply by subject only", model.Mail{From: "builder", To: "lead", Type: q, Subject: "Re: TASK: add the dock"}, model.KindReport, "Lumen-Builder reported back to Lumen", "add the dock"},
		{"german reply marker", model.Mail{From: "builder", To: "lead", Subject: "AW: ROUTE: request"}, model.KindReport, "Lumen-Builder reported back to Lumen", "request"},
		{"reply by thread only", model.Mail{From: "rev", To: "lead", Type: st, Subject: "commit abc1234 looks fine", ReplyTo: "m2"}, model.KindReport, "Lumen-Reviewer reported back to Lumen", "commit abc1234 looks fine"},
		{"review reply approve", model.Mail{From: "rev", To: "lead", Type: st, Subject: "Re: REVIEW: commit abc1234", ReplyTo: "m2", Verdict: ok}, model.KindApprove, "Lumen-Reviewer approved a change", "commit abc1234"},
		{"review reply send back", model.Mail{From: "rev", To: "lead", Type: st, Subject: "Re: [REVIEW] commit abc1234", ReplyTo: "m2", Verdict: back}, model.KindSendBack, "Lumen-Reviewer sent a change back", "commit abc1234"},
		{"review reply without verdict", model.Mail{From: "rev", To: "lead", Type: st, Subject: "Re: REVIEW: commit abc1234", ReplyTo: "m2"}, model.KindReport, "Lumen-Reviewer reported back to Lumen", "commit abc1234"},
		{"reply of unknown kind with verdict", model.Mail{From: "rev", To: "lead", Type: st, Subject: "Re: commit abc1234", ReplyTo: "m2", Verdict: ok}, model.KindApprove, "Lumen-Reviewer approved a change", "commit abc1234"},
		{"task reply quoting a verdict", model.Mail{From: "builder", To: "lead", Type: st, Subject: "Re: TASK: ship it", ReplyTo: "m1", Verdict: ok}, model.KindReport, "Lumen-Builder reported back to Lumen", "ship it"},
		{"forward is not a reply", model.Mail{From: "boss", To: "lead", Type: q, Subject: "Fwd: TASK: look at this"}, model.KindTask, "Conductor delivered a task to Lumen", "look at this"},

		// No known kind: the type decides; a verdict outside a reply is a quote.
		{"unknown kind with verdict", model.Mail{From: "rev", To: "lead", Type: ho, Subject: "checked commit abc1234", Verdict: back}, model.KindReport, "Lumen-Reviewer handed a report to Lumen", "checked commit abc1234"},
		{"unknown prefix request quoting verdicts", model.Mail{From: "lead", To: "rev", Type: q, Subject: "SKETCH: the new flow", Verdict: back}, model.KindQuestion, "Lumen asked Lumen-Reviewer a question", "SKETCH: the new flow"},
		{"unknown kind question", model.Mail{From: "builder", To: "lead", Type: q, Subject: "Which port?"}, model.KindQuestion, "Lumen-Builder asked Lumen a question", "Which port?"},
		{"unknown prefix question", model.Mail{From: "boss", To: "lead", Type: q, Subject: "TOUR: garden walk"}, model.KindQuestion, "Conductor asked Lumen a question", "TOUR: garden walk"},
		{"type case and spaces", model.Mail{From: "builder", To: "lead", Type: " Question ", Subject: "port?"}, model.KindQuestion, "Lumen-Builder asked Lumen a question", "port?"},
		{"unknown kind handoff", model.Mail{From: "rev", To: "lead", Type: ho, Subject: "WATCHTOWER: nightly sweep"}, model.KindReport, "Lumen-Reviewer handed a report to Lumen", "WATCHTOWER: nightly sweep"},
		{"unknown kind status", model.Mail{From: "rev", To: "lead", Type: st, Subject: "all quiet"}, model.KindReport, "Lumen-Reviewer reported back to Lumen", "all quiet"},
		{"unknown kind and type", model.Mail{From: "boss", To: "lead", Type: "notice", Subject: "VERIFY ping"}, model.KindMail, "Conductor sent a message to Lumen", "VERIFY ping"},
		{"no type", model.Mail{From: "boss", To: "lead", Subject: "TASKS for today"}, model.KindMail, "Conductor sent a message to Lumen", "TASKS for today"},
		{"empty subject", model.Mail{From: "boss", To: "ghost", Subject: ""}, model.KindMail, "Conductor sent a message to ghost", ""},
	}
	for _, c := range cases {
		kind, text, subject := Mail(c.mail, ph, name)
		if kind != c.kind || text != c.text || subject != c.subject {
			t.Errorf("%s: Mail(%q)\n got %q %q %q\nwant %q %q %q", c.name, c.mail.Subject, kind, text, subject, c.kind, c.text, c.subject)
		}
	}
}

func TestSplitSubject(t *testing.T) {
	ph := config.DefaultMailPhrases
	for in, want := range map[string][3]string{
		"TASK: one":             {"TASK", "one", ""},
		"Re: Re: TASK: one":     {"TASK", "one", "reply"},
		"RE:REVIEW two":         {"REVIEW", "two", "reply"},
		"Fwd: Re: ROUTE: three": {"ROUTE", "three", "reply"},
		"FW: ROUTE: three":      {"ROUTE", "three", ""},
		"Recap: TASK four":      {"", "Recap: TASK four", ""},
		"  plain words ":        {"", "plain words", ""},
		"TASKS: five":           {"", "TASKS: five", ""},
		"TASK-FORCE six":        {"", "TASK-FORCE six", ""},
		"[TASK] seven":          {"TASK", "seven", ""},
		"TASK - eight":          {"TASK", "eight", ""},
		"TASK":                  {"TASK", "", ""},
	} {
		p, r, reply := splitSubject(in, ph)
		gotReply := ""
		if reply {
			gotReply = "reply"
		}
		if got := [3]string{p, r, gotReply}; got != want {
			t.Errorf("splitSubject(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSplitSubjectSeveralWords(t *testing.T) {
	ph := map[string]string{
		"REVIEW":             "asked {to} to review a change",
		"REVIEW DONE":        "finished a review for {to}",
		"NEEDS REVIEW":       "asked {to} for a look",
		"NIGHT SHIFT REPORT": "sent {to} the night shift report",
		"NIGHT":              "said good night to {to}",
	}
	for in, want := range map[string][2]string{
		"REVIEW DONE: the parser":             {"REVIEW DONE", "the parser"},
		"REVIEW: the parser":                  {"REVIEW", "the parser"},
		"REVIEW DONEISH: x":                   {"REVIEW", "DONEISH: x"},
		"NEEDS REVIEW: lunch menu":            {"NEEDS REVIEW", "lunch menu"},
		"NEEDS  REVIEW - lunch":               {"NEEDS REVIEW", "lunch"},
		"[NEEDS REVIEW] lunch":                {"NEEDS REVIEW", "lunch"},
		"Re: NEEDS REVIEW: lunch":             {"NEEDS REVIEW", "lunch"},
		"NEEDS: lunch":                        {"", "NEEDS: lunch"},
		"NIGHT SHIFT REPORT: all calm":        {"NIGHT SHIFT REPORT", "all calm"},
		"NIGHT SHIFT: all calm":               {"NIGHT", "SHIFT: all calm"},
		"NIGHT SHIFT REPORTS: x":              {"NIGHT", "SHIFT REPORTS: x"},
		"Needs review: lower case is no kind": {"", "Needs review: lower case is no kind"},
	} {
		p, r, _ := splitSubject(in, ph)
		if got := [2]string{p, r}; got != want {
			t.Errorf("splitSubject(%q) = %q, want %q", in, got, want)
		}
	}
	kind, text, subject := Mail(model.Mail{From: "lead", To: "builder", Subject: "NIGHT SHIFT REPORT: all calm"}, ph, name)
	if kind != model.KindMail || text != "Lumen sent Lumen-Builder the night shift report" || subject != "all calm" {
		t.Errorf("Mail = %q %q %q", kind, text, subject)
	}
	// A configured multi-word prefix that starts like a built-in one wins.
	merged := map[string]string{}
	for k, v := range config.DefaultMailPhrases {
		merged[k] = v
	}
	merged["TASK DONE"] = "finished a task for {to}"
	if kind, text, _ := Mail(model.Mail{From: "lead", To: "boss", Subject: "TASK DONE: release notes"}, merged, name); kind != model.KindMail || text != "Lumen finished a task for Conductor" {
		t.Errorf("TASK DONE = %q %q", kind, text)
	}
	if kind, _, _ := Mail(model.Mail{From: "lead", To: "boss", Subject: "TASK: release notes"}, merged, name); kind != model.KindTask {
		t.Errorf("TASK = %q", kind)
	}
}

func TestMailSubjectIsRedactedAndShort(t *testing.T) {
	m := model.Mail{From: "lead", To: "builder", Subject: "TASK use key sk-abcdefghijklmnop1234567890 and\nthen " + strings.Repeat("go on ", 30)}
	_, _, subject := Mail(m, config.DefaultMailPhrases, name)
	if strings.Contains(subject, "sk-abc") || strings.Contains(subject, "\n") {
		t.Errorf("subject not clean: %q", subject)
	}
	if n := len([]rune(subject)); n > SubjectMax {
		t.Errorf("subject has %d runes", n)
	}
}

func TestCustomPhrases(t *testing.T) {
	ph := map[string]string{"PING": "pinged {to}", "DONE": "finished a job", "TOUR": "sent {to} on a tour"}
	_, text, subject := Mail(model.Mail{From: "lead", To: "rev", Type: model.MailQuestion, Subject: "PING: are you there"}, ph, name)
	if text != "Lumen pinged Lumen-Reviewer" || subject != "are you there" {
		t.Errorf("got %q %q", text, subject)
	}
	_, text, _ = Mail(model.Mail{From: "lead", To: "rev", Subject: "DONE"}, ph, name)
	if text != "Lumen finished a job" {
		t.Errorf("got %q", text)
	}
	// A configured phrase wins over the mail type, too.
	kind, text, _ := Mail(model.Mail{From: "boss", To: "lead", Type: model.MailHandoff, Subject: "TOUR: garden walk"}, ph, name)
	if kind != model.KindMail || text != "Conductor sent Lumen on a tour" {
		t.Errorf("got %q %q", kind, text)
	}
	// A reply to it reports back.
	_, text, _ = Mail(model.Mail{From: "lead", To: "boss", Type: model.MailStatus, Subject: "Re: TOUR: garden walk", ReplyTo: "p1"}, ph, name)
	if text != "Lumen reported back to Conductor" {
		t.Errorf("got %q", text)
	}
}

func TestHappeningSentences(t *testing.T) {
	cases := []struct {
		h          model.Happening
		kind, text string
	}{
		{model.Happening{Bot: "lead", Kind: model.HappenNote}, model.KindNote, "Lumen wrote a work note"},
		{model.Happening{Bot: "lead", Kind: model.HappenTasks}, model.KindTasks, "Lumen updated its task list"},
		{model.Happening{Bot: "lead", Kind: model.HappenBugs}, model.KindBugs, "Lumen updated its bug list"},
		{model.Happening{Bot: "lead", Kind: model.HappenInstructions}, model.KindInstructions, "Lumen updated its instructions"},
		{model.Happening{Bot: "lead", Kind: model.HappenDeleted, Name: "/Users/someone/work/old-branch-12/"}, model.KindDeleted, "Lumen deleted old-branch-12"},
		{model.Happening{Bot: "lead", Kind: model.HappenDeleted, Name: `C:\tmp\cache.db`}, model.KindDeleted, "Lumen deleted cache.db"},
		{model.Happening{Bot: "lead", Kind: model.HappenDeleted, Name: "`stale-worktree`."}, model.KindDeleted, "Lumen deleted stale-worktree"},
		{model.Happening{Bot: "lead", Kind: model.HappenDeleted, Name: ""}, model.KindDeleted, "Lumen deleted something"},
		{model.Happening{Bot: "lead", Kind: "other"}, model.KindNote, "Lumen changed its files"},
	}
	for _, c := range cases {
		kind, text := Happening(c.h, name)
		if kind != c.kind || text != c.text {
			t.Errorf("Happening(%+v) = %q %q, want %q %q", c.h, kind, text, c.kind, c.text)
		}
	}
	if n := DeletedName("token-ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789"); strings.Contains(n, "ghp_") {
		t.Errorf("deleted name not redacted: %q", n)
	}
}

func TestStateSentences(t *testing.T) {
	if StartedWorking("A") != "A started working" || WentIdle("A") != "A went idle" {
		t.Error("state sentences")
	}
	if got := WaitingFor("A", []string{"B", "C"}); got != "A is waiting for B and C" {
		t.Errorf("WaitingFor = %q", got)
	}
	if StartedHelper("A", 1) != "A started a helper" || StartedHelper("A", 3) != "A started 3 helpers" {
		t.Error("helper sentences")
	}
}

func ev(id string, sec int, teams ...string) model.Event {
	return model.Event{ID: id, Time: time.Unix(int64(sec), 0), Teams: teams}
}

func ids(es []model.Event) string {
	s := make([]string, len(es))
	for i, e := range es {
		s[i] = e.ID
	}
	return strings.Join(s, ",")
}

func TestHistoryBoundedNewestFirst(t *testing.T) {
	h := NewHistory(3, 2)
	for i := 1; i <= 5; i++ {
		h.Add(ev(fmt.Sprintf("e%d", i), i, "busy"))
	}
	if got := ids(h.List()); got != "e5,e4,e3" {
		t.Errorf("List = %s", got)
	}
	// Out-of-order insert lands in time order.
	h.Add(ev("late", 4, "busy"))
	if got := ids(h.List()); got != "e5,late,e4" {
		t.Errorf("List after late insert = %s", got)
	}
	// Too old to keep.
	if h.Add(ev("ancient", 0, "busy")) {
		t.Error("ancient event kept")
	}
}

func TestHistoryKeepsQuietTeams(t *testing.T) {
	h := NewHistory(5, 2)
	h.Add(ev("quiet1", 1, "quiet"))
	h.Add(ev("quiet2", 2, "quiet"))
	h.Add(ev("quiet3", 3, "quiet"))
	h.Add(ev("loner", 4)) // no team
	for i := 10; i < 30; i++ {
		h.Add(ev(fmt.Sprintf("b%d", i), i, "busy"))
	}
	got := ids(h.List())
	want := "b29,b28,b27,b26,b25,loner,quiet3,quiet2"
	if got != want {
		t.Errorf("List = %s\nwant   %s", got, want)
	}
	if h.Len() != 8 {
		t.Errorf("Len = %d", h.Len())
	}
	h.Retain([]string{"busy"})
	if got := ids(h.List()); got != "b29,b28,b27,b26,b25,loner" {
		t.Errorf("after Retain = %s", got)
	}
}

func TestHistoryMultiTeamEventNotDuplicated(t *testing.T) {
	h := NewHistory(10, 10)
	h.Add(ev("x", 1, "a", "b"))
	if got := ids(h.List()); got != "x" {
		t.Errorf("List = %s", got)
	}
}

func TestHistoryDefaults(t *testing.T) {
	h := NewHistory(0, 0)
	if h.keep != DefaultKeep || h.keepPerTeam != DefaultKeepPerTeam {
		t.Error("defaults not applied")
	}
}
