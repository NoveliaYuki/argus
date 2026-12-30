package v3

import (
	"fmt"
	"strconv"
	"strings"
	"time"
)

// MaxScale is the most lanes ?scale= may ask for (demo only).
const MaxScale = 30

// demoData builds the demo as of now: the hand-written team, or the
// synthetic big pipeline with scale coordinator lanes.
func (s *Service) demoData(now time.Time, scale int) *demoData {
	var d *demoData
	if scale > 0 {
		d = scaleData(now, scale)
	} else {
		d = newDemoData(now, demoLanes, demoSpecs(), 100)
	}
	// A question keeps the time it was asked while the demo runs: by that time
	// a page tells it from the same words asked again.
	for _, lt := range d.tasks {
		if lt.needs != nil {
			lt.needs.ago += int(d.now.Sub(s.since) / time.Second)
		}
	}
	d.apply(s.o.Answered)
	return d
}

type foundTask struct {
	d *demoData
	t *laidTask
}

type foundJob struct {
	d *demoData
	p *placed
	t *laidTask
}

func (s *Service) findTask(now time.Time, id string) *foundTask {
	d := s.demoData(now, 0)
	if lt := d.byTask[id]; lt != nil {
		return &foundTask{d, lt}
	}
	if past := pastData(now); past.byTask[id] != nil {
		return &foundTask{past, past.byTask[id]}
	}
	if n, _ := strconv.Atoi(strings.TrimPrefix(id, "T-")); n >= scaleTask0 {
		d = s.demoData(now, MaxScale)
		if lt := d.byTask[id]; lt != nil {
			return &foundTask{d, lt}
		}
	}
	return nil
}

func (s *Service) findJob(now time.Time, id string) *foundJob {
	d := s.demoData(now, 0)
	if p := d.byJob[id]; p != nil {
		return &foundJob{d, p, d.jobTask[id]}
	}
	if past := pastData(now); past.byJob[id] != nil {
		return &foundJob{past, past.byJob[id], past.jobTask[id]}
	}
	if n, _ := strconv.Atoi(strings.TrimPrefix(id, "J-")); n >= scaleJob0 {
		d = s.demoData(now, MaxScale)
		if p := d.byJob[id]; p != nil {
			return &foundJob{d, p, d.jobTask[id]}
		}
	}
	return nil
}

const (
	scaleTask0 = 1000 // task ids of the scale fixture: T-1000 ..
	scaleJob0  = 5000 // job ids: J-5000 + 12 per task
)

var scaleNames = []string{"Atlas", "Birch", "Cedar", "Dune", "Elm", "Fjord", "Grove", "Heath", "Isle", "Juniper",
	"Kestrel", "Linden", "Marsh", "Nimbus", "Oak", "Pine", "Quartz", "Reed", "Sage", "Tundra",
	"Umber", "Vale", "Willow", "Xenon", "Yarrow", "Zephyr", "Alder", "Basalt", "Cobalt", "Delta"}

var scaleKinds = []string{"research", "build", "review", "fix", "review", "test", "docs", "build"}
var scaleLens = []int{3, 5, 8, 4, 6, 2, 7}

// scaleTasks is the number of tasks of a scale fixture with n lanes: about
// 200 steps in all, and at least two tasks per lane.
func scaleTasks(n int) int { return max(44, 2*n+n/10+2) }

// scaleSpec returns task number i of the scale fixture (it does not depend
// on the number of lanes, so a task document opened from any scale matches).
func scaleSpec(i int, lane string) taskSpec {
	t := scaleTask(i, lane)
	scaleLife(&t, i)
	if t.mission && t.state == "planned" {
		t.state = "active"
	}
	return t
}

// scaleTask is what task i asks for and how it is tied to the others.
func scaleTask(i int, lane string) taskSpec {
	id := fmt.Sprintf("T-%d", scaleTask0+i)
	t := taskSpec{id: id, title: fmt.Sprintf("Synthetic task %d of the scale fixture", i), lane: lane, project: fmt.Sprintf("proj-%02d", i%17),
		prio: []string{"routine", "important", "urgent"}[i%3], effort: []string{"small", "medium", "large"}[i%3],
		owner:  fmt.Sprintf("This is synthetic task %d: it only exists to load the canvas.", i),
		dm:     []dm{{"The first thing is done", true, "evidence: log line 12"}, {"The second thing is done", i%2 == 0, "evidence: test report"}},
		checks: []string{"make test"}, plan: []string{"Do the first thing", "Do the second thing"}, created: 20000 + i*37}
	t.reason = map[string]string{"routine": "routine: hygiene", "important": "advances outcome: the synthetic outcome " + strconv.Itoa(i%5), "urgent": "urgent trigger: synthetic alarm"}[t.prio]
	if i%11 == 0 {
		t.mission = true
		t.lane = "Orchestrator"
	}
	if i%11 == 1 || i%11 == 2 {
		t.parent = fmt.Sprintf("T-%d", scaleTask0+i-i%11)
	}
	if i%3 == 0 && i >= 3 {
		t.after = []string{fmt.Sprintf("T-%d", scaleTask0+i-3)}
	}
	return t
}

// scaleStep is job k of task i.
func scaleStep(i, k int, status string) stepSpec {
	kind := scaleKinds[k%len(scaleKinds)]
	agent, model := cl, "sonnet"
	switch kind {
	case "review":
		agent, model = cx, "gpt-large"
	case "test":
		agent, model = sh, ""
	}
	st := stepSpec{job: fmt.Sprintf("J-%d", scaleJob0+i*12+k), kind: kind, agent: agent, model: model, status: status, dur: 120 + (i*53+k*97)%900, note: "synthetic " + kind}
	if status == "running" {
		st.beat = 5 + k
	}
	return st
}

// scaleLife gives task i its state and the jobs that led there: a sixth each
// running, done, waiting, planned (no jobs yet), needing the owner and running
// after a death.
func scaleLife(t *taskSpec, i int) {
	n := scaleLens[i%len(scaleLens)]
	switch i % 6 {
	case 3:
		t.state = "planned"
		return
	case 0, 5:
		scaleRunning(t, i, n)
		return
	case 1:
		t.state, t.idle = "done", 3600+i*120
		t.noReview = "synthetic"
	case 2:
		t.state, t.idle = "waiting", 900+i*10
		t.wait = &waitSpec{kind: "third-party", detail: "waiting for a synthetic CI run", wake: "event: ci-finished", watch: "gh-pr:example/synthetic#" + strconv.Itoa(i) + ":checks", ago: 900 + i*10}
	case 4:
		t.state, t.idle = "needs_owner", 600+i*7
		t.needs = &needsSpec{question: fmt.Sprintf("Synthetic question %d: which way?", i), options: []string{"Left", "Right"}, recommendation: "Left", reason: "unspecified", about: "synthetic", ago: 600 + i*7}
	}
	for k := range n {
		t.steps = append(t.steps, scaleStep(i, k, "succeeded"))
	}
}

// scaleRunning gives task i its n jobs, the last one still running.
func scaleRunning(t *taskSpec, i, n int) {
	t.state = "active"
	for k := range n {
		st := "succeeded"
		if k == n-1 {
			st = "running"
		}
		t.steps = append(t.steps, scaleStep(i, k, st))
	}
	if i%6 == 5 && n > 2 {
		t.steps[1].status, t.steps[1].cause, t.steps[1].class = "died", "killed by signal 9", "killed"
	}
	if n > 4 && i%2 == 0 {
		t.steps[n-1] = t.steps[n-1].P()
	}
}

func scaleData(now time.Time, lanes int) *demoData {
	ls := []laneSpec{{name: "Orchestrator", kind: "orchestrator", pending: 1, passes: 1}}
	for k := 0; k < lanes; k++ {
		ls = append(ls, laneSpec{name: scaleNames[k], kind: "coordinator", projects: []string{fmt.Sprintf("proj-%02d", k%17)}})
	}
	var specs []taskSpec
	for i := 0; i < scaleTasks(lanes); i++ {
		lane := scaleNames[i%lanes]
		specs = append(specs, scaleSpec(i, lane))
	}
	return newDemoData(now, ls, specs, 9000)
}
