package usagesys

// The running week's tokens of each job, which `asys usage report --by job`
// hands out under the coordinator of the job's task.

import (
	"context"
	"errors"
	"maps"
	"reflect"
	"sort"
	"time"

	"agentmonitor/internal/redact"
	"agentmonitor/internal/runlimit"
)

// jobsKeep is how long the week's jobs are kept: the report goes through the
// whole ledger, so it is not asked again at every poll of the page.
const jobsKeep = time.Minute

// WeekJob is one job's tokens of the running week.
type WeekJob struct {
	Job  string `json:"job"`
	Task string `json:"task"`
	// Coordinator is that of the job's task; "" where the name may not be shown.
	Coordinator string `json:"coordinator"`
	Tokens
}

// JobsWeek is the running week by job. Jobs and Rest add up to the week.
type JobsWeek struct {
	Jobs []WeekJob `json:"jobs"` // the most counted first
	// Rest is what no job holds: the report's row "unknown", and any row that
	// cannot be shown as a job.
	Rest Tokens `json:"rest"`
	// AsOf is when the report was read, said only of one that is kept while
	// the report fails.
	AsOf string `json:"as_of,omitempty"`
}

func (t Tokens) plus(o Tokens) Tokens {
	return Tokens{Input: t.Input + o.Input, CacheWrite: t.CacheWrite + o.CacheWrite, CacheRead: t.CacheRead + o.CacheRead,
		Output: t.Output + o.Output, Calls: t.Calls + o.Calls}
}

var errNoJobRows = errors.New("asys did not print its job rows")

// ParseJobsWeek reads `asys usage report --json --by job`. An answer without a
// list of rows is an error, never a week without jobs. Past maxRows jobs the
// largest are kept, and the others count with what no job holds.
func ParseJobsWeek(doc map[string]any) (*JobsWeek, error) {
	list, ok := doc["rows"].([]any)
	if !ok {
		return nil, errNoJobRows
	}
	out := &JobsWeek{Jobs: []WeekJob{}}
	at := map[string]int{}      // a job's place in Jobs
	first := []map[string]any{} // the row that job was first seen in
	for _, it := range list {
		m, _ := it.(map[string]any)
		if m == nil {
			continue
		}
		job, _ := m["job"].(string)
		t := tokensOf(m)
		i, seen := at[job]
		switch {
		case seen:
			out.Jobs[i].Tokens = out.Jobs[i].plus(t)
		case !jobRe.MatchString(job):
			out.Rest = out.Rest.plus(t)
		default:
			at[job] = len(out.Jobs)
			out.Jobs = append(out.Jobs, WeekJob{Job: job, Tokens: t})
			first = append(first, m)
		}
	}
	sortJobs(out.Jobs)
	for _, j := range out.Jobs[min(len(out.Jobs), maxRows):] {
		out.Rest = out.Rest.plus(j.Tokens)
	}
	out.Jobs = out.Jobs[:min(len(out.Jobs), maxRows)]
	// Named after the cut: a name takes time to redact.
	for i := range out.Jobs {
		m := first[at[out.Jobs[i].Job]]
		if task, _ := m["task"].(string); taskRe.MatchString(task) {
			out.Jobs[i].Task = task
		}
		out.Jobs[i].Coordinator = coordinatorOf(m)
	}
	return out, nil
}

// maxNameBytes bounds the name of a row before it is redacted, which takes time
// in proportion to its length; anything longer is no coordinator's name.
const maxNameBytes = 4 << 10

// coordinatorOf is the coordinator a row names, "" where there is none to show.
func coordinatorOf(row map[string]any) string {
	bot, _ := row["bot"].(string)
	if len(bot) > maxNameBytes {
		return ""
	}
	if name, ok := cleanName(redact.Line(bot, maxName)); ok && name != "unknown" {
		return name
	}
	return ""
}

func sortJobs(jobs []WeekJob) {
	sort.Slice(jobs, func(i, j int) bool {
		if a, b := jobs[i].Budgeted(), jobs[j].Budgeted(); a != b {
			return a > b
		}
		return jobs[i].Job < jobs[j].Job
	})
}

// jobsRead is what one reading of the job report gave: the week's jobs, or why
// there are none. Both are nil with an asys that has no report by job.
type jobsRead struct {
	week *JobsWeek
	err  error
	at   time.Time // when it was asked
	// from and until bound the week the report counted; zero where it does
	// not say.
	from, until time.Time
	seq         int64 // tells one reading from another
}

// counts tells whether the week of the report is the one now is in. A report
// that does not say since when is taken as it comes, and not kept.
func (r *jobsRead) counts(now time.Time) bool {
	return r.from.IsZero() || !now.Before(r.from) && now.Before(r.until)
}

// reportWeek is the report's own since and until; a week from since where it
// says no until.
func reportWeek(doc map[string]any) (from, until time.Time) {
	read := func(key string) time.Time {
		text, _ := doc[key].(string)
		t, _ := time.Parse(time.RFC3339, text)
		return t
	}
	from, until = read("since"), read("until")
	if until.IsZero() && !from.IsZero() {
		until = from.AddDate(0, 0, 7)
	}
	return from, until
}

// readJobs runs the job report and keeps what it gave.
func (s *Service) readJobs(ctx context.Context, now time.Time) jobsRead {
	return s.jobs.get(now, jobsKeep, func(started func(time.Time)) jobsRead {
		r := jobsRead{at: now, seq: s.jobsSeq.Add(1)}
		doc, err := s.run.JSON(runlimit.OnStart(ctx, started), "usage", "report", "--json", "--by", "job")
		var exit *ExitError
		switch {
		case errors.As(err, &exit) && exit.Missing:
			s.goodJobs.Store(nil)
		case err != nil:
			r.err = err
		default:
			r.week, r.err = ParseJobsWeek(doc)
			r.from, r.until = reportWeek(doc)
		}
		// A week that has ended is not kept as the running one: what is kept of
		// that is dropped when it ends, and would be again at every request.
		if r.week != nil && !r.from.IsZero() && now.Before(r.until) {
			s.goodJobs.Store(&r)
		}
		// Jobs of no known week are given when just read, and not kept.
		if r.week != nil && r.from.IsZero() {
			s.lastJobs.Store(nil)
		} else {
			s.lastJobs.Store(&r)
		}
		return r
	})
}

// askedJobs is the job report on its way to one Usage answer.
type askedJobs struct {
	came  chan struct{}
	bound <-chan time.Time
	read  jobsRead // set once came is closed
}

// passed is a wait that is over.
var passed = func() <-chan time.Time {
	c := make(chan time.Time)
	close(c)
	return c
}()

// askJobs has the week's jobs read beside the rest of the answer, which waits
// for them where wait says so.
func (s *Service) askJobs(ctx context.Context, now time.Time, wait bool) *askedJobs {
	// What was kept of a week that has ended is read anew, once.
	if good := s.goodJobs.Load(); good != nil && !now.Before(good.until) && s.goodJobs.CompareAndSwap(good, nil) {
		s.jobs.drop()
	}
	a := &askedJobs{came: make(chan struct{}), bound: passed}
	if wait {
		a.bound = s.after(s.o.ReportWait)
	}
	go func() {
		a.read = s.readJobs(ctx, now)
		close(a.came)
	}()
	return a
}

// jobsSaid is what a Usage view says of the week's jobs.
type jobsSaid struct {
	week    *JobsWeek
	err     string
	pending bool
}

// saidOf is what is said at now where r is the last reading there is (nil:
// none has come). A report that failed leaves the last good one of the same
// week, and the jobs of a week that has ended are never said to be this one's.
func (s *Service) saidOf(r *jobsRead, now time.Time) jobsSaid {
	switch {
	case r == nil:
		return jobsSaid{pending: true}
	case r.err != nil:
		said := jobsSaid{err: r.err.Error()}
		if good := s.goodJobs.Load(); good != nil && good.counts(now) {
			week := *good.week
			week.AsOf = good.at.UTC().Format(time.RFC3339)
			said.week = &week
		}
		return said
	case r.week == nil:
		return jobsSaid{}
	case !r.counts(now):
		return jobsSaid{pending: true}
	}
	return jobsSaid{week: r.week}
}

// addJobs puts the week's jobs into v. It waits for the report no longer than
// Options.ReportWait; a later one has the pages told.
func (s *Service) addJobs(v *UsageView, a *askedJobs) {
	// An answer that is there is taken, also after the bound.
	late := false
	select {
	case <-a.came:
	default:
		select {
		case <-a.came:
		case <-a.bound:
			late = true
		}
	}
	now := s.now()
	var r *jobsRead
	if late {
		r = s.lastJobs.Load()
	} else {
		r = &a.read
	}
	said := s.saidOf(r, now)
	v.JobsWeek, v.JobsPending = said.week, said.pending
	if said.err != "" {
		v.Errors = maps.Clone(v.Errors) // the kept view shares its own
		v.Errors["jobs_week"] = said.err
	}
	if late {
		go s.tellJobs(a, said)
	}
}

// tellJobs waits for a late report and has the pages told where they would now
// be shown something else than given: once for a reading, however many waited.
func (s *Service) tellJobs(a *askedJobs, given jobsSaid) {
	<-a.came
	if reflect.DeepEqual(s.saidOf(&a.read, s.now()), given) || s.toldJobs.Swap(a.read.seq) == a.read.seq {
		return
	}
	if s.o.UsageChanged != nil {
		s.o.UsageChanged()
	}
}
