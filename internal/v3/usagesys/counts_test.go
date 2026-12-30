package usagesys

import (
	"context"
	"strings"
	"testing"
	"time"
)

const (
	oneDeath  = `{"schema":1,"reports":1,"deaths_7d":[{"job":"J-1","cause_class":"env","ended_at":"2026-12-20T09:00:00Z"}]}`
	report933 = `{"schema":1,"to":"2026-12-20T10:00:00Z","total":933,"by_class":{"env":933},"deaths":[{"job":"J-9","cause_class":"env","ended_at":"2026-12-20T08:00:00Z"}]}`
)

// systemPage is a rig that counts how often the pages are told.
type systemPage struct {
	*rig
	told chan struct{}
}

func newSystemPage(t *testing.T, files map[string]string) *systemPage {
	t.Helper()
	all := map[string]string{"status.json": `{}`, "auto-status.json": oneDeath}
	for name, body := range files {
		all[name] = body
	}
	p := &systemPage{rig: newRig(t, all), told: make(chan struct{}, 8)}
	p.o.Changed = func() { p.told <- struct{}{} }
	return p
}

func (p *systemPage) view() Deaths { return p.System(context.Background()).Deaths }

// answers changes what the failures command does from the next run on.
func (p *systemPage) answers(ext, body string) {
	p.t.Helper()
	p.remove("report-failures.json")
	p.remove("report-failures.err")
	p.put("report-failures."+ext, body)
	p.refresh()
}

// late asks while the report hangs, and lets it come afterwards.
func (p *systemPage) late(pages int) (got Deaths) {
	p.t.Helper()
	p.put("report-failures.gate", "")
	p.slow.Store(true)
	for range pages {
		got = p.view()
	}
	p.remove("report-failures.gate")
	p.Failures() // it has come
	p.slow.Store(false)
	return got
}

func (p *systemPage) signals(want int) {
	p.t.Helper()
	end := time.After(10 * time.Second)
	for range want {
		select {
		case <-p.told:
		case <-end:
			p.t.Fatal("the pages were not told")
		}
	}
	select {
	case <-p.told:
		p.t.Errorf("the pages were told more than %d times", want)
	case <-time.After(300 * time.Millisecond):
	}
}

func jobs(d Deaths) string {
	var l []string
	for _, x := range d.Items {
		l = append(l, x.Job)
	}
	return strings.Join(l, " ")
}

// counted checks that d has the counts and the list of a report.
func counted(t *testing.T, d Deaths, total int64) {
	t.Helper()
	if d.Total == nil || *d.Total != total || d.ByClass["env"] != int(total) || d.Capped || d.Report != StateOK || jobs(d) != "J-9" {
		t.Errorf("want the report's %d: %s", total, asJSON(t, d))
	}
}

// listed checks that d is what `auto status` lists, with the report's state.
func listed(t *testing.T, d Deaths, state string) {
	t.Helper()
	if d.Total != nil || d.ByClass["env"] != 1 || d.Capped || d.Partial || d.Report != state || jobs(d) != "J-1" {
		t.Errorf("want the listed death, report %s: %s", state, asJSON(t, d))
	}
}

func TestTheSystemViewDoesNotWaitForASlowReport(t *testing.T) {
	p := newSystemPage(t, map[string]string{"report-failures.json": report933})

	// No report yet: the listed deaths. Two pages wait for one answer: one
	// signal.
	listed(t, p.late(2), StateUnknown)
	p.signals(1)
	counted(t, p.view(), 933)

	// The last report while the next one is read.
	p.answers("json", strings.ReplaceAll(report933, "933", "5"))
	counted(t, p.late(1), 933)
	p.signals(1)
	counted(t, p.view(), 5)

	// The same answer again: nothing to tell.
	p.refresh()
	counted(t, p.late(1), 5)
	p.signals(0)
}

// failures are the answers without counts, by the state they give.
var failures = []struct{ state, ext, body string }{
	{StateUnknown, "err", "database is locked\n"},
	{StateRefused, "err", "REFUSED: not for you\n"},
	{StateUnavailable, "err", "asys: error: invalid choice: 'report'\n"},
	{StateUnreadable, "json", "hello"},
	{StateUnknown, "json", `{"schema":1,"total":null,"by_class":null}`},
}

func TestAQuickFailureAfterAGoodReport(t *testing.T) {
	for _, f := range failures {
		p := newSystemPage(t, map[string]string{"report-failures.json": report933})
		counted(t, p.view(), 933)
		p.answers(f.ext, f.body)
		listed(t, p.view(), f.state)
		// The older counts do not come back while the next answer is read.
		p.refresh()
		listed(t, p.late(1), f.state)
		p.signals(0) // the same again
	}
}

func TestALateFailureAfterAGoodReport(t *testing.T) {
	for _, f := range failures {
		p := newSystemPage(t, map[string]string{"report-failures.json": report933})
		counted(t, p.view(), 933)
		p.answers(f.ext, f.body)
		counted(t, p.late(2), 933) // no answer yet: the report is new enough
		p.signals(1)
		listed(t, p.view(), f.state) // as after a quick one
	}
}

func TestALateRefusal(t *testing.T) {
	p := newSystemPage(t, map[string]string{"report-failures.err": "REFUSED: not for you\n"})
	listed(t, p.late(1), StateUnknown)
	p.signals(1)
	listed(t, p.view(), StateRefused)
	p.refresh()
	listed(t, p.late(1), StateRefused)
	p.signals(0)
}

func TestALateFirstUnavailable(t *testing.T) {
	p := newSystemPage(t, map[string]string{"report-failures.err": "asys: error: invalid choice: 'report'\n"})
	listed(t, p.late(2), StateUnknown)
	p.signals(1)
	listed(t, p.view(), StateUnavailable)
}

func TestAnOldGoodReport(t *testing.T) {
	p := newSystemPage(t, map[string]string{"report-failures.json": report933})
	counted(t, p.view(), 933)

	p.wait(2 * time.Minute)
	counted(t, p.late(1), 933)
	p.signals(0)

	p.wait(2*time.Minute + time.Second)
	listed(t, p.late(1), StateOK)
	p.signals(1) // the same report again, and new: its counts are shown
	counted(t, p.view(), 933)
}

// An asys that does not say it has the reports is asked once in ten minutes: its
// last answer comes at once, and is too old for the counts after two.
func TestAnOldReportThatIsAnsweredAtOnce(t *testing.T) {
	p := newSystemPage(t, map[string]string{"report-failures.json": report933,
		"auto-status.json": strings.Replace(oneDeath, `"reports":1,`, "", 1)})
	counted(t, p.view(), 933)
	p.wait(3 * time.Minute)
	listed(t, p.view(), StateOK)
	if n := p.ran("report failures"); n != 1 {
		t.Errorf("asked %d times", n)
	}
}

// A report that counts and lists nobody: its counts, the items of `auto status`.
func TestACountedReportWithoutAListKeepsTheListedItems(t *testing.T) {
	for _, report := range []string{
		`{"schema":1,"total":933,"by_class":{"env":900,"cosmic":33}}`,
		`{"schema":1,"total":933,"by_class":{"env":900,"cosmic":33},"deaths":null}`,
	} {
		p := newSystemPage(t, map[string]string{"report-failures.json": report})
		d := p.view()
		if d.Total == nil || *d.Total != 933 || d.ByClass["env"] != 900 || d.ByClass["other"] != 33 || d.Capped || d.Report != StateOK || jobs(d) != "J-1" {
			t.Errorf("%s: %s", report, asJSON(t, d))
		}
	}
}

func TestDeathsNewerThanTheReportStayInTheList(t *testing.T) {
	death := func(job, at string) string {
		return `{"job":"` + job + `","cause_class":"cosmic","ended_at":"2026-12-20T` + at + `Z"}`
	}
	status := `{"schema":1,"reports":1,"deaths_7d":[` + strings.Join([]string{death("J-3", "08:00:00"), death("J-9", "09:00:00"),
		death("J-13", "09:30:00"), death("J-14", "09:35:00"), death("J-12", "09:45:00")}, ",") + `]}`
	report := `{"schema":1,"to":"2026-12-20T09:30:00Z","total":2,"by_class":{"env":2},"deaths":[` + death("J-14", "09:35:00") + "," + death("J-9", "09:00:00") + `]}`
	p := newSystemPage(t, map[string]string{"auto-status.json": status, "report-failures.json": report})
	d := p.view()
	if jobs(d) != "J-12 J-13 J-14 J-9" || *d.Total != 2 || d.ByClass["env"] != 2 || d.ByClass["other"] != 0 || d.Items[0].CauseClass != "other" {
		t.Errorf("%s", asJSON(t, d))
	}

	// A report that does not say until when it counts: until it was asked.
	p.put("auto-status.json", `{"schema":1,"reports":1,"deaths_7d":[`+death("J-20", "10:00:05")+","+death("J-3", "08:00:00")+`]}`)
	p.InvalidateSystem()
	p.answers("json", `{"schema":1,"total":2,"by_class":{"env":2},"deaths":[`+death("J-9", "09:00:00")+`]}`)
	if d = p.view(); jobs(d) != "J-20 J-9" {
		t.Errorf("%s", asJSON(t, d))
	}
}
