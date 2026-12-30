package v3

import (
	"slices"
	"time"

	"agentmonitor/internal/demoteam"
)

// fromTeam fills in what the team's one list says of each task.
func fromTeam(specs []taskSpec) []taskSpec {
	for i := range specs {
		t := demoteam.Find(specs[i].id)
		specs[i].title, specs[i].lane, specs[i].project, specs[i].state = t.Title, t.Coordinator, t.Project, t.State
		if t.DoneAgo > 0 {
			specs[i].idle = t.DoneAgo
		}
		specs[i].created = max(specs[i].created, int(t.Opened()/time.Second))
	}
	return specs
}

// pastSpecs are the finished tasks that the picture no longer shows, each with
// its jobs: what Usage, System and Memory name of earlier days.
func pastSpecs(now time.Time) []taskSpec {
	steps := map[string][]stepSpec{}
	for _, j := range demoteam.Jobs() {
		model := map[string]string{cl: "sonnet", cx: "gpt-large"}[j.Agent]
		st := stepSpec{job: j.ID, kind: j.Kind, agent: j.Agent, model: model, status: j.Status, dur: 240, cause: j.Cause, class: j.Class, end: j.EndedAt(now)}
		steps[j.Task] = append(steps[j.Task], st)
	}
	var specs []taskSpec
	for _, t := range demoteam.Tasks() {
		if !t.Past {
			continue
		}
		slices.SortStableFunc(steps[t.ID], func(a, b stepSpec) int { return a.end.Compare(b.end) })
		ago := int(now.Sub(t.DoneAt(now)) / time.Second)
		met := []dm{{t.Title, true, "checked when the task was closed"}}
		if t.NoCriteria {
			met = nil
		}
		specs = append(specs, taskSpec{id: t.ID, prio: "routine", reason: "routine: hygiene", effort: "large",
			owner: t.Title + ".", checks: []string{"make test"}, plan: []string{"Do the work", "Check it"}, dm: met, steps: steps[t.ID],
			idle: ago, created: ago + int(demoteam.RanLead/time.Second), noReview: "an earlier task"})
	}
	return fromTeam(specs)
}

// pastData lays out the past tasks. They are read one at a time and stand in no
// picture.
func pastData(now time.Time) *demoData {
	now = now.UTC().Truncate(time.Second)
	return newDemoData(now, demoLanes, pastSpecs(now), 0)
}
