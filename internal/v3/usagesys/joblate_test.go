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

func TestPastTheLimitTheLargestJobsAreKept(t *testing.T) {
	rows := make([]any, maxRows+3)
	for i := range rows {
		// The newest jobs come last and are the largest.
		rows[i] = map[string]any{"job": "J-" + strconv.Itoa(i+1), "task": "T-7", "bot": "North", "input": float64(i + 1)}
	}
	got, err := ParseJobsWeek(map[string]any{"rows": rows})
	if err != nil || len(got.Jobs) != maxRows {
		t.Fatalf("err %v, %d jobs", err, len(got.Jobs))
	}
	top := got.Jobs[0]
	if top.Job != "J-"+strconv.Itoa(maxRows+3) || top.Task != "T-7" || top.Coordinator != "North" {
		t.Errorf("the largest job: %+v", top)
	}
	if last := got.Jobs[maxRows-1]; last.Job != "J-4" || got.Rest.Input != 1+2+3 {
		t.Errorf("the smallest kept %+v, rest %+v", last, got.Rest)
	}
}

// reportOf is a job report of the week that began on the day since.
func reportOf(since string) string {
	start, _ := time.Parse("2006-01-02", since)
	return strings.Replace(jobWeekJSON, `"since":"2026-12-14T00:00:00Z"`,
		`"since":"`+start.Format(time.RFC3339)+`","until":"`+start.AddDate(0, 0, 7).Format(time.RFC3339)+`"`, 1)
}

// lateRig is a service over a fake asys whose job report can be held back, made
// to fail or changed, on a clock of the test's.
type lateRig struct {
	t    *testing.T
	s    *Service
	dir  string
	now  time.Time
	told chan struct{}
}

func newLateRig(t *testing.T) *lateRig {
	t.Helper()
	bin, dir := fakeAsys(t, map[string]string{"usage-report-job.json": reportOf("2026-12-14")})
	held := filepath.Join(dir, "asys-held")
	script := "#!/bin/sh\ncase \"$*\" in *\"--by job\"*) while [ -f \"" + dir + "/hold\" ]; do sleep 0.05; done ;; esac\nexec \"" + bin + "\" \"$@\"\n"
	if err := os.WriteFile(held, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	r := &lateRig{t: t, dir: dir, now: t0, told: make(chan struct{}, 8)}
	r.s = New(Options{Bin: held, Env: map[string]string{"ASYS_HOME": dir}, Timeout: 30 * time.Second,
		Now: func() time.Time { return r.now }, UsageChanged: func() { r.told <- struct{}{} }})
	t.Cleanup(func() { _ = os.Remove(filepath.Join(dir, "hold")) }) // it may be gone
	return r
}

func (r *lateRig) write(name, body string) {
	r.t.Helper()
	if err := os.WriteFile(filepath.Join(r.dir, name), []byte(body), 0o600); err != nil {
		r.t.Fatal(err)
	}
}

func (r *lateRig) remove(name string) {
	r.t.Helper()
	if err := os.Remove(filepath.Join(r.dir, name)); err != nil {
		r.t.Fatal(err)
	}
}

func (r *lateRig) fails(why string) {
	r.t.Helper()
	r.remove("usage-report-job.json")
	r.write("usage-report-job.err", why)
}

// quick is a page whose report answers: it waits for it however long it takes.
func (r *lateRig) quick() UsageView {
	r.s.o.ReportWait = time.Minute
	return r.s.Usage(context.Background())
}

// hung is a page whose report does not answer.
func (r *lateRig) hung() UsageView {
	r.write("hold", "")
	r.s.o.ReportWait = 50 * time.Millisecond
	return r.s.Usage(context.Background())
}

func (r *lateRig) release() {
	r.t.Helper()
	r.remove("hold")
	select {
	case <-r.told:
	case <-time.After(20 * time.Second):
		r.t.Fatal("the pages were not told of the late report")
	}
}

func jobsOf(v UsageView) int {
	if v.JobsWeek == nil {
		return 0
	}
	return len(v.JobsWeek.Jobs)
}

func TestAHangingJobReportDoesNotHoldTheUsageAnswer(t *testing.T) {
	r := newLateRig(t)
	v := r.hung() // the report would hang for 30 s
	if !v.JobsPending || v.JobsWeek != nil || v.Errors["jobs_week"] != "" {
		t.Fatalf("while it hangs: pending %v, week %s, errors %v", v.JobsPending, asJSON(t, v.JobsWeek), v.Errors)
	}
	r.release()
	if v = r.quick(); v.JobsPending || jobsOf(v) != 3 {
		t.Fatalf("after it came: pending %v, %s", v.JobsPending, asJSON(t, v.JobsWeek))
	}
	// A later reading that hangs shows the last one meanwhile.
	r.now = r.now.Add(2 * time.Minute)
	if v = r.hung(); v.JobsPending || jobsOf(v) != 3 || v.JobsWeek.AsOf != "" {
		t.Errorf("while the next one hangs: pending %v, %s", v.JobsPending, asJSON(t, v.JobsWeek))
	}
	r.write("usage-report-job.json", reportOf("2026-12-21")) // another answer, so it is told
	r.release()
}

func TestAFailedJobReportKeepsTheLastJobsOfTheWeek(t *testing.T) {
	r := newLateRig(t)
	if v := r.quick(); jobsOf(v) != 3 || v.JobsWeek.AsOf != "" {
		t.Fatalf("first: %s", asJSON(t, v.JobsWeek))
	}
	r.fails("the database is locked")
	read := t0.Format(time.RFC3339)
	for _, after := range []time.Duration{2 * time.Minute, 4 * time.Minute} {
		r.now = t0.Add(after)
		v := r.quick()
		if jobsOf(v) != 3 || v.JobsWeek.AsOf != read || !strings.Contains(v.Errors["jobs_week"], "the database is locked") {
			t.Fatalf("after %s: %s %v", after, asJSON(t, v.JobsWeek), v.Errors)
		}
	}
	// The next one hangs: what is said of the failed one stays.
	r.now = t0.Add(6 * time.Minute)
	if v := r.hung(); jobsOf(v) != 3 || v.JobsWeek.AsOf != read || v.Errors["jobs_week"] == "" {
		t.Errorf("while the next one hangs: %s %v", asJSON(t, v.JobsWeek), v.Errors)
	}
	r.remove("usage-report-job.err")
	r.write("usage-report-job.json", reportOf("2026-12-14"))
	r.release()
	if v := r.quick(); jobsOf(v) != 3 || v.JobsWeek.AsOf != "" || v.Errors["jobs_week"] != "" {
		t.Errorf("after a good one: %s %v", asJSON(t, v.JobsWeek), v.Errors)
	}
}

func TestTheJobsOfTheWeekBeforeAreNotShownAsThisWeeks(t *testing.T) {
	r := newLateRig(t)
	r.now = time.Date(2026, 12, 20, 23, 59, 40, 0, time.UTC)
	if v := r.quick(); jobsOf(v) != 3 {
		t.Fatalf("before the turn: %s", asJSON(t, v.JobsWeek))
	}
	// The week turns within the minute the report is kept for.
	r.now = r.now.Add(30 * time.Second)
	runlimit.Hurry()
	if v := r.hung(); !v.JobsPending || v.JobsWeek != nil {
		t.Fatalf("after the turn: pending %v, %s", v.JobsPending, asJSON(t, v.JobsWeek))
	}
	r.fails("the database is locked")
	r.release()
	runlimit.Hurry()
	if v := r.quick(); v.JobsWeek != nil || v.Errors["jobs_week"] == "" {
		t.Fatalf("a failed report after the turn: %s %v", asJSON(t, v.JobsWeek), v.Errors)
	}
	// A report that still counts the week before.
	r.remove("usage-report-job.err")
	r.write("usage-report-job.json", reportOf("2026-12-14"))
	r.now = r.now.Add(2 * time.Minute)
	runlimit.Hurry()
	if v := r.quick(); !v.JobsPending || v.JobsWeek != nil {
		t.Fatalf("a report of the week before: pending %v, %s", v.JobsPending, asJSON(t, v.JobsWeek))
	}
	r.write("usage-report-job.json", reportOf("2026-12-21"))
	r.now = r.now.Add(2 * time.Minute)
	runlimit.Hurry()
	if v := r.quick(); v.JobsPending || jobsOf(v) != 3 {
		t.Errorf("the new week's report: pending %v, %s", v.JobsPending, asJSON(t, v.JobsWeek))
	}
}

// runs counts how often the job report has run.
func (r *lateRig) runs() int {
	r.t.Helper()
	b, err := os.ReadFile(filepath.Join(r.dir, "args.log"))
	if err != nil {
		r.t.Fatal(err)
	}
	return strings.Count(string(b), "--by job")
}

// ask is quick with no rest between the commands and the Usage view read anew:
// how often the job report runs is then its cache's doing.
func (r *lateRig) ask() UsageView {
	runlimit.Hurry()
	r.s.InvalidateUsage()
	return r.quick()
}

func TestAWeekThatHasEndedIsAskedAtMostOnceAMinute(t *testing.T) {
	r := newLateRig(t)
	turn := time.Date(2026, 12, 21, 0, 0, 0, 0, time.UTC)
	r.now = turn.Add(-10 * time.Second)
	r.ask()
	// The report goes on naming the week that has ended.
	for _, after := range []time.Duration{0, 10 * time.Second, 30 * time.Second, 50 * time.Second} {
		r.now = turn.Add(after)
		if v := r.ask(); !v.JobsPending || v.JobsWeek != nil {
			t.Fatalf("after %s: pending %v, %s", after, v.JobsPending, asJSON(t, v.JobsWeek))
		}
	}
	// One run before the turn and one for the week that ended within its minute.
	if n := r.runs(); n != 2 {
		t.Errorf("%d runs in the first minute", n)
	}
	r.now = turn.Add(61 * time.Second)
	r.ask()
	r.now = turn.Add(90 * time.Second)
	r.ask()
	if n := r.runs(); n != 3 {
		t.Errorf("%d runs a minute later", n)
	}
}

func TestAJobReportOfNoKnownWeekIsNotKept(t *testing.T) {
	r := newLateRig(t)
	r.write("usage-report-job.json", jobWeekJSON[:strings.Index(jobWeekJSON, `"since"`)]+jobWeekJSON[strings.Index(jobWeekJSON, `"rows"`):])
	if v := r.ask(); jobsOf(v) != 3 {
		t.Fatalf("just read: %s", asJSON(t, v.JobsWeek))
	}
	// Eight days on, the report does not answer: those jobs are not this week's.
	r.now = r.now.Add(8 * 24 * time.Hour)
	runlimit.Hurry()
	r.s.InvalidateUsage()
	if v := r.hung(); !v.JobsPending || v.JobsWeek != nil {
		t.Errorf("while the next one hangs: pending %v, %s", v.JobsPending, asJSON(t, v.JobsWeek))
	}
	r.release()
}

// quiet is release where the pages are to be told nothing: it waits for the
// held report and for who would tell of it.
func (r *lateRig) quiet() {
	r.t.Helper()
	r.remove("hold")
	r.quick()
	select {
	case <-r.told:
		r.t.Error("the pages were told of what they were already given")
	case <-time.After(500 * time.Millisecond):
	}
}

func TestAHungJobReportIsRunOnceAndToldOnce(t *testing.T) {
	r := newLateRig(t)
	for range 3 {
		runlimit.Hurry()
		r.s.InvalidateUsage()
		if v := r.hung(); !v.JobsPending {
			t.Fatalf("while it hangs: %s", asJSON(t, v.JobsWeek))
		}
	}
	r.release()
	select {
	case <-r.told:
		t.Error("told a second time of the one reading")
	case <-time.After(500 * time.Millisecond):
	}
	if n := r.runs(); n != 1 {
		t.Errorf("%d runs while one hung", n)
	}
}

func TestALateJobReportThatChangesNothingIsNotTold(t *testing.T) {
	r := newLateRig(t)
	if v := r.quick(); jobsOf(v) != 3 {
		t.Fatalf("first: %s", asJSON(t, v.JobsWeek))
	}
	r.now = r.now.Add(2 * time.Minute)
	runlimit.Hurry()
	r.s.InvalidateUsage()
	if v := r.hung(); jobsOf(v) != 3 {
		t.Fatalf("while the next one hangs: %s", asJSON(t, v.JobsWeek))
	}
	r.quiet() // the same jobs again
}
