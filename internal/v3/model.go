package v3

import (
	"fmt"
	"hash/fnv"
	"sort"
	"strings"
	"time"
)

// The demo's data model: tasks and their steps written as compact specs
// (data.go), laid out in time relative to "now" and rendered as the
// three answers of docs/v3/PIPELINE-API.md (pipeline, task, job).

// stepSpec is one job of a task.
type stepSpec struct {
	job                string // fixed id, or "" for the next free one
	kind, agent, model string
	status             string // succeeded running queued failed died
	dur                int    // seconds; for a running step the time it ran so far
	par                bool   // starts right after the previous step started (a parallel job)
	note, cause, class string
	report             string    // the report its result names
	beat               int       // seconds since the last heartbeat of a running step
	end                time.Time // when a finished step ended, where that is fixed
}

func ok(kind, agent, model string, dur int, note string) stepSpec {
	return stepSpec{kind: kind, agent: agent, model: model, status: "succeeded", dur: dur, note: note}
}

func run(kind, agent, model string, elapsed, beat int, note string) stepSpec {
	return stepSpec{kind: kind, agent: agent, model: model, status: "running", dur: elapsed, beat: beat, note: note}
}

func died(kind, agent, model string, dur int, note, cause, class string) stepSpec {
	return stepSpec{kind: kind, agent: agent, model: model, status: "died", dur: dur, note: note, cause: cause, class: class}
}

func failed(kind, agent, model string, dur int, note, cause, class string) stepSpec {
	return stepSpec{kind: kind, agent: agent, model: model, status: "failed", dur: dur, note: note, cause: cause, class: class}
}

func queued(kind, agent, model, note string) stepSpec {
	return stepSpec{kind: kind, agent: agent, model: model, status: "queued", note: note}
}

func (s stepSpec) P() stepSpec          { s.par = true; return s }
func (s stepSpec) J(id string) stepSpec { s.job = id; return s }

// R names the report the job wrote (see demoReports).
func (s stepSpec) R(name string) stepSpec { s.report = name; return s }

// dm is one line of "Done means".
type dm struct {
	text string
	met  bool
	ev   string
}

type needsSpec struct {
	question, recommendation, reason string // reason: ambiguous | unspecified
	options                          []string
	quote, about                     string // a quote of the owner (ambiguous) or what was left open (unspecified)
	ago                              int
}

type waitSpec struct {
	kind, detail, wake string // kind: third-party | date | quota
	ago                int
	watch              string // what is watched (third-party)
	wakeIn             int    // seconds until a date or quota reset (wake is made from it)
}

// taskSpec is one task of a lane.
type taskSpec struct {
	id, title, lane, project string
	state                    string // planned active waiting needs_owner done cancelled
	prio, reason, effort     string
	stalled, codeRed         bool
	stalledWhy               string
	mission                  bool
	owner                    string
	dm                       []dm
	checks, plan             []string
	needs                    *needsSpec
	wait                     *waitSpec
	after                    []string
	parent                   string
	steps                    []stepSpec
	idle                     int // seconds since the last step ended (tasks without a running step)
	created                  int // seconds ago the task was created (when it has no steps)
	badge, review            string
	reviewFam, builderFam    string
	verdict                  string
	note                     string // what the review did not see
	noReview                 string
	lessons                  []string
	cancelWhy                string
	delivered                string // what was handed over, in one line
}

type laneSpec struct {
	name, kind string
	model      string // the model the agent itself runs on (optional)
	projects   []string
	pending    int
	passes     int
}

type placed struct {
	stepSpec
	job        string
	started    time.Time
	ended      time.Time
	hasStart   bool
	hasEnd     bool
	durS       int
	attempt    int
	parentJob  string
	taskID     string
	taskTitle  string
	branchSlug string
}

type laidTask struct {
	*taskSpec
	steps       []placed
	since       time.Time
	doneAt      time.Time
	children    []string
	spent       int
	cap         int
	answeredNow bool
}

func hashN(s string) int {
	h := fnv.New32a()
	h.Write([]byte(s))
	return int(h.Sum32() & 0x7fffffff)
}

var tokenRate = map[string]int{"research": 150, "build": 220, "review": 120, "fix": 200, "test": 25, "plan": 100, "docs": 90, "deploy": 30}

var capByEffort = map[string]int{"small": 150000, "medium": 400000, "large": 1000000}

// span is when a step runs, in seconds from the layout's zero.
type span struct{ start, end int }

// schedule sets the steps one after another; a step marked parallel starts
// shortly after the previous one started.
func schedule(steps []stepSpec) []span {
	spans := make([]span, len(steps))
	cursor, lastStart := 0, 0
	for i, st := range steps {
		var s int
		switch {
		case i == 0:
			s = 0
		case st.par:
			s = lastStart + 15
		default:
			s = cursor + 30
		}
		d := st.dur
		if st.status == "queued" {
			d = 0
		}
		spans[i] = span{s, s + d}
		if s+d > cursor {
			cursor = s + d
		}
		lastStart = s
	}
	return spans
}

// shiftToNow is the seconds from the layout's zero to now: the first running
// step has run for the time it names, else the last step ended idle seconds ago.
func shiftToNow(t *taskSpec, spans []span) int {
	if len(t.steps) == 0 {
		return 0
	}
	last := 0
	for i, st := range t.steps {
		if st.status == "running" {
			return -st.dur - spans[i].start
		}
		if st.status != "queued" && spans[i].end > last {
			last = spans[i].end
		}
	}
	idle := t.idle
	if t.state == "done" {
		idle += 60
	}
	return -idle - last
}

// layout places the steps of t in time and works out what follows from them.
func layout(t *taskSpec, now time.Time, jobIDs func() string) laidTask {
	lt := laidTask{taskSpec: t, steps: placeSteps(t, now, jobIDs)}
	lt.since = openedAt(t, lt.steps, now)
	if t.state == "done" || t.state == "cancelled" {
		lt.doneAt = secondsAgo(now, t.idle)
	}
	lt.spent, lt.cap = tokens(t.effort, lt.steps)
	return lt
}

func secondsAgo(now time.Time, s int) time.Time {
	return now.Add(-time.Duration(s) * time.Second).UTC().Truncate(time.Second)
}

// placeSteps gives each step of t its job id, times and attempt.
func placeSteps(t *taskSpec, now time.Time, jobIDs func() string) []placed {
	spans := schedule(t.steps)
	shift := shiftToNow(t, spans)
	at := func(sec int) time.Time { return secondsAgo(now, -(sec + shift)) }
	var steps []placed
	prevOfKind := map[string]int{}
	for i, st := range t.steps {
		p := placed{stepSpec: st, taskID: t.id, taskTitle: t.title}
		p.job = st.job
		if p.job == "" {
			p.job = jobIDs()
		}
		switch st.status {
		case "queued":
		case "running":
			p.hasStart, p.started = true, at(spans[i].start)
			p.durS = int(now.Sub(p.started) / time.Second)
		default:
			p.hasStart, p.started = true, at(spans[i].start)
			p.hasEnd, p.ended = true, at(spans[i].end)
			p.durS = st.dur
			if !st.end.IsZero() {
				p.started, p.ended = st.end.Add(-time.Duration(st.dur)*time.Second), st.end
			}
		}
		p.attempt = 1
		if j, was := prevOfKind[st.kind]; was && (steps[j].status == "died" || steps[j].status == "failed") {
			p.attempt = steps[j].attempt + 1
			p.parentJob = steps[j].job
		}
		prevOfKind[st.kind] = i
		p.branchSlug = fmt.Sprintf("task/%s-%s", strings.ToLower(t.id), slug(t.title))
		steps = append(steps, p)
	}
	return steps
}

// openedAt is when the task was created: before its first job started, and no
// later than the age its spec names.
func openedAt(t *taskSpec, steps []placed, now time.Time) time.Time {
	since := secondsAgo(now, t.created)
	if len(steps) == 0 {
		return since
	}
	first := steps[0]
	for _, p := range steps {
		if p.hasStart && (!first.hasStart || p.started.Before(first.started)) {
			first = p
		}
	}
	if !first.hasStart {
		return since
	}
	lead := first.started.Add(-90 * time.Second)
	if t.created > 0 && since.Before(lead) {
		return since
	}
	return lead
}

// tokens is what the steps spent of the cap the effort gives. A job stopped at
// the cap leaves it spent whole; else a task stays under nine tenths of it
// until it reaches it.
func tokens(effort string, steps []placed) (spent, limit int) {
	for _, p := range steps {
		spent += tokenRate[p.kind] * p.durS
		if p.class == "token_cap" {
			spent = -1
		}
	}
	limit = capByEffort[effort]
	if limit == 0 {
		limit = 400000
	}
	if spent < 0 {
		return limit, limit
	}
	if spent > limit*9/10 && spent < limit {
		spent = limit * 9 / 10
	}
	return spent, limit
}

func slug(s string) string {
	var b strings.Builder
	dash := false
	for _, r := range strings.ToLower(s) {
		if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' {
			b.WriteRune(r)
			dash = false
		} else if !dash && b.Len() > 0 {
			b.WriteByte('-')
			dash = true
		}
		if b.Len() >= 32 {
			break
		}
	}
	return strings.TrimRight(b.String(), "-")
}

func iso(t time.Time) any {
	if t.IsZero() {
		return nil
	}
	return t.UTC().Format("2006-01-02T15:04:05Z")
}

type demoData struct {
	now     time.Time
	lanes   []laneSpec
	tasks   []*laidTask
	byTask  map[string]*laidTask
	byJob   map[string]*placed
	jobTask map[string]*laidTask
}

func newDemoData(now time.Time, lanes []laneSpec, specs []taskSpec, firstJob int) *demoData {
	d := &demoData{now: now.UTC().Truncate(time.Second), lanes: lanes, byTask: map[string]*laidTask{}, byJob: map[string]*placed{}, jobTask: map[string]*laidTask{}}
	next := firstJob
	fixed := map[string]bool{}
	for _, s := range specs {
		for _, st := range s.steps {
			if st.job != "" {
				fixed[st.job] = true
			}
		}
	}
	ids := func() string {
		for {
			id := fmt.Sprintf("J-%d", next)
			next++
			if !fixed[id] {
				return id
			}
		}
	}
	for i := range specs {
		lt := layout(&specs[i], d.now, ids)
		d.tasks = append(d.tasks, &lt)
	}
	for _, lt := range d.tasks {
		d.byTask[lt.id] = lt
	}
	for _, lt := range d.tasks {
		if lt.parent != "" {
			if p := d.byTask[lt.parent]; p != nil {
				p.children = append(p.children, lt.id)
			}
		}
		for i := range lt.steps {
			p := &lt.steps[i]
			d.byJob[p.job] = p
			d.jobTask[p.job] = lt
		}
	}
	return d
}

type obj = map[string]any

func (lt *laidTask) stepsJSON() []any {
	out := []any{}
	for _, p := range lt.steps {
		var beat any
		if p.status == "running" {
			beat = p.beat
		}
		var cause, class any
		if p.cause != "" {
			cause, class = p.cause, p.class
		}
		var dur any = p.durS
		out = append(out, obj{
			"job": p.job, "kind": p.kind, "agent": p.agent, "model": p.model, "status": p.status,
			"started": iso(p.started), "ended": iso(p.ended), "duration_s": dur,
			"last_note": p.note, "cause": cause, "cause_class": class, "beat_age_s": beat,
			"attempt": p.attempt,
		})
	}
	return out
}

func (lt *laidTask) metTotal() (int, int) {
	met := 0
	for _, d := range lt.dm {
		if d.met {
			met++
		}
	}
	return met, len(lt.dm)
}

func (lt *laidTask) needsJSON(now time.Time) any {
	n := lt.needs
	if n == nil || lt.state != "needs_owner" {
		return nil
	}
	o := obj{"question": n.question, "options": n.options, "recommendation": n.recommendation, "reason": n.reason,
		"since": iso(now.Add(-time.Duration(n.ago) * time.Second))}
	if n.quote != "" {
		o["quote"] = n.quote
	}
	if n.about != "" {
		o["about"] = n.about
	}
	return o
}

func (lt *laidTask) waitingJSON(now time.Time) any {
	w := lt.wait
	if w == nil || lt.state != "waiting" {
		return nil
	}
	wake := w.wake
	if w.wakeIn != 0 {
		wake = fmt.Sprintf("%s: %s", map[string]string{"date": "date", "quota": "quota reset"}[w.kind], iso(now.Add(time.Duration(w.wakeIn)*time.Second)))
	}
	return obj{"kind": w.kind, "detail": w.detail, "wake": wake, "since": iso(now.Add(-time.Duration(w.ago) * time.Second))}
}

func (lt *laidTask) watchesJSON(now time.Time) any {
	if lt.wait == nil || lt.state != "waiting" || lt.wait.watch == "" {
		return []any{}
	}
	return []any{obj{"on": lt.wait.watch, "since": iso(now.Add(-time.Duration(lt.wait.ago) * time.Second))}}
}

func (lt *laidTask) reviewJSON() obj {
	if lt.badge == "" || lt.badge == "NONE" {
		return obj{"badge": "NONE", "review": nil}
	}
	o := obj{"badge": lt.badge, "review": lt.review}
	if lt.note != "" {
		o["note"] = lt.note
	}
	return o
}

func (lt *laidTask) taskJSON(now time.Time) obj {
	met, total := lt.metTotal()
	after := lt.after
	if after == nil {
		after = []string{}
	}
	children := lt.children
	if children == nil {
		children = []string{}
	}
	var parent any
	if lt.parent != "" {
		parent = lt.parent
	}
	kind := "task"
	if lt.mission {
		kind = "mission"
	}
	o := obj{
		"task": lt.id, "title": lt.title, "coordinator": lt.lane, "project": lt.project, "kind": kind, "state": lt.state,
		"priority": lt.prio, "priority_reason": lt.reason, "effort": lt.effort,
		"cap_tokens": lt.cap, "spent_tokens": lt.spent, "code_red": lt.codeRed, "stalled": lt.stalled,
		"needs_owner": lt.needsJSON(now), "waiting": lt.waitingJSON(now), "watches": lt.watchesJSON(now),
		"after": after, "parent": parent, "children": children,
		"since": iso(lt.since), "done_at": iso(lt.doneAt),
		"criteria": obj{"met": met, "total": total},
		"review":   lt.reviewJSON(),
		"steps":    lt.stepsJSON(),
	}
	if lt.stalled {
		o["stalled_reason"] = lt.stalledWhy
	}
	if lt.state == "cancelled" {
		o["cancel_reason"] = lt.cancelWhy
	}
	return o
}

// apply takes the tasks the owner answered out of the state needs_owner, as
// the demo's work feed does.
func (d *demoData) apply(answered func(string) bool) {
	if answered == nil {
		return
	}
	for _, lt := range d.tasks {
		if lt.state == "needs_owner" && answered(lt.id) {
			c := *lt.taskSpec
			c.state = "active"
			c.needs = nil
			lt.taskSpec = &c
			lt.answeredNow = true
		}
	}
}

// column is the count a task adds to, or "" for one that is shown in none.
func (d *demoData) column(lt *laidTask) string {
	switch {
	case lt.state == "done" && d.now.Sub(lt.doneAt) < 24*time.Hour:
		return "done_24h"
	case lt.state == "planned", lt.state == "waiting", lt.state == "needs_owner":
		return lt.state
	case lt.state == "active" && lt.stalled:
		return "stalled"
	case lt.state == "active":
		return "active"
	}
	return ""
}

func (d *demoData) counts() obj {
	c := obj{"planned": 0, "active": 0, "waiting": 0, "needs_owner": 0, "stalled": 0, "done_24h": 0, "running_jobs": 0, "deaths_24h": 0}
	inc := func(k string) { c[k] = c[k].(int) + 1 }
	for _, lt := range d.tasks {
		if k := d.column(lt); k != "" {
			inc(k)
		}
		for _, p := range lt.steps {
			if p.status == "running" {
				inc("running_jobs")
			}
			if (p.status == "died" || p.status == "failed") && p.hasEnd && d.now.Sub(p.ended) < 24*time.Hour {
				inc("deaths_24h")
			}
		}
	}
	return c
}

func (d *demoData) pipelineJSON() obj {
	lanes := []any{}
	for _, l := range d.lanes {
		tasks := []any{}
		var mine []*laidTask
		for _, lt := range d.tasks {
			if lt.lane == l.name && !(lt.state == "cancelled" && d.now.Sub(lt.doneAt) >= 24*time.Hour) {
				mine = append(mine, lt)
			}
		}
		sort.SliceStable(mine, func(i, j int) bool { return stateRank(mine[i]) < stateRank(mine[j]) })
		for _, lt := range mine {
			tasks = append(tasks, lt.taskJSON(d.now))
		}
		projects := l.projects
		if projects == nil {
			projects = []string{}
		}
		lane := obj{"name": l.name, "kind": l.kind, "projects": projects, "tasks": tasks}
		if l.model != "" {
			lane["model"] = l.model
		}
		if l.kind == "orchestrator" {
			lane["vault"] = obj{"pending": l.pending, "passes": l.passes}
		}
		lanes = append(lanes, lane)
	}
	edges := []any{}
	for _, lt := range d.tasks {
		for _, a := range lt.after {
			edges = append(edges, obj{"from": lt.id, "to": a, "type": "after"})
		}
		if lt.parent != "" {
			edges = append(edges, obj{"from": lt.parent, "to": lt.id, "type": "parent"})
		}
	}
	return obj{"schema": 1, "generated_at": iso(d.now), "counts": d.counts(), "lanes": lanes, "edges": edges}
}

func stateRank(lt *laidTask) int {
	return stateOnly(lt)*3 + map[string]int{"urgent": 0, "important": 1, "routine": 2}[lt.prio]
}

func stateOnly(lt *laidTask) int {
	switch {
	case lt.state == "needs_owner":
		return 0
	case lt.stalled:
		return 1
	case lt.state == "active":
		return 2
	case lt.state == "waiting":
		return 3
	case lt.state == "planned":
		return 4
	case lt.state == "done":
		return 5
	}
	return 6
}
