package usagesys

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"

	"agentmonitor/internal/runlimit"
)

// reportAsys writes an asys that logs its arguments and, for a key such as
// "report-weeks" or "report-weeks-2026-12-07", waits (.slow: for good, .gate:
// while the file is there), prints (.json) or fails with exit code 2 (.err). A key without a file is a failure.
func reportAsys(t *testing.T) (bin, dir string) {
	t.Helper()
	dir = t.TempDir()
	script := `#!/bin/sh
D="` + dir + `"
echo "$*" >> "$D/args.log"
key=""
week=""
for a in "$@"; do
  case "$a" in
    --json|--dry-run|--week|--since|--by) ;;
    20*) week="-$a" ;;
    *) key="$key-$a" ;;
  esac
done
key="${key#-}"
case "$key" in report-weeks) key="$key$week" ;; esac
if [ -f "$D/$key.slow" ]; then exec sleep 30; fi
while [ -f "$D/$key.gate" ]; do sleep 0.02; done
if [ -f "$D/$key.json" ]; then cat "$D/$key.json"; exit 0; fi
if [ -f "$D/$key.err" ]; then cat "$D/$key.err" >&2; exit 2; fi
echo "no answer for $key" >&2
exit 3
`
	bin = filepath.Join(dir, "asys")
	if err := os.WriteFile(bin, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	return bin, dir
}

// rig is a live service with a clock the test moves.
type rig struct {
	*Service
	t    *testing.T
	dir  string
	past atomic.Int64 // nanoseconds after t0
	// slow: the wait for the failures report is over as soon as it begins.
	slow atomic.Bool
}

// maxWait is the longest the System view may wait for the failures report.
const maxWait = 1500 * time.Millisecond

// timer stands for the service's: the wait ends at once or never, whatever
// the machine does, and may not be asked to last longer than maxWait.
func (r *rig) timer(d time.Duration) <-chan time.Time {
	if d > maxWait {
		r.t.Errorf("the System view waits %v for the report", d)
	}
	if !r.slow.Load() {
		return nil
	}
	over := make(chan time.Time, 1)
	over <- time.Time{}
	return over
}

func newRig(t *testing.T, files map[string]string) *rig {
	t.Helper()
	bin, dir := reportAsys(t)
	r := &rig{t: t, dir: dir}
	r.Service = New(Options{Bin: bin, Timeout: 10 * time.Second, Now: func() time.Time { return t0.Add(time.Duration(r.past.Load())) }})
	r.after = r.timer
	for name, body := range files {
		r.put(name, body)
	}
	return r
}

func (r *rig) put(name, body string) {
	r.t.Helper()
	if err := os.WriteFile(filepath.Join(r.dir, name), []byte(body), 0o600); err != nil {
		r.t.Fatal(err)
	}
}

func (r *rig) remove(name string) { _ = os.Remove(filepath.Join(r.dir, name)) }

// wait moves the clock on. A command's rest before its next run is by the
// machine's clock, so it is ended too: runlimit has its own tests of the rests.
func (r *rig) wait(d time.Duration) {
	r.past.Add(int64(d))
	runlimit.Hurry()
}

// refresh is what Refresh does: no command rests, and the reports kept are
// dropped.
func (r *rig) refresh() {
	runlimit.Hurry()
	r.ForgetReports()
}

// ran is how often a command beginning with prefix was run.
func (r *rig) ran(prefix string) (n int) {
	b, _ := os.ReadFile(filepath.Join(r.dir, "args.log"))
	for l := range strings.Lines(string(b)) {
		if strings.HasPrefix(l, prefix) {
			n++
		}
	}
	return n
}

func asJSON(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func wantIn(t *testing.T, text string, parts ...string) {
	t.Helper()
	for _, p := range parts {
		if !strings.Contains(text, p) {
			t.Errorf("missing %s in %s", p, text)
		}
	}
}

func wantNot(t *testing.T, text string, parts ...string) {
	t.Helper()
	for _, p := range parts {
		if strings.Contains(text, p) {
			t.Errorf("%s must not be in %s", p, text)
		}
	}
}

const flagged = `{"schema":1,"reports":1}`

const savedWeek = `{"week":"2026-12-07","week_start":"2026-12-07T00:00:00Z","week_end":"2026-12-14T00:00:00Z","saved_at":"2026-12-14T00:20:00Z","origin":"saved",
 "usage":{"metric":"input+cache_write+output","week_used":447174751,"weekly_tokens":390000000,"budget_state":"set","percent":114.7,
  "reached_100_at":"2026-12-11T19:46:03Z","alerts_sent":[100],"alert_marks":[50,75,90,100],"complete":true,
  "top_bots":[{"bot":"-srv-folder","name":"North","kind":"bot","tokens":5}],"other_bots_tokens":7,
  "top_tasks":[{"task":"T-42","title":"Export","tokens":9}],"top_jobs":[{"job":"J-1","task":"T-1","tokens":3}],
  "rows":[{"day":"2026-12-08","bot":"-srv-folder","name":"atlas-web","kind":"project","input":1,"cache_write":2,"cache_read":3,"output":4,"calls":5},
   {"day":"2026-12-07","bot":"b","name":"North","kind":"bot","input":1,"cache_write":1,"cache_read":1,"output":1,"calls":1},
   {"day":"2026-12-07","bot":"c","name":"North","kind":"bot","input":2,"cache_write":2,"cache_read":2,"output":2,"calls":2},
   {"day":"not a day","name":"North"},
   {"day":"2026-12-07","bot":"d","name":"","kind":"bot","output":4}],
  "tasks":[{"task":"T-42","input":1,"cache_write":1,"cache_read":1,"output":1,"calls":1}]},
 "failures":{"from":"2026-12-07T00:00:00Z","to":"2026-12-14T00:00:00Z","total":3,"by_class":{"env":2,"cosmic":1},"by_agent":{"claude":3},
  "by_day":[{"day":"2026-12-08","total":3,"by_class":{"env":2}}],
  "causes":[{"class":"cosmic","cause":"` + "token=abc123456789 leaked" + //gitleaks:allow
	`","count":1,"agents":{"claude":1},"first":"2026-12-08T01:00:00Z","last":"2026-12-08T02:00:00Z","jobs":["J-57"],"example":"e","repair_task":null},
   {"class":"env","cause":"disk full","count":2,"jobs":["J-58"],"repair_task":"T-47"}],"causes_not_shown":0},
 "checks":{"days":[{"day":"2026-12-13","at":"2026-12-13T06:00:00Z","flagged":8,"by_kind":{"stalled":1}}]}}`

const recordsWeek = `{"week":"2026-11-30","week_start":"2026-11-30T00:00:00Z","week_end":"2026-12-07T00:00:00Z","saved_at":"2026-12-14T00:20:00Z","origin":"records",
 "usage":{"week_used":10,"weekly_tokens":99,"budget_state":"unknown","percent":12,"alerts_sent":[50],"complete":false},
 "failures":null,"checks":null}`

// The running week of t0 is never in the list, whatever asys says.
const runningWeek = `{"week":"2026-12-14","week_start":"2026-12-14T00:00:00Z","week_end":"2026-12-21T00:00:00Z","origin":"records"}`

func weeksDoc(weeks ...string) string {
	return `{"schema":1,"generated_at":"x","reader":"owner","weeks_not_shown":2,"weeks":[` + strings.Join(weeks, ",") + `]}`
}

func TestWeeksList(t *testing.T) {
	r := newRig(t, map[string]string{"auto-status.json": flagged,
		"report-weeks.json": weeksDoc(runningWeek, savedWeek, recordsWeek, `{"week":"2026-13-99"}`, `7`)})
	v := r.Weeks()
	if v.State != StateOK || v.Mode != "live" || len(v.Weeks) != 2 || *v.WeeksNotShown != 2 {
		t.Fatalf("%s", asJSON(t, v))
	}
	text := asJSON(t, v)
	wantIn(t, text, `"week":"2026-12-07"`, `"percent":114.7`, `"reached_100_at":"2026-12-11T19:46:03Z"`, `"alerts_sent":[100]`, `"alert_marks":[50,75,90,100]`,
		`"origin":"records"`, `"budget_state":"unknown","percent":null`, `"failures":null,"checks":null`, `"complete":false`,
		`"cosmic":1`, `"repair_task":"T-47"`, `"repair_task":null`, `"flagged":8`)
	// The list has no rows and tasks, a week's failures no single deaths, and
	// no folder name of a row or a top bot goes on.
	wantNot(t, text, `"rows"`, `"tasks"`, `"deaths"`, "-srv-folder", "abc123456789", "2026-12-14T00:00:00Z\",\"week_end")
	if u := v.Weeks[1].Usage; u.WeeklyTokens != nil || u.AlertsSent != nil || u.Reached100At != nil || u.OtherBotsTokens != nil || u.TopBots != nil {
		t.Errorf("what is not known is null: %s", asJSON(t, u))
	}
	if r.ran("report weeks --json") != 1 || r.ran("report weeks --json --week") != 0 {
		t.Error("the list is asked as `report weeks --json`")
	}
}

// A folder's name that a saved week holds reads as the running week shows it:
// no user and no path, and two folders are not summed.
func TestASavedWeekNamesAFolderByWhatStandsBelowTheShelves(t *testing.T) {
	t.Setenv("HOME", "/Users/sam")
	var rows []string
	for _, n := range []string{"-Users-sam-Documents-Projects-pond-keeper", "-Users-sam-Documents-api", "-Users-sam-Desktop-api", "-Users-sam", "other folders"} {
		rows = append(rows, `{"day":"2026-12-08","name":"`+n+`","kind":"project","output":1}`)
	}
	// The first is the biggest, so it is the one a list of one entry holds.
	rows = append(rows, `{"day":"2026-12-09","name":"-Users-sam-Documents-Projects-pond-keeper","kind":"project","output":1}`)
	var doc map[string]any
	if err := json.Unmarshal([]byte(weeksDoc(`{"week":"2026-12-07","week_end":"2026-12-14T00:00:00Z","usage":{
	  "top_bots":[{"name":"-Users-sam-Documents-Projects-pond-keeper","kind":"project","tokens":1}],
	  "rows":[`+strings.Join(rows, ",")+`]}}`)), &doc); err != nil {
		t.Fatal(err)
	}
	weeks, _ := parseWeeks(doc, t0, true, crew{})
	got := map[string]int64{}
	for _, r := range weeks[0].Usage.Rows {
		got[r.Name] += r.Output
	}
	want := map[string]int64{"pond-keeper": 2, "Documents-api": 1, "Desktop-api": 1, "~": 1, "Other folders": 1}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("rows = %v, want %v", got, want)
	}
	if top := weeks[0].Usage.TopBots; len(top) != 1 || top[0].Name != "pond-keeper" {
		t.Errorf("top_bots = %v", top)
	}
}

func TestNoSavedWeek(t *testing.T) {
	r := newRig(t, map[string]string{"auto-status.json": flagged, "report-weeks.json": `{"schema":1,"weeks":[]}`,
		"report-weeks-2026-12-07.json": `{"schema":1,"weeks":[]}`})
	if v := r.Weeks(); v.State != StateOK {
		t.Fatalf("%s", asJSON(t, v))
	} else {
		wantIn(t, asJSON(t, v), `"weeks":[]`, `"weeks_not_shown":null`)
	}
	for range 3 {
		v := r.Week("2026-12-07")
		if v.State != StateUnknown || v.Week != nil || v.Error != "No record of this week." {
			t.Fatalf("%s", asJSON(t, v))
		}
	}
	if n := r.ran("report weeks --json --week"); n != 1 {
		t.Errorf("asked %d times within the time to live", n)
	}
	r.wait(time.Minute)
	r.Week("2026-12-07")
	if n := r.ran("report weeks --json --week"); n != 2 {
		t.Errorf("asked %d times after the time to live", n)
	}
}

func TestASingleWeek(t *testing.T) {
	r := newRig(t, map[string]string{"auto-status.json": flagged,
		"report-weeks-2026-12-07.json": weeksDoc(savedWeek), "report-weeks-2026-11-30.json": weeksDoc(recordsWeek)})
	v := r.Week("2026-12-07")
	if v.State != StateOK || v.Week == nil {
		t.Fatalf("%s", asJSON(t, v))
	}
	rows := v.Week.Usage.Rows
	if len(rows) != 3 || rows[0].Name != "North" || rows[0].Output != 3 || rows[0].Calls != 3 || rows[1].Name != "Other folders" || rows[2].Name != "atlas-web" || rows[2].Kind != "project" {
		t.Fatalf("rows by day and name: %+v", rows)
	}
	text := asJSON(t, v)
	wantIn(t, text, `"tasks":[{"task":"T-42"`, `"failures":{"from":"2026-12-07T00:00:00Z"`, `"checks":{"days":[`)
	wantNot(t, text, "-srv-folder", `"bot":`, `"deaths"`)
	if r.ran("report weeks --json --week 2026-12-07") != 1 {
		t.Error("one week is asked with --week")
	}
	// A week without usage sections.
	old := r.Week("2026-11-30")
	wantIn(t, asJSON(t, old), `"rows":null,"tasks":null`, `"failures":null,"checks":null`)

	// A saved week is asked once, whatever happens.
	r.wait(72 * time.Hour)
	r.InvalidateUsage()
	r.InvalidateSystem()
	r.refresh()
	r.Week("2026-12-07")
	if n := r.ran("report weeks --json --week 2026-12-07"); n != 1 {
		t.Errorf("a saved week was asked %d times", n)
	}
	// One from the records again on Refresh, and after a day.
	r.Week("2026-11-30")
	if n := r.ran("report weeks --json --week 2026-11-30"); n != 2 {
		t.Errorf("after Refresh: %d", n)
	}
	r.wait(23 * time.Hour)
	r.InvalidateUsage()
	r.Week("2026-11-30")
	if n := r.ran("report weeks --json --week 2026-11-30"); n != 2 {
		t.Errorf("within a day: %d", n)
	}
	r.wait(2 * time.Hour)
	r.Week("2026-11-30")
	if n := r.ran("report weeks --json --week 2026-11-30"); n != 3 {
		t.Errorf("after a day: %d", n)
	}
}

func TestRequestsForOneWeekShareARun(t *testing.T) {
	r := newRig(t, map[string]string{"auto-status.json": flagged, "report-weeks-2026-12-07.json": weeksDoc(savedWeek)})
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if v := r.Week("2026-12-07"); v.State != StateOK {
				t.Errorf("%s", v.State)
			}
		}()
	}
	wg.Wait()
	if n := r.ran("report weeks"); n != 1 {
		t.Errorf("%d runs", n)
	}
}

func TestTheAnswersKeptAreBounded(t *testing.T) {
	w := &weekStore{kept: map[string]keptWeek{}}
	saved := WeekView{ReportHead: ReportHead{State: StateOK}, Week: &Week{Origin: "saved"}}
	w.keep("saved", saved, t0)
	for i := range 3 * maxKept {
		w.keep(fmt.Sprint(i), WeekView{ReportHead: ReportHead{State: StateUnknown}}, t0)
	}
	if _, ok := w.kept["saved"]; !ok || len(w.kept) > maxKept {
		t.Errorf("%d kept, the saved one %v", len(w.kept), ok)
	}
	k := keptWeek{saved, t0}
	if !k.fresh(t0.Add(-time.Hour), time.Second, false) {
		t.Error("a saved week is fresh whatever the clock says")
	}
	k = keptWeek{WeekView{ReportHead: ReportHead{State: StateRefused}}, t0}
	if k.fresh(t0.Add(-time.Hour), time.Minute, false) || !k.fresh(t0.Add(time.Minute), 2*time.Minute, false) || !k.fresh(t0.Add(time.Minute), time.Second, true) {
		t.Error("freshness of an answer without a week")
	}
}

const failuresDoc = `{"schema":1,"from":"2026-12-13T10:00:00Z","to":"2026-12-20T10:00:00Z","total":933,
 "by_class":{"env":900,"model":10,"unknown":20,"cosmic":3},"by_agent":{"claude":925,"shell":8},
 "by_day":[{"day":"2026-12-20","total":23,"by_class":{"env":11}}],
 "causes":[{"class":"","cause":"c","count":11,"agents":{"claude":9},"jobs":["J-57",4],"example":"e","repair_task":"T-47"}],
 "causes_not_shown":4,"deaths":[{"job":"J-9","task":"T-9","agent":"claude","status":"died","cause":"x","cause_class":"cosmic","ended_at":"2026-12-20T09:00:00Z"}],"deaths_not_shown":932}`

func TestFailuresAndTheCountsOfTheSystemPage(t *testing.T) {
	deaths := make([]string, deathRows)
	for i := range deaths {
		deaths[i] = fmt.Sprintf(`{"job":"J-%d","cause_class":"env","ended_at":"2026-12-20T09:00:00Z"}`, i)
	}
	r := newRig(t, map[string]string{"auto-status.json": `{"schema":1,"reports":1,"deaths_7d":[` + strings.Join(deaths, ",") + `]}`,
		"status.json": `{}`, "report-failures.json": failuresDoc})
	v := r.Failures()
	if v.State != StateOK || *v.Failures.Total != 933 {
		t.Fatalf("%s", asJSON(t, v))
	}
	wantIn(t, asJSON(t, v), `"cosmic":3`, `"unknown":20`, `"class":"unknown"`, `"jobs":["J-57"]`, `"repair_task":"T-47"`,
		`"causes_not_shown":4`, `"cause_class":"cosmic"`, `"deaths_not_shown":932`, `"day":"2026-12-20","total":23`)
	if r.ran("report failures --json\n") != 1 {
		t.Error("the failures are asked without a window: the last 7 days")
	}

	checkSystemDeaths(t, r)
	checkFailureCountsWithoutReport(t, r)
}

func checkSystemDeaths(t *testing.T, r *rig) {
	t.Helper()
	runlimit.Hurry() // `auto status` ran a moment ago
	d := r.System(context.Background()).Deaths
	if d.Total == nil || *d.Total != 933 || d.Capped || d.Partial || d.Report != StateOK {
		t.Fatalf("%s", asJSON(t, d))
	}
	if d.ByClass["env"] != 900 || d.ByClass["other"] != 23 || d.ByClass["tool"] != 0 || len(d.ByClass) != 5 {
		t.Errorf("by class: %v", d.ByClass)
	}
	if len(d.Items) != 1 || d.Items[0].CauseClass != "other" {
		t.Errorf("the list is the report's: %+v", d.Items)
	}
}

func checkFailureCountsWithoutReport(t *testing.T, r *rig) {
	t.Helper()
	// Without the report the counts are those of the list, which is full.
	r.put("report-failures.err", "REFUSED: not for you\n")
	r.remove("report-failures.json")
	r.refresh()
	d := r.System(context.Background()).Deaths
	if d.Total != nil || !d.Capped || d.Report != StateRefused || d.ByClass["env"] != deathRows {
		t.Errorf("%s", asJSON(t, d))
	}
	// A report without counts changes nothing either.
	r.put("report-failures.json", `{"schema":1,"total":null,"by_class":null}`)
	r.refresh()
	d = r.System(context.Background()).Deaths
	if d.Total != nil || d.Report != StateUnknown || d.ByClass["env"] != deathRows {
		t.Errorf("%s", asJSON(t, d))
	}
	wantIn(t, asJSON(t, r.Failures()), `"total":null,"by_class":null,"by_agent":null,"by_day":null,"causes":null,"causes_not_shown":null,"deaths":null,"deaths_not_shown":null`)
}

// agent-sys cuts a cause many failures share at 160 characters, in mid-word
// and without a sign; the page gets whole words and "…".
func TestACauseCutShortEndsAtAWholeWord(t *testing.T) {
	// pad makes words and then tail 160 characters long.
	pad := func(tail string) (head string) {
		for head = "the café build could not"; utf8.RuneCountInString(head+" reach"+tail) <= 160; head += " reach" {
		}
		return head + strings.Repeat("x", 160-utf8.RuneCountInString(head+tail)) + tail
	}
	midWord, atSpace, comma := pad(" the arch"), pad(" the store "), pad(" now, th")
	short := pad(" the archive")
	short = strings.TrimSuffix(short, "e")
	marked := pad(" the [...]")
	causes := []string{midWord, atSpace, comma, short, marked, strings.Repeat("y", 160), "disk full"}
	list := make([]map[string]any, len(causes))
	for i, c := range causes {
		list[i] = map[string]any{"class": "env", "cause": c, "count": 1}
	}
	doc, err := json.Marshal(map[string]any{"schema": 1, "causes": list})
	if err != nil {
		t.Fatal(err)
	}
	got := newRig(t, map[string]string{"report-failures.json": string(doc)}).Failures().Failures.Causes
	want := []string{
		strings.TrimSuffix(midWord, " arch") + "…",
		strings.TrimSpace(atSpace) + "…",
		strings.TrimSuffix(comma, ", th") + "…",
		short,
		marked,
		causes[5] + "…",
		"disk full",
	}
	for i, c := range got {
		if c.Cause != want[i] {
			t.Errorf("cause %d:\n got %q\nwant %q", i, c.Cause, want[i])
		}
	}
	if len(got) != len(want) {
		t.Errorf("%d causes, want %d", len(got), len(want))
	}
}

// A cause cut at 160 characters that is only blanks is no cause, and a blank of any
// kind at the cut, not a space alone, says that the word before it is whole.
func TestSharedCauseBlanks(t *testing.T) {
	const head = "the build could not reach the "
	// words ends the text in last, 160 runes in all, the word before it long.
	words := func(last string) string {
		return head + strings.Repeat("x", 160-utf8.RuneCountInString(head)-utf8.RuneCountInString(last)) + last
	}
	trimmed := func(s string) string { return strings.TrimSpace(s) + "…" }
	for _, c := range []struct{ name, raw, want string }{
		{"spaces only", strings.Repeat(" ", 160), ""},
		{"tabs only", strings.Repeat("\t", 160), ""},
		{"line breaks and spaces only", strings.Repeat("\n ", 80), ""},
		{"no-break spaces only", strings.Repeat("\u00a0", 160), ""},
		{"a space at the cut", words("arc "), trimmed(words("arc "))},
		{"a tab at the cut", words("arc\t"), trimmed(words("arc\t"))},
		{"a line break at the cut", words("arc\n"), trimmed(words("arc\n"))},
		{"a no-break space at the cut", words("arc\u00a0"), trimmed(words("arc\u00a0"))},
		{"a word cut in two", words("arc"), strings.TrimSpace(head) + "…"},
	} {
		if n := utf8.RuneCountInString(c.raw); n != 160 {
			t.Fatalf("%s: %d runes in the fixture, want 160", c.name, n)
		}
		if got := sharedCause(map[string]any{"cause": c.raw}); got != c.want {
			t.Errorf("%s:\n got %q\nwant %q", c.name, got, c.want)
		}
	}
}

const checksDoc = `{"schema":1,"reviews_seen_at":"2026-12-20T09:00:00Z","total":8,"by_kind":{"stalled":1,"brand_new":2},
 "findings":[{"kind":"no_owner_words","task":"T-10","title":"t","coordinator":"North","project":"atlas-web","since":"2026-12-19T09:00:00Z","detail":""},
  {"kind":"brand_new","task":"T-11","title":null,"coordinator":null,"project":null,"since":null,"detail":"password=hunter2hunter2"}],
 "unknown_total":56,"unknown":[{"task":"T-9","title":"t","coordinator":"c","why":"repository not readable"}],
 "days":[{"day":"2026-12-20","at":null,"flagged":8,"by_kind":{}},{"day":"junk"}]}`

func TestChecks(t *testing.T) {
	r := newRig(t, map[string]string{"auto-status.json": flagged, "report-checks.json": checksDoc})
	v := r.Checks()
	if v.State != StateOK || *v.Checks.UnknownTotal != 56 || len(v.Checks.Findings) != 2 || len(v.Checks.Days) != 1 {
		t.Fatalf("%s", asJSON(t, v))
	}
	wantIn(t, asJSON(t, v), `"kind":"brand_new"`, `"title":null,"coordinator":null,"project":null,"since":null`,
		`"why":"repository not readable"`, `"findings_not_shown":0`, `"at":null`)
	wantNot(t, asJSON(t, v), "hunter2")
	if r.ran("report checks --json") != 1 {
		t.Error("argv")
	}
	r.put("report-checks.json", `{"schema":1,"total":null,"findings":null,"unknown":null,"days":null}`)
	r.wait(time.Minute)
	wantIn(t, asJSON(t, r.Checks()), `"total":null,"by_kind":null,"findings":null,"findings_not_shown":null`, `"unknown_total":null,"unknown":null,"days":null`)
}

func TestLongListsAreCut(t *testing.T) {
	many := func(n int, item string) string {
		l := make([]string, n)
		for i := range l {
			l[i] = item
		}
		return "[" + strings.Join(l, ",") + "]"
	}
	var d map[string]any
	if err := json.Unmarshal([]byte(`{"findings":`+many(maxFindings+5, `{"kind":"stalled"}`)+`,"deaths":`+many(maxFailed+3, `{"job":"J-1"}`)+`,"deaths_not_shown":10}`), &d); err != nil {
		t.Fatal(err)
	}
	if c := parseChecks(d); len(c.Findings) != maxFindings || *c.FindingsNotShown != 5 {
		t.Errorf("findings %d, not shown %d", len(c.Findings), *c.FindingsNotShown)
	}
	if f := parseFailures(d, true); len(f.Deaths) != maxFailed || *f.DeathsNotShown != 13 {
		t.Errorf("deaths %d, not shown %d", len(f.Deaths), *f.DeathsNotShown)
	}
	delete(d, "deaths_not_shown")
	if f := parseFailures(d, true); *f.DeathsNotShown != 3 {
		t.Errorf("not shown %d", *f.DeathsNotShown)
	}
	classes := map[string]any{"": float64(2), "x": "no", "y": float64(-1)}
	for i := range 2 * maxClasses {
		classes[fmt.Sprintf("c%03d", i)] = float64(1)
	}
	if m := counts(classes); len(m) != maxClasses || m["unknown"] != 2 {
		t.Errorf("%v", m)
	}
}

// rested is ask's answer, with no rest before the commands it runs: each report
// asks `auto status` again until that has said the reports are there.
func rested[T any](ask func() T) T {
	runlimit.Hurry()
	return ask()
}

// eachReport asks all four, and returns their heads and whole texts.
func (r *rig) eachReport() (heads []ReportHead, texts []string) {
	w, f, c := rested(r.Weeks), rested(r.Failures), rested(r.Checks)
	one := rested(func() WeekView { return r.Week("2026-12-07") })
	for _, x := range []any{w, one, f, c} {
		texts = append(texts, asJSON(r.t, x))
	}
	return []ReportHead{w.ReportHead, one.ReportHead, f.ReportHead, c.ReportHead}, texts
}

var reportKeys = []string{"report-weeks", "report-weeks-2026-12-07", "report-failures", "report-checks"}

func TestAnHonestStateForEveryBadAnswer(t *testing.T) {
	const usageText = "usage: asys [-h]\n            {task,worker}\nasys: error: argument command: invalid choice: 'report' (choose from 'task')\n"
	long := "usage: asys\n" + strings.Repeat("   options\n", 800) + "asys: error: invalid choice: 'report'\n"
	for _, c := range []struct {
		name, ext, body, state, says string
	}{
		{"an asys without the command", "err", usageText, StateUnavailable, "Not available yet"},
		{"a long usage text", "err", long, StateUnavailable, "Not available yet"},
		{"a refusal", "err", "REFUSED: only the owner reads reports\n", StateRefused, "REFUSED: only the owner"},
		{"another failure", "err", "database is locked\n", StateUnknown, "database is locked"},
		{"another schema", "json", `{"schema":2,"weeks":[],"total":1}`, StateUnreadable, "form this version"},
		{"no schema", "json", `{"weeks":[],"total":1}`, StateUnreadable, "form this version"},
		{"not JSON", "json", "hello", StateUnreadable, "JSON"},
		{"a cut answer", "json", `{"schema":1,"weeks":[{"week":`, StateUnreadable, "JSON"},
		{"too big an answer", "json", `{"schema":1,"x":"` + strings.Repeat("a", MaxOutput) + `"}`, StateUnreadable, "more than"},
	} {
		t.Run(c.name, func(t *testing.T) {
			r := newRig(t, map[string]string{"auto-status.json": flagged})
			for _, k := range reportKeys {
				r.put(k+"."+c.ext, c.body)
			}
			heads, texts := r.eachReport()
			for i, h := range heads {
				if h.State != c.state || !strings.Contains(h.Error, c.says) || h.Schema != 1 || h.Mode != "live" {
					t.Errorf("%s: %+v", reportKeys[i], h)
				}
			}
			// No payload, so no invented number.
			for i, want := range []string{`"weeks_not_shown":null,"weeks":null`, `"week":null`, `"failures":null`, `"checks":null`} {
				wantIn(t, texts[i], want)
			}
		})
	}
}

// The head passes on whom agent-sys says it answered; null where it does not
// say, or where nothing was answered.
func TestTheHeadSaysWhoReads(t *testing.T) {
	for _, c := range []struct{ name, field, want string }{
		{"the owner", `"reader":"owner",`, `"reader":"owner"`},
		{"somebody else", `"reader":"coordinator",`, `"reader":"coordinator"`},
		{"no reader", ``, `"reader":null`},
		{"an empty one", `"reader":"",`, `"reader":null`},
		{"no text", `"reader":7,`, `"reader":null`},
	} {
		t.Run(c.name, func(t *testing.T) {
			body := `{"schema":1,` + c.field + `"weeks":[` + savedWeek + `],"total":1}`
			r := newRig(t, map[string]string{"auto-status.json": flagged})
			for _, k := range reportKeys {
				r.put(k+".json", body)
			}
			_, texts := r.eachReport()
			for i, text := range texts {
				if !strings.Contains(text, c.want) || !strings.Contains(text, `"state":"ok"`) {
					t.Errorf("%s: missing %s in %s", reportKeys[i], c.want, text)
				}
			}
		})
	}
	r := newRig(t, map[string]string{"auto-status.json": flagged, "report-checks.err": "REFUSED: no\n"})
	wantIn(t, asJSON(t, r.Checks()), `"reader":null`)
}

// A time is passed on where it is UTC with Z; one that cannot be read, has
// another zone or is missing is null, never "".
func TestEveryReportTimeIsCheckedOrNull(t *testing.T) {
	const week = `{"schema":1,"weeks":[{"week":"2026-12-07","week_start":@,"week_end":@,"saved_at":@,"origin":"saved",
	 "usage":{"budget_state":"set","reached_100_at":@,"tasks":[{"task":"T-1","done_at":@}]},
	 "failures":{"from":@,"to":@,"causes":[{"class":"env","first":@,"last":@}]},
	 "checks":{"days":[{"day":"2026-12-08","at":@}]}}]}`
	const failures = `{"schema":1,"from":@,"to":@,"causes":[{"first":@,"last":@}],"deaths":[{"job":"J-1","ended_at":@}]}`
	const checks = `{"schema":1,"reviews_seen_at":@,"findings":[{"since":@}],"days":[{"day":"2026-12-08","at":@}]}`
	ask := func(value string) []string {
		r := newRig(t, map[string]string{"auto-status.json": flagged})
		for name, body := range map[string]string{"report-weeks-2026-12-07": week, "report-failures": failures, "report-checks": checks} {
			if value == "" { // the field is not there at all
				body = strings.ReplaceAll(body, `":@`, `_gone":0`)
			}
			r.put(name+".json", strings.ReplaceAll(body, "@", value))
		}
		return []string{asJSON(t, r.Week("2026-12-07")), asJSON(t, r.Failures()), asJSON(t, r.Checks())}
	}
	fields := [][]string{
		{"week_start", "week_end", "saved_at", "reached_100_at", "done_at", "from", "to", "first", "last", "at"},
		{"from", "to", "first", "last", "ended_at"},
		{"reviews_seen_at", "since", "at"},
	}
	for _, value := range []string{"", `null`, `""`, `7`, `"yesterday"`, `"2026-12-08"`, `"2026-12-08T01:00:00+02:00"`, `"2026-13-08T01:00:00Z"`} {
		for i, text := range ask(value) {
			wantIn(t, text, `"state":"ok"`)
			for _, f := range fields[i] {
				if !strings.Contains(text, `"`+f+`":null`) {
					t.Errorf("%q: %s is not null in %s", value, f, text)
				}
			}
		}
	}
	for _, at := range []string{`"2026-12-08T01:00:00Z"`, `"2026-12-08T01:00:00.25Z"`} {
		for i, text := range ask(at) {
			for _, f := range fields[i] {
				wantIn(t, text, `"`+f+`":`+at)
			}
		}
	}
}

func TestASlowAnswerIsNotKnown(t *testing.T) {
	r := newRig(t, map[string]string{"auto-status.json": flagged, "report-checks.slow": ""})
	r.run.Timeout = 300 * time.Millisecond
	if v := r.Checks(); v.State != StateUnknown || v.Checks != nil || !strings.Contains(v.Error, "did not answer") {
		t.Errorf("%s", asJSON(t, v))
	}
}

func TestAnAnswerWithoutWeeksIsUnreadable(t *testing.T) {
	r := newRig(t, map[string]string{"auto-status.json": flagged, "report-weeks.json": `{"schema":1,"weeks":null}`,
		"report-weeks-2026-12-07.json": `{"schema":1}`})
	heads := []ReportHead{r.Weeks().ReportHead, r.Week("2026-12-07").ReportHead}
	for _, h := range heads {
		if h.State != StateUnreadable {
			t.Errorf("%+v", h)
		}
	}
}

func TestAnAsysWithoutReportsIsAskedOnceInTenMinutes(t *testing.T) {
	const missing = "asys: error: invalid choice: 'report'\n"
	r := newRig(t, map[string]string{"auto-status.json": `{"schema":1}`})
	for _, k := range reportKeys {
		r.put(k+".err", missing)
	}
	ask := func() {
		r.eachReport()
		r.Week("2026-11-30") // the command is missing for every week
	}
	ask()
	// The list, one week, the failures and the checks: the second week is
	// answered by what the first one said of the command.
	all := r.ran("report ")
	if all != 4 {
		t.Fatalf("%d commands at first, want 4", all)
	}
	for range 4 {
		r.wait(2 * time.Minute)
		r.InvalidateUsage()
		r.InvalidateSystem()
		ask()
	}
	if n := r.ran("report "); n != all {
		t.Errorf("%d commands within ten minutes, want %d", n, all)
	}
	r.wait(3 * time.Minute)
	ask()
	if n := r.ran("report "); n != 2*all {
		t.Errorf("%d commands after ten minutes, want %d", n, 2*all)
	}
	// Refresh asks at once.
	r.refresh()
	ask()
	if n := r.ran("report "); n != 3*all {
		t.Errorf("%d commands after Refresh, want %d", n, 3*all)
	}

	// An asys that says it has them is followed again.
	r.put("auto-status.json", flagged)
	r.put("report-checks.json", checksDoc)
	r.wait(11 * time.Minute)
	if v := r.Checks(); v.State != StateOK {
		t.Fatalf("%s", asJSON(t, v))
	}
	r.InvalidateSystem()
	before, status := r.ran("report checks"), r.ran("auto status")
	r.Checks()
	if r.ran("report checks") != before+1 || r.ran("auto status") != status {
		t.Error("with the reports there, a change reads again and auto status is left alone")
	}
}

// Commands that work without the word in `auto status` are still asked no more
// than once in ten minutes, each on its own.
func TestWithoutTheWordInAutoStatus(t *testing.T) {
	r := newRig(t, map[string]string{"auto-status.json": `{"schema":1}`, "report-checks.json": checksDoc,
		"report-weeks-2026-12-07.json": weeksDoc(savedWeek), "report-weeks-2026-11-30.json": `{"schema":1,"weeks":[]}`})
	r.Checks()
	runlimit.Hurry() // each request asks `auto status`: no rest between them
	r.Week("2026-11-30")
	r.wait(9 * time.Minute)
	r.InvalidateSystem()
	r.InvalidateUsage()
	if v := r.Checks(); v.State != StateOK {
		t.Errorf("%s", v.State)
	}
	runlimit.Hurry()
	r.Week("2026-11-30")
	if r.ran("report checks") != 1 || r.ran("report weeks") != 1 {
		t.Errorf("checks %d, weeks %d", r.ran("report checks"), r.ran("report weeks"))
	}
	runlimit.Hurry()
	if v := r.Week("2026-12-07"); v.State != StateOK {
		t.Errorf("another week is asked for itself: %s", v.State)
	}
}

func TestOpenPagesFollowTheChangesAndNothingElseAsks(t *testing.T) {
	r := newRig(t, map[string]string{"auto-status.json": flagged, "report-weeks.json": weeksDoc(savedWeek),
		"report-failures.json": failuresDoc, "report-checks.json": checksDoc, "report-weeks-2026-12-07.json": weeksDoc(savedWeek)})
	r.InvalidateUsage()
	r.InvalidateSystem()
	r.refresh()
	if n := r.ran(""); n != 0 {
		t.Fatalf("%d commands without a request", n)
	}
	ask := func() { rested(r.Weeks); rested(r.Failures); rested(r.Checks) }
	runs := func() [3]int {
		return [3]int{r.ran("report weeks"), r.ran("report failures"), r.ran("report checks")}
	}
	ask()
	ask()
	if got := runs(); got != [3]int{1, 1, 1} {
		t.Errorf("within the time to live: %v", got)
	}
	r.InvalidateUsage()
	ask()
	if got := runs(); got != [3]int{2, 1, 1} {
		t.Errorf("after a change of usage: %v", got)
	}
	r.InvalidateSystem()
	ask()
	if got := runs(); got != [3]int{3, 2, 2} {
		t.Errorf("after a change of the system: %v", got)
	}
	r.refresh()
	ask()
	if got := runs(); got != [3]int{4, 3, 3} {
		t.Errorf("after Refresh: %v", got)
	}
	// The system view without the failures, as Refresh reads it.
	r.refresh()
	r.SystemSources(context.Background())
	if got := runs(); got != [3]int{4, 3, 3} {
		t.Errorf("Refresh asked a report: %v", got)
	}
}

func TestReportsWithoutAsys(t *testing.T) {
	for _, o := range []Options{{}, {Bin: "relative/asys"}} {
		s := New(o)
		for _, h := range []ReportHead{s.Weeks().ReportHead, s.Week("2026-12-07").ReportHead, s.Failures().ReportHead, s.Checks().ReportHead} {
			if h.State != StateUnavailable || h.Mode != "off" || h.Error == "" {
				t.Errorf("%+v", h)
			}
		}
		if d := s.System(context.Background()).Deaths; d.Report != StateUnavailable || d.Total != nil {
			t.Errorf("%+v", d)
		}
	}
}

func TestReportRoutes(t *testing.T) {
	s := New(Options{Demo: true, Now: func() time.Time { return t0 }})
	mux := http.NewServeMux()
	s.Register(muxRouter{mux})
	get := func(method, path string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(method, path, nil))
		return rec
	}
	for _, path := range []string{"weeks", "weeks/2026-12-07", "failures", "checks"} {
		rec := get("GET", "/api/v3/reports/"+path)
		if rec.Code != 200 || rec.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s: %d", path, rec.Code)
		}
		wantIn(t, rec.Body.String(), `"schema":1`, `"mode":"demo"`, `"state":"ok"`, `"reader":"owner"`)
		if get("POST", "/api/v3/reports/"+path).Code == 200 {
			t.Errorf("POST %s was accepted", path)
		}
	}
	for _, bad := range []string{"2026-13-01", "26-12-07", "x", "--help", "2026-12-07x"} {
		if code := get("GET", "/api/v3/reports/weeks/"+bad).Code; code != 400 {
			t.Errorf("week %q: %d", bad, code)
		}
	}
}

func TestDemoReports(t *testing.T) {
	// Whatever the day of the week.
	for i := range 7 {
		now := t0.AddDate(0, 0, i)
		s := New(Options{Demo: true, Now: func() time.Time { return now }})
		weeks := s.Weeks()
		if weeks.State != StateOK || len(weeks.Weeks) != len(demoShapes) {
			t.Fatalf("%s", asJSON(t, weeks))
		}
		var seen weekKinds
		last := ""
		for _, w := range weeks.Weeks {
			checkDemoWeekShown(t, w, now, last)
			last = w.Week
			seen.add(w)
			checkDemoSavedWeek(t, s, w.Week, *w.Usage.WeekUsed)
		}
		if seen != (weekKinds{true, true, true, true, true, true}) {
			t.Errorf("over %v, no budget %v, cut %v, no checks %v, day without a check %v, unknown class %v", seen.over, seen.noBudget, seen.cut, seen.noChecks, seen.gap, seen.odd)
		}
		if v := s.Week("2001-01-01"); v.State != StateUnknown || v.Mode != "demo" {
			t.Errorf("%+v", v.ReportHead)
		}
		checkDemoFailureReports(t, s)
	}
}

func checkDemoWeekShown(t *testing.T, w Week, now time.Time, last string) {
	t.Helper()
	start, _ := time.Parse(time.RFC3339, *w.WeekStart)
	end, _ := time.Parse(time.RFC3339, *w.WeekEnd)
	if start.Weekday() != time.Monday || end.After(now) || last != "" && w.Week >= last {
		t.Errorf("week %s", w.Week)
	}
}

// weekKinds says which kinds of week the saved weeks of the demo hold.
type weekKinds struct{ over, noBudget, cut, noChecks, gap, odd bool }

func (k *weekKinds) add(w Week) {
	u := w.Usage
	k.over = k.over || u.Percent != nil && *u.Percent > 100 && u.Reached100At != nil
	k.noBudget = k.noBudget || u.BudgetState == "none" && u.WeeklyTokens == nil
	k.cut = k.cut || !*u.Complete
	k.noChecks = k.noChecks || w.Checks == nil
	k.gap = k.gap || w.Checks != nil && len(w.Checks.Days) < 7
	k.odd = k.odd || w.Failures.ByClass["unknown"] > 0
}

func checkDemoSavedWeek(t *testing.T, s *Service, week string, weekUsed int64) {
	t.Helper()
	one := s.Week(week)
	if one.State != StateOK || len(one.Week.Usage.Rows) == 0 || len(one.Week.Usage.Tasks) == 0 {
		t.Fatalf("%s", asJSON(t, one))
	}
	var used int64
	for _, row := range one.Week.Usage.Rows {
		used += row.Budgeted()
	}
	if used != weekUsed {
		t.Errorf("week %s: rows %d, week_used %d", week, used, weekUsed)
	}
}

func checkDemoFailureReports(t *testing.T, s *Service) {
	t.Helper()
	f, d := s.Failures().Failures, s.System(context.Background()).Deaths
	var sum int64
	for _, n := range f.ByClass {
		sum += n
	}
	if *f.Total != sum || *d.Total != sum || int(sum) != len(d.Items) || f.ByClass["unknown"] == 0 || d.ByClass["other"] == 0 || len(f.Causes) == 0 {
		t.Errorf("failures and the System page: %s %s", asJSON(t, f), asJSON(t, d))
	}
	repairs := 0
	for _, c := range f.Causes {
		if c.RepairTask != nil {
			repairs++
		}
	}
	if repairs == 0 {
		t.Error("no cause has a repair task")
	}
	c := s.Checks().Checks
	if *c.UnknownTotal == 0 || len(c.Findings) != int(*c.Total) || len(c.Days) != 13 || len(c.Unknown) == 0 {
		t.Errorf("%s", asJSON(t, c))
	}
}
