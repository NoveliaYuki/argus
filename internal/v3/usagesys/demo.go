package usagesys

import (
	"fmt"
	"hash/fnv"
	"maps"
	"math"
	"strings"
	"time"

	"agentmonitor/internal/demoteam"
)

// The demo fixtures: invented, deterministic for a given date (the same page
// twice shows the same numbers), following docs/v3/PIPELINE-API.md. Names
// (North, Harbor, Quill, atlas-web, ledger) are invented.

// DemoBudget is the weekly budget of the demo (390 million tokens).
const DemoBudget int64 = 390_000_000

// demoWeekTarget is what the running week adds up to under the budget's
// metric: 82 % of the budget, so the alerts at 50 and 75 % have been sent.
const demoWeekTarget int64 = 319_800_000

// frac is a deterministic number in [0, 1) from a key.
func frac(parts ...any) float64 {
	h := fnv.New64a()
	fmt.Fprint(h, parts...)
	return float64(h.Sum64()%1_000_000) / 1_000_000
}

var demoBots = []struct {
	name   string
	weight float64
}{{"North", 1.0}, {"Harbor", 0.78}, {"Quill", 0.52}, {"Orchestrator", 0.34}}

func demoTokens(budgeted float64, key string) Tokens {
	in := budgeted * (0.035 + 0.02*frac(key, "in"))
	out := budgeted * (0.27 + 0.08*frac(key, "out"))
	cw := budgeted - in - out
	return Tokens{
		Input: int64(in), CacheWrite: int64(cw), Output: int64(out),
		CacheRead: int64(budgeted * (5.5 + 3*frac(key, "cr"))),
		Calls:     int64(budgeted/70_000) + 3,
	}
}

type demoJob struct {
	id   string
	back int // days back from today
	size float64
}

var demoJobs = []demoJob{
	{"worker:J-218", 0, 1}, {"worker:J-217", 0, .6}, {"worker:J-215", 1, 1.2}, {"worker:J-212", 2, .8}, {"worker:J-209", 2, 1.4},
	{"worker:J-204", 3, .7}, {"worker:J-201", 4, 1.1}, {"worker:J-99", 5, .9}, {"worker:J-92", 6, 1.3}, {"worker:J-89", 8, .8},
	{"worker:J-86", 9, 1.0}, {"worker:J-81", 11, .7}, {"worker:J-77", 12, 1.2},
}

// DemoUsage is the invented usage of the last 14 days.
func DemoUsage(now time.Time) UsageView {
	now = now.UTC()
	days := dayList(now)
	v := UsageView{Schema: 1, Mode: "demo", GeneratedAt: now.Format(time.RFC3339), Metric: Metric, Days: days,
		Rows: []Row{}, Tasks: []TaskRow{}, Errors: map[string]string{}, JobsToday: []JobRow{}}

	start := demoteam.WeekStart(now, -1)
	since := start.Format("2006-01-02")
	v.Rows = demoRows(days, since)
	v.Quota = demoQuota(start, v.Rows)
	v.Tasks = demoTaskRows(now)
	v.JobsWeek = demoJobsWeek(v.Rows, since)
	v.Titles = demoTaskTitles()
	return v
}

// The titles of the demo's ranked tasks that its log and pipeline name; an old
// one of the others has none.
func demoTaskTitles() map[string]string {
	return demoteam.Titles("T-29", "T-31", "T-34", "T-37", "T-38", "T-39", "T-40", "T-41", "T-44", "T-45", "T-46")
}

// demoRows are the rows of every bot and job for the days: raw ones first;
// those of the running week (since its Monday, UTC) are then scaled to the
// target.
func demoRows(days []string, since string) []Row {
	type raw struct {
		day, bot string
		b        float64
		i        int
	}
	var raws []raw
	for i, d := range days {
		dayFactor := 0.85 + 0.3*frac(d, "day")
		if i < 7 {
			dayFactor *= 0.72 // the week before was lighter
		}
		if t, _ := time.Parse("2006-01-02", d); t.Weekday() == time.Saturday || t.Weekday() == time.Sunday {
			dayFactor *= 0.45
		}
		for _, b := range demoBots {
			raws = append(raws, raw{d, b.name, 11_000_000 * b.weight * dayFactor * (0.8 + 0.4*frac(d, b.name)), i})
		}
	}
	for _, j := range demoJobs {
		i := Days - 1 - j.back
		raws = append(raws, raw{days[i], j.id, 5_000_000 * j.size, i})
	}
	var weekSum float64
	for _, r := range raws {
		if r.day >= since {
			weekSum += r.b
		}
	}
	scale := float64(demoWeekTarget) / weekSum
	rows := []Row{}
	for _, r := range raws {
		b := r.b
		if r.day >= since {
			b *= scale
		}
		rows = append(rows, Row{Day: r.day, Bot: r.bot, Tokens: demoTokens(b, r.day+r.bot)})
	}
	sortRows(rows)
	return rows
}

// demoQuota is the running week's use of the demo budget.
func demoQuota(start time.Time, rows []Row) *Quota {
	since := start.Format("2006-01-02")
	var used int64
	for _, r := range rows {
		if r.Day >= since {
			used += r.Budgeted()
		}
	}
	pct := math.Round(float64(used)/float64(DemoBudget)*10000) / 100
	budget := DemoBudget
	end := start.AddDate(0, 0, 7).Format(time.RFC3339)
	from := start.Format(time.RFC3339)
	return &Quota{WeeklyTokens: &budget, Metric: Metric, WeekUsed: used, Percent: &pct, AlertsSent: []int{50, 75}, AlertMarks: []int{50, 75, 90, 100}, Brake: false,
		WeekStart: &from, WeekEnd: &end}
}

// demoTaskRows are the tasks of the usage page: T-28 to T-46, and two done
// before them, so that the finished ones lie over the 14 days with at most two
// days in a row empty. The sizes of those up to T-42, and of the two, are drawn
// around a line that falls a little with a task's number, as the team gets
// better at splitting work; T-50 counts as the oldest. Only a task that is done
// has the day it was done.
func demoTaskRows(now time.Time) []TaskRow {
	tasks := []TaskRow{}
	row := func(id string, place int) {
		size := (26_000_000 - float64(place)*900_000) * (0.45 + 0.9*frac(id, "s"))
		tasks = append(tasks, TaskRow{Task: id, DoneAt: demoDoneAt(now, id), Tokens: demoTokens(size, id)})
	}
	row("T-50", -3)
	row("T-26", -2)
	for n := 0; n < 15; n++ {
		row(fmt.Sprintf("T-%d", 28+n), n)
	}
	for n := 0; n < 4; n++ {
		id := fmt.Sprintf("T-%d", 43+n)
		tasks = append(tasks, TaskRow{Task: id, DoneAt: demoDoneAt(now, id), Tokens: demoTokens(9_000_000*(0.4+frac(id, "s")), id)})
	}
	sortTasks(tasks)
	return tasks
}

// demoDoneAt is when the task was done, empty for one that is not.
func demoDoneAt(now time.Time, id string) string {
	if at := demoteam.Find(id).DoneAt(now); !at.IsZero() {
		return at.Format(time.RFC3339)
	}
	return ""
}

// The demo's jobs of the week and how much each used.
var demoWeekJobs = []struct {
	job  string
	size int64
}{
	{"J-218", 10}, {"J-217", 6}, {"J-215", 12}, {"J-212", 8}, {"J-209", 14}, {"J-204", 7}, {"J-201", 11}, {"J-99", 9}, {"J-92", 13},
}

// demoJobsWeek splits what the workers' rows hold since the week's first day
// among those jobs; the rest of the week is no job's.
func demoJobsWeek(rows []Row, since string) *JobsWeek {
	var workers, all Tokens
	for _, r := range rows {
		if r.Day < since {
			continue
		}
		all = all.plus(r.Tokens)
		if strings.HasPrefix(r.Bot, "worker:") {
			workers = workers.plus(r.Tokens)
		}
	}
	var sizes int64
	for _, j := range demoWeekJobs {
		sizes += j.size
	}
	out := &JobsWeek{Jobs: []WeekJob{}, Rest: Tokens{Input: all.Input - workers.Input, CacheWrite: all.CacheWrite - workers.CacheWrite,
		CacheRead: all.CacheRead - workers.CacheRead, Output: all.Output - workers.Output, Calls: all.Calls - workers.Calls}}
	left := workers
	for i, j := range demoWeekJobs {
		share := func(total, rest int64) int64 {
			if i == len(demoWeekJobs)-1 {
				return rest
			}
			return total * j.size / sizes
		}
		t := Tokens{Input: share(workers.Input, left.Input), CacheWrite: share(workers.CacheWrite, left.CacheWrite),
			CacheRead: share(workers.CacheRead, left.CacheRead), Output: share(workers.Output, left.Output), Calls: share(workers.Calls, left.Calls)}
		left = Tokens{Input: left.Input - t.Input, CacheWrite: left.CacheWrite - t.CacheWrite, CacheRead: left.CacheRead - t.CacheRead,
			Output: left.Output - t.Output, Calls: left.Calls - t.Calls}
		task := demoteam.FindJob(j.job).Task
		out.Jobs = append(out.Jobs, WeekJob{Job: j.job, Task: task, Coordinator: demoteam.Find(task).Coordinator, Tokens: t})
	}
	sortJobs(out.Jobs)
	return out
}

func sortRows(rows []Row) {
	sortSlice(rows, func(a, b Row) bool {
		if a.Day != b.Day {
			return a.Day < b.Day
		}
		return a.Bot < b.Bot
	})
}

func sortTasks(t []TaskRow) {
	sortSlice(t, func(a, b TaskRow) bool { return a.Budgeted() > b.Budgeted() })
}

// DemoSystem is the invented state of the system page, of a server that started
// at since.
func DemoSystem(now, since time.Time) SystemView {
	now = now.UTC()
	ago := func(d time.Duration) string { return now.Add(-d).Format(time.RFC3339) }
	v := SystemView{Schema: 1, Mode: "demo", GeneratedAt: now.Format(time.RFC3339), Errors: map[string]string{}, Unavailable: []Unavailable{}, Titles: demoSystemTitles(now)}

	v.MemoryProbe = &MemoryProbe{OK: true, At: ago(9*time.Hour + 20*time.Minute), Failed: []int{}}
	// The hourly cadence is deliberately overdue (last ran three hours ago).
	v.Cadences = ParseCadences([]any{
		map[string]any{"name": "minute", "last_run": ago(41 * time.Second), "summary": "died=0 expired=1 notified=1 notify_held=0 quota=ok silent=0 usage_rows=3 wake_invalid=0 woken=0"},
		map[string]any{"name": "hourly", "last_run": ago(3*time.Hour + 5*time.Minute), "summary": "disk_low=0 review_changes=1 review_unchecked=6 woken=0"},
		map[string]any{"name": "daily", "last_run": ago(9*time.Hour + 20*time.Minute), "summary": "cleanup_folders=4 cleanup_freed_mb=57 flagged=2 memories_expired=1 notified=0"},
		map[string]any{"name": "weekly", "last_run": ago(3*24*time.Hour + 2*time.Hour), "summary": "failures=11 litter_folders=4 usage_report=1 woken=0"},
	}, now)

	kinds := []struct {
		kind, text string
		ago        time.Duration
	}{
		{"usage", "Usage reached 75 % of the weekly budget (293 M of 390 M).", 26 * time.Hour},
		{"question", "T-41 asks: which payment provider for the new checkout?", now.Sub(since.Add(-demoteam.AskedBefore))},
		{"done", "T-39 is done: the retry rules are in the handbook (no review: documentation only).", demoDoneAgo("T-39")},
		{"death", "J-212 died (env): time budget exceeded (45 min).", demoteam.FindJob("J-212").Ago},
		{"review", "T-52 review is now Stale: new commits after the review.", 3*time.Hour + 5*time.Minute},
		{"vault", "A tier 3 vault request waits for you: V-8, deploy-token.", 2*time.Hour + 30*time.Minute},
		{"stalled", "T-49 has no running worker (stalled since 45 min).", 5 * time.Minute},
		{"daily", "Daily sweep: 2 items flagged, 1 note expired.", 9*time.Hour + 20*time.Minute},
		{"done", "T-40 is done: the search index build is faster (Verified).", demoDoneAgo("T-40")},
		{"death", "J-218 failed (model): agent exited without a result.", demoteam.FindJob("J-218").Ago},
		{"usage", "Usage reached 50 % of the weekly budget (195 M of 390 M).", 3*24*time.Hour + 1*time.Hour},
		{"weekly", "Weekly sweep: 4 run folders could be cleaned up.", 3*24*time.Hour + 2*time.Hour},
		{"vault", "A tier 2 vault request waits: V-9, registry-read.", 12 * time.Minute},
	}
	notes := make([]any, 0, len(kinds))
	for _, k := range kinds {
		notes = append(notes, map[string]any{"ts": ago(k.ago), "kind": k.kind, "text": k.text})
	}
	v.Notifications = ParseNotifications(notes)

	v.Deaths = countedBy(ParseDeaths(demoDeaths(now), now, false), &answered{demoFailures(now), now}, now)

	v.Vault = ParseVault(map[string]any{
		"pending": []any{
			map[string]any{"request": "V-8", "role": "deploy-token", "tier": float64(3), "requester": "Harbor", "task": "T-57", "since": ago(2*time.Hour + 30*time.Minute)},
			map[string]any{"request": "V-9", "role": "registry-read", "tier": float64(2), "requester": "North", "task": "T-52", "since": ago(12 * time.Minute)},
		},
		"passes": []any{
			map[string]any{"pass": "P-14", "role": "registry-read", "requester": "J-88", "expires_in_s": float64(9*60 + 40)},
			map[string]any{"pass": "P-13", "role": "ci-cache", "requester": "J-91", "expires_in_s": float64(47 * 60)},
			map[string]any{"pass": "P-11", "role": "staging-deploy", "requester": "Harbor", "expires_in_s": float64(3*3600 + 12*60)},
		},
		"revoke_failed": []any{
			map[string]any{"pass": "P-9", "role": "ci-cache", "requester": "J-204", "ttl_ends": ago(-20 * time.Minute)},
		},
	})

	v.Denials = ParseDenials([]any{
		map[string]any{"ts": ago(14 * time.Minute), "actor": "J-88", "rule": "vault paths", "detail": "read of the vault folder refused"},
		map[string]any{"ts": ago(3*time.Hour + 50*time.Minute), "actor": "J-212", "rule": "force push", "detail": "git push --force on a shared branch"},
		map[string]any{"ts": ago(27 * time.Hour), "actor": "North", "rule": "identity variables", "detail": "a command that names an ASYS_ variable"},
		map[string]any{"ts": ago(2*24*time.Hour + 4*time.Hour), "actor": "J-201", "rule": "sudo", "detail": "sudo is denied for jobs"},
	})
	return v
}

// demoDoneAgo is how long ago the task of the last days was done.
func demoDoneAgo(id string) time.Duration {
	return time.Duration(demoteam.Find(id).DoneAgo) * time.Second
}

// demoSystemTitles names what the demo's log links.
func demoSystemTitles(now time.Time) map[string]string {
	titles := demoTaskTitles()
	// Tasks of the log's lines and jobs that the ranked ones leave out.
	maps.Copy(titles, demoteam.Titles("T-35", "T-36", "T-42", "T-43", "T-49", "T-52"))
	jobTitles(titles, demoDeaths(now))
	return titles
}

// demoDeaths are the deaths of the demo, the newest first and one too old for
// the window of 7 days.
func demoDeaths(now time.Time) []any {
	deaths := []any{}
	for _, j := range demoteam.Deaths() {
		deaths = append(deaths, map[string]any{"job": j.ID, "task": j.Task, "agent": j.Agent, "status": j.Status, "cause": j.Cause,
			"cause_class": j.Class, "ended_at": j.EndedAt(now).Format(time.RFC3339)})
	}
	return deaths
}
