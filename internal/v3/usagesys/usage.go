package usagesys

import (
	"context"
	"math"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"agentmonitor/internal/redact"
)

// Metric is what the weekly budget counts: input + cache write + output
// (cache reads are not counted).
const Metric = "input+cache_write+output"

// Days is how many days the page draws.
const Days = 14

const maxRows = 5000

// maxName is how long a row's name may be, in runes.
const maxName = 80

var (
	dayRe  = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	taskRe = regexp.MustCompile(`^T-[0-9]{1,9}$`)
)

// Tokens are the four kinds of tokens and the number of calls.
type Tokens struct {
	Input      int64 `json:"input"`
	CacheWrite int64 `json:"cache_write"`
	CacheRead  int64 `json:"cache_read"`
	Output     int64 `json:"output"`
	Calls      int64 `json:"calls"`
}

// Budgeted is what counts against the weekly budget.
func (t Tokens) Budgeted() int64 { return t.Input + t.CacheWrite + t.Output }

// Row is one bot, project or the other folders on one day, or all workers on
// one day.
type Row struct {
	Day string `json:"day"`
	Bot string `json:"bot"`
	// Kind is what a ReportRow says; left out on a job's row, and where
	// agent-sys gives no row of the series one and it is not below the work
	// folder.
	Kind string `json:"kind,omitempty"`
	Tokens
}

// TaskRow is one task's tokens (DoneAt is set when agent-sys knows when the
// task finished).
type TaskRow struct {
	Task   string `json:"task"`
	DoneAt string `json:"done_at,omitempty"`
	Tokens
}

// JobRow is what one job's session used today.
type JobRow struct {
	Job string `json:"job"`
	Tokens
}

var jobRe = regexp.MustCompile(`^J-[0-9]{1,9}$`)

// ParseJobsToday reads today's tokens of each job from `asys status --json`:
// usage.today.by_bot holds them as "worker:<job>" beside the bots' folders.
// Only a job that used something the budget counts is kept, the most first.
func ParseJobsToday(doc map[string]any) []JobRow {
	usage, _ := doc["usage"].(map[string]any)
	today, _ := usage["today"].(map[string]any)
	by, _ := today["by_bot"].(map[string]any)
	out := []JobRow{}
	for name, v := range by {
		job, isJob := strings.CutPrefix(name, "worker:")
		m, _ := v.(map[string]any)
		if !isJob || !jobRe.MatchString(job) {
			continue
		}
		if r := (JobRow{Job: job, Tokens: tokensOf(m)}); r.Budgeted() > 0 {
			out = append(out, r)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if a, b := out[i].Budgeted(), out[j].Budgeted(); a != b {
			return a > b
		}
		return out[i].Job < out[j].Job
	})
	return out[:min(len(out), maxRows)]
}

// ParseTitles reads the titles of the tasks `asys status --json` lists, under
// each coordinator and among those that need the owner.
func ParseTitles(doc map[string]any) map[string]string {
	out := map[string]string{}
	add := func(list any) {
		items, _ := list.([]any)
		for _, it := range items {
			t, _ := it.(map[string]any)
			id, _ := t["task"].(string)
			if title := str(t, "title", 200); taskRe.MatchString(id) && title != "" && len(out) < maxRows {
				out[id] = title
			}
		}
	}
	add(doc["needs_owner"])
	coordinators, _ := doc["coordinators"].([]any)
	for _, c := range coordinators {
		m, _ := c.(map[string]any)
		for _, state := range []string{"active", "stalled", "waiting", "planned", "done_recent"} {
			add(m[state])
		}
	}
	return out
}

// jobTitles names each job of the lists, the status's and the automation's, by
// the title of its task where the titles have it.
func jobTitles(titles map[string]string, lists ...any) {
	for _, l := range lists {
		for _, j := range list(l, maxRows) {
			id, _ := j["job"].(string)
			task, _ := j["task"].(string)
			if title := titles[task]; title != "" && jobRe.MatchString(id) {
				titles[id] = title
			}
		}
	}
}

// jobsErrors says why today's jobs may be missing: the status did not answer
// ("status"), or it says it could not read its usage ("usage"). Neither is a
// time in which no job ran.
func jobsErrors(errs map[string]string, status map[string]any, err error) {
	if err != nil {
		errs["status"] = err.Error()
		return
	}
	for _, p := range ParseUnavailable(status["unavailable"]) {
		if p.Name == "usage" {
			errs["usage"] = p.Text
		}
	}
}

// Quota is the usage brake's state.
type Quota struct {
	WeeklyTokens *int64   `json:"weekly_tokens"`
	Metric       string   `json:"metric"`
	WeekUsed     int64    `json:"week_used"`
	Percent      *float64 `json:"percent"`
	AlertsSent   []int    `json:"alerts_sent"`
	// AlertMarks are the levels of the week's alerts in percent; null where
	// the answer does not say.
	AlertMarks []int `json:"alert_marks"`
	Brake      bool  `json:"brake"`
	// WeekStart and WeekEnd (exclusive) bound the week the answer counts;
	// null where it does not say.
	WeekStart *string `json:"week_start"`
	WeekEnd   *string `json:"week_end"`
}

// UsageView is the answer of GET /api/v3/usage.
type UsageView struct {
	Schema      int               `json:"schema"`
	Mode        string            `json:"mode"` // demo | live | off
	GeneratedAt string            `json:"generated_at"`
	Metric      string            `json:"metric"`
	Days        []string          `json:"days"`
	Rows        []Row             `json:"rows"`
	Tasks       []TaskRow         `json:"tasks"`
	Quota       *Quota            `json:"quota"`
	Skipped     int64             `json:"skipped"`
	Errors      map[string]string `json:"errors"`
	Error       string            `json:"error"`
	// Folders is the folder of a row's bot, where it is known.
	Folders map[string]string `json:"folders,omitempty"`
	// JobsToday is what each job used today, the only tokens agent-sys hands
	// out by job for a week that runs.
	JobsToday []JobRow `json:"jobs_today"`
	// Titles names the tasks the status lists, those open and those done in the
	// last day, so a ranked task has its title at the first look.
	Titles map[string]string `json:"titles"`
	// JobsWeek is the running week by job; null with an asys that has no such
	// report, while it is being read (JobsPending), and where it did not answer
	// (errors.jobs_week says why) with none kept from before.
	JobsWeek *JobsWeek `json:"jobs_week"`
	// JobsPending says that the week's jobs follow: their report is being read.
	JobsPending bool `json:"jobs_pending,omitempty"`
	// seq tells one reading from another.
	seq int64
}

func (v UsageView) number() int64 { return v.seq }

func dayList(now time.Time) []string {
	now = now.UTC()
	out := make([]string, Days)
	for i := range out {
		out[Days-1-i] = now.AddDate(0, 0, -i).Format("2006-01-02")
	}
	return out
}

func num(v any) int64 {
	switch x := v.(type) {
	case float64:
		if math.IsNaN(x) || math.IsInf(x, 0) || x < 0 {
			return 0
		}
		if x > 1e15 {
			return 1e15
		}
		return int64(x)
	}
	return 0
}

func tokensOf(m map[string]any) Tokens {
	return Tokens{Input: num(m["input"]), CacheWrite: num(m["cache_write"]), CacheRead: num(m["cache_read"]), Output: num(m["output"]), Calls: num(m["calls"])}
}

// cleanName tells whether a name may be shown as it is: it is showable and not
// too long. Nothing is cut here: nameSources does that.
func cleanName(s string) (string, bool) {
	s = redact.Line(s, 0)
	return s, showable(s) && utf8.RuneCountInString(s) <= maxName
}

// showable tells whether a redacted text may be shown at any length. Any writing
// is fine; refused are an empty text, one with control characters and one that
// redaction had to mask.
func showable(s string) bool {
	return s != "" && !strings.Contains(s, redact.Mask) && strings.IndexFunc(s, unsafeRune) < 0
}

// unsafeRune is a control character, or one that turns the text's direction.
func unsafeRune(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) }

// ParseRows reads the output of `asys usage report --json --by day,bot`:
// {"rows": [{day, bot, ...}]} (schema 1), or the older keyed form
// {"<bot>|<day>": {...}, "skipped": n}. Days outside days are dropped.
func ParseRows(doc map[string]any, days []string) (rows []Row, skipped int64) {
	rows = []Row{} // an empty ledger is an empty list, never null
	keep := map[string]bool{}
	for _, d := range days {
		keep[d] = true
	}
	add := func(day, bot string, m map[string]any) {
		if !keep[day] || len(rows) >= maxRows {
			return
		}
		kind, _ := m["kind"].(string)
		b, ok := cleanName(bot)
		switch {
		case ok:
		case strings.HasPrefix(bot, "worker:"):
			b, kind = workersName, kindWorkers
		default:
			b, kind = otherFolders, kindOther
		}
		rows = append(rows, Row{Day: day, Bot: b, Kind: kind, Tokens: tokensOf(m)})
	}
	skipped = num(doc["skipped"])
	if list, ok := doc["rows"].([]any); ok {
		for _, it := range list {
			m, _ := it.(map[string]any)
			day, _ := m["day"].(string)
			bot, _ := m["bot"].(string)
			if m != nil && dayRe.MatchString(day) {
				add(day, bot, m)
			}
		}
	} else {
		for k, v := range doc {
			m, _ := v.(map[string]any)
			i := strings.LastIndex(k, "|")
			if m == nil || i < 0 || !dayRe.MatchString(k[i+1:]) {
				continue
			}
			add(k[i+1:], k[:i], m)
		}
	}
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].Day != rows[j].Day {
			return rows[i].Day < rows[j].Day
		}
		return rows[i].Bot < rows[j].Bot
	})
	return
}

// ParseTasks reads `asys usage report --json --by task`: {"rows": [{task, ...}]}
// or the older keyed form {"<task>": {...}}. Only ids like T-12 are kept (the
// ledger also holds "unknown").
func ParseTasks(doc map[string]any) []TaskRow {
	out := []TaskRow{} // no task rows is an empty list, never null
	add := func(task string, m map[string]any) {
		if !taskRe.MatchString(task) || len(out) >= maxRows {
			return
		}
		r := TaskRow{Task: task, Tokens: tokensOf(m)}
		if d, _ := m["done_at"].(string); d != "" {
			if _, err := time.Parse(time.RFC3339, d); err == nil {
				r.DoneAt = d
			}
		}
		out = append(out, r)
	}
	if list, ok := doc["rows"].([]any); ok {
		for _, it := range list {
			m, _ := it.(map[string]any)
			t, _ := m["task"].(string)
			if m != nil {
				add(t, m)
			}
		}
	} else {
		for k, v := range doc {
			if m, ok := v.(map[string]any); ok {
				add(k, m)
			}
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Budgeted() > out[j].Budgeted() })
	return out
}

// ParseQuota reads the quota state. A missing weekly_tokens (or null) means
// no budget is set.
func ParseQuota(doc map[string]any) *Quota {
	q := &Quota{Metric: Metric, WeekUsed: num(doc["week_used"]), AlertsSent: []int{}, AlertMarks: ints(doc["alert_marks"]),
		WeekStart: utcTime(doc["week_start"]), WeekEnd: utcTime(doc["week_end"])}
	if w, ok := doc["weekly_tokens"].(float64); ok && w > 0 {
		v := int64(w)
		q.WeeklyTokens = &v
	}
	if m, ok := doc["metric"].(string); ok && m != "" {
		q.Metric = redact.Line(m, 60)
	}
	if p, ok := doc["percent"].(float64); ok && !math.IsNaN(p) && !math.IsInf(p, 0) && p >= 0 {
		q.Percent = &p
	}
	if sent := ints(doc["alerts_sent"]); sent != nil {
		q.AlertsSent = sent
	}
	q.Brake, _ = doc["brake"].(bool)
	return q
}

type cached[T any] struct {
	mu     sync.Mutex
	at     time.Time
	data   T
	ok     bool      // data is to be given as it is, until the TTL ends
	has    bool      // data holds a reading, current or not
	gen    uint64    // moved by drop: what began before is out of date
	flight *call[T]  // the reading that is going
	change time.Time // the last change a drop was told of
}

// call is one reading, shared by those who wait for it.
type call[T any] struct {
	done    chan struct{}
	started bool // a command has begun; until then every request may join
	stale   bool // a command it joined began before the last change
	gen     uint64
	data    T
}

// drop forgets the kept answer. It does not wait for a reading that is going;
// that one is neither kept nor shared with a later request.
func (c *cached[T]) drop() { c.dropAt(time.Time{}) }

// dropAt is drop for a change made at at.
func (c *cached[T]) dropAt(at time.Time) {
	c.mu.Lock()
	if at.After(c.change) {
		c.change = at
	}
	c.ok = false
	c.gen++
	c.mu.Unlock()
}

// get returns the kept answer or reads one. read tells started when each of its
// commands starts (runlimit.OnStart): a command rests before it does, and a
// change made meanwhile is still seen by it.
func (c *cached[T]) get(now time.Time, ttl time.Duration, read func(started func(time.Time)) T) T {
	asked := time.Now()
	c.mu.Lock()
	if c.currentLocked(now, ttl) {
		defer c.mu.Unlock()
		return c.data
	}
	prev := c.flight
	if f := prev; f != nil && !f.stale && (!f.started || f.gen == c.gen) {
		c.mu.Unlock()
		<-f.done
		return f.data
	}
	f := &call[T]{done: make(chan struct{})}
	c.flight = f
	c.mu.Unlock()
	if prev != nil {
		<-prev.done // one reading at a time, and one waiting for it
	}
	f.data = read(func(at time.Time) {
		c.mu.Lock()
		defer c.mu.Unlock()
		if !f.started {
			f.started, f.gen = true, c.gen
		}
		f.stale = f.stale || at.Before(c.change)
	})
	c.mu.Lock()
	if c.flight == f {
		c.flight = nil
	}
	// Readings come one after the other, so this is the newest.
	c.data, c.has, c.ok = f.data, true, f.gen == c.gen && !f.stale
	if c.ok {
		// A reading is as old as its end: one slower than ttl would be out of
		// date as it came, and be read again for every change it told of.
		c.at = now.Add(time.Since(asked))
	}
	c.mu.Unlock()
	close(f.done)
	return f.data
}

func (c *cached[T]) currentLocked(now time.Time, ttl time.Duration) bool {
	return c.ok && now.Sub(c.at) < ttl && now.After(c.at.Add(-time.Second))
}

// newest is the last reading there is, whether or not get would give it as it
// is: current says that it would. has is false before the first.
func (c *cached[T]) newest(now time.Time, ttl time.Duration) (data T, current, has bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.data, c.currentLocked(now, ttl), c.has
}

// beside returns what starts one command of a reading beside the others, counted
// in wg. places, where not nil, holds as many as run at once.
func beside(wg *sync.WaitGroup, places chan struct{}) func(command func()) {
	return func(command func()) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if places != nil {
				places <- struct{}{}
				defer func() { <-places }()
			}
			command()
		}()
	}
}

// usageLive reads the view; places is beside's.
func (s *Service) usageLive(ctx context.Context, started func(time.Time), places chan struct{}) UsageView {
	now := s.now().UTC()
	days := dayList(now)
	v := UsageView{Schema: 1, Mode: "live", GeneratedAt: now.Format(time.RFC3339), Metric: Metric, Days: days,
		Rows: []Row{}, Tasks: []TaskRow{}, Errors: map[string]string{}, JobsToday: []JobRow{}, seq: s.usage.readings.Add(1)}
	since := days[0]
	var wg sync.WaitGroup
	var rowsDoc, tasksDoc, quotaDoc, statusDoc map[string]any
	var rowsErr, tasksErr, quotaErr, statusErr error
	run := beside(&wg, places)
	run(func() { statusDoc, statusErr = s.recentStatus(ctx, started) })
	run(func() {
		rowsDoc, rowsErr = s.run.JSON(ctx, "usage", "report", "--json", "--by", "day,bot", "--since", since)
		if rowsErr != nil && strings.Contains(rowsErr.Error(), "invalid choice") {
			rowsDoc, rowsErr = s.run.JSON(ctx, "usage", "report", "--json", "--by", "bot,day", "--since", since)
		}
	})
	run(func() {
		tasksDoc, tasksErr = s.run.JSON(ctx, "usage", "report", "--json", "--by", "task", "--since", since)
	})
	run(func() { quotaDoc, quotaErr = s.run.JSON(ctx, "auto", "quota", "--json", "--dry-run") })
	wg.Wait()
	v.JobsToday = ParseJobsToday(statusDoc)
	v.Titles = ParseTitles(statusDoc)
	jobsErrors(v.Errors, statusDoc, statusErr)
	if rowsErr != nil {
		v.Errors["rows"] = rowsErr.Error()
		v.Error = "The usage ledger did not answer: " + rowsErr.Error()
	} else {
		c := s.crew()
		named, folders := nameSources(rowsDoc, c.known, c.work)
		v.Rows, v.Skipped = ParseRows(named, days)
		v.Folders = map[string]string{} // of the rows in the answer only
		for _, r := range v.Rows {
			if f, ok := folders[r.Bot]; ok {
				v.Folders[r.Bot] = f
			}
		}
	}
	if tasksErr != nil {
		v.Errors["tasks"] = tasksErr.Error()
	} else {
		v.Tasks = ParseTasks(tasksDoc)
	}
	if quotaErr != nil {
		v.Errors["quota"] = quotaErr.Error()
	} else {
		v.Quota = ParseQuota(quotaDoc)
	}
	return v
}
