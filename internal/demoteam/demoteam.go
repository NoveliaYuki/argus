// Package demoteam is the one list of the invented team's tasks and jobs. Every
// source of the demo takes a task's title, coordinator, project, state and
// dates from it, so that an id reads the same wherever it is shown.
package demoteam

import (
	"slices"
	"strings"
	"time"
)

// AskedBefore is how long before the server's start the demo's one question
// was asked.
const AskedBefore = 90 * time.Minute

// RanLead is how long before it was done a past task was opened, unless the
// task says otherwise (see Opened).
const RanLead = 2 * time.Hour

// The coordinators of the demo.
const (
	Orchestrator = "Orchestrator"
	North        = "North"
	Harbor       = "Harbor"
	Quill        = "Quill"
	Ember        = "Ember"
)

// The states of a task.
const (
	Active     = "active"
	Waiting    = "waiting"
	NeedsOwner = "needs_owner"
	Planned    = "planned"
	Done       = "done"
	Cancelled  = "cancelled"
)

// Task is one task of the demo.
type Task struct {
	ID, Title, Coordinator, Project, State string
	// Past is set on a task that is finished and no longer on the Agents page's
	// picture, but has its page.
	Past bool
	// DoneAgo is how long ago a task of the last days was done, in seconds.
	DoneAgo int
	// Week and Day are set instead on a task done in a saved week: Week 1 is the
	// last one, Day counts from its Monday.
	Week, Day int
	// NoCriteria is set on a task that was closed without acceptance criteria.
	NoCriteria bool
}

// openedDays is how many days ago a task was opened that a memory note or a
// saved week speaks of from longer ago than its page would say by itself: two
// days at least before the oldest of them.
var openedDays = map[string]int{
	"T-1": 83, "T-2": 78, "T-3": 81, "T-4": 77, "T-5": 71, "T-6": 75, "T-7": 74, "T-8": 69,
	"T-9": 80, "T-10": 20, "T-11": 67, "T-12": 78, "T-13": 78, "T-14": 63, "T-15": 62, "T-16": 61,
	"T-17": 53, "T-18": 57, "T-19": 55, "T-20": 50, "T-21": 49, "T-22": 48, "T-23": 46, "T-24": 47,
	"T-25": 45, "T-26": 41, "T-27": 40, "T-28": 36, "T-30": 33, "T-32": 25, "T-33": 38, "T-36": 30,
	"T-40": 44, "T-41": 2, "T-42": 12, "T-44": 3,
}

// Opened is how long ago the task was opened, where that is longer than its
// page would say by itself, and zero for the other tasks.
func (t Task) Opened() time.Duration { return time.Duration(openedDays[t.ID]) * 24 * time.Hour }

// DoneAt is when the task was done, the zero time for one that is not.
func (t Task) DoneAt(now time.Time) time.Time {
	switch {
	case t.Week > 0:
		return WeekStart(now, t.Week-1).AddDate(0, 0, t.Day).Add(15 * time.Hour)
	case t.DoneAgo > 0:
		return now.UTC().Truncate(time.Second).Add(-time.Duration(t.DoneAgo) * time.Second)
	}
	return time.Time{}
}

// WeekStart is the Monday, UTC, of the week that ended back weeks before the
// last one; -1 is the running week.
func WeekStart(now time.Time, back int) time.Time {
	now = now.UTC()
	day := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	return day.AddDate(0, 0, -(int(day.Weekday())+6)%7-7*(back+1))
}

// Job is a job of a past task. The jobs of the other tasks are the steps of the
// Agents demo.
type Job struct {
	ID, Task, Kind, Agent, Status, Cause, Class string
	// Ago is how long ago a job of the last days ended.
	Ago time.Duration
	// back, day and hour say when a job of a saved week ended.
	back, day, hour int
}

// The causes of death that have a repair task, and that task.
var repairs = map[string]string{"agent exited without a result": "T-24", "time budget exceeded": "T-22"}

// Repair is the task that repairs the cause, empty where none does. A cause may
// say more after its name, in brackets.
func Repair(cause string) string {
	name, _, _ := strings.Cut(cause, " (")
	return repairs[name]
}

const (
	hour = 3600
	day  = 24 * hour
)

func past(id, coordinator, project, title string, ago int) Task {
	return Task{ID: id, Title: title, Coordinator: coordinator, Project: project, State: Done, Past: true, DoneAgo: ago}
}

func saved(id, coordinator, project, title string, week, day int) Task {
	return Task{ID: id, Title: title, Coordinator: coordinator, Project: project, State: Done, Past: true, Week: week, Day: day}
}

// done is a task of the Agents demo that was finished ago seconds ago.
func done(id, coordinator, project, title string, ago int) Task {
	return Task{ID: id, Title: title, Coordinator: coordinator, Project: project, State: Done, DoneAgo: ago}
}

func live(id, coordinator, project, state, title string) Task {
	return Task{ID: id, Title: title, Coordinator: coordinator, Project: project, State: state}
}

var tasks = []Task{
	saved("T-1", Orchestrator, "planning", "Set the first weekly budget", 5, 1),
	saved("T-2", Harbor, "harbor-docs", "Write down the task file and run folder formats", 5, 3),
	saved("T-3", Orchestrator, "planning", "Set the team's first rules", 5, 2),
	saved("T-4", Quill, "quill-cli", "Make an experiment card template", 5, 4),
	saved("T-5", Harbor, "ledger", "Start every command from an argument list", 4, 1),
	saved("T-6", Quill, "quill-cli", "Compare reviews across model families", 5, 5),
	saved("T-7", Orchestrator, "planning", "Ask another model family to review", 4, 2),
	saved("T-8", Orchestrator, "planning", "Write the checks before the code", 4, 3),
	saved("T-9", Orchestrator, "platform", "Split the account work", 3, 3),
	saved("T-10", Orchestrator, "platform", "Check the new usage report against the ledger", 1, 4),
	saved("T-11", Orchestrator, "planning", "Say what makes a task urgent", 4, 4),
	saved("T-12", North, "atlas-web", "Build the account settings page", 1, 5),
	saved("T-13", Harbor, "ledger", "Move the account pages of the ledger", 1, 3),
	saved("T-14", Orchestrator, "planning", "Alert when the weekly budget runs low", 4, 5),
	saved("T-15", Harbor, "ledger", "Cap the tokens of large tasks", 3, 1),
	saved("T-16", Quill, "quill-cli", "Keep the worker logs readable", 3, 2),
	saved("T-17", Quill, "quill-cli", "Write the glossary of the work system", 2, 1),
	saved("T-18", Harbor, "harbor-docs", "Test the tools with a fake executable", 3, 4),
	saved("T-19", North, "atlas-web", "Clear stale locks from the test queue", 3, 5),
	saved("T-20", Harbor, "harbor-docs", "Write the release checklist", 1, 1),
	saved("T-21", Orchestrator, "platform", "Stop workers merging their own branches", 2, 3),
	saved("T-22", Harbor, "ledger", "Cut fresh input on long reviews", 2, 4),
	saved("T-23", Harbor, "ledger", "Warn before the disk is full", 2, 5),
	saved("T-24", North, "atlas-web", "Retry a failed job once", 2, 2),
	saved("T-25", North, "atlas-web", "Remove fixed sleeps from the tests", 1, 2),
	past("T-26", North, "docs-site", "Study why plans fail", 9*day),
	past("T-27", Quill, "quill-cli", "Cap the retry attempts", 6*day),
	past("T-28", North, "atlas-web", "Freeze merges before a release", 6*day),
	past("T-29", Harbor, "ledger", "Map tile cache", 5*day),
	past("T-30", Quill, "mobile-app", "Scrub the log lines that workers see", 5*day),
	past("T-31", Harbor, "ledger", "Export of receipts", 4*day),
	past("T-32", North, "atlas-web", "Start reviews as soon as a build ends", 4*day),
	past("T-33", North, "atlas-web", "Add more budget alert marks", 3*day),
	past("T-34", Quill, "mobile-app", "Order page layout", 2*day),
	past("T-35", North, "atlas-web", "Retry rules for uploads", 2*day),
	past("T-36", Harbor, "ledger", "Let routine tasks close on a provisional review", 8*hour),
	done("T-37", Quill, "mobile-app", "Crash when the list is empty", 3000),
	done("T-38", Harbor, "ledger", "Fix the rounding of part payments", 18000),
	done("T-39", North, "docs-site", "Explain the retry rules in the handbook", 30000),
	done("T-40", North, "atlas-web", "Speed up the search index build", 10800),
	live("T-41", North, "atlas-web", NeedsOwner, "Pick the payment provider for checkout"),
	past("T-42", Quill, "mobile-app", "Plain words on the owner's pages", 3*hour),
	{ID: "T-43", Title: "Release notes page", Coordinator: North, Project: "docs-site", State: Done, Past: true, DoneAgo: 40 * 60, NoCriteria: true},
	live("T-44", North, "docs-site", Waiting, "Publish the 2.4 release notes"),
	live("T-45", North, "atlas-web", Cancelled, "Try a second search backend"),
	live("T-46", Harbor, "ledger", Waiting, "Generate the quarterly figures"),
	live("T-47", Harbor, "ledger", Active, "Retire the old invoice export"),
	live("T-48", Harbor, "harbor-docs", Waiting, "Check the backups restore"),
	live("T-49", North, "atlas-web", Active, "Move the image cache to the new store"),
	past("T-50", Harbor, "ledger", "Sort the statement lines by date", 12*day),
	live("T-52", North, "atlas-web", Active, "Add retry with back-off to the export job"),
	live("T-53", North, "atlas-web", Active, "Rename the public API prefix"),
	live("T-55", North, "atlas-web", Active, "Login page test fails one run in five"),
	live("T-56", Harbor, "ledger", Active, "Import the bank statements in the new format"),
	live("T-57", Harbor, "ledger", Active, "Reconcile the monthly balance report"),
	live("T-59", Quill, "mobile-app", Active, "Offline mode for the reading list"),
	live("T-62", North, "docs-site", Planned, "Add a dark mode to the docs site"),
	live("T-63", North, "docs-site", Planned, "Tidy the changelog format"),
	live("T-64", Harbor, "ledger", Planned, "Add a tax category column"),
	live("T-65", Quill, "mobile-app", Planned, "Share a reading list by link"),
	live("T-66", Quill, "mobile-app", Planned, "Update the app icon"),
	live("T-67", Quill, "quill-cli", Active, "Add a --json flag to the quill CLI"),
	live("T-70", Orchestrator, "release", Active, "Ship the 2.5 release notes"),
	live("T-71", Orchestrator, "handbook", Active, "Refresh every project's handbook"),
	live("T-72", Orchestrator, "platform", Active, "Move the platform to the new storage"),
	live("T-73", Orchestrator, "planning", Active, "Choose the outcomes for next quarter"),
	done("T-74", Orchestrator, "platform", "Retire the v0 API", 18000),
	live("T-80", Ember, "status-page", Active, "Roll out the status page"),
	live("T-81", Ember, "infra-kit", Active, "Move the alerts to the new store"),
	live("T-82", Ember, "infra-kit", Planned, "Rotate the service certificates"),
	done("T-83", Ember, "infra-kit", "Prune old build artefacts", 42000),
	live("T-84", Ember, "status-page", Waiting, "Weekly check that the alerts reach the phone"),
	live("T-99", Ember, "status-page", Planned, "Renderer test task: unsafe markup (demo)"),
}

// Tasks are all the tasks of the demo, by their number.
func Tasks() []Task { return slices.Clone(tasks) }

// Find returns the task with the id; the zero Task for one the list lacks.
func Find(id string) Task {
	for _, t := range tasks {
		if t.ID == id {
			return t
		}
	}
	return Task{}
}

// Titles are the titles of the tasks with the ids.
func Titles(ids ...string) map[string]string {
	titles := make(map[string]string, len(ids))
	for _, id := range ids {
		titles[id] = Find(id).Title
	}
	return titles
}
