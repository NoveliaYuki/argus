package demoteam

import (
	"fmt"
	"slices"
	"time"
)

// SavedWeeks is how many past weeks the demo's reports hold.
const SavedWeeks = 5

func ran(id, task, kind, agent string) Job {
	return Job{ID: id, Task: task, Kind: kind, Agent: agent, Status: "succeeded"}
}

func ended(id, task, agent, status, cause, class string) Job {
	return Job{ID: id, Task: task, Kind: "build", Agent: agent, Status: status, Cause: cause, Class: class}
}

// ago is the job as one that ended d before now.
func (j Job) ago(d time.Duration) Job {
	j.Ago = d
	return j
}

// on is the job as one of a saved week that ended on the day of it and hour.
func (j Job) on(day, hour int) Job {
	j.day, j.hour = day, hour
	return j
}

// EndedAt is when the job ended. One that names no time ended half an hour
// before its task was done.
func (j Job) EndedAt(now time.Time) time.Time {
	switch {
	case j.Ago > 0:
		return now.UTC().Truncate(time.Second).Add(-j.Ago)
	case j.hour > 0:
		return WeekStart(now, j.back).AddDate(0, 0, j.day).Add(time.Duration(j.hour) * time.Hour)
	}
	return Find(j.Task).DoneAt(now).Add(-30 * time.Minute)
}

// The deaths of the last days, the newest first and the last one older than
// the week that System counts. Each task here was closed after its job ended.
var deaths = []Job{
	ended("J-218", "T-43", "claude", "failed", "agent exited without a result", "model").ago(50 * time.Minute),
	ended("J-212", "T-42", "claude", "died", "time budget exceeded (45 min)", "env").ago(3*time.Hour + 40*time.Minute),
	ended("J-209", "T-36", "codex", "died", "killed by signal 9", "env").ago(9 * time.Hour),
	ended("J-204", "T-36", "claude", "failed", "blocked by the guard: the command needs the owner", "tool").ago(27 * time.Hour),
	ended("J-201", "T-35", "claude", "died", "Not logged in · Please run /login", "env").ago(51 * time.Hour),
	ended("J-99", "T-34", "shell", "died", "exit 1: test run timeout", "grader").ago(57 * time.Hour),
	ended("J-92", "T-33", "claude", "failed", "agent exited without a result", "model").ago(76 * time.Hour),
	ended("J-89", "T-32", "claude", "died", "supervisor gone; last note: running the checks", "env").ago(97 * time.Hour),
	ended("J-86", "T-31", "claude", "failed", "permission refused for the git push", "tool").ago(111 * time.Hour),
	ended("J-81", "T-30", "claude", "failed", "agent exited without a result", "model").ago(126 * time.Hour),
	ended("J-77", "T-29", "claude", "died", "rate limit: usage limit reached", "env").ago(146 * time.Hour),
	ended("J-73", "T-28", "shell", "died", "no cause recorded", "unknown").ago(154 * time.Hour),
	ended("J-70", "T-27", "claude", "died", "killed by signal 15", "env").ago(164 * time.Hour),
	ended("J-66", "T-26", "claude", "died", "too old to count", "env").ago(217 * time.Hour),
}

// Jobs that ended well: those of this week's usage that did not die, those
// that memory notes name as their source, which ended when the note was
// written, and that of a task whose tokens Usage ranks.
var others = []Job{
	ran("J-217", "T-42", "docs", "claude").ago(3*time.Hour + 10*time.Minute),
	ran("J-215", "T-36", "build", "claude").ago(8*time.Hour + 30*time.Minute),
	ran("J-221", "T-12", "build", "claude"),
	ran("J-210", "T-42", "docs", "claude").ago(26 * time.Hour),
	ran("J-205", "T-20", "test", "shell").ago(18 * 24 * time.Hour),
	ran("J-203", "T-36", "test", "shell").ago(50 * time.Hour),
	ran("J-63", "T-50", "build", "claude"),
}

// Deaths are the jobs of the last days that died or failed, the newest first.
func Deaths() []Job { return slices.Clone(deaths) }

// WeekTasks is how many tasks each saved week closed.
const WeekTasks = 5

// WeekTask is the task in place i of the saved week that ended back weeks
// before the last one, in the order they were done.
func WeekTask(back, i int) string {
	for _, t := range tasks {
		if t.Week == back+1 && t.Day == i+1 {
			return t.ID
		}
	}
	return ""
}

// WeekJob is the job in place i of that week: three that used the most, then
// four that died or failed.
func WeekJob(back, i int) string { return fmt.Sprintf("J-%d", 62-back*12-i) }

// The jobs of a saved week by their place, as WeekJob numbers them: the task's
// place, what the job did and how and when it ended, each before its task was
// done.
var weekJobs = []struct {
	task int
	job  Job
}{
	{0, ran("", "", "build", "claude").on(1, 11)},
	{1, ran("", "", "build", "claude").on(2, 11)},
	{2, ran("", "", "build", "claude").on(3, 11)},
	{3, ended("", "", "claude", "died", "time budget exceeded (45 min)", "env").on(2, 8)},
	{3, ended("", "", "claude", "failed", "agent exited without a result", "model").on(3, 9)},
	{4, ended("", "", "shell", "failed", "permission refused for the git push", "tool").on(3, 13)},
	{4, ended("", "", "shell", "died", "no cause recorded", "unknown").on(3, 16)},
}

// Jobs are the jobs of the past tasks.
func Jobs() []Job {
	all := slices.Concat(deaths, others)
	for back := range SavedWeeks {
		for i, w := range weekJobs {
			j := w.job
			j.ID, j.Task, j.back = WeekJob(back, i), WeekTask(back, w.task), back
			all = append(all, j)
		}
	}
	return all
}

// FindJob returns the job with the id; the zero Job for one the list lacks.
func FindJob(id string) Job {
	for _, j := range Jobs() {
		if j.ID == id {
			return j
		}
	}
	return Job{}
}
