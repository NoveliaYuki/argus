package usagesys

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"

	"agentmonitor/internal/redact"
	"agentmonitor/internal/runlimit"
)

var t0 = time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)

// fakeAsys writes an executable that logs its argument list to args.log and
// prints the file named after the subcommands ("usage-report-day,bot.json")
// from its folder; a missing file makes it fail with a message.
func fakeAsys(t testing.TB, files map[string]string) (bin, dir string) {
	t.Helper()
	dir = t.TempDir()
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	script := `#!/bin/sh
D="` + dir + `"
echo "$*" >> "$D/args.log"
key=""
prev=""
for a in "$@"; do
  case "$a" in
    --json|--dry-run|--since|--by) ;;
    20*) ;;
    *) key="$key-$a" ;;
  esac
done
key="${key#-}"
if [ "$key" = "sleep" ]; then sleep 120; fi
if [ -f "$D/$key.json" ]; then cat "$D/$key.json"; exit 0; fi
if [ -f "$D/$key.err" ]; then cat "$D/$key.err" >&2; exit 2; fi
echo "no such command: $key" >&2
exit 3
`
	bin = filepath.Join(dir, "asys")
	if err := os.WriteFile(bin, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	return bin, dir
}

func newLive(t *testing.T, files map[string]string) (*Service, string) {
	t.Helper()
	bin, dir := fakeAsys(t, files)
	var n atomic.Int64
	// The clock moves ten seconds per reading, so the short-lived cache never serves an old answer.
	s := New(Options{Bin: bin, Env: map[string]string{"ASYS_HOME": dir}, Timeout: 3 * time.Second, TTL: 4 * time.Second,
		// However slow the machine is, the reports are waited for.
		ReportWait: time.Minute, Now: func() time.Time { return t0.Add(time.Duration(n.Add(1)) * 10 * time.Second) }})
	return s, dir
}

func TestRunnerRefusesBadConfiguration(t *testing.T) {
	for _, c := range []struct {
		bin string
		env map[string]string
	}{{"", nil}, {"asys", nil}, {"/bin/echo", map[string]string{"lower": "x"}}, {"/bin/echo", map[string]string{"A": "x\x00y"}}} {
		if _, err := NewRunner(c.bin, c.env, 0); err == nil {
			t.Errorf("NewRunner(%q, %v) was accepted", c.bin, c.env)
		}
	}
	if _, err := NewRunner("/bin/echo", map[string]string{"ASYS_HOME": "/x", "ASYS_PYTHON": "/y"}, 0); err != nil {
		t.Errorf("a plain configuration was refused: %v", err)
	}
}

func TestOffWithoutAsys(t *testing.T) {
	s := New(Options{Now: func() time.Time { return t0 }})
	u := s.Usage(context.Background())
	if u.Mode != "off" || u.Error == "" || len(u.Rows) != 0 || u.Quota != nil {
		t.Errorf("usage without asys: %+v", u)
	}
	y := s.System(context.Background())
	if y.Mode != "off" || y.Error == "" {
		t.Errorf("system without asys: %+v", y)
	}
	s = New(Options{Bin: "relative/asys", Now: func() time.Time { return t0 }})
	if u := s.Usage(context.Background()); u.Mode != "off" || !strings.Contains(u.Error, "absolute") {
		t.Errorf("a relative bin should be reported: %q", u.Error)
	}
}

const rowsJSON = `{"schema":1,"rows":[
 {"day":"2026-12-20","bot":"North","input":100,"cache_write":2000,"cache_read":90000,"output":500,"calls":7},
 {"day":"2026-12-20","bot":"worker:J-3","input":1,"cache_write":2,"cache_read":3,"output":4,"calls":1},
 {"day":"2026-12-14","bot":"Harbor","input":10,"cache_write":20,"cache_read":30,"output":40,"calls":2},
 {"day":"2026-11-01","bot":"North","input":999,"cache_write":999,"cache_read":999,"output":999,"calls":9},
 {"day":"2026-12-19","bot":"sk-abcdefghijklmnopqrstuvwxyz0123","input":5,"cache_write":5,"cache_read":5,"output":5,"calls":1}],"skipped":2}`

func checkLiveRows(t *testing.T, u UsageView) {
	t.Helper()
	if len(u.Days) != 14 || u.Days[13] != "2026-12-20" || u.Days[0] != "2026-12-07" {
		t.Errorf("days: %v", u.Days)
	}
	if len(u.Rows) != 4 { // the row of November is dropped
		t.Fatalf("rows: %+v", u.Rows)
	}
	for _, r := range u.Rows {
		if r.Day == "2026-11-01" {
			t.Error("a day outside the window was kept")
		}
		if strings.Contains(r.Bot, "sk-") {
			t.Errorf("a secret-looking bot name was kept: %q", r.Bot)
		}
		if r.Day == "2026-12-19" && (r.Bot != "Other folders" || r.Kind != "other") {
			t.Errorf("a secret-looking bot name should join the other folders, not %q %q", r.Kind, r.Bot)
		}
	}
	if u.Rows[len(u.Rows)-1].Bot != "worker:J-3" || u.Rows[len(u.Rows)-1].Output != 4 {
		t.Errorf("last row: %+v", u.Rows[len(u.Rows)-1])
	}
	if u.Skipped != 2 {
		t.Errorf("skipped %d", u.Skipped)
	}
}

func TestUsageLive(t *testing.T) {
	s, dir := newLive(t, map[string]string{
		"status.json":               `{}`,
		"usage-report-job.json":     `{"rows":[]}`,
		"usage-report-day,bot.json": rowsJSON,
		"usage-report-task.json":    `{"rows":[{"task":"T-5","input":1,"cache_write":1,"cache_read":9,"output":1,"calls":2,"done_at":"2026-12-19T10:00:00Z"},{"task":"unknown","input":50,"cache_write":0,"cache_read":0,"output":0,"calls":1},{"task":"T-6","input":7,"cache_write":7,"cache_read":0,"output":7,"calls":1}]}`,
		"auto-quota.json":           `{"weekly_tokens":null,"metric":"input+cache_write+output","week_used":123,"percent":null,"alerts_sent":[],"brake":false,"week_start":"2026-12-19T12:00:00Z","week_end":"2026-12-26T12:00:00+01:00"}`,
	})
	u := s.Usage(context.Background())
	if u.Mode != "live" || u.Error != "" || len(u.Errors) != 0 {
		t.Fatalf("view: mode %q error %q errors %v", u.Mode, u.Error, u.Errors)
	}
	checkLiveRows(t, u)
	if len(u.Tasks) != 2 || u.Tasks[0].Task != "T-6" || u.Tasks[1].DoneAt == "" {
		t.Errorf("tasks (unknown dropped, biggest first): %+v", u.Tasks)
	}
	if u.Quota == nil || u.Quota.WeeklyTokens != nil || u.Quota.WeekUsed != 123 {
		t.Errorf("quota: %+v", u.Quota)
	}
	// The week is passed on as said; a time of another zone is not.
	if u.Quota.WeekStart == nil || *u.Quota.WeekStart != "2026-12-19T12:00:00Z" || u.Quota.WeekEnd != nil {
		t.Errorf("week: %s", asJSON(t, u.Quota))
	}
	// The argument lists are fixed.
	b, _ := os.ReadFile(filepath.Join(dir, "args.log"))
	log := string(b)
	for _, want := range []string{"usage report --json --by day,bot --since 2026-12-07", "usage report --json --by task --since 2026-12-07", "usage report --json --by job", "auto quota --json --dry-run", "status --json"} {
		if !strings.Contains(log, want) {
			t.Errorf("argv %q not run; log:\n%s", want, log)
		}
	}
}

// A ledger that holds sessions of no task (only "unknown") has no task rows,
// and a ledger with nothing in the window has no rows at all: the page gets
// empty lists, never null.
func TestUsageWithNoTaskRowsGivesEmptyLists(t *testing.T) {
	for name, tasksDoc := range map[string]string{
		"only unknown": `{"rows":[{"task":"unknown","input":50,"cache_write":0,"cache_read":0,"output":0,"calls":1}]}`,
		"no rows":      `{"rows":[]}`,
		"empty object": `{}`,
	} {
		s, _ := newLive(t, map[string]string{
			"usage-report-day,bot.json": `{"rows":[]}`,
			"usage-report-task.json":    tasksDoc,
			"auto-quota.json":           `{"weekly_tokens":null,"metric":"input+cache_write+output","week_used":0,"percent":null,"alerts_sent":[],"brake":false}`,
		})
		u := s.Usage(context.Background())
		if u.Mode != "live" || u.Error != "" {
			t.Fatalf("%s: mode %q error %q", name, u.Mode, u.Error)
		}
		b, err := json.Marshal(u)
		if err != nil {
			t.Fatal(err)
		}
		var doc map[string]json.RawMessage
		if err := json.Unmarshal(b, &doc); err != nil {
			t.Fatal(err)
		}
		for _, key := range []string{"tasks", "rows", "days"} {
			if got := strings.TrimSpace(string(doc[key])); !strings.HasPrefix(got, "[") {
				t.Errorf("%s: %q is %s, want a list", name, key, got)
			}
		}
		if got := string(doc["tasks"]); got != "[]" {
			t.Errorf("%s: tasks is %s, want []", name, got)
		}
	}
}

func TestParseTasksAndRowsAreNeverNil(t *testing.T) {
	if got := ParseTasks(map[string]any{"rows": []any{}}); got == nil || len(got) != 0 {
		t.Errorf("ParseTasks of an empty report: %#v", got)
	}
	if got := ParseTasks(map[string]any{}); got == nil {
		t.Error("ParseTasks of an empty document is nil")
	}
	rows, _ := ParseRows(map[string]any{"rows": []any{}}, []string{"2026-12-20"})
	if rows == nil {
		t.Error("ParseRows of an empty report is nil")
	}
}

func TestUsageLegacyShapeAndGroupingFallback(t *testing.T) {
	s, dir := newLive(t, map[string]string{
		"usage-report-day,bot.err":  "usage report: error: argument --by: invalid choice: 'day,bot'",
		"usage-report-bot,day.json": `{"North|2026-12-20":{"input":1,"cache_read":2,"cache_write":3,"output":4},"Quill|2026-12-19":{"input":5,"cache_read":6,"cache_write":7,"output":8},"skipped":0}`,
		"usage-report-task.json":    `{"T-1":{"input":3,"cache_read":0,"cache_write":0,"output":0},"skipped":0}`,
		"auto-quota.json":           `{"weekly_tokens":390000000,"week_used":8,"percent":0.0000020,"alerts_sent":[50],"brake":false}`,
	})
	u := s.Usage(context.Background())
	if len(u.Rows) != 2 || u.Rows[0].Bot != "Quill" || u.Rows[1].CacheWrite != 3 {
		t.Fatalf("rows: %+v errors %v", u.Rows, u.Errors)
	}
	if len(u.Tasks) != 1 || u.Tasks[0].Task != "T-1" {
		t.Errorf("tasks: %+v", u.Tasks)
	}
	if u.Quota == nil || *u.Quota.WeeklyTokens != 390000000 || len(u.Quota.AlertsSent) != 1 {
		t.Errorf("quota: %+v", u.Quota)
	}
	b, _ := os.ReadFile(filepath.Join(dir, "args.log"))
	if !strings.Contains(string(b), "--by bot,day") {
		t.Errorf("the fallback grouping was not tried:\n%s", b)
	}
}

func TestUsagePartsFailSeparately(t *testing.T) {
	s, _ := newLive(t, map[string]string{"usage-report-day,bot.json": rowsJSON})
	u := s.Usage(context.Background())
	if len(u.Rows) == 0 || u.Error != "" {
		t.Errorf("the rows should survive: %+v / %q", u.Rows, u.Error)
	}
	if u.Errors["tasks"] == "" || u.Errors["quota"] == "" || u.Quota != nil {
		t.Errorf("tasks and quota should be reported as failed: %v quota %+v", u.Errors, u.Quota)
	}
	if !strings.Contains(u.Errors["quota"], "exited with code 3") {
		t.Errorf("error text: %q", u.Errors["quota"])
	}
	// Nothing answers: an error for the page, no invented rows.
	s2, _ := newLive(t, nil)
	u = s2.Usage(context.Background())
	if u.Error == "" || len(u.Rows) != 0 || len(u.Tasks) != 0 || u.Quota != nil {
		t.Errorf("a failing ledger: %+v", u)
	}
}

func TestCommandTimeout(t *testing.T) {
	bin, _ := fakeAsys(t, nil)
	r, err := NewRunner(bin, nil, 300*time.Millisecond)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	_, err = r.Run(context.Background(), "sleep")
	if err == nil || !strings.Contains(err.Error(), "did not answer") {
		t.Errorf("err = %v", err)
	}
	if time.Since(start) > 60*time.Second {
		t.Errorf("the timeout took %s", time.Since(start))
	}
}

func TestNotJSONIsAnError(t *testing.T) {
	bin, dir := fakeAsys(t, map[string]string{"status.json": "not json at all"})
	r, _ := NewRunner(bin, map[string]string{"ASYS_HOME": dir}, time.Second)
	if _, err := r.JSON(context.Background(), "status", "--json"); err == nil {
		t.Error("text that is not JSON was accepted")
	}
}

func TestBudgetedLeavesOutCacheReads(t *testing.T) {
	got := Tokens{Input: 1, CacheWrite: 2, CacheRead: 1000, Output: 4}.Budgeted()
	if got != 7 {
		t.Errorf("Budgeted = %d, want 7 (cache reads do not count)", got)
	}
}

func TestDemoUsage(t *testing.T) {
	u := DemoUsage(t0)
	if u.Mode != "demo" || len(u.Days) != 14 || u.Quota == nil || *u.Quota.WeeklyTokens != 390_000_000 {
		t.Fatalf("demo usage: %+v", u.Quota)
	}
	checkDemoQuota(t, u)
	checkDemoSources(t, u)
	checkDemoFinishTimes(t)
	checkDemoRunningWeek(t)
	checkDemoUsageRepeats(t, u)
}

func checkDemoQuota(t *testing.T, u UsageView) {
	t.Helper()
	if got := u.Quota.AlertsSent; len(got) != 2 || got[0] != 50 || got[1] != 75 {
		t.Errorf("alerts sent: %v", got)
	}
	if u.Quota.WeekStart == nil || *u.Quota.WeekStart != "2026-12-14T00:00:00Z" || u.Quota.WeekEnd == nil || *u.Quota.WeekEnd != "2026-12-21T00:00:00Z" {
		t.Errorf("week: %+v", u.Quota)
	}
	used := WeekUsed(u.Rows, u.Days) // t0 is a Sunday: the last seven days are the week
	if used != u.Quota.WeekUsed {
		t.Errorf("quota week_used %d differs from the rows (%d)", u.Quota.WeekUsed, used)
	}
	if used < 292_500_000 || used > 351_000_000 {
		t.Errorf("the week (%d) must sit between the 75 and 90 %% marks of the budget", used)
	}
}

func checkDemoSources(t *testing.T, u UsageView) {
	t.Helper()
	bots := map[string]bool{}
	byDay := map[string]bool{}
	for _, r := range u.Rows {
		bots[r.Bot] = true
		byDay[r.Day] = true
		if r.CacheRead <= r.Budgeted() {
			t.Errorf("cache reads should dwarf the rest: %+v", r)
		}
	}
	if len(byDay) != 14 || !bots["North"] || !bots["Harbor"] || !bots["Quill"] || len(bots) < 6 {
		t.Errorf("days %d bots %v", len(byDay), bots)
	}
	done := 0
	for _, task := range u.Tasks {
		if task.DoneAt != "" {
			done++
		}
	}
	if done < 10 || len(u.Tasks) <= done {
		t.Errorf("tasks: %d finished of %d", done, len(u.Tasks))
	}
}

func checkDemoFinishTimes(t *testing.T) {
	t.Helper()
	// Whatever the time of day, every finished task falls inside the 14 days.
	for h := 0; h < 24; h++ {
		at := time.Date(2026, 12, 21, h, 5, 0, 0, time.UTC)
		v := DemoUsage(at)
		in := map[string]bool{}
		for _, d := range v.Days {
			in[d] = true
		}
		n := 0
		for _, task := range v.Tasks {
			if task.DoneAt == "" {
				continue
			}
			n++
			if !in[task.DoneAt[:10]] {
				t.Errorf("at %02d:05 %s finished %s, outside the 14 days", h, task.Task, task.DoneAt)
			}
		}
		if n != 17 {
			t.Errorf("at %02d:05: %d finished tasks, want 17", h, n)
		}
	}
}

func checkDemoRunningWeek(t *testing.T) {
	t.Helper()
	// On any day of a week, the running week holds the same total.
	for i := range 7 {
		v := DemoUsage(t0.AddDate(0, 0, i+1))
		var sum int64
		for _, r := range v.Rows {
			if r.Day >= (*v.Quota.WeekStart)[:10] {
				sum += r.Budgeted()
			}
		}
		if *v.Quota.WeekStart != "2026-12-21T00:00:00Z" || sum != v.Quota.WeekUsed || sum < 292_500_000 || sum > 351_000_000 {
			t.Errorf("day %d: week from %s, %d of %d", i, *v.Quota.WeekStart, sum, v.Quota.WeekUsed)
		}
	}
}

func checkDemoUsageRepeats(t *testing.T, u UsageView) {
	t.Helper()
	// Deterministic: the same date gives the same numbers.
	a, _ := json.Marshal(u)
	b, _ := json.Marshal(DemoUsage(t0.Add(3 * time.Hour)))
	var x, y UsageView
	if err := json.Unmarshal(a, &x); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(b, &y); err != nil {
		t.Fatal(err)
	}
	x.GeneratedAt, y.GeneratedAt = "", ""
	x.Tasks, y.Tasks = nil, nil // finish times move with the clock
	xa, _ := json.Marshal(x)
	ya, _ := json.Marshal(y)
	if string(xa) != string(ya) {
		t.Error("the demo numbers change within a day")
	}
}

func TestDemoSystem(t *testing.T) {
	v := DemoSystem(t0, t0)
	if len(v.Cadences) != 4 || v.Cadences[0].Name != "minute" || v.Cadences[3].Name != "weekly" {
		t.Fatalf("cadences: %+v", v.Cadences)
	}
	var stale []string
	for _, c := range v.Cadences {
		if c.Stale {
			stale = append(stale, c.Name)
		}
	}
	if len(stale) != 1 || stale[0] != "hourly" {
		t.Errorf("stale cadences: %v (the hourly one should be the only overdue one)", stale)
	}
	checkDemoSystemLists(t, v)
}

func checkDemoSystemLists(t *testing.T, v SystemView) {
	t.Helper()
	for _, c := range CauseClasses {
		if v.Deaths.ByClass[c] == 0 {
			t.Errorf("no demo death of class %s", c)
		}
	}
	for _, d := range v.Deaths.Items {
		if d.Job == "J-66" {
			t.Error("a death older than 7 days was counted")
		}
	}
	if len(v.Notifications) < 10 || v.Notifications[0].TS < v.Notifications[1].TS {
		t.Errorf("notifications must be newest first: %d", len(v.Notifications))
	}
	if len(v.Vault.Pending) == 0 || len(v.Vault.Passes) == 0 || len(v.Vault.RevokeFailed) == 0 || v.Denials == nil {
		t.Errorf("vault %+v denials %v", v.Vault, v.Denials)
	}
}

func TestCadenceOverdue(t *testing.T) {
	now := t0
	ago := func(d time.Duration) string { return now.Add(-d).Format(time.RFC3339) }
	cs := ParseCadences([]any{
		map[string]any{"name": "weekly", "last_run": ago(9 * 24 * time.Hour), "summary": "old"},
		map[string]any{"name": "minute", "last_run": ago(4 * time.Minute)},
		map[string]any{"name": "daily", "last_run": ago(25 * time.Hour)},
		map[string]any{"name": "hourly"},
		map[string]any{"name": "custom", "last_run": ago(1000 * time.Hour)},
	}, now)
	got := map[string]bool{}
	for _, c := range cs {
		got[c.Name] = c.Stale
	}
	want := map[string]bool{"weekly": true, "minute": true, "daily": false, "hourly": true, "custom": false}
	for k, w := range want {
		if got[k] != w {
			t.Errorf("%s stale = %v, want %v", k, got[k], w)
		}
	}
	if cs[0].Name != "minute" || cs[len(cs)-1].Name != "custom" {
		t.Errorf("order: %+v", cs)
	}
}

func TestSystemLive(t *testing.T) {
	ago := func(d time.Duration) string { return t0.Add(-d).Format(time.RFC3339) }
	status := `{"schema":1,"vault":{"pending":[{"request":"V-1","role":"r","tier":3,"requester":"North","task":"T-1","since":"` + ago(time.Hour) + `"}],
	  "passes":[{"pass":"P-1","role":"r","requester":"J-1","expires_in_s":600}],"revoke_failed":[]},
	  "workers":{"recent_deaths":[{"job":"J-1","task":"T-1","agent":"claude","status":"died","cause":"killed by signal 9","cause_class":"env","ended_at":"` + ago(time.Hour) + `"}]}}`
	s, dir := newLive(t, map[string]string{"status.json": status})
	v := s.System(context.Background())
	if v.Error != "" || v.Errors["automation"] == "" {
		t.Errorf("without the automation state the rest stays: error %q errors %v", v.Error, v.Errors)
	}
	if len(v.Vault.Pending) != 1 || v.Vault.Passes[0].ExpiresIn != 600 || v.Denials != nil || len(v.Cadences) != 0 {
		t.Errorf("view: %+v", v)
	}
	if !v.Deaths.Partial || v.Deaths.ByClass["env"] != 1 {
		t.Errorf("deaths from status are marked partial: %+v", v.Deaths)
	}

	checkSystemWithAutomation(t, s, dir, ago)
}

func checkSystemWithAutomation(t *testing.T, s *Service, dir string, ago func(time.Duration) string) {
	t.Helper()
	auto := `{"schema":1,"cadences":[{"name":"minute","last_run":"` + ago(10*time.Second) + `","summary":"ok"},{"name":"hourly","last_run":"` + ago(5*time.Hour) + `","summary":"late"}],
	  "notifications":[{"ts":"` + ago(2*time.Hour) + `","kind":"done","text":"T-1 is done"},{"ts":"` + ago(time.Hour) + `","kind":"death","text":"J-1 died"}],
	  "deaths_7d":[{"job":"J-1","cause_class":"tool","cause":"refused","ended_at":"` + ago(5*24*time.Hour) + `"},{"job":"J-2","cause_class":"weird","ended_at":"` + ago(time.Hour) + `"},{"job":"J-0","cause_class":"env","ended_at":"` + ago(8*24*time.Hour) + `"}],
	  "denials":[{"ts":"` + ago(time.Hour) + `","actor":"J-1","rule":"sudo","detail":"x"}]}`
	if err := os.WriteFile(filepath.Join(dir, "auto-status.json"), []byte(auto), 0o600); err != nil {
		t.Fatal(err)
	}
	runlimit.Hurry() // the commands ran a moment ago: no rest before the next run
	v := s.System(context.Background())
	if len(v.Errors) != 0 || len(v.Cadences) != 2 || !v.Cadences[1].Stale || v.Cadences[0].Stale {
		t.Fatalf("cadences: %+v errors %v", v.Cadences, v.Errors)
	}
	if v.Notifications[0].Kind != "death" {
		t.Errorf("newest first: %+v", v.Notifications)
	}
	if v.Deaths.Partial || len(v.Deaths.Items) != 2 || v.Deaths.ByClass["tool"] != 1 || v.Deaths.ByClass["other"] != 1 || v.Deaths.ByClass["env"] != 0 {
		t.Errorf("deaths: %+v", v.Deaths)
	}
	if len(v.Denials) != 1 {
		t.Errorf("denials: %+v", v.Denials)
	}
	b, _ := os.ReadFile(filepath.Join(dir, "args.log"))
	for _, want := range []string{"status --json", "auto status --json"} {
		if !strings.Contains(string(b), want) {
			t.Errorf("argv %q not run", want)
		}
	}
}

func TestSystemStatusFailure(t *testing.T) {
	s, _ := newLive(t, nil)
	v := s.System(context.Background())
	if v.Error == "" || v.Errors["status"] == "" || len(v.Vault.Pending) != 0 || len(v.Notifications) != 0 {
		t.Errorf("a failing asys must show an error and nothing invented: %+v", v)
	}
}

func TestSystemFeed(t *testing.T) {
	s := New(Options{Demo: true, Now: func() time.Time { return t0 }, Feed: func(context.Context) map[string]json.RawMessage {
		return map[string]json.RawMessage{"source": json.RawMessage(`"command"`), "fresh_s": json.RawMessage(`12`), "interval_s": json.RawMessage(`5`), "error": json.RawMessage(`"the command exited with code 1"`)}
	}})
	f := s.System(context.Background()).Feed
	if f.Source != "command" || f.FreshS == nil || *f.FreshS != 12 || f.IntervalS != 5 || f.Error == "" {
		t.Errorf("feed: %+v", f)
	}
}

func TestHTTP(t *testing.T) {
	s := New(Options{Demo: true, Now: func() time.Time { return t0 }})
	mux := http.NewServeMux()
	s.Register(muxRouter{mux})
	for _, path := range []string{"/api/v3/usage", "/api/v3/system"} {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("GET", path, nil))
		if rec.Code != 200 || !strings.HasPrefix(rec.Header().Get("Content-Type"), "application/json") || rec.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s: %d %v", path, rec.Code, rec.Header())
		}
		var v map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil || v["schema"] != float64(1) || v["mode"] != "demo" {
			t.Errorf("%s: %v %v", path, err, v["mode"])
		}
		rec = httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("POST", path, nil))
		if rec.Code == 200 {
			t.Errorf("POST %s was accepted", path)
		}
	}
}

type muxRouter struct{ m *http.ServeMux }

func (r muxRouter) Handle(p string, h http.Handler) { r.m.Handle(p, h) }

func TestLiveAnswersAreReusedBriefly(t *testing.T) {
	bin, dir := fakeAsys(t, map[string]string{"usage-report-day,bot.json": rowsJSON, "usage-report-task.json": `{"rows":[]}`, "auto-quota.json": `{"week_used":1}`})
	s := New(Options{Bin: bin, Timeout: 3 * time.Second, Now: func() time.Time { return t0 }})
	for i := 0; i < 5; i++ {
		s.Usage(context.Background())
	}
	b, _ := os.ReadFile(filepath.Join(dir, "args.log"))
	if n := strings.Count(string(b), "\n"); n != 5 {
		t.Errorf("5 requests ran %d commands, want 5 (one set):\n%s", n, b)
	}
}

// usageRows is a ledger answer with one row per name, all of 2026-12-20.
func usageRows(names ...string) map[string]any {
	list := []any{}
	for _, n := range names {
		list = append(list, map[string]any{"day": "2026-12-20", "bot": n, "output": float64(5)})
	}
	return map[string]any{"rows": list}
}

// shownRows is what the answer holds for a ledger: the tokens of each name and
// the folder of each.
func shownRows(known []Known, ledger ...string) (map[string]int64, map[string]string) {
	doc, folders := nameSources(usageRows(ledger...), known, nil)
	rows, _ := ParseRows(doc, []string{"2026-12-20"})
	got := map[string]int64{}
	for _, r := range rows {
		got[r.Bot] += r.Output
	}
	return got, folders
}

func TestShortFolderStripsOnlyHomeAndShelves(t *testing.T) {
	t.Setenv("HOME", "/Users/sam.reed")
	for raw, want := range map[string]string{
		"-Users-sam-reed": "~",
		"-Users-sam-reed-Documents-Projects-lantern-renderer": "lantern-renderer",
		"-Users-sam-reed-Desktop-Developer-kite":              "kite",
		"-Users-sam-reed-Projects-code-review":                "code-review",
		"-Users-sam-reed-work-log":                            "work-log",
		"-Users-sam-reed-code-src-git-repos-tool":             "code-src-git-repos-tool",
		"-Users-sam-reed-Documents-Desktop-notes":             "Desktop-notes",
		"-Users-sam-reed-Projects-Developer-notes":            "Developer-notes",
		"-Users-sam-reed-Documents":                           "Documents",
		"-Users-sam-reed--config":                             "config",
		"-home-sam-old-branch":                                "home-sam-old-branch",
		"-srv-Documents-meadow":                               "srv-Documents-meadow",
	} {
		if got, _ := shortFolder(raw); got != want {
			t.Errorf("shortFolder(%q) = %q, want %q", raw, got, want)
		}
	}
	t.Setenv("HOME", "/Users/sam")
	if got, _ := shortFolder("-Users-sam"); got != "~" {
		t.Errorf("the home folder reads %q", got)
	}
	// A folder whose name the ledger writes as "-" only: neither the home
	// folder's name nor the ledger name, which holds it.
	for raw, want := range map[string]string{"-Users-sam--": "~--", "-Users-sam---": "~---"} {
		if short, long := shortFolder(raw); short != want || long != want {
			t.Errorf("shortFolder(%q) = %q, %q, want %q", raw, short, long, want)
		}
	}
	if got, _ := shownRows(nil, "-Users-sam--"); !reflect.DeepEqual(got, map[string]int64{"~--": 5}) {
		t.Errorf("alone, such a folder reads as %v", got)
	}
}

func TestUsageNamesSourcesAndTheirFolders(t *testing.T) {
	t.Setenv("HOME", "/Users/sam")
	s, _ := newLive(t, map[string]string{"usage-report-day,bot.json": `{"rows":[
	 {"day":"2026-12-20","bot":"-srv-pond-keeper","output":1},
	 {"day":"2026-12-20","bot":"pond-keeper","output":2},
	 {"day":"2026-12-20","bot":"-Users-sam-Documents-Projects-lantern","output":4},
	 {"day":"2026-12-20","bot":"-Users-sam","output":8},
	 {"day":"2026-12-20","bot":"meadow","output":16},
	 {"day":"2026-12-20","bot":"worker:J-3","output":32},
	 {"day":"2026-11-01","bot":"-Users-sam-Projects-gone","output":64}]}`})
	s.o.Known = func() []Known {
		return []Known{{ID: "keeper", Name: "Keeper", Folder: "/srv/pond/keeper"}, {ID: "x", Name: "Other folder", Folder: "/srv/pond/pond-keeper"}}
	}
	u := s.Usage(context.Background())
	got := map[string]int64{}
	for _, r := range u.Rows {
		got[r.Bot] += r.Output
	}
	want := map[string]int64{"Keeper": 1, "Other folder": 2, "lantern": 4, "~": 8, "meadow": 16, "worker:J-3": 32}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("rows = %v, want %v", got, want)
	}
	// "~" and "meadow" have no tooltip: it would only repeat the label.
	folders := map[string]string{"Keeper": "/srv/pond/keeper", "Other folder": "/srv/pond/pond-keeper",
		"lantern": "~-Documents-Projects-lantern"}
	if !reflect.DeepEqual(u.Folders, folders) {
		t.Errorf("folders = %v, want %v", u.Folders, folders)
	}
}

func TestDifferentSourcesAreNeverSummed(t *testing.T) {
	t.Setenv("HOME", "/Users/sam")
	bots := []Known{{ID: "keeper", Name: "keeper", Folder: "/srv/pond/keeper"},
		{ID: "b1", Name: "Twin", Folder: "/srv/one"}, {ID: "b2", Name: "Twin", Folder: "/srv/two"}}
	long := "-srv-" + strings.Repeat("long ", 20)
	got, folders := shownRows(bots,
		"-Users-sam-Documents-api", "-Users-sam-Desktop-api", // two folders
		"-srv-pond-keeper", "keeper", "-Users-sam-Projects-keeper", // one bot twice, and a folder
		"-Users-sam-Projects-meadow", "meadow", // a folder and a plain name
		"-Users-sam--tool", "-Users-sam-tool", // equal long names too
		"-srv-one", "-srv-two", // two bots of one name
		long+"a", long+"b") // cut alike
	cut := redact.Line(long+"a", 76)
	want := map[string]int64{"Documents-api": 5, "Desktop-api": 5, "keeper": 10, "Projects-keeper": 5,
		"meadow": 5, "Projects-meadow": 5, "~--tool": 5, "~-tool": 5,
		"Twin (b1)": 5, "Twin (b2)": 5, redact.Line(long, 80): 5, cut + " (2)": 5}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("rows = %v, want %v", got, want)
	}
	// The plain name "meadow" has nothing to say but itself, nor has a folder
	// shown by its whole ledger name.
	if len(folders) != len(want)-3 || folders["meadow"] != "" || folders["~-tool"] != "" {
		t.Errorf("a folder for each name that says less: %v", folders)
	}
	for name := range folders {
		if _, ok := got[name]; !ok {
			t.Errorf("a folder under %q, which is no row", name)
		}
	}
}

// Two bots want one plain ledger name: a folder name wins over an id, an id
// over a shown name, whichever bot is listed first.
func TestAPlainNameGoesToTheCloserMatch(t *testing.T) {
	for _, c := range []struct {
		what        string
		loser, wins Known
	}{
		{"folder over id", Known{ID: "heron", Name: "By id", Folder: "/srv/one"}, Known{ID: "b", Name: "By folder", Folder: "/srv/heron"}},
		{"folder over shown name", Known{ID: "a", Name: "heron", Folder: "/srv/one"}, Known{ID: "b", Name: "By folder", Folder: "/srv/heron"}},
		{"id over shown name", Known{ID: "a", Name: "heron", Folder: "/srv/one"}, Known{ID: "heron", Name: "By id", Folder: "/srv/two"}},
	} {
		got, _ := shownRows([]Known{c.loser, c.wins}, "heron")
		if want := map[string]int64{c.wins.Name: 5}; !reflect.DeepEqual(got, want) {
			t.Errorf("%s: rows = %v, want %v", c.what, got, want)
		}
	}
}

func TestOddNamesStayAndUnsafeOnesDoNot(t *testing.T) {
	odd := []string{"C# builder", "Docs · QA", "Ünï — two", "Owl 🦉", "Crew 👩\u200d💻", "Ame\u0301lie", "[draft] <two> = \"$x\"",
		strings.Repeat("é", 80)}
	var bots []Known
	var ledger []string
	for i, n := range odd {
		id := "bot" + strconv.Itoa(i)
		bots = append(bots, Known{ID: id, Name: n, Folder: "/srv/" + id})
		ledger = append(ledger, id)
	}
	got, folders := shownRows(bots, ledger...)
	for i, n := range odd {
		if got[n] != 5 || folders[n] != "/srv/bot"+strconv.Itoa(i) {
			t.Errorf("%q: %d tokens, folder %q", n, got[n], folders[n])
		}
	}
	// Over the limit: cut by the naming, and the row keeps its folder.
	over := strings.Repeat("é", 81)
	got, folders = shownRows([]Known{{ID: "o", Name: over, Folder: "/srv/o"}}, "o")
	short := strings.Repeat("é", 79) + "…"
	if got[short] != 5 || folders[short] != "/srv/o" {
		t.Errorf("an over-long name: %v %v", got, folders)
	}
	for _, bad := range []string{"", over, "a\x1bb", "a\x00b", "a\u202eb", "token=abc12345", "sk-abcdefghijklmnop"} {
		if n, ok := cleanName(bad); ok {
			t.Errorf("%q was accepted as %q", bad, n)
		}
	}
	// One row: the refused name and the row itself called so are one series.
	named, folders := nameSources(usageRows("u", "Other folders"), []Known{{ID: "u", Name: "a\x1bb", Folder: "/srv/u"}}, nil)
	rows, _ := ParseRows(named, []string{"2026-12-20"})
	if len(rows) != 1 || rows[0].Bot != "Other folders" || rows[0].Kind != "other" || rows[0].Output != 10 || len(folders) != 0 {
		t.Errorf("a refused name beside a row called Other folders: %+v %v", rows, folders)
	}
}

// A name that may not be shown reads the same where nothing has named the rows
// before: one of the other folders, and a job's row one of the workers'.
func TestARefusedNameOfARowAsItStands(t *testing.T) {
	long := "worker:J-" + strings.Repeat("9", 80)
	doc := usageRows("token=abc12345", long, "worker:J-3")
	rows, _ := ParseRows(doc, []string{"2026-12-20"})
	got := map[string]int64{}
	for _, r := range rows {
		got[r.Kind+" "+r.Bot] += r.Output
	}
	want := map[string]int64{"other Other folders": 5, "workers Workers": 5, " worker:J-3": 5}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("rows = %v, want %v", got, want)
	}

	// Once named, such a job is in the day's one row of the workers.
	doc = usageRows(long, "worker:token=abc12345", "worker:J-3")
	named, _ := nameSources(doc, nil, nil)
	rows, _ = ParseRows(named, []string{"2026-12-20"})
	if len(rows) != 2 || rows[0].Bot != "Workers" || rows[0].Kind != "workers" || rows[0].Output != 10 ||
		rows[1].Bot != "worker:J-3" || rows[1].Output != 5 {
		t.Errorf("rows = %+v", rows)
	}
}

func TestDeathCauseIsCutOnlyPastItsLimit(t *testing.T) {
	cause := func(n int) string {
		d := ParseDeaths([]any{map[string]any{"cause": strings.Repeat("é", n), "ended_at": t0.Format(time.RFC3339)}}, t0, false)
		return d.Items[0].Cause
	}
	if got := cause(900); got != strings.Repeat("é", 900) {
		t.Errorf("a cause of 900 runes came out with %d", utf8.RuneCountInString(got))
	}
	if got := cause(1000); got != strings.Repeat("é", 1000) {
		t.Errorf("a cause of 1000 runes came out with %d, its end %q", utf8.RuneCountInString(got), got[len(got)-4:])
	}
	if got := cause(1001); got != strings.Repeat("é", 999)+"…" {
		t.Errorf("a cause of 1001 runes came out with %d", utf8.RuneCountInString(got))
	}
}

// A folder is named by its path below the project shelves, whatever other
// folders are known: nothing of a name is cut off, and a home folder deep in
// the tree shows neither the user nor the path.
func TestAFolderKeepsItsWholeNameAndNoHome(t *testing.T) {
	for home, at := range map[string]string{"/Users/sam": "-Users-sam", "/Volumes/disk/people/sam": "-Volumes-disk-people-sam"} {
		t.Setenv("HOME", home)
		bots := []Known{{ID: "k", Name: "keeper", Folder: home + "/Documents/Projects/pond/keeper"}}
		got, folders := shownRows(bots, at+"-Documents-Projects-pond-watch", at+"-Documents-Projects-lantern", at)
		want := map[string]int64{"pond-watch": 5, "lantern": 5, "~": 5}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("home %s: rows = %v, want %v", home, got, want)
		}
		for name, tip := range folders {
			if said := name + " " + tip; strings.Contains(said, "sam") || strings.Contains(said, "Volumes") {
				t.Errorf("home %s: %q shows the home folder", home, said)
			}
		}
	}
}

func TestParseQuotaKeepsTheWeeksOwnAlertLevels(t *testing.T) {
	q := ParseQuota(map[string]any{"alerts_sent": []any{80.0, 150.0}, "alert_marks": []any{60.0, 80.0, 150.0}})
	if !reflect.DeepEqual(q.AlertsSent, []int{80, 150}) || !reflect.DeepEqual(q.AlertMarks, []int{60, 80, 150}) {
		t.Errorf("sent %v, marks %v", q.AlertsSent, q.AlertMarks)
	}
	// The names the page reads.
	served, _ := json.Marshal(q)
	for _, want := range []string{`"alerts_sent":[80,150]`, `"alert_marks":[60,80,150]`} {
		if !strings.Contains(string(served), want) {
			t.Errorf("served %s, want %s", served, want)
		}
	}
	if q = ParseQuota(map[string]any{}); q.AlertsSent == nil || q.AlertMarks != nil {
		t.Errorf("not said: sent %#v, marks %#v", q.AlertsSent, q.AlertMarks)
	}
}

// A level is a number from 1 to 1000, and a list holds 16 at most.
func TestParseQuotaRefusesOddAlertLevels(t *testing.T) {
	var many []any
	var first16 []int
	for i := 1; i <= 17; i++ {
		many = append(many, float64(i))
		if i <= 16 {
			first16 = append(first16, i)
		}
	}
	for _, c := range []struct {
		what string
		in   any
		want []int // nil: no list
	}{
		{"no list", "80", nil},
		{"no numbers", []any{"80", true, nil, map[string]any{}}, []int{}},
		{"0, below it and a fraction of 1", []any{0.0, -5.0, 0.5, 80.0}, []int{80}},
		{"the cap and over it", []any{1000.0, 1001.0, 1e18}, []int{1000}},
		{"too many", many, first16},
	} {
		q := ParseQuota(map[string]any{"alerts_sent": c.in, "alert_marks": c.in})
		sent := c.want
		if sent == nil {
			sent = []int{} // the alerts sent are never null here
		}
		if !reflect.DeepEqual(q.AlertsSent, sent) || !reflect.DeepEqual(q.AlertMarks, c.want) {
			t.Errorf("%s: sent %#v, marks %#v", c.what, q.AlertsSent, q.AlertMarks)
		}
	}
}

// WeekUsed sums, as the check of the feed's week_used does, the budget metric of the last seven days of rows.
func WeekUsed(rows []Row, days []string) int64 {
	if len(days) < 7 {
		return 0
	}
	week := map[string]bool{}
	for _, d := range days[len(days)-7:] {
		week[d] = true
	}
	var n int64
	for _, r := range rows {
		if week[r.Day] {
			n += r.Budgeted()
		}
	}
	return n
}
