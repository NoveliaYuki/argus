package usagesys

// The automatic reports of agent-sys (`asys report`): the saved weeks, the
// failures of the last 7 days and the daily check. Nothing here runs unless a
// request asks for it. All times and days are agent-sys's own, in UTC.
//
// A value agent-sys does not give stays null: nothing is filled in with 0 or
// "". A time is passed on only if it is UTC with Z.

import (
	"cmp"
	"math"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// The states of a report's answer.
const (
	StateOK          = "ok"
	StateUnavailable = "unavailable" // not available yet: asys has no such command, or is not connected
	StateRefused     = "refused"     // asys does not answer this caller
	StateUnreadable  = "unreadable"  // another schema, not JSON, cut or too big
	StateUnknown     = "unknown"     // not known: no answer in time, or no record of the week
)

// reportSchema is the only schema of the report answers that is read.
const reportSchema = 1

// The most entries of each list that are passed on.
const (
	maxWeeks    = 104
	maxClasses  = 32
	maxDays     = 62
	maxCauses   = 50
	maxJobs     = 20
	maxFailed   = 200
	maxFindings = 500
	maxTop      = 20
	topRows     = 10 // as many bots as agent-sys names in a saved week
)

// ReportHead starts every report answer. The payload is null unless State is
// "ok".
type ReportHead struct {
	Schema      int    `json:"schema"`
	Mode        string `json:"mode"` // demo | live | off
	State       string `json:"state"`
	Error       string `json:"error"`
	GeneratedAt string `json:"generated_at"`
	// Now is the server's clock at the answer of the checks, whose ages the
	// page counts from it.
	Now string `json:"now,omitempty"`
	// Reader is whom agent-sys says it answered ("owner"); null where it does
	// not say, or where nothing was answered.
	Reader *string `json:"reader"`
}

// readerOf is the reader an answer names, or null where it names none.
func readerOf(v any) *string {
	if r := textOrNull(v, 40); r != nil && *r != "" {
		return r
	}
	return nil
}

// WeeksView is the answer of GET /api/v3/reports/weeks.
type WeeksView struct {
	ReportHead
	WeeksNotShown *int64 `json:"weeks_not_shown"`
	Weeks         []Week `json:"weeks"`
}

// WeekView is the answer of GET /api/v3/reports/weeks/{week}.
type WeekView struct {
	ReportHead
	Week *Week `json:"week"`
}

// FailuresView is the answer of GET /api/v3/reports/failures.
type FailuresView struct {
	ReportHead
	Failures *Failures `json:"failures"`
}

// ChecksView is the answer of GET /api/v3/reports/checks.
type ChecksView struct {
	ReportHead
	Checks *Checks `json:"checks"`
}

// Week is one saved week. A section nobody knows anything about is null.
type Week struct {
	Week      string      `json:"week"`
	WeekStart *string     `json:"week_start"`
	WeekEnd   *string     `json:"week_end"`
	SavedAt   *string     `json:"saved_at"`
	Origin    string      `json:"origin"` // saved | records
	Usage     *WeekUsage  `json:"usage"`
	Failures  *Failures   `json:"failures"`
	Checks    *WeekChecks `json:"checks"`
}

// WeekUsage is a week's usage; its names are those of the quota.
type WeekUsage struct {
	Metric          string    `json:"metric"`
	WeekUsed        *int64    `json:"week_used"`
	WeeklyTokens    *int64    `json:"weekly_tokens"`
	BudgetState     string    `json:"budget_state"` // set | none | unknown
	Percent         *float64  `json:"percent"`
	Reached100At    *string   `json:"reached_100_at"`
	AlertsSent      []int     `json:"alerts_sent"`
	AlertMarks      []int     `json:"alert_marks"`
	Complete        *bool     `json:"complete"`
	TopBots         []TopBot  `json:"top_bots"`
	OtherBotsTokens *int64    `json:"other_bots_tokens"`
	TopTasks        []TopTask `json:"top_tasks"`
	TopJobs         []TopJob  `json:"top_jobs"`
	// Only the answer for a single week has rows and tasks.
	*WeekDetail
}

// WeekDetail is what the charts of one week are drawn from.
type WeekDetail struct {
	Rows  []ReportRow  `json:"rows"`
	Tasks []ReportTask `json:"tasks"`
}

// ReportTask is one task's tokens in a week. It is a TaskRow whose done_at is
// null where agent-sys gives none.
type ReportTask struct {
	TaskRow
	DoneAt *string `json:"done_at"`
}

// ReportRow is one name's tokens on one day. Name is a bot, a project,
// "Workers" or "Other folders"; pages colour and group by it.
type ReportRow struct {
	Day  string `json:"day"`
	Name string `json:"name"`
	Kind string `json:"kind"` // bot | project | other | workers
	Tokens
}

// TopBot is one of a week's biggest users, as TopTask and TopJob are.
type TopBot struct {
	Name   string `json:"name"`
	Kind   string `json:"kind"`
	Tokens *int64 `json:"tokens"`
}

// TopTask is one of a week's biggest tasks.
type TopTask struct {
	Task   string `json:"task"`
	Title  string `json:"title"`
	Tokens *int64 `json:"tokens"`
}

// TopJob is one of a week's biggest jobs.
type TopJob struct {
	Job    string `json:"job"`
	Task   string `json:"task"`
	Tokens *int64 `json:"tokens"`
}

// Failures are the jobs that died or failed in one stretch of time.
type Failures struct {
	From           *string          `json:"from"`
	To             *string          `json:"to"`
	Total          *int64           `json:"total"`
	ByClass        map[string]int64 `json:"by_class"`
	ByAgent        map[string]int64 `json:"by_agent"`
	ByDay          []FailureDay     `json:"by_day"` // a day without a row is 0
	Causes         []Cause          `json:"causes"`
	CausesNotShown *int64           `json:"causes_not_shown"`
	// A week's failures have no list of the single deaths.
	*FailureList
}

// FailureList is the single deaths, newest first.
type FailureList struct {
	Deaths         []ReportDeath `json:"deaths"`
	DeathsNotShown *int64        `json:"deaths_not_shown"`
}

// ReportDeath is a Death of the report: its ended_at can be null. (The
// embedded one is what the System page lists.)
type ReportDeath struct {
	Death
	EndedAt *string `json:"ended_at"`
}

// FailureDay is one day's failures.
type FailureDay struct {
	Day     string           `json:"day"`
	Total   *int64           `json:"total"`
	ByClass map[string]int64 `json:"by_class"`
}

// Cause is one cause of failures, with the task opened to repair it.
type Cause struct {
	Class      string           `json:"class"`
	Cause      string           `json:"cause"`
	Count      *int64           `json:"count"`
	Agents     map[string]int64 `json:"agents"`
	First      *string          `json:"first"`
	Last       *string          `json:"last"`
	Jobs       []string         `json:"jobs"`
	Example    string           `json:"example"`
	RepairTask *string          `json:"repair_task"`
}

// Checks is the daily check as it stands now.
type Checks struct {
	ReviewsSeenAt    *string          `json:"reviews_seen_at"`
	Total            *int64           `json:"total"`
	ByKind           map[string]int64 `json:"by_kind"`
	Findings         []Finding        `json:"findings"`
	FindingsNotShown *int64           `json:"findings_not_shown"` // null with findings
	UnknownTotal     *int64           `json:"unknown_total"`
	Unknown          []Unjudged       `json:"unknown"`
	Days             []CheckDay       `json:"days"` // a day without a row: the check did not run
}

// Finding is one thing the check flags. A kind the pages do not know is
// shown by its text.
type Finding struct {
	Kind        string  `json:"kind"`
	Task        string  `json:"task"`
	Title       *string `json:"title"`
	Coordinator *string `json:"coordinator"`
	Project     *string `json:"project"`
	Since       *string `json:"since"`
	Detail      string  `json:"detail"`
}

// Unjudged is finished work whose review could not be judged. It is no
// warning.
type Unjudged struct {
	Task        string  `json:"task"`
	Title       *string `json:"title"`
	Coordinator *string `json:"coordinator"`
	Why         string  `json:"why"`
}

// CheckDay is what one morning check counted.
type CheckDay struct {
	Day     string           `json:"day"`
	At      *string          `json:"at"`
	Flagged *int64           `json:"flagged"`
	ByKind  map[string]int64 `json:"by_kind"`
}

// WeekChecks are the checks that ran in one week.
type WeekChecks struct {
	Days []CheckDay `json:"days"`
}

// count is a number that is there and not negative, or null.
func count(v any) *int64 {
	f, ok := v.(float64)
	if !ok || math.IsNaN(f) || math.IsInf(f, 0) || f < 0 {
		return nil
	}
	n := num(f)
	return &n
}

// textOrNull is a text, or null where there is none.
func textOrNull(v any, max int) *string {
	s, ok := v.(string)
	if !ok {
		return nil
	}
	s = cleaned.line(s, max)
	return &s
}

// utcTime is a time in UTC with Z, or null where there is none to read.
func utcTime(v any) *string {
	s, ok := v.(string)
	if !ok || len(s) > 40 || !strings.HasSuffix(s, "Z") {
		return nil
	}
	if _, err := time.Parse(time.RFC3339, s); err != nil {
		return nil
	}
	return &s
}

// counts reads {"<name>": number}; null where it is no object. Entries without
// a number are left out.
func counts(v any) map[string]int64 {
	m, ok := v.(map[string]any)
	if !ok {
		return nil
	}
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := map[string]int64{}
	for _, k := range keys {
		n := count(m[k])
		if n == nil || len(out) >= maxClasses {
			continue
		}
		name := cleaned.line(k, 40)
		if name == "" {
			name = "unknown"
		}
		out[name] += *n
	}
	return out
}

// each reads up to max objects of a list; null where v is no list.
func each[T any](v any, max int, f func(map[string]any) (T, bool)) []T {
	l, ok := v.([]any)
	if !ok {
		return nil
	}
	out := []T{}
	for _, it := range l {
		m, ok := it.(map[string]any)
		if !ok || len(out) >= max {
			continue
		}
		if x, keep := f(m); keep {
			out = append(out, x)
		}
	}
	return out
}

func ints(v any) []int {
	l, ok := v.([]any)
	if !ok {
		return nil
	}
	out := []int{}
	for _, it := range l {
		if f, ok := it.(float64); ok && f >= 1 && f <= 1000 && len(out) < 16 {
			out = append(out, int(f))
		}
	}
	return out
}

// sharedCauseRunes is the length agent-sys cuts a cause many failures share at,
// in mid-word and without a sign.
const sharedCauseRunes = 160

// sharedCause reads the text of a cause many failures share. One that agent-sys
// cut ends at its last whole word, with "…".
func sharedCause(c map[string]any) string {
	s := str(c, "cause", 1000)
	raw, _ := c["cause"].(string)
	if utf8.RuneCountInString(raw) != sharedCauseRunes || strings.HasSuffix(s, "…") || strings.HasSuffix(s, "[...]") {
		return s
	}
	// Nothing but blanks is no cause: there is no word to end at.
	if s == "" {
		return ""
	}
	// A blank at the cut was trimmed away: the word before it is whole. Any blank is
	// a boundary, a tab or a line break as much as a space.
	endsAtBlank := strings.TrimRightFunc(raw, unicode.IsSpace) != raw
	if i := strings.LastIndexFunc(s, unicode.IsSpace); i > 0 && !endsAtBlank {
		s = s[:i]
	}
	return strings.TrimRight(s, " ,;:.([{-") + "…"
}

// parseFailures reads one failures section; null where it is no object. list
// adds the single deaths.
func parseFailures(v any, list bool) *Failures {
	m, ok := v.(map[string]any)
	if !ok {
		return nil
	}
	f := &Failures{From: utcTime(m["from"]), To: utcTime(m["to"]), Total: count(m["total"]),
		ByClass: counts(m["by_class"]), ByAgent: counts(m["by_agent"]), CausesNotShown: count(m["causes_not_shown"])}
	f.ByDay = each(m["by_day"], maxDays, func(d map[string]any) (FailureDay, bool) {
		day := str(d, "day", 10)
		return FailureDay{Day: day, Total: count(d["total"]), ByClass: counts(d["by_class"])}, dayRe.MatchString(day)
	})
	f.Causes = each(m["causes"], maxCauses, func(c map[string]any) (Cause, bool) {
		x := Cause{Class: classOf(c, "class"), Cause: sharedCause(c), Count: count(c["count"]), Agents: counts(c["agents"]),
			First: utcTime(c["first"]), Last: utcTime(c["last"]), Example: str(c, "example", 1000)}
		if l, ok := c["jobs"].([]any); ok {
			x.Jobs = []string{}
			for _, j := range l {
				if s, ok := j.(string); ok && len(x.Jobs) < maxJobs {
					x.Jobs = append(x.Jobs, cleaned.line(s, 20))
				}
			}
		}
		if t := str(c, "repair_task", 20); t != "" {
			x.RepairTask = &t
		}
		return x, true
	})
	if !list {
		return f
	}
	f.FailureList = &FailureList{DeathsNotShown: count(m["deaths_not_shown"])}
	f.Deaths = each(m["deaths"], maxFailed, func(d map[string]any) (ReportDeath, bool) {
		return ReportDeath{Death: Death{Job: str(d, "job", 20), Task: str(d, "task", 20), Agent: str(d, "agent", 30), Status: str(d, "status", 10),
			Cause: str(d, "cause", 1000), CauseClass: classOf(d, "cause_class"), EndedAt: isoOrEmpty(str(d, "ended_at", 40))},
			EndedAt: utcTime(d["ended_at"])}, true
	})
	// What the cap above cut is not shown either.
	if l, ok := m["deaths"].([]any); ok && len(l) > maxFailed {
		n := int64(len(l) - maxFailed)
		if f.DeathsNotShown != nil {
			n += *f.DeathsNotShown
		}
		f.DeathsNotShown = &n
	}
	return f
}

// classOf is a cause class by its own text ("unknown" where there is none).
func classOf(m map[string]any, k string) string {
	if c := strings.ToLower(str(m, k, 40)); c != "" {
		return c
	}
	return "unknown"
}

func parseDay(d map[string]any) (CheckDay, bool) {
	day := str(d, "day", 10)
	return CheckDay{Day: day, At: utcTime(d["at"]), Flagged: count(d["flagged"]), ByKind: counts(d["by_kind"])}, dayRe.MatchString(day)
}

func parseChecks(m map[string]any) *Checks {
	c := &Checks{ReviewsSeenAt: utcTime(m["reviews_seen_at"]), Total: count(m["total"]), ByKind: counts(m["by_kind"]),
		UnknownTotal: count(m["unknown_total"]), Days: each(m["days"], maxDays, parseDay)}
	c.Findings = each(m["findings"], maxFindings, func(f map[string]any) (Finding, bool) {
		return Finding{Kind: str(f, "kind", 60), Task: str(f, "task", 20), Title: textOrNull(f["title"], 200),
			Coordinator: textOrNull(f["coordinator"], 80), Project: textOrNull(f["project"], 80),
			Since: utcTime(f["since"]), Detail: str(f, "detail", 300)}, true
	})
	if l, ok := m["findings"].([]any); ok {
		n := int64(max(0, len(l)-maxFindings))
		c.FindingsNotShown = &n
	}
	c.Unknown = each(m["unknown"], maxFindings, func(u map[string]any) (Unjudged, bool) {
		return Unjudged{Task: str(u, "task", 20), Title: textOrNull(u["title"], 200),
			Coordinator: textOrNull(u["coordinator"], 80), Why: str(u, "why", 120)}, true
	})
	return c
}

// weekNames tells whom each entry of a week (a row or a top bot) belongs to, by
// the rules of the running week (rowSource, then oneSeries). rows and top_bots
// are read together, so that a source reads the same in both and no two share a
// name.
func weekNames(m map[string]any, c crew) func(map[string]any) (name, kind string) {
	of := func(e map[string]any) filing {
		s, kind := rowSource(e, c.known, c.work)
		if kind == "" {
			saved, _ := e["name"].(string)
			s = findSource(saved, nil)
		}
		folder, _ := e["bot"].(string)
		return filing{folder, s, kind}
	}
	var all []filing
	add := func(list any, dated bool) {
		l, _ := list.([]any)
		for _, it := range l {
			e, ok := it.(map[string]any)
			if day, _ := e["day"].(string); ok && (!dated || dayRe.MatchString(day)) { // a row that is dropped takes no name
				if f := of(e); f.kind != kindWorkers {
					all = append(all, f)
				}
			}
		}
	}
	add(m["rows"], true)
	add(m["top_bots"], false)
	whom := oneSeries(all)
	srcs := map[string]source{}
	for _, f := range all {
		s, _ := whom(f)
		srcs[s.key] = s
	}
	names := shownNames(srcs)
	return func(e map[string]any) (string, string) {
		f := of(e)
		if f.kind == kindWorkers {
			return workersName, kindWorkers
		}
		s, kind := whom(f)
		if name := names[s.key]; name != "" {
			return name, kind
		}
		return otherFolders, kindOther
	}
}

// reportRows reads the rows of one week and sums those of one name and day;
// null where v is no list. The "bot" of a row is a folder's name: it only tells
// whose the row is and is left out.
func reportRows(v any, whom func(map[string]any) (string, string)) []ReportRow {
	l, ok := v.([]any)
	if !ok {
		return nil
	}
	at := map[[3]string]int{}
	out := []ReportRow{}
	for _, it := range l {
		m, _ := it.(map[string]any)
		day, _ := m["day"].(string)
		if !dayRe.MatchString(day) {
			continue
		}
		name, kind := whom(m)
		key := [3]string{day, name, kind}
		i, seen := at[key]
		if !seen {
			if len(out) >= maxRows {
				continue
			}
			i = len(out)
			at[key] = i
			out = append(out, ReportRow{Day: day, Name: name, Kind: kind})
		}
		t := tokensOf(m)
		out[i].Input += t.Input
		out[i].CacheWrite += t.CacheWrite
		out[i].CacheRead += t.CacheRead
		out[i].Output += t.Output
		out[i].Calls += t.Calls
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Day != out[j].Day {
			return out[i].Day < out[j].Day
		}
		return out[i].Name < out[j].Name
	})
	return out
}

// rankBots gives a week's top bots one line for each name and kind, ranked by
// the sum. The saved list counts every folder by itself, so the answer with the
// rows ranks them again from those, as its days are summed: as many as the list
// had, and the others are what is left of the rows, whatever was saved of them.
// Workers smaller than all it has room for stay among those. Without rows the
// saved entries are summed.
func (u *WeekUsage) rankBots() {
	if u.TopBots == nil {
		return
	}
	var others int64
	var days []TopBot
	if u.WeekDetail != nil {
		for _, r := range u.Rows {
			if n := r.Budgeted(); n > 0 {
				others += n
				days = append(days, TopBot{Name: r.Name, Kind: r.Kind, Tokens: &n})
			}
		}
	}
	top := ranked(days)
	if len(top) == 0 {
		u.TopBots = ranked(u.TopBots)
		return
	}
	top = top[:min(len(top), cmp.Or(len(u.TopBots), topRows))]
	for _, b := range top {
		others -= *b.Tokens
	}
	u.TopBots, u.OtherBotsTokens = top, &others
}

// ranked sums the entries of one name and kind, the most tokens first. An entry
// nobody knows the tokens of adds nothing and, alone, comes last.
func ranked(bots []TopBot) []TopBot {
	at := map[[2]string]int{}
	out := []TopBot{}
	for _, b := range bots {
		key := [2]string{b.Name, b.Kind}
		i, seen := at[key]
		if !seen {
			at[key] = len(out)
			out = append(out, b)
		} else if b.Tokens != nil {
			n := *b.Tokens
			if had := out[i].Tokens; had != nil {
				n += *had
			}
			out[i].Tokens = &n
		}
	}
	tokens := func(b TopBot) int64 {
		if b.Tokens == nil {
			return -1
		}
		return *b.Tokens
	}
	slices.SortFunc(out, func(a, b TopBot) int {
		return cmp.Or(cmp.Compare(tokens(b), tokens(a)), cmp.Compare(a.Name, b.Name), cmp.Compare(a.Kind, b.Kind))
	})
	return out
}

func parseWeekUsage(v any, detail bool, c crew) *WeekUsage {
	m, ok := v.(map[string]any)
	if !ok {
		return nil
	}
	u := &WeekUsage{Metric: str(m, "metric", 60), WeekUsed: count(m["week_used"]), WeeklyTokens: count(m["weekly_tokens"]),
		BudgetState: str(m, "budget_state", 20), Reached100At: utcTime(m["reached_100_at"]),
		AlertsSent: ints(m["alerts_sent"]), AlertMarks: ints(m["alert_marks"]), OtherBotsTokens: count(m["other_bots_tokens"])}
	if p, ok := m["percent"].(float64); ok && !math.IsNaN(p) && !math.IsInf(p, 0) && p >= 0 {
		u.Percent = &p
	}
	if c, ok := m["complete"].(bool); ok {
		u.Complete = &c
	}
	if u.BudgetState != "set" && u.BudgetState != "none" {
		u.BudgetState = "unknown"
		u.WeeklyTokens, u.Percent, u.AlertsSent = nil, nil, nil
	}
	whom := weekNames(m, c)
	u.TopBots = each(m["top_bots"], maxTop, func(b map[string]any) (TopBot, bool) {
		name, kind := whom(b)
		return TopBot{Name: name, Kind: kind, Tokens: count(b["tokens"])}, true
	})
	u.TopTasks = each(m["top_tasks"], maxTop, func(t map[string]any) (TopTask, bool) {
		return TopTask{Task: str(t, "task", 20), Title: str(t, "title", 200), Tokens: count(t["tokens"])}, true
	})
	u.TopJobs = each(m["top_jobs"], maxTop, func(j map[string]any) (TopJob, bool) {
		return TopJob{Job: str(j, "job", 20), Task: str(j, "task", 20), Tokens: count(j["tokens"])}, true
	})
	if detail {
		u.WeekDetail = &WeekDetail{Rows: reportRows(m["rows"], whom)}
		if l, ok := m["tasks"].([]any); ok {
			u.Tasks = []ReportTask{}
			for _, t := range ParseTasks(map[string]any{"rows": l}) {
				u.Tasks = append(u.Tasks, ReportTask{TaskRow: t, DoneAt: utcTime(t.DoneAt)})
			}
		}
	}
	u.rankBots()
	return u
}

// validWeek tells whether key is a week's key, a date like 2026-03-02.
func validWeek(key string) bool {
	if !dayRe.MatchString(key) {
		return false
	}
	_, err := time.Parse("2006-01-02", key)
	return err == nil
}

// parseWeeks reads the saved weeks of an answer, without the running week:
// one that has not ended at now is left out. ok is false where the answer has
// no list of weeks.
func parseWeeks(doc map[string]any, now time.Time, detail bool, c crew) (weeks []Week, ok bool) {
	weeks = each(doc["weeks"], maxWeeks, func(m map[string]any) (Week, bool) {
		w := Week{Week: str(m, "week", 10), WeekStart: utcTime(m["week_start"]), WeekEnd: utcTime(m["week_end"]),
			SavedAt: utcTime(m["saved_at"]), Origin: str(m, "origin", 20)}
		// A week that runs is left out, however its end is written.
		if end, err := time.Parse(time.RFC3339, str(m, "week_end", 40)); !validWeek(w.Week) || err == nil && end.After(now) {
			return w, false
		}
		w.Usage = parseWeekUsage(m["usage"], detail, c)
		w.Failures = parseFailures(m["failures"], false)
		if c, ok := m["checks"].(map[string]any); ok {
			w.Checks = &WeekChecks{Days: each(c["days"], maxDays, parseDay)}
		}
		return w, true
	})
	return weeks, weeks != nil
}
