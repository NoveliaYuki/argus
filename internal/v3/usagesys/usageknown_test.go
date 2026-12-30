package usagesys

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"agentmonitor/internal/runlimit"
)

// usageWithin is what Usage answers within ten seconds.
func (r *rig) usageWithin(get func(context.Context) UsageView) UsageView {
	r.t.Helper()
	got := make(chan UsageView, 1)
	go func() { got <- get(context.Background()) }()
	select {
	case v := <-got:
		return v
	case <-time.After(10 * time.Second):
		r.t.Error("the answer waited")
		return UsageView{}
	}
}

// The status System has just read is not asked again: Usage does not wait for
// the rest of that question.
func TestUsageTakesTheStatusJustRead(t *testing.T) {
	r := newRig(t, map[string]string{"status.json": jobsStatusJSON})
	r.SystemSources(context.Background())
	r.put("status.gate", "") // a second run would hang
	v := r.usageWithin(r.Usage)
	if len(v.JobsToday) != 2 || r.ran("status --json") != 1 {
		t.Errorf("status ran %d times, jobs of today %+v", r.ran("status --json"), v.JobsToday)
	}
	r.remove("status.gate")
}

// A change since that run, and a run of long ago, have the status read again.
func TestUsageReadsAChangedStatusAgain(t *testing.T) {
	for name, change := range map[string]func(*rig){
		"a change of usage":  func(r *rig) { r.InvalidateUsage() },
		"a change of status": func(r *rig) { r.InvalidateSystem() },
		"time":               func(r *rig) { r.past.Add(int64(statusKeep)) },
	} {
		t.Run(name, func(t *testing.T) {
			r := newRig(t, map[string]string{"status.json": `{}`})
			r.SystemSources(context.Background())
			r.put("status.json", jobsStatusJSON)
			change(r)
			runlimit.Hurry()
			if v := r.Usage(context.Background()); len(v.JobsToday) != 2 || r.ran("status --json") != 2 {
				t.Errorf("status ran %d times, jobs of today %+v", r.ran("status --json"), v.JobsToday)
			}
		})
	}
}

// usageFiles is an asys that answers every command of the usage view.
func usageFiles() map[string]string {
	return map[string]string{"status.json": jobsStatusJSON, "usage-report-day,bot.json": rowsJSON,
		"usage-report-task.json": `{"rows":[{"task":"T-1","input":3}]}`, "auto-quota.json": `{"week_used":8}`,
		"usage-report-job.json": `{"since":"2026-12-14T00:00:00Z","rows":[]}`}
}

// wantFailed tells whether every part of v is empty and says why, and whether v
// is as old as its own reading, not as good's.
func wantFailed(t *testing.T, v, good UsageView) {
	t.Helper()
	if len(v.Rows) != 0 || len(v.Tasks) != 0 || len(v.JobsToday) != 0 || v.Quota != nil {
		t.Errorf("numbers of an earlier reading are shown: %s", asJSON(t, v))
	}
	if v.GeneratedAt == good.GeneratedAt {
		t.Errorf("the view is dated as the earlier reading: %s", v.GeneratedAt)
	}
	wantIn(t, v.Error, "the ledger is locked")
	for _, part := range []string{"status", "tasks", "quota", "rows"} {
		wantIn(t, v.Errors[part], "the ledger is locked")
	}
}

// A command that fails leaves its part empty and says why: what an earlier
// reading gave is not shown as this one's.
func TestAFailedUsageReadingShowsNoEarlierNumbers(t *testing.T) {
	r := newRig(t, usageFiles())
	good := r.Usage(context.Background())
	for _, name := range []string{"status", "usage-report-day,bot", "usage-report-task", "auto-quota"} {
		r.remove(name + ".json")
		r.put(name+".err", "the ledger is locked\n")
	}
	r.wait(10 * time.Second)
	r.InvalidateUsage()
	wantFailed(t, r.Usage(context.Background()), good)
	for name, body := range usageFiles() {
		r.put(name, body)
	}
	r.put("auto-quota.json", `{"week_used":9}`)
	r.wait(10 * time.Second)
	after := r.Usage(context.Background())
	if after.Error != "" || len(after.Errors) != 0 || after.Quota.WeekUsed != 9 || after.GeneratedAt == good.GeneratedAt {
		t.Errorf("after a good reading: %s", asJSON(t, after))
	}
}

// usagePage is a rig whose Usage view has been read once, and how often the
// pages were told of another.
type usagePage struct {
	*rig
	told chan struct{}
}

func knownUsage(t *testing.T) (*usagePage, UsageView) {
	t.Helper()
	p := &usagePage{rig: newRig(t, usageFiles()), told: make(chan struct{}, 8)}
	p.o.UsageChanged = func() { p.told <- struct{}{} }
	v := p.usageWithin(p.shownUsage)
	if v.Quota == nil || v.Quota.WeekUsed != 8 {
		t.Fatalf("the first answer: %s", asJSON(t, v))
	}
	return p, v
}

// signals waits for the pages to be told once, and no more.
func (p *usagePage) signals() {
	p.t.Helper()
	select {
	case <-p.told:
	case <-time.After(10 * time.Second):
		p.t.Fatal("the pages were not told")
	}
	select {
	case <-p.told:
		p.t.Error("the pages were told twice")
	case <-time.After(300 * time.Millisecond):
	}
}

// gates holds back, or lets go, every command of the usage view.
func (r *rig) gates(set bool) {
	for _, name := range []string{"status", "usage-report-day,bot", "usage-report-task", "auto-quota", "usage-report-job"} {
		if set {
			r.put(name+".gate", "")
		} else {
			r.remove(name + ".gate")
		}
	}
}

// Usage answers with what it has while a slow reading runs, one reading for all
// who ask, and the pages are told when the newer view is there.
func TestASlowUsageReadingDoesNotHoldAKnownAnswer(t *testing.T) {
	p, first := knownUsage(t)
	p.gates(true)
	p.put("auto-quota.json", `{"week_used":9}`)
	p.wait(2 * jobsKeep) // the view and the job report are both old
	for range 2 {
		v := p.usageWithin(p.shownUsage)
		if v.Quota.WeekUsed != 8 || v.GeneratedAt != first.GeneratedAt || v.JobsWeek == nil {
			t.Errorf("not what was held: %s", asJSON(t, v))
		}
	}
	p.gates(false)
	p.signals()
	v := p.usageWithin(p.shownUsage)
	if v.Quota.WeekUsed != 9 || v.GeneratedAt == first.GeneratedAt {
		t.Errorf("not the newer view: %s", asJSON(t, v))
	}
	if n := p.ran("auto quota"); n != 2 {
		t.Errorf("the quota was asked %d times, want the first reading and one more", n)
	}
}

func TestAUsageReadingThatSaysTheSameIsNotTold(t *testing.T) {
	p, _ := knownUsage(t)
	p.wait(10 * time.Second)
	p.usageWithin(p.shownUsage)
	p.Usage(context.Background()) // waits for the reading beside
	select {
	case <-p.told:
		t.Error("the pages were told of nothing new")
	case <-time.After(300 * time.Millisecond):
	}
	if n := p.ran("auto quota"); n != 2 {
		t.Errorf("the quota was asked %d times: the second reading did not happen", n)
	}
}

// A command that fails behind a known answer empties its part and is said. That
// answer stays the known one no longer than a good one does.
func TestAFailedUsageReadingBehindAKnownAnswerIsSaid(t *testing.T) {
	p, first := knownUsage(t)
	p.remove("auto-quota.json")
	p.put("auto-quota.err", "the ledger is locked\n")
	p.wait(10 * time.Second)
	if v := p.usageWithin(p.shownUsage); len(v.Errors) != 0 {
		t.Errorf("said before it was read: %v", v.Errors)
	}
	p.signals()
	failed := p.usageWithin(p.shownUsage)
	wantIn(t, failed.Errors["quota"], "the ledger is locked")
	if failed.Quota != nil || failed.GeneratedAt == first.GeneratedAt || len(failed.Rows) == 0 {
		t.Errorf("not the failed reading: %s", asJSON(t, failed))
	}
	p.remove("auto-quota.err")
	p.put("auto-quota.json", `{"week_used":9}`)
	p.wait(10 * time.Second)
	if v := p.usageWithin(p.shownUsage); v.GeneratedAt != failed.GeneratedAt {
		t.Errorf("not what was held: %s", asJSON(t, v))
	}
	p.signals()
	if v := p.usageWithin(p.shownUsage); len(v.Errors) != 0 || v.Quota == nil || v.Quota.WeekUsed != 9 {
		t.Errorf("not the good reading: %s", asJSON(t, v))
	}
}

// getUsage is what GET /api/v3/usage answers.
func (r *rig) getUsage(ctx context.Context) (v UsageView) {
	mux := http.NewServeMux()
	r.Register(muxRouter{mux})
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequestWithContext(ctx, "GET", "/api/v3/usage", nil))
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
		r.t.Error(err)
	}
	return v
}

// The page's question does not wait for a reading where one was made before.
func TestGetUsageAnswersWithWhatIsKnown(t *testing.T) {
	p, first := knownUsage(t)
	t.Cleanup(func() { p.gates(false) })
	p.gates(true)
	p.put("auto-quota.json", `{"week_used":9}`)
	p.wait(10 * time.Second)
	v := p.usageWithin(p.getUsage)
	if v.Quota == nil || v.Quota.WeekUsed != 8 || v.GeneratedAt != first.GeneratedAt {
		t.Errorf("not what was held: %s", asJSON(t, v))
	}
	p.gates(false)
	p.signals()
}

// A change drops the known answer before it is old: it is still given at once,
// with a reading beside it, and the pages are told of the newer one.
func TestAChangeHasAKnownUsageAnswerReadBeside(t *testing.T) {
	p, first := knownUsage(t)
	t.Cleanup(func() { p.gates(false) })
	p.gates(true)
	p.put("auto-quota.json", `{"week_used":9}`)
	p.InvalidateUsage() // the clock has not moved
	runlimit.Hurry()
	v := p.usageWithin(p.shownUsage)
	if v.Quota == nil || v.Quota.WeekUsed != 8 || v.GeneratedAt != first.GeneratedAt {
		t.Errorf("not what was held: %s", asJSON(t, v))
	}
	p.gates(false)
	p.signals()
	if v := p.usageWithin(p.shownUsage); v.Quota == nil || v.Quota.WeekUsed != 9 {
		t.Errorf("not the newer view: %s", asJSON(t, v))
	}
	if n := p.ran("auto quota"); n != 2 {
		t.Errorf("the quota was asked %d times, want the first reading and one more", n)
	}
}

// newJobsJSON is a job report that says something else than that of
// usageFiles.
const newJobsJSON = `{"since":"2026-12-14T00:00:00Z","rows":[{"job":"J-7","task":"T-1","input":3}]}`

// wantNewJobs tells whether v holds the jobs of newJobsJSON.
func wantNewJobs(t *testing.T, v UsageView) {
	t.Helper()
	if v.JobsPending || v.JobsWeek == nil || len(v.JobsWeek.Jobs) != 1 || v.JobsWeek.Jobs[0].Job != "J-7" {
		t.Errorf("not the new jobs: %s", asJSON(t, v))
	}
}

// A watched file's change is read before the pages hear of it, so that one
// question finds it; the job report too, where the kept one is old.
func TestAFollowedUsageViewIsReadBeforeAFileChangeIsTold(t *testing.T) {
	p, _ := knownUsage(t)
	t.Cleanup(func() { p.gates(false) })
	p.put("auto-quota.json", `{"week_used":9}`)
	p.put("usage-report-job.json", newJobsJSON)
	p.wait(followedFor - time.Second) // the job report is old, the view still followed
	p.UsageFileChanged(time.Now())
	p.gates(true) // the question waits for no command
	v := p.usageWithin(p.shownUsage)
	if v.Quota == nil || v.Quota.WeekUsed != 9 {
		t.Errorf("not the new numbers: %s", asJSON(t, v))
	}
	wantNewJobs(t, v)
	select {
	case <-p.told:
		t.Error("the change was told a second time")
	case <-time.After(300 * time.Millisecond):
	}
	for _, c := range []string{"auto quota", "usage report --json --by job"} {
		if n := p.ran(c); n != 2 {
			t.Errorf("%s ran %d times, want the first reading and one more", c, n)
		}
	}
}

// The word to the pages waits for a slow job report too, not for the view
// alone.
func TestAFileChangeWaitsForASlowJobReport(t *testing.T) {
	p, _ := knownUsage(t)
	t.Cleanup(func() { p.gates(false) })
	p.put("usage-report-job.json", newJobsJSON)
	p.put("usage-report-job.gate", "")
	p.wait(jobsKeep + time.Second)
	told := make(chan struct{})
	go func() {
		p.UsageFileChanged(time.Now())
		close(told)
	}()
	viewRead := func() bool {
		_, current, _ := p.usage.newest(p.now(), p.o.TTL)
		return current
	}
	for end := time.Now().Add(10 * time.Second); !viewRead(); {
		if time.Now().After(end) {
			t.Fatal("the view was not read")
		}
		time.Sleep(20 * time.Millisecond)
	}
	select {
	case <-told:
		t.Error("the change did not wait for the job report")
	case <-time.After(300 * time.Millisecond):
	}
	p.remove("usage-report-job.gate")
	select {
	case <-told:
	case <-time.After(10 * time.Second):
		t.Fatal("the change was not told")
	}
	p.gates(true)
	wantNewJobs(t, p.usageWithin(p.shownUsage))
}

func TestAUsageFileChangeNobodyFollowsReadsNothing(t *testing.T) {
	r := newRig(t, usageFiles())
	r.Warm() // read, but asked for by no page
	warmed := r.ran("")
	r.wait(10 * time.Second)
	r.UsageFileChanged(time.Now())
	if n := r.ran("") - warmed; n != 0 {
		t.Errorf("no page has asked, and %d commands ran", n)
	}

	p, _ := knownUsage(t)
	asked := p.ran("")
	p.wait(followedFor + time.Second) // just past what counts as followed
	p.UsageFileChanged(time.Now())
	if n := p.ran("") - asked; n != 0 {
		t.Errorf("the page has gone, and %d commands ran", n)
	}

	New(Options{Demo: true}).UsageFileChanged(time.Now())
	New(Options{}).UsageFileChanged(time.Now())
}

// A slow reading does not hold the word to the pages back, and they hear of it
// again when it comes.
func TestASlowUsageReadingDoesNotHoldAFileChangeBack(t *testing.T) {
	p, _ := knownUsage(t)
	t.Cleanup(func() { p.gates(false) })
	p.gates(true)
	p.put("auto-quota.json", `{"week_used":9}`)
	p.slow.Store(true) // the wait's bound has passed
	runlimit.Hurry()
	told := make(chan struct{})
	go func() {
		p.UsageFileChanged(time.Now())
		close(told)
	}()
	select {
	case <-told:
	case <-time.After(10 * time.Second):
		t.Fatal("the change waited for the reading")
	}
	if v := p.usageWithin(p.shownUsage); v.Quota == nil || v.Quota.WeekUsed != 8 {
		t.Errorf("not what was held: %s", asJSON(t, v))
	}
	p.gates(false)
	p.signals()
}

// The reading made at start serves the first page, which waits for nothing;
// after it nothing runs while nobody asks.
func TestTheFirstUsageReadingIsMadeAtStart(t *testing.T) {
	r := newRig(t, usageFiles())
	r.Warm()
	r.gates(true)
	v := r.usageWithin(r.shownUsage)
	if v.Quota == nil || v.Quota.WeekUsed != 8 || v.JobsWeek == nil || len(v.JobsToday) != 2 {
		t.Errorf("the first answer: %s", asJSON(t, v))
	}
	for _, c := range []string{"status --json", "auto quota", "usage report --json --by job", "usage report --json --by task"} {
		if n := r.ran(c); n != 1 {
			t.Errorf("%s ran %d times", c, n)
		}
	}
	all := r.ran("")
	r.wait(time.Hour)
	time.Sleep(time.Second)
	if n := r.ran(""); n != all {
		t.Errorf("%d commands ran while no page asked", n-all)
	}
	r.gates(false)
}

// At start two of the view's commands run at a time: a place stays free.
func TestTheReadingAtStartLeavesAPlaceFree(t *testing.T) {
	r := newRig(t, usageFiles())
	r.gates(true)
	r.remove("status.gate") // the System view is read first
	done := make(chan struct{})
	go func() { r.Warm(); close(done) }()
	going := func() int { return r.ran("usage report") + r.ran("auto quota") }
	for end := time.Now().Add(10 * time.Second); going() < 2 && time.Now().Before(end); {
		time.Sleep(20 * time.Millisecond)
	}
	time.Sleep(500 * time.Millisecond)
	if n := going(); n != 2 {
		t.Errorf("%d commands of the usage view run at once, want 2", n)
	}
	r.gates(false)
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("the reading at start did not end")
	}
}
