package usagesys

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/runlimit"
)

const jobWeekJSON = `{"schema":1,"since":"2026-12-14T00:00:00Z","rows":[
 {"job":"J-31","task":"T-12","bot":"North","input":1,"cache_write":2,"cache_read":90,"output":3,"calls":4},
 {"job":"J-32","task":"T-13","bot":"Harbor","input":10,"cache_write":20,"cache_read":0,"output":30,"calls":1},
 {"job":"J-33","task":"T-12","bot":"North","input":5,"cache_write":5,"cache_read":5,"output":5,"calls":1},
 {"job":"unknown","task":"unknown","bot":"unknown","input":100,"cache_write":200,"cache_read":300,"output":400,"calls":5}]}`

func sumOfWeek(w *JobsWeek) Tokens {
	t := w.Rest
	for _, j := range w.Jobs {
		t = t.plus(j.Tokens)
	}
	return t
}

func TestTheWeeksJobsComeUnderTheirCoordinator(t *testing.T) {
	s, _ := newLive(t, map[string]string{"usage-report-job.json": jobWeekJSON})
	got := s.Usage(context.Background()).JobsWeek
	if got == nil || len(got.Jobs) != 3 || got.Jobs[0].Job != "J-32" || got.Jobs[0].Coordinator != "Harbor" || got.Jobs[1].Job != "J-33" ||
		got.Jobs[2].Task != "T-12" || got.Jobs[2].CacheRead != 90 {
		t.Fatalf("the week's jobs, the most first: %s", asJSON(t, got))
	}
	if got.Rest != (Tokens{Input: 100, CacheWrite: 200, CacheRead: 300, Output: 400, Calls: 5}) {
		t.Errorf("rest: %+v", got.Rest)
	}
	if want := (Tokens{Input: 116, CacheWrite: 227, CacheRead: 395, Output: 438, Calls: 11}); sumOfWeek(got) != want {
		t.Errorf("jobs and rest: %+v, want %+v", sumOfWeek(got), want)
	}
}

func TestTheWeeksJobsRefuseWhatIsOdd(t *testing.T) {
	for name, c := range map[string]struct {
		doc  string
		week string // "" where the answer is refused
	}{
		"null rows":     {`{"rows":null}`, ""},
		"no rows":       {`{}`, ""},
		"rows by key":   {`{"J-1":{"input":5}}`, ""},
		"an empty week": {`{"rows":[]}`, `{"jobs":[],"rest":{"input":0,"cache_write":0,"cache_read":0,"output":0,"calls":0}}`},
		"odd rows":      {`{"rows":[null,7,"J-1",[]]}`, `{"jobs":[],"rest":{"input":0,"cache_write":0,"cache_read":0,"output":0,"calls":0}}`},
		"odd numbers": {`{"rows":[{"job":"J-1","input":-5,"output":"9","calls":null}]}`,
			`{"jobs":[{"job":"J-1","task":"","coordinator":"","input":0,"cache_write":0,"cache_read":0,"output":0,"calls":0}],"rest":{"input":0,"cache_write":0,"cache_read":0,"output":0,"calls":0}}`},
		"hostile ids": {`{"rows":[{"job":"<img src=x>","input":1},{"job":"__proto__","input":2},{"job":"J-1\u202e","input":4},{"input":8}]}`,
			`{"jobs":[],"rest":{"input":15,"cache_write":0,"cache_read":0,"output":0,"calls":0}}`},
		"hostile names": {`{"rows":[{"job":"J-1","task":"javascript:x","bot":"a\u202eb","input":1},{"job":"J-1","bot":"North","input":2}]}`,
			`{"jobs":[{"job":"J-1","task":"","coordinator":"","input":3,"cache_write":0,"cache_read":0,"output":0,"calls":0}],"rest":{"input":0,"cache_write":0,"cache_read":0,"output":0,"calls":0}}`},
	} {
		t.Run(name, func(t *testing.T) {
			s, _ := newLive(t, map[string]string{"usage-report-job.json": c.doc})
			v := s.Usage(context.Background())
			if c.week == "" {
				if v.JobsWeek != nil || v.Errors["jobs_week"] == "" {
					t.Errorf("not refused: %s %v", asJSON(t, v.JobsWeek), v.Errors)
				}
				return
			}
			if got := asJSON(t, v.JobsWeek); got != c.week || v.Errors["jobs_week"] != "" {
				t.Errorf("got %s, errors %v", got, v.Errors)
			}
		})
	}
}

func TestAHugeJobReportIsCutAndStillAddsUp(t *testing.T) {
	rows := make([]any, maxRows+500)
	for i := range rows {
		rows[i] = map[string]any{"job": "J-" + strconv.Itoa(i+1), "bot": strings.Repeat("x", 100000), "input": float64(1)}
	}
	got, err := ParseJobsWeek(map[string]any{"rows": rows})
	if err != nil || len(got.Jobs) != maxRows || got.Rest.Input != 500 || sumOfWeek(got).Input != int64(len(rows)) {
		t.Fatalf("err %v, %d jobs, rest %+v", err, len(got.Jobs), got.Rest)
	}
	if name := got.Jobs[0].Coordinator; name != "" {
		t.Errorf("a name of 100000 letters is shown, cut to %d", len(name))
	}
}

func TestAnAsysWithoutTheJobReportIsNoError(t *testing.T) {
	s, _ := newLive(t, map[string]string{"usage-report-job.err": "usage: asys usage report\nasys: error: argument --by: invalid choice: 'job'"})
	v := s.Usage(context.Background())
	if v.JobsWeek != nil || v.Errors["jobs_week"] != "" {
		t.Fatalf("week %s, errors %v", asJSON(t, v.JobsWeek), v.Errors)
	}
	s, _ = newLive(t, map[string]string{"usage-report-job.err": "the database is locked"})
	v = s.Usage(context.Background())
	if v.JobsWeek != nil || !strings.Contains(v.Errors["jobs_week"], "the database is locked") {
		t.Fatalf("week %s, errors %v", asJSON(t, v.JobsWeek), v.Errors)
	}
}

// The page asks every few seconds and after every change; the report is run
// once in jobsKeep.
func TestTheJobReportIsNotRunAtEveryPoll(t *testing.T) {
	bin, dir := fakeAsys(t, map[string]string{"usage-report-job.json": jobWeekJSON})
	now := t0
	s := New(Options{Bin: bin, Env: map[string]string{"ASYS_HOME": dir}, Timeout: 30 * time.Second, ReportWait: time.Minute,
		Now: func() time.Time { return now }})
	runs := func() int {
		b, err := os.ReadFile(filepath.Join(dir, "args.log"))
		if err != nil {
			t.Fatal(err)
		}
		return strings.Count(string(b), "--by job")
	}
	for _, after := range []time.Duration{0, 20 * time.Second, 40 * time.Second} {
		now = t0.Add(after)
		runlimit.Hurry() // no rest between the commands: the count is the cache's doing
		s.InvalidateUsage()
		if v := s.Usage(context.Background()); v.JobsWeek == nil || len(v.JobsWeek.Jobs) != 3 {
			t.Fatalf("after %s: %s", after, asJSON(t, v.JobsWeek))
		}
	}
	if n := runs(); n != 1 {
		t.Errorf("%d runs within a minute", n)
	}
	now = t0.Add(61 * time.Second)
	runlimit.Hurry()
	s.Usage(context.Background())
	if n := runs(); n != 2 {
		t.Errorf("%d runs after a minute", n)
	}
}

func TestTheDemoJobsAndTheRestAddUpToTheWeek(t *testing.T) {
	for day := 14; day <= 20; day++ { // every day of a week
		now := time.Date(2026, 12, day, 10, 0, 0, 0, time.UTC)
		v := DemoUsage(now)
		var week Tokens
		for _, r := range v.Rows {
			if r.Day >= "2026-12-14" {
				week = week.plus(r.Tokens)
			}
		}
		if got := sumOfWeek(v.JobsWeek); got != week || got.Budgeted() != v.Quota.WeekUsed {
			t.Errorf("%d Dec: jobs and rest %+v, the week %+v", day, got, week)
		}
		for _, j := range v.JobsWeek.Jobs {
			if j.Budgeted() <= 0 || j.Coordinator == "" {
				t.Errorf("%d Dec: %+v", day, j)
			}
		}
	}
}
