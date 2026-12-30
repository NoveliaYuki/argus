package usagesys

// The invented reports of the demo source. Each is written in the shape
// `asys report` prints and read by the same code as a live answer.

import (
	"encoding/json"
	"math"
	"slices"
	"sort"
	"time"

	"agentmonitor/internal/demoteam"
)

type doc = map[string]any

// asDoc is v as it comes out of a command: maps, lists and float64 numbers.
func asDoc(v doc) doc {
	b, _ := json.Marshal(v)
	var out doc
	_ = json.Unmarshal(b, &out)
	return out
}

func demoHead(now time.Time) ReportHead {
	owner := "owner"
	return ReportHead{Schema: 1, Mode: "demo", State: StateOK, GeneratedAt: now.UTC().Format(time.RFC3339), Reader: &owner}
}

// demoWeekShape is what differs between the saved weeks of the demo.
type demoWeekShape struct {
	percent  float64 // of the budget (of DemoBudget where none was set)
	budget   string  // set | none | unknown
	origin   string
	complete bool
	checks   bool
}

// The saved weeks, the newest first: over budget, inside it, without a budget,
// without checks, and one only partly on disk.
var demoShapes = []demoWeekShape{
	{114.7, "set", "saved", true, true},
	{82, "set", "saved", true, true},
	{61, "none", "saved", true, true},
	{47, "set", "records", true, false},
	{23, "unknown", "records", false, false},
}

var demoSources = []struct {
	name, kind string
	weight     float64
}{{"North", "bot", 1}, {"Harbor", "bot", 0.78}, {"Quill", "bot", 0.52}, {"atlas-web", "project", 0.4}, {"Other folders", "other", 0.12}}

// demoSpan is one saved week of the demo.
type demoSpan struct {
	back       int // weeks before the last one
	now        time.Time
	start, end time.Time
	key        string
}

func (w demoSpan) day(i int) string { return w.start.AddDate(0, 0, i).Format("2006-01-02") }

func (w demoSpan) stamp(i, hour int) string {
	return w.start.AddDate(0, 0, i).Add(time.Duration(hour) * time.Hour).Format(time.RFC3339)
}

// demoWeekDoc is the saved week that ended back weeks before the running one
// (0 is the last one).
func demoWeekDoc(now time.Time, back int) doc {
	s := demoShapes[back]
	start := demoteam.WeekStart(now, back)
	w := demoSpan{back: back, now: now, start: start, end: start.AddDate(0, 0, 7), key: start.Format("2006-01-02")}
	usage := w.usage(s)
	var checks any
	if s.checks {
		checks = w.checks()
	}
	return doc{"week": w.key, "week_start": start.Format(time.RFC3339), "week_end": w.end.Format(time.RFC3339),
		"saved_at": w.end.Add(20 * time.Minute).Format(time.RFC3339), "origin": s.origin,
		"usage": usage, "failures": w.failures(), "checks": checks}
}

// rows are the week's rows, one of each source a day, with what each source and
// all of them used.
func (w demoSpan) rows(s demoWeekShape) (rows []doc, bySource map[string]int64, used int64) {
	var weights float64
	for _, src := range demoSources {
		weights += src.weight
	}
	target := float64(DemoBudget) * s.percent / 100
	first := 0
	if !s.complete {
		first = 4
	}
	rows, bySource = []doc{}, map[string]int64{}
	for i := first; i < 7; i++ {
		for _, src := range demoSources {
			t := demoTokens(target*src.weight/weights/float64(7-first)*(0.9+0.2*frac(w.day(i), src.name)), w.day(i)+src.name)
			rows = append(rows, doc{"day": w.day(i), "bot": src.name, "name": src.name, "kind": src.kind,
				"input": t.Input, "cache_write": t.CacheWrite, "cache_read": t.CacheRead, "output": t.Output, "calls": t.Calls})
			bySource[src.name] += t.Budgeted()
			used += t.Budgeted()
		}
	}
	return rows, bySource, used
}

// usage is the week's use of the budget, with its biggest bots, tasks and jobs.
func (w demoSpan) usage(s demoWeekShape) doc {
	rows, bySource, used := w.rows(s)
	bots := []doc{}
	var other int64
	for i, src := range demoSources {
		if i < 3 {
			bots = append(bots, doc{"bot": src.name, "name": src.name, "kind": src.kind, "tokens": bySource[src.name]})
		} else {
			other += bySource[src.name]
		}
	}
	tasks, topTasks, topJobs := w.tasks(used)
	usage := doc{"metric": Metric, "week_used": used, "weekly_tokens": nil, "budget_state": s.budget, "percent": nil,
		"reached_100_at": nil, "alerts_sent": nil, "alert_marks": []int{50, 75, 90, 100}, "complete": s.complete,
		"top_bots": bots, "other_bots_tokens": other, "top_tasks": topTasks, "top_jobs": topJobs, "rows": rows, "tasks": tasks}
	switch s.budget {
	case "set":
		w.budget(usage, used)
	case "none":
		usage["alerts_sent"] = []int{}
	}
	return usage
}

func (w demoSpan) tasks(used int64) (tasks, topTasks, topJobs []doc) {
	tasks, topTasks, topJobs = []doc{}, []doc{}, []doc{}
	for i := range demoteam.WeekTasks {
		task, job := demoteam.WeekTask(w.back, i), demoteam.WeekJob(w.back, i)
		t := demoTokens(float64(used)*(0.16-0.02*float64(i)), w.key+task)
		tasks = append(tasks, doc{"task": task, "input": t.Input, "cache_write": t.CacheWrite, "cache_read": t.CacheRead,
			"output": t.Output, "calls": t.Calls, "done_at": demoDoneAt(w.now, task)})
		if i < 3 {
			topTasks = append(topTasks, doc{"task": task, "title": demoteam.Find(task).Title, "tokens": t.Budgeted()})
			topJobs = append(topJobs, doc{"job": job, "task": task, "tokens": t.Budgeted() * 2 / 3})
		}
	}
	return tasks, topTasks, topJobs
}

// budget adds what a set budget tells: the share used and the alerts sent.
func (w demoSpan) budget(usage doc, used int64) {
	pct := math.Round(float64(used)/float64(DemoBudget)*1000) / 10
	sent := []int{}
	for _, mark := range []int{50, 75, 90, 100} {
		if pct >= float64(mark) {
			sent = append(sent, mark)
		}
	}
	usage["weekly_tokens"], usage["percent"], usage["alerts_sent"] = DemoBudget, pct, sent
	if pct >= 100 {
		usage["reached_100_at"] = w.stamp(4, 19)
	}
}

func (w demoSpan) failures() doc {
	n := 9 - w.back
	// cause is a cause of the week with the job listed for it, which ended first.
	cause := func(class, name string, count int, agents doc, place, lastDay, lastHour int) doc {
		job := demoteam.FindJob(demoteam.WeekJob(w.back, place))
		var repair any
		if task := demoteam.Repair(name); task != "" {
			repair = task
		}
		example := job.Cause
		if class == "unknown" {
			example = ""
		}
		return doc{"class": class, "cause": name, "count": count, "agents": agents, "first": job.EndedAt(w.now).Format(time.RFC3339),
			"last": w.stamp(lastDay, lastHour), "jobs": []string{job.ID}, "example": example, "repair_task": repair}
	}
	return doc{"from": w.start.Format(time.RFC3339), "to": w.end.Format(time.RFC3339), "total": n + 6,
		"by_class": doc{"env": n, "model": 3, "tool": 2, "grader": 0, "unknown": 1},
		"by_agent": doc{"claude": n + 4, "shell": 2},
		"by_day": []doc{{"day": w.day(2), "total": n, "by_class": doc{"env": n}},
			{"day": w.day(3), "total": 6, "by_class": doc{"model": 3, "tool": 2, "unknown": 1}}},
		"causes": []doc{
			cause("env", "time budget exceeded", n, doc{"claude": n}, 3, 2, 21),
			cause("model", "agent exited without a result", 3, doc{"claude": 3}, 4, 3, 12),
			cause("tool", "permission refused", 2, doc{"claude": 1, "shell": 1}, 5, 3, 14),
			cause("unknown", "no cause recorded", 1, doc{"shell": 1}, 6, 3, 16),
		},
		"causes_not_shown": 0}
}

func (w demoSpan) checks() doc {
	days := []doc{}
	for i := range 7 {
		if i == 5 { // the check did not run that day
			continue
		}
		flagged := 3 + int(5*frac(w.key, i))
		days = append(days, doc{"day": w.day(i), "at": w.stamp(i, 6), "flagged": flagged, "by_kind": doc{"stalled": 1, "no_criteria": flagged - 1}})
	}
	return doc{"days": days}
}

func demoWeeks(now time.Time) WeeksView {
	list := []doc{}
	for back := range demoShapes {
		list = append(list, demoWeekDoc(now, back))
	}
	d := asDoc(doc{"weeks": list, "weeks_not_shown": 0})
	weeks, _ := parseWeeks(d, now, false, crew{})
	return WeeksView{ReportHead: demoHead(now), Weeks: weeks, WeeksNotShown: count(d["weeks_not_shown"])}
}

func demoWeek(now time.Time, key string) WeekView {
	for back := range demoShapes {
		if demoteam.WeekStart(now, back).Format("2006-01-02") != key {
			continue
		}
		weeks, _ := parseWeeks(asDoc(doc{"weeks": []doc{demoWeekDoc(now, back)}}), now, true, crew{})
		return WeekView{ReportHead: demoHead(now), Week: &weeks[0]}
	}
	h := demoHead(now)
	return noRecord(h)
}

// demoCause is one cause of death of the demo and its deaths.
type demoCause struct {
	class, text, first, last string
	jobs                     []string
	agents                   map[string]int
	count                    int
}

// demoTally counts deaths by class, agent, day and cause.
type demoTally struct {
	byClass, byAgent map[string]int
	dayClass         map[string]map[string]int
	causes           map[string]*demoCause
}

func (t *demoTally) add(d doc) {
	at := d["ended_at"].(string)
	class, agent, text := d["cause_class"].(string), d["agent"].(string), d["cause"].(string)
	t.byClass[class]++
	t.byAgent[agent]++
	if t.dayClass[at[:10]] == nil {
		t.dayClass[at[:10]] = map[string]int{}
	}
	t.dayClass[at[:10]][class]++
	c := t.causes[class+"\x00"+text]
	if c == nil {
		c = &demoCause{class: class, text: text, first: at, last: at, agents: map[string]int{}}
		t.causes[class+"\x00"+text] = c
	}
	c.count++
	c.agents[agent]++
	c.first, c.last = min(c.first, at), max(c.last, at)
	c.jobs = append(c.jobs, d["job"].(string)) // the deaths are newest first
}

// days are the deaths of each day, the oldest day first.
func (t *demoTally) days() []doc {
	days := []doc{}
	for day, classes := range t.dayClass {
		total := 0
		for _, n := range classes {
			total += n
		}
		days = append(days, doc{"day": day, "total": total, "by_class": classes})
	}
	sort.Slice(days, func(i, j int) bool { return days[i]["day"].(string) < days[j]["day"].(string) })
	return days
}

// top lists the commonest causes, at most 12, and says how many there are.
func (t *demoTally) top() (list []doc, all int) {
	ordered := []*demoCause{}
	for _, c := range t.causes {
		ordered = append(ordered, c)
	}
	slices.SortFunc(ordered, func(a, b *demoCause) int {
		if a.count != b.count {
			return b.count - a.count
		}
		if a.last > b.last {
			return -1
		}
		return 1
	})
	list = []doc{}
	for _, c := range ordered[:min(12, len(ordered))] {
		var repair any
		if task := demoteam.Repair(c.text); task != "" {
			repair = task
		}
		list = append(list, doc{"class": c.class, "cause": c.text, "count": c.count, "agents": c.agents, "first": c.first,
			"last": c.last, "jobs": c.jobs, "example": c.text, "repair_task": repair})
	}
	return list, len(ordered)
}

// demoFailures counts the demo's deaths of the last 7 days.
func demoFailures(now time.Time) FailuresView {
	now = now.UTC()
	from := now.AddDate(0, 0, -DeathWindowDays)
	t := demoTally{byClass: map[string]int{"env": 0, "model": 0, "tool": 0, "grader": 0}, byAgent: map[string]int{},
		dayClass: map[string]map[string]int{}, causes: map[string]*demoCause{}}
	deaths := []doc{}
	for _, it := range demoDeaths(now) {
		d := it.(doc)
		if at, _ := time.Parse(time.RFC3339, d["ended_at"].(string)); at.Before(from) {
			continue
		}
		deaths = append(deaths, d)
		t.add(d)
	}
	list, all := t.top()
	f := asDoc(doc{"from": from.Format(time.RFC3339), "to": now.Format(time.RFC3339), "total": len(deaths), "by_class": t.byClass,
		"by_agent": t.byAgent, "by_day": t.days(), "causes": list, "causes_not_shown": all - len(list),
		"deaths": deaths, "deaths_not_shown": 0})
	return FailuresView{ReportHead: demoHead(now), Failures: parseFailures(f, true)}
}

func demoChecks(now, since time.Time) ChecksView {
	now = now.UTC()
	ago := func(d time.Duration) string { return now.Add(-d).Format(time.RFC3339) }
	finding := func(kind, task string, back time.Duration, detail string) doc {
		t := demoteam.Find(task)
		return doc{"kind": kind, "task": task, "title": t.Title, "coordinator": t.Coordinator, "project": t.Project, "since": ago(back), "detail": detail}
	}
	// past is how long before now the time of a task was.
	past := func(at time.Time) time.Duration { return now.Sub(at) }
	done := func(task string) time.Time { return demoteam.Find(task).DoneAt(now) }
	findings := []doc{
		finding("waiting_on_owner", "T-41", past(since.Add(-demoteam.AskedBefore)), "a question about the payment provider"),
		finding("stalled", "T-49", 45*time.Minute, "no running worker"),
		finding("no_criteria", "T-43", past(done("T-43").Add(-demoteam.RanLead)), ""),
		finding("done_without_verified_review", "T-37", past(done("T-37")), "no review"),
	}
	byKind := map[string]int{}
	for _, f := range findings {
		byKind[f["kind"].(string)]++
	}
	unjudged := func(task, why string) doc {
		t := demoteam.Find(task)
		return doc{"task": task, "title": t.Title, "coordinator": t.Coordinator, "why": why}
	}
	unknown := []doc{unjudged("T-29", "repository not readable"), unjudged("T-31", "git did not answer"), unjudged("T-34", "not judged yet")}
	days := []doc{}
	for back := 13; back >= 0; back-- {
		if back == 4 { // the check did not run that day
			continue
		}
		day := now.AddDate(0, 0, -back).Format("2006-01-02")
		flagged, kinds := len(findings), byKind
		if back > 0 {
			flagged = 2 + int(6*frac(day, "check"))
			kinds = map[string]int{"stalled": 1, "no_criteria": flagged - 1}
		}
		days = append(days, doc{"day": day, "at": day + "T06:00:00Z", "flagged": flagged, "by_kind": kinds})
	}
	d := asDoc(doc{"reviews_seen_at": ago(40 * time.Minute), "total": len(findings), "by_kind": byKind, "findings": findings,
		"unknown_total": len(unknown), "unknown": unknown, "days": days})
	return ChecksView{ReportHead: demoHead(now), Checks: parseChecks(d)}
}
