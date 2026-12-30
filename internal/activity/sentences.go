// Package activity turns facts into the short human sentences of the
// history and keeps a bounded number of them.
package activity

import (
	"regexp"
	"sort"
	"strconv"
	"strings"

	"agentmonitor/internal/humanize"
	"agentmonitor/internal/model"
	"agentmonitor/internal/redact"
)

// SubjectMax is the longest subject excerpt shown after a mail sentence.
const SubjectMax = 60

// NameMax bounds a deleted item's name.
const NameMax = 48

// Namer returns the display name of a bot id.
type Namer func(id string) string

var (
	// markerRe matches one leading reply or forward marker ("Re:", "AW:",
	// "Fwd:", "FW:", "WG:"); group 1 is the marker word.
	markerRe = regexp.MustCompile(`^(?i:(re|aw|fwd|fw|wg)\s*:\s*)`)
)

// prefixKinds maps well-known subject prefixes to event kinds (for the dot
// colour). Other prefixes are plain mail.
var prefixKinds = map[string]string{
	"TASK":     model.KindTask,
	"ROUTE":    model.KindRoute,
	"REVIEW":   model.KindReview,
	"REPORT":   model.KindReport,
	"ANSWER":   model.KindReport,
	"QUESTION": model.KindQuestion,
}

// reviewPrefix is the subject kind whose replies may carry a verdict.
const reviewPrefix = "REVIEW"

// splitSubject finds a known upper-case prefix in a subject. It returns the
// prefix ("" when none from phrases matches), the rest of the subject and
// whether it was marked as a reply ("Re:" or "AW:" before anything else). A
// prefix may have several words ("NEEDS REVIEW"); the longest matching one
// wins. Leading "Re:" and "Fwd:" markers are dropped.
func splitSubject(subject string, phrases map[string]string) (prefix, rest string, reply bool) {
	s := strings.TrimSpace(subject)
	for {
		m := markerRe.FindStringSubmatch(s)
		if m == nil {
			break
		}
		if w := strings.ToLower(m[1]); w == "re" || w == "aw" {
			reply = true
		}
		s = strings.TrimSpace(s[len(m[0]):])
	}
	for _, p := range prefixesLongestFirst(phrases) {
		if end, ok := matchPrefix(s, p); ok {
			return p, strings.TrimSpace(s[end:]), reply
		}
	}
	return "", s, reply
}

// prefixesLongestFirst orders the table's keys so that a longer prefix wins
// over a shorter one it starts with ("REVIEW DONE" before "REVIEW").
func prefixesLongestFirst(phrases map[string]string) []string {
	keys := make([]string, 0, len(phrases))
	for k := range phrases {
		if strings.TrimSpace(k) != "" {
			keys = append(keys, k)
		}
	}
	sort.Slice(keys, func(i, j int) bool {
		wi, wj := len(strings.Fields(keys[i])), len(strings.Fields(keys[j]))
		if wi != wj {
			return wi > wj
		}
		if len(keys[i]) != len(keys[j]) {
			return len(keys[i]) > len(keys[j])
		}
		return keys[i] < keys[j]
	})
	return keys
}

// matchPrefix reports whether subject s starts with the prefix key (one or
// more upper-case words), optionally in brackets ("[NEEDS REVIEW] ..."),
// followed by the end, a separator (":", "-", "–", "—") or white space. The
// words of a key may be separated by any run of spaces in the subject. A key
// never matches the start of a longer word ("TASK" matches neither "TASKS:"
// nor "TASK-FORCE"). It returns where the rest of the subject starts.
func matchPrefix(s, key string) (int, bool) {
	bracket := strings.HasPrefix(s, "[")
	start := 0
	if bracket {
		start = 1
	}
	i, ok := matchWords(s, start, strings.Fields(key))
	if !ok {
		return 0, false
	}
	if bracket && i < len(s) && s[i] == ']' {
		i++
	} else if !wordEnds(s, i) {
		return 0, false
	}
	return skipSeparator(s, i)
}

// matchWords returns where the words end when s holds them from i on.
func matchWords(s string, i int, words []string) (int, bool) {
	for n, w := range words {
		if n > 0 {
			j := skipSpace(s, i)
			if j == i {
				return 0, false
			}
			i = j
		}
		if !strings.HasPrefix(s[i:], w) {
			return 0, false
		}
		i += len(w)
	}
	return i, len(words) > 0
}

// wordEnds reports whether a word may end at i: not inside a longer word,
// nor before a hyphen that joins another.
func wordEnds(s string, i int) bool {
	if i >= len(s) {
		return true
	}
	if s[i] == '-' && i+1 < len(s) {
		return !isWordByte(s[i+1]) && s[i+1] != '-'
	}
	return !isWordByte(s[i])
}

// skipSeparator returns where the rest of a subject starts after a prefix
// that ended at i: after a separator or white space, or the end.
func skipSeparator(s string, i int) (int, bool) {
	if i == len(s) {
		return i, true
	}
	j := skipSpace(s, i)
	for _, sep := range []string{":", "-", "–", "—"} {
		if strings.HasPrefix(s[j:], sep) {
			return skipSpace(s, j+len(sep)), true
		}
	}
	if j > i {
		return j, true
	}
	return 0, false
}

func isWordByte(c byte) bool {
	return c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '_'
}

func skipSpace(s string, i int) int {
	for i < len(s) && (s[i] == ' ' || s[i] == '\t') {
		i++
	}
	return i
}

// Mail words a mail: the event kind, the sentence and a short subject
// excerpt. The subject decides first, the mail type only when the subject
// has no known kind (bots send most work as type "question", whatever it
// is). The rules, in order:
//
//   - a reply (it answers another mail, or its subject starts with "Re:"):
//     with a review verdict and a REVIEW subject (or none known) it
//     "approved a change" or "sent a change back"; otherwise it "reported
//     back to" the receiver. A verdict in any other mail is ignored:
//     requests often quote both verdicts as instructions.
//   - a known subject prefix from the table: its phrase ("delivered a task
//     to B", "routed a request to B", "asked B to review a change", ...).
//   - no known kind: by type, "asked B a question" (question), "handed a
//     report to B" (handoff), "reported back to B" (status), and finally
//     "sent a message to B".
func Mail(m model.Mail, phrases map[string]string, name Namer) (kind, text, subject string) {
	from, to := name(m.From), name(m.To)
	prefix, rest, replyMark := splitSubject(m.Subject, phrases)
	subject = redact.Line(rest, SubjectMax)
	reply := replyMark || m.ReplyTo != ""
	verdictCounts := reply && (prefix == "" || prefix == reviewPrefix)
	switch {
	case verdictCounts && m.Verdict == model.VerdictApprove:
		return model.KindApprove, from + " approved a change", subject
	case verdictCounts && m.Verdict == model.VerdictSendBack:
		return model.KindSendBack, from + " sent a change back", subject
	case reply:
		return model.KindReport, from + " reported back to " + to, subject
	case prefix != "":
		kind = prefixKinds[prefix]
		if kind == "" {
			kind = model.KindMail
		}
		return kind, from + " " + strings.Replace(phrases[prefix], "{to}", to, 1), subject
	}
	switch strings.ToLower(strings.TrimSpace(m.Type)) {
	case model.MailQuestion:
		return model.KindQuestion, from + " asked " + to + " a question", subject
	case model.MailHandoff:
		return model.KindReport, from + " handed a report to " + to, subject
	case model.MailStatus:
		return model.KindReport, from + " reported back to " + to, subject
	}
	return model.KindMail, from + " sent a message to " + to, subject
}

// Happening words a file-level fact.
func Happening(h model.Happening, name Namer) (kind, text string) {
	who := name(h.Bot)
	switch h.Kind {
	case model.HappenNote:
		return model.KindNote, who + " wrote a work note"
	case model.HappenTasks:
		return model.KindTasks, who + " updated its task list"
	case model.HappenBugs:
		return model.KindBugs, who + " updated its bug list"
	case model.HappenInstructions:
		return model.KindInstructions, who + " updated its instructions"
	case model.HappenDeleted:
		if n := DeletedName(h.Name); n != "" {
			return model.KindDeleted, who + " deleted " + n
		}
		return model.KindDeleted, who + " deleted something"
	}
	return model.KindNote, who + " changed its files"
}

// DeletedName reduces whatever a note says was deleted to a short name:
// only the last path element, never a path, redacted and on one line.
func DeletedName(s string) string {
	s = strings.TrimSpace(s)
	s = strings.Trim(s, "`'\"*")
	s = strings.TrimRight(s, `/\`)
	if i := strings.LastIndexAny(s, `/\`); i >= 0 {
		s = s[i+1:]
	}
	s = strings.Trim(s, "`'\"*.,;: ")
	return redact.Line(s, NameMax)
}

// StartedWorking and the other state sentences.
func StartedWorking(who string) string { return who + " started working" }

// WentIdle words a bot that stopped working.
func WentIdle(who string) string { return who + " went idle" }

// WaitingFor words a bot waiting for answers.
func WaitingFor(who string, others []string) string {
	return who + " is waiting for " + humanize.Names(others)
}

// StartedHelper words a new helper.
func StartedHelper(who string, n int) string {
	if n > 1 {
		return who + " started " + strconv.Itoa(n) + " helpers"
	}
	return who + " started a helper"
}

// HelperFinished words helpers that stopped running.
func HelperFinished(who string, n int) string {
	if n > 1 {
		return who + "'s " + strconv.Itoa(n) + " helpers finished"
	}
	return who + "'s helper finished"
}

// FinishedRound words a scheduled round that ran to its end.
func FinishedRound(who string) string { return who + " finished its round" }

// JobMax bounds a job's name in a sentence.
const JobMax = 48

// RoundFailed words a scheduled round that failed or timed out: "Keeper's
// patrol failed" (the job's name, else "round"); the reason follows as
// the line's subject.
func RoundFailed(who, job string) string {
	job = redact.Line(job, JobMax)
	if job == "" {
		job = "round"
	}
	return who + "'s " + job + " failed"
}

// ChecksSummary words a day's rounds the wake-up check skipped with
// nothing to do: "Compass checked 38 times, nothing to do".
func ChecksSummary(who string, n int) string {
	switch n {
	case 1:
		return who + " checked once, nothing to do"
	case 2:
		return who + " checked twice, nothing to do"
	}
	return who + " checked " + strconv.Itoa(n) + " times, nothing to do"
}

// LastActive words a bot's last activity the source knows; the page adds
// how long ago it was ("Keeper was last active 4d ago").
func LastActive(who string) string { return who + " was last active" }
