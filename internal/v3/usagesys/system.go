package usagesys

import (
	"context"
	"encoding/json"
	"maps"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
)

// DeathWindowDays is the window of the deaths by cause class.
const DeathWindowDays = 7

// CauseClasses are the classes agent-sys gives a job that died or failed
// (docs/CONTRACTS.md section 4), in the order the page lists them.
var CauseClasses = []string{"env", "model", "tool", "grader"}

// dueAfter is how old a cadence's last run may get before it counts as
// overdue (seconds): the cadence's period with some slack.
var dueAfter = map[string]int64{"minute": 180, "hourly": 2 * 3600, "daily": 26 * 3600, "weekly": 8 * 86400}

// Cadence is one sweep cadence's last run.
type Cadence struct {
	Name    string `json:"name"`
	LastRun string `json:"last_run"`
	Summary string `json:"summary"`
	AgeS    *int64 `json:"age_s"`
	DueS    int64  `json:"due_after_s"`
	Stale   bool   `json:"stale"`
}

// Notification is one line of the notification log.
type Notification struct {
	TS   string `json:"ts"`
	Kind string `json:"kind"`
	Text string `json:"text"`
}

// Death is one job that died or failed.
type Death struct {
	Job        string `json:"job"`
	Task       string `json:"task"`
	Agent      string `json:"agent"`
	Status     string `json:"status"`
	Cause      string `json:"cause"`
	CauseClass string `json:"cause_class"`
	EndedAt    string `json:"ended_at"`
}

// Deaths are the deaths of the window and their count per class.
type Deaths struct {
	WindowDays int            `json:"window_days"`
	Partial    bool           `json:"partial"` // only the last 24 h were available
	Items      []Death        `json:"items"`
	ByClass    map[string]int `json:"by_class"`
	// Total is the failures report's count; null where the counts are of the
	// listed deaths only. Capped: those may be too low, as that list is full.
	Total  *int64 `json:"total"`
	Capped bool   `json:"capped"`
	// Report is the state of the last answer of the failures report ("" where
	// it was not asked). It is "unknown" where none has come yet, and where an
	// "ok" one had no counts. "ok" without a Total: the report is too old.
	Report string `json:"report"`
}

// deathRows is where agent-sys's list of deaths stops.
const deathRows = 200

// pageClass is a cause class as the System page lists it: those it does not
// name are "other".
func pageClass(c string) string {
	if slices.Contains(CauseClasses, c) {
		return c
	}
	return "other"
}

// counts tells whether the answer holds the counts of the deaths.
func (f FailuresView) counts() bool {
	return f.State == StateOK && f.Failures != nil && f.Failures.Total != nil && f.Failures.ByClass != nil
}

// countedBy is the one rule of the counts, whatever the speed of the command.
// d, made from `auto status`, gets the counts and the list of the last answer a
// where that has counts and is at most reportFresh old at now. Else d stays as
// it is, and Report says the state of that answer.
func countedBy(d Deaths, a *answered, now time.Time) Deaths {
	if a == nil {
		d.Report = StateUnknown
		return d
	}
	f := a.view
	d.Report = f.State
	if !f.counts() {
		if f.State == StateOK {
			d.Report = StateUnknown
		}
		return d
	}
	if now.Sub(a.at) > reportFresh {
		return d
	}
	r := f.Failures
	d.Total, d.Capped, d.Partial = r.Total, false, false
	d.ByClass = map[string]int{}
	for _, c := range CauseClasses {
		d.ByClass[c] = 0 // the report counts them all: none is one of 0
	}
	for c, n := range r.ByClass {
		d.ByClass[pageClass(c)] += int(n)
	}
	if d.ByClass["other"] == 0 {
		delete(d.ByClass, "other")
	}
	if r.FailureList != nil && r.Deaths != nil {
		d.Items = withNewer(r, a.at, d.Items)
	}
	return d
}

// withNewer is the report's list of deaths, headed by those of listed that are
// not in it and ended since the report: since its "to", else since it was asked.
func withNewer(r *Failures, asked time.Time, listed []Death) []Death {
	until := asked.Truncate(time.Second)
	if r.To != nil {
		if t, err := time.Parse(time.RFC3339, *r.To); err == nil {
			until = t
		}
	}
	in := map[string]bool{}
	for _, x := range r.Deaths {
		in[x.Job] = true
	}
	out := []Death{}
	for _, x := range listed {
		if t, err := time.Parse(time.RFC3339, x.EndedAt); err == nil && !t.Before(until) && !in[x.Job] {
			out = append(out, x)
		}
	}
	for _, x := range r.Deaths {
		x.CauseClass = pageClass(x.CauseClass)
		out = append(out, x.Death)
	}
	return out
}

// VaultPending is a vault request waiting for approval.
type VaultPending struct {
	Request   string `json:"request"`
	Role      string `json:"role"`
	Tier      int    `json:"tier"`
	Requester string `json:"requester"`
	Task      string `json:"task"`
	Since     string `json:"since"`
}

// VaultPass is a granted pass with its time left.
type VaultPass struct {
	Pass      string `json:"pass"`
	Role      string `json:"role"`
	Requester string `json:"requester"`
	ExpiresIn int64  `json:"expires_in_s"`
}

// VaultFailed is a pass whose revocation was not confirmed.
type VaultFailed struct {
	Pass      string `json:"pass"`
	Role      string `json:"role"`
	Requester string `json:"requester"`
	TTLEnds   string `json:"ttl_ends"`
}

// Vault is what status says about the vault.
type Vault struct {
	Pending      []VaultPending `json:"pending"`
	Passes       []VaultPass    `json:"passes"`
	RevokeFailed []VaultFailed  `json:"revoke_failed"`
}

// Denial is one command the guard hook refused.
type Denial struct {
	TS     string `json:"ts"`
	Actor  string `json:"actor"`
	Rule   string `json:"rule"`
	Detail string `json:"detail"`
}

// Feed is the work feed's own state.
type Feed struct {
	Source    string   `json:"source"`
	FreshS    *float64 `json:"fresh_s"`
	IntervalS int64    `json:"interval_s"`
	Error     string   `json:"error"`
}

// Unavailable is a part the status document says it cannot answer for, or a
// check of its own that fails, under its own name.
type Unavailable struct {
	Name string `json:"name"`
	Text string `json:"text"`
}

// MemoryProbe is the last run of the daily memory test on record.
type MemoryProbe struct {
	OK     bool   `json:"ok"`
	At     string `json:"at"`
	Failed []int  `json:"failed"` // the numbers of the checks that failed
}

// maxFailedChecks is how many numbers of failed checks are passed on.
const maxFailedChecks = 50

// maxUnavailable is how many parts are passed on.
const maxUnavailable = 20

var partRe = regexp.MustCompile(`^[a-z][a-z0-9_]{0,39}$`)

// ParseUnavailable reads status's "unavailable": {name: why}. An entry whose
// name is no plain name or one that redaction changes, or whose text is none or
// holds a control character or one that turns the text's direction, is left out.
func ParseUnavailable(v any) []Unavailable {
	m, _ := v.(map[string]any)
	out := []Unavailable{}
	for name, why := range m {
		s, _ := why.(string)
		text := cleaned.line(s, 500)
		plain := partRe.MatchString(name) && cleaned.line(name, 0) == name
		if plain && text != "" && strings.IndexFunc(text, unsafeRune) < 0 {
			out = append(out, Unavailable{Name: name, Text: text})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out[:min(len(out), maxUnavailable)]
}

// ParseMemoryProbe reads status's "memory_probe". It is nil where no run is on
// record, and where the answer is not what the contract says: a test is never
// said to have passed or failed from half an answer.
func ParseMemoryProbe(v any) *MemoryProbe {
	m, _ := v.(map[string]any)
	ok, isBool := m["ok"].(bool)
	at, _ := m["at"].(string)
	failed, isList := m["failed"].([]any)
	if _, err := time.Parse(time.RFC3339, at); err != nil || !isBool || !isList {
		return nil
	}
	out := &MemoryProbe{OK: ok, At: at, Failed: []int{}}
	for _, x := range failed {
		if n, is := x.(float64); is && n >= 1 && n <= 1e6 && n == float64(int(n)) && len(out.Failed) < maxFailedChecks {
			out.Failed = append(out.Failed, int(n))
		}
	}
	return out
}

// SystemView is the answer of GET /api/v3/system.
type SystemView struct {
	Schema      int    `json:"schema"`
	Mode        string `json:"mode"`
	GeneratedAt string `json:"generated_at"`
	// Now is the server's clock at the answer: the page counts ages from it, as
	// the reading may be old.
	Now           string            `json:"now"`
	Cadences      []Cadence         `json:"cadences"`
	Notifications []Notification    `json:"notifications"`
	Deaths        Deaths            `json:"deaths"`
	Vault         Vault             `json:"vault"`
	Denials       []Denial          `json:"denials"` // null: agent-sys does not expose them
	Feed          Feed              `json:"feed"`
	Errors        map[string]string `json:"errors"`
	Error         string            `json:"error"`
	// Unavailable and MemoryProbe are of the status document.
	Unavailable []Unavailable `json:"unavailable"`
	MemoryProbe *MemoryProbe  `json:"memory_probe"`
	// Titles names tasks and jobs by id, for the links of the log at the first
	// look.
	Titles map[string]string `json:"titles"`
	// gotStatus and gotAuto say that the view holds what that command gave,
	// now or in an earlier reading.
	gotStatus, gotAuto bool
	// vaultAt is when the passes' time left was read; seq tells one reading
	// from another.
	vaultAt time.Time
	seq     int64
}

func (v SystemView) number() int64 { return v.seq }

func str(m map[string]any, k string, max int) string {
	s, _ := m[k].(string)
	return cleaned.line(s, max)
}

func isoOrEmpty(s string) string {
	if _, err := time.Parse(time.RFC3339, s); err != nil {
		return ""
	}
	return s
}

func list(v any, max int) []map[string]any {
	var out []map[string]any
	if l, ok := v.([]any); ok {
		for _, it := range l {
			if m, ok := it.(map[string]any); ok && len(out) < max {
				out = append(out, m)
			}
		}
	}
	return out
}

// ageAt sets the age of the last run at now, and whether that is overdue.
func (c *Cadence) ageAt(now time.Time) {
	t, err := time.Parse(time.RFC3339, c.LastRun)
	if err != nil {
		c.AgeS, c.Stale = nil, c.DueS > 0 // never ran
		return
	}
	age := max(0, int64(now.Sub(t)/time.Second))
	c.AgeS = &age
	c.Stale = c.DueS > 0 && age > c.DueS
}

// ParseCadences reads the cadences and judges which are overdue at now.
func ParseCadences(v any, now time.Time) []Cadence {
	out := []Cadence{}
	for _, m := range list(v, 16) {
		c := Cadence{Name: str(m, "name", 20), LastRun: isoOrEmpty(str(m, "last_run", 40)), Summary: str(m, "summary", 300)}
		if c.Name == "" {
			continue
		}
		c.DueS = dueAfter[c.Name]
		c.ageAt(now)
		out = append(out, c)
	}
	order := map[string]int{"minute": 0, "hourly": 1, "daily": 2, "weekly": 3}
	sort.SliceStable(out, func(i, j int) bool {
		a, aok := order[out[i].Name]
		b, bok := order[out[j].Name]
		if aok != bok {
			return aok
		}
		return a < b
	})
	return out
}

// ParseNotifications reads the notification log tail (newest first).
func ParseNotifications(v any) []Notification {
	out := []Notification{}
	for _, m := range list(v, 50) {
		out = append(out, Notification{TS: isoOrEmpty(str(m, "ts", 40)), Kind: str(m, "kind", 40), Text: str(m, "text", 300)})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].TS > out[j].TS })
	return out
}

// ParseDeaths reads job deaths, keeps those inside the window and counts them
// per cause class (an unknown or missing class is "other").
func ParseDeaths(v any, now time.Time, partial bool) Deaths {
	d := Deaths{WindowDays: DeathWindowDays, Partial: partial, Items: []Death{}, ByClass: map[string]int{}}
	for _, c := range CauseClasses {
		d.ByClass[c] = 0
	}
	cut := now.AddDate(0, 0, -DeathWindowDays)
	for _, m := range list(v, 500) {
		end := isoOrEmpty(str(m, "ended_at", 40))
		if t, err := time.Parse(time.RFC3339, end); err != nil || t.Before(cut) {
			continue
		}
		x := Death{Job: str(m, "job", 20), Task: str(m, "task", 20), Agent: str(m, "agent", 30), Status: str(m, "status", 10),
			Cause: str(m, "cause", 1000), CauseClass: strings.ToLower(str(m, "cause_class", 20)), EndedAt: end}
		if _, known := d.ByClass[x.CauseClass]; !known {
			x.CauseClass = "other"
		}
		d.ByClass[x.CauseClass]++
		d.Items = append(d.Items, x)
	}
	sort.SliceStable(d.Items, func(i, j int) bool { return d.Items[i].EndedAt > d.Items[j].EndedAt })
	if d.ByClass["other"] == 0 {
		delete(d.ByClass, "other")
	}
	return d
}

// tierOf is a request's tier, 1 to 3; 0 where it is no such number, as on a
// request whose tier the reader is not told.
func tierOf(v any) int {
	if f, ok := v.(float64); ok && (f == 1 || f == 2 || f == 3) {
		return int(f)
	}
	return 0
}

// ParseVault reads status's vault section.
func ParseVault(v any) Vault {
	out := Vault{Pending: []VaultPending{}, Passes: []VaultPass{}, RevokeFailed: []VaultFailed{}}
	m, _ := v.(map[string]any)
	for _, x := range list(m["pending"], 100) {
		out.Pending = append(out.Pending, VaultPending{Request: str(x, "request", 20), Role: str(x, "role", 60), Tier: tierOf(x["tier"]),
			Requester: str(x, "requester", 40), Task: str(x, "task", 20), Since: isoOrEmpty(str(x, "since", 40))})
	}
	for _, x := range list(m["passes"], 100) {
		out.Passes = append(out.Passes, VaultPass{Pass: str(x, "pass", 20), Role: str(x, "role", 60), Requester: str(x, "requester", 40), ExpiresIn: num(x["expires_in_s"])})
	}
	for _, x := range list(m["revoke_failed"], 100) {
		out.RevokeFailed = append(out.RevokeFailed, VaultFailed{Pass: str(x, "pass", 20), Role: str(x, "role", 60), Requester: str(x, "requester", 40), TTLEnds: isoOrEmpty(str(x, "ttl_ends", 40))})
	}
	return out
}

// ParseDenials reads the guard hook's recent denials; nil when the key is
// absent (agent-sys does not expose them).
func ParseDenials(v any) []Denial {
	l, ok := v.([]any)
	if !ok {
		return nil
	}
	out := []Denial{}
	for _, m := range list(l, 50) {
		out = append(out, Denial{TS: isoOrEmpty(str(m, "ts", 40)), Actor: str(m, "actor", 40), Rule: str(m, "rule", 80), Detail: str(m, "detail", 300)})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].TS > out[j].TS })
	return out
}

func feedOf(raw map[string]json.RawMessage) Feed {
	f := Feed{}
	_ = json.Unmarshal(raw["source"], &f.Source)
	_ = json.Unmarshal(raw["fresh_s"], &f.FreshS)
	_ = json.Unmarshal(raw["interval_s"], &f.IntervalS)
	_ = json.Unmarshal(raw["error"], &f.Error)
	f.Error = cleaned.line(f.Error, 300)
	return f
}

// keep puts into v what a command that fails now gave before, in last. The
// view is then as old as that reading. A status that fails keeps the rest too,
// for what auto status does not say.
func (v *SystemView) keep(last SystemView, status, auto bool) {
	if !status && !auto {
		return
	}
	v.GeneratedAt = last.GeneratedAt
	v.Cadences, v.Notifications, v.Deaths = last.Cadences, last.Notifications, last.Deaths
	if status {
		v.Vault, v.vaultAt, v.Unavailable, v.MemoryProbe = last.Vault, last.vaultAt, last.Unavailable, last.MemoryProbe
		v.Titles = maps.Clone(last.Titles)
	}
	if auto {
		v.Denials = last.Denials
	}
}

func (s *Service) systemLive(ctx context.Context, started func(time.Time)) SystemView {
	var wg sync.WaitGroup
	var status, auto map[string]any
	var statusErr, autoErr error
	var statusAt time.Time
	wg.Add(2)
	go func() {
		defer wg.Done()
		status, statusErr = s.askStatus(ctx, started)
		statusAt = s.now()
	}()
	go func() { defer wg.Done(); auto, autoErr = s.run.JSON(ctx, "auto", "status", "--json") }()
	wg.Wait()
	// The reading is as old as its end, the passes' time left as status's.
	now := s.now().UTC()
	v := SystemView{Schema: 1, Mode: "live", GeneratedAt: now.Format(time.RFC3339), Cadences: []Cadence{}, Notifications: []Notification{},
		Deaths: ParseDeaths(nil, now, false), Vault: ParseVault(nil), Errors: map[string]string{}, Unavailable: []Unavailable{}, Titles: map[string]string{},
		vaultAt: now, seq: s.system.readings.Add(1)}
	last, _, _ := s.system.newest(now, s.o.TTL)
	lostStatus, lostAuto := statusErr != nil && last.gotStatus, autoErr != nil && last.gotAuto
	v.gotStatus, v.gotAuto = statusErr == nil || lostStatus, autoErr == nil || lostAuto
	v.keep(last, lostStatus, lostAuto)
	if statusErr != nil {
		v.Errors["status"] = statusErr.Error()
		v.Error = "agent-sys did not answer: " + statusErr.Error()
	} else {
		v.Vault, v.vaultAt = ParseVault(status["vault"]), statusAt
		v.Unavailable = ParseUnavailable(status["unavailable"])
		v.MemoryProbe = ParseMemoryProbe(status["memory_probe"])
		v.Titles = ParseTitles(status)
		w, _ := status["workers"].(map[string]any)
		jobTitles(v.Titles, w["running"], w["recent_deaths"])
		// What status says of the rest stands only where auto status never did.
		if !lostAuto {
			if w != nil {
				v.Deaths = ParseDeaths(w["recent_deaths"], now, true)
			}
			v.readLogs(status, now)
		}
	}
	if autoErr != nil {
		v.Errors["automation"] = autoErr.Error()
		if lostAuto && v.Error == "" {
			v.Error = "agent-sys did not answer: " + autoErr.Error()
		}
		return v
	}
	s.noteReports(auto)
	v.readLogs(auto, now)
	if l, has := auto["deaths_7d"]; has {
		v.Deaths = ParseDeaths(l, now, false)
		rows, _ := l.([]any)
		v.Deaths.Capped = len(rows) >= deathRows
	}
	v.Denials = ParseDenials(auto["denials"])
	jobTitles(v.Titles, auto["deaths_7d"])
	return v
}

// readLogs takes the cadences and the notifications of a command's document,
// where it has them.
func (v *SystemView) readLogs(doc map[string]any, now time.Time) {
	if c, has := doc["cadences"]; has {
		v.Cadences = ParseCadences(c, now)
	}
	if n, has := doc["notifications"]; has {
		v.Notifications = ParseNotifications(n)
	}
}
