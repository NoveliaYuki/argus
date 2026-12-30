package main

import (
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"
)

// story walks the demo's answers and holds each against the pages of the tasks
// and jobs that it names.
type story struct {
	t     *testing.T
	base  string
	pages map[string]map[string]any // by id; nil where there is none
	// repairs is the repair task that the answers name for each cause.
	repairs map[string]string
}

var (
	storyID = regexp.MustCompile(`[TJ]-[0-9]+`)
	// Words that stand beside an id's letter in a longer name, a path or a file.
	storyBefore = regexp.MustCompile(`[\w\-/.]$`)
	storyAfter  = regexp.MustCompile(`^([\w\-/]|\.\w)`)
)

// storyIDs are the ids in s that stand alone, as a page links them.
func storyIDs(s string) []string {
	var ids []string
	for _, at := range storyID.FindAllStringIndex(s, -1) {
		if !storyBefore.MatchString(s[:at[0]]) && !storyAfter.MatchString(s[at[1]:]) {
			ids = append(ids, s[at[0]:at[1]])
		}
	}
	return ids
}

// page is what the page of the id is made of, or nil.
func (s *story) page(id, where string) map[string]any {
	if p, seen := s.pages[id]; seen {
		return p
	}
	kind := "task"
	if id[0] == 'J' {
		kind = "job"
	}
	resp, err := http.Get(s.base + "api/v3/" + kind + "/" + id)
	must(s.t, err)
	defer resp.Body.Close()
	b, err := io.ReadAll(resp.Body)
	must(s.t, err)
	var p map[string]any
	if resp.StatusCode == http.StatusOK {
		must(s.t, json.Unmarshal(b, &p))
	} else {
		s.t.Errorf("%s: %s has no page (%d)", where, id, resp.StatusCode)
	}
	s.pages[id] = p
	return p
}

// walk opens every id that v holds, and checks what an object says of one.
func (s *story) walk(where string, v any) {
	switch v := v.(type) {
	case string:
		for _, id := range storyIDs(v) {
			s.page(id, where)
		}
	case []any:
		for _, x := range v {
			s.walk(where, x)
		}
	case map[string]any:
		s.claims(where, v)
		for k, x := range v {
			s.walk(where, k)
			s.walk(where+"."+k, x)
		}
	}
}

// same fails when an answer and the page disagree; an answer that says nothing
// claims nothing.
func (s *story) same(where, id, field string, said, page any) {
	if said == nil || said == "" || said == page {
		return
	}
	s.t.Errorf("%s: %s has %s %q, its page %q", where, id, field, said, page)
}

// near fails when a time of an answer and that of the page are over a minute
// apart; an answer without one claims nothing.
func (s *story) near(where, id, field string, said, page any) {
	if said == nil || said == "" {
		return
	}
	a, errA := time.Parse(time.RFC3339, fmt.Sprint(said))
	b, errB := time.Parse(time.RFC3339, fmt.Sprint(page))
	if errA != nil || errB != nil || a.Sub(b).Abs() > time.Minute {
		s.t.Errorf("%s: %s has %s %v, its page %v", where, id, field, said, page)
	}
}

// repair checks the repair task that is named for a cause: it has a page, it is
// not cancelled, and every answer names the same one for the cause.
func (s *story) repair(where string, v map[string]any) {
	id, _ := v["repair_task"].(string)
	if id == "" {
		return
	}
	cause, _ := v["cause"].(string)
	cause, _, _ = strings.Cut(cause, " (")
	if p := s.page(id, where); p != nil && p["state"] == "cancelled" {
		s.t.Errorf("%s: %q is repaired by %s, which is cancelled", where, cause, id)
	}
	if was := s.repairs[cause]; was != "" && was != id {
		s.t.Errorf("%s: %q is repaired by %s, elsewhere by %s", where, cause, id, was)
	}
	s.repairs[cause] = id
}

// span checks that the jobs of a cause ended between its first and last time.
func (s *story) span(where string, v map[string]any) {
	first, errA := time.Parse(time.RFC3339, fmt.Sprint(v["first"]))
	last, errB := time.Parse(time.RFC3339, fmt.Sprint(v["last"]))
	if errA != nil || errB != nil {
		return
	}
	for _, x := range arrOf(v["jobs"]) {
		id, _ := x.(string)
		if p := s.page(id, where); p != nil {
			at, err := time.Parse(time.RFC3339, fmt.Sprint(p["ended"]))
			if err != nil || at.Before(first.Add(-time.Minute)) || at.After(last.Add(time.Minute)) {
				s.t.Errorf("%s: %s ended at %v, its cause ran from %v to %v", where, id, p["ended"], v["first"], v["last"])
			}
		}
	}
}

// claims checks what an object says of the task or the job it names.
func (s *story) claims(where string, v map[string]any) {
	job, _ := v["job"].(string)
	if task, _ := v["task"].(string); strings.HasPrefix(task, "T-") {
		s.taskClaims(where, task, v, job == "")
	}
	if strings.HasPrefix(job, "J-") {
		s.jobClaims(where, job, v)
	}
	s.repair(where, v)
	s.span(where, v)
	titles, _ := v["titles"].(map[string]any)
	for id, title := range titles {
		if p := s.page(id, where); p != nil {
			s.same(where, id, "title", title, p["title"])
		}
	}
}

// taskClaims checks what v says of a task; its coordinator is the task's own
// unless v is about a job of it.
func (s *story) taskClaims(where, task string, v map[string]any, own bool) {
	p := s.page(task, where)
	if p == nil {
		return
	}
	// A note's title is its own, not its task's.
	if !strings.HasPrefix(where, "v3/memory/") {
		s.same(where, task, "title", v["title"], p["title"])
	}
	if own {
		s.same(where, task, "coordinator", v["coordinator"], p["coordinator"])
	}
	// A cancelled task has the day it was closed too.
	if done, _ := v["done_at"].(string); done != "" && p["state"] != "cancelled" {
		s.same(where, task, "state", "done", p["state"])
	}
	s.near(where, task, "done_at", v["done_at"], p["done_at"])
}

func (s *story) jobClaims(where, job string, v map[string]any) {
	p := s.page(job, where)
	if p == nil {
		return
	}
	for _, f := range []string{"task", "coordinator", "cause", "agent"} {
		s.same(where, job, f, v[f], p[f])
	}
	// System calls a cause of an unknown class "other".
	if v["cause_class"] != "other" || p["cause_class"] != "unknown" {
		s.same(where, job, "cause_class", v["cause_class"], p["cause_class"])
	}
	s.same(where, job, "status", v["status"], p["status"])
	s.near(where, job, "ended_at", v["ended_at"], p["ended"])
}

// states checks the state that a place of an answer puts a task or a job in.
func (s *story) states(where string, list any, state string) {
	for _, x := range arrOf(list) {
		m := x.(map[string]any)
		id, _ := m["task"].(string)
		p := s.page(id, where)
		if p == nil {
			continue
		}
		got, _ := p["state"].(string)
		if p["stalled"] == true {
			got = "stalled"
		}
		s.same(where, id, "state", state, got)
	}
}

func arrOf(v any) []any { a, _ := v.([]any); return a }

// What the log says of the id it names, by the words after it.
var storyLines = []struct{ words, field, want string }{
	{" asks:", "state", "needs_owner"},
	{" is done:", "state", "done"},
	{" died (", "status", "died"},
	{" failed (", "status", "failed"},
	{" review is now Stale", "badge", "STALE"},
	{" has no running worker", "stalled", "true"},
}

func (s *story) log(system map[string]any) {
	for _, x := range arrOf(system["notifications"]) {
		text, _ := x.(map[string]any)["text"].(string)
		ts := x.(map[string]any)["ts"]
		for _, l := range storyLines {
			id, _, found := strings.Cut(text, l.words)
			if !found || !storyID.MatchString(id) {
				continue
			}
			p := s.page(id, "log")
			if p == nil {
				continue
			}
			got, _ := p[l.field].(string)
			switch l.field {
			case "badge":
				r, _ := p["review"].(map[string]any)
				got, _ = r["badge"].(string)
			case "stalled":
				got = map[any]string{true: "true", false: "false"}[p["stalled"]]
			}
			s.same("log "+text, id, l.field, l.want, got)
			switch l.want {
			case "done":
				s.near("log "+text, id, "done_at", ts, p["done_at"])
			case "died", "failed":
				s.near("log "+text, id, "ended_at", ts, p["ended"])
			}
		}
	}
}

// feed checks where the work feed puts each task and job.
func (s *story) feed(work map[string]any) {
	s.states("work.needs_owner", work["needs_owner"], "needs_owner")
	for _, x := range arrOf(work["coordinators"]) {
		c := x.(map[string]any)
		name, _ := c["name"].(string)
		for section, state := range map[string]string{"active": "active", "stalled": "stalled", "waiting": "waiting", "planned": "planned", "done_recent": "done"} {
			s.states("work."+name+"."+section, c[section], state)
			for _, t := range arrOf(c[section]) {
				id, _ := t.(map[string]any)["task"].(string)
				if p := s.page(id, "work"); p != nil {
					s.same("work."+name, id, "coordinator", name, p["coordinator"])
				}
			}
		}
	}
	workers, _ := work["workers"].(map[string]any)
	for _, status := range []string{"running", "queued"} {
		for _, x := range arrOf(workers[status]) {
			id, _ := x.(map[string]any)["job"].(string)
			if p := s.page(id, "work.workers"); p != nil {
				s.same("work.workers", id, "status", status, p["status"])
			}
		}
	}
}

// asked is when the page of the task says its question was asked.
func (s *story) asked(id string) any {
	needs, _ := s.page(id, "waits")["needs_owner"].(map[string]any)
	return needs["since"]
}

// waits checks that every place says the same of when a question was asked.
func (s *story) waits(system, work map[string]any) {
	for _, x := range arrOf(work["needs_owner"]) {
		n := x.(map[string]any)
		id, _ := n["task"].(string)
		s.near("work.needs_owner", id, "since", n["since"], s.asked(id))
	}
	for _, x := range arrOf(system["notifications"]) {
		n := x.(map[string]any)
		if id, _, found := strings.Cut(n["text"].(string), " asks:"); found {
			s.near("log", id, "since", n["ts"], s.asked(id))
		}
	}
}

// findings checks what the daily check finds against the page of each task.
func (s *story) findings(checks map[string]any) {
	c, _ := checks["checks"].(map[string]any)
	for _, x := range arrOf(c["findings"]) {
		f := x.(map[string]any)
		id, _ := f["task"].(string)
		p := s.page(id, "checks")
		if p == nil {
			continue
		}
		switch f["kind"] {
		case "waiting_on_owner":
			s.near("checks", id, "since", f["since"], s.asked(id))
		case "done_without_verified_review":
			s.near("checks", id, "done_at", f["since"], p["done_at"])
		case "no_criteria":
			s.near("checks", id, "since", f["since"], p["since"])
			if total := p["criteria"].(map[string]any)["total"]; total != 0.0 {
				s.t.Errorf("checks: %s has no acceptance criteria, its page %v", id, total)
			}
		case "stalled":
			steps := arrOf(p["steps"])
			s.near("checks", id, "since", f["since"], steps[len(steps)-1].(map[string]any)["ended"])
		case "task_file_unreadable":
			s.t.Errorf("checks: the file of %s does not parse, and its page is whole", id)
		}
	}
}

// notes checks that a note named for a task belongs to its coordinator.
func (s *story) notes(graph map[string]any) {
	for _, x := range arrOf(graph["nodes"]) {
		n := x.(map[string]any)
		title, _ := n["title"].(string)
		id, _ := n["task"].(string)
		if id == "" || !strings.HasPrefix(title, id+" ") && !strings.HasPrefix(title, id+":") {
			continue
		}
		if p := s.page(id, "memory"); p != nil {
			owner, _ := n["owner"].(string)
			if said, _ := p["coordinator"].(string); !strings.EqualFold(owner, said) {
				s.t.Errorf("memory %q: the note is %s's, the task %s's", title, owner, said)
			}
		}
	}
}

// What a note says of the state of a task it names.
var (
	storyWaits  = regexp.MustCompile(`(T-[0-9]+) (?:waits|is waiting)`)
	storyAnswer = regexp.MustCompile(`answer on (T-[0-9]+)`)
)

// noteClaims checks what a note says that can be read: who waits and a review
// that runs.
func (s *story) noteClaims(note map[string]any) {
	title, _ := note["title"].(string)
	body, _ := note["body"].(string)
	said := title + "\n" + body
	for _, m := range storyWaits.FindAllStringSubmatch(said, -1) {
		if p := s.page(m[1], "memory"); p != nil && p["state"] != "waiting" && p["state"] != "needs_owner" {
			s.t.Errorf("memory %q: %s waits, its page says %v", title, m[1], p["state"])
		}
	}
	for _, m := range storyAnswer.FindAllStringSubmatch(said, -1) {
		if p := s.page(m[1], "memory"); p != nil && p["state"] != "needs_owner" {
			s.t.Errorf("memory %q: %s asks the owner, its page says %v", title, m[1], p["state"])
		}
	}
	task, _ := note["task"].(string)
	if task != "" && strings.Contains(body, "Review is running") {
		if p := s.page(task, "memory"); p != nil && p["state"] == "done" {
			s.t.Errorf("memory %q: the review of %s runs, its page says done", title, task)
		}
	}
}

// noteSource checks that a note from a job was written on the day the job
// ended, or the next to it.
func (s *story) noteSource(note map[string]any) {
	title, _ := note["title"].(string)
	source, _ := note["source"].(string)
	if !strings.HasPrefix(source, "J-") {
		return
	}
	if p := s.page(source, "memory"); p != nil {
		date, _ := note["date"].(string)
		day, errA := time.Parse(time.DateOnly, date)
		ended, errB := time.Parse(time.RFC3339, fmt.Sprint(p["ended"]))
		if errA != nil || errB != nil || ended.Truncate(24*time.Hour).Sub(day).Abs() > 24*time.Hour {
			s.t.Errorf("memory %q: written %s from %s, which ended %v", title, date, source, p["ended"])
		}
	}
}

// Every id the demo shows opens a page, and the page says of it what the place
// that shows it says: its title, its coordinator, its state.
func TestDemoTellsOneStory(t *testing.T) {
	isolate(t)
	base, stop := startWith(t)
	defer stop()
	s := &story{t: t, base: base, pages: map[string]map[string]any{}, repairs: map[string]string{}}
	answers := map[string]map[string]any{}
	for _, path := range []string{"work", "v3/pipeline", "v3/usage", "v3/system", "v3/reports/weeks", "v3/reports/failures", "v3/reports/checks", "v3/memory/graph"} {
		answers[path] = getJSON(t, base+"api/"+path)
	}
	weeks := arrOf(answers["v3/reports/weeks"]["weeks"])
	for _, w := range weeks {
		key := w.(map[string]any)["week"].(string)
		answers["v3/reports/weeks/"+key] = getJSON(t, base+"api/v3/reports/weeks/"+key)
	}
	for _, n := range arrOf(answers["v3/memory/graph"]["nodes"]) {
		id := n.(map[string]any)["id"].(string)
		answers["v3/memory/note/"+id] = getJSON(t, base+"api/v3/memory/note/"+id)
	}
	for _, path := range slices.Sorted(maps.Keys(answers)) {
		s.walk(path, answers[path])
	}
	s.log(answers["v3/system"])
	s.feed(answers["work"])
	s.waits(answers["v3/system"], answers["work"])
	s.findings(answers["v3/reports/checks"])
	for path, note := range answers {
		if strings.HasPrefix(path, "v3/memory/note/") {
			s.noteClaims(note)
			s.noteSource(note)
		}
	}
	// The pages name other ids in turn: each of them opens too.
	for _, id := range slices.Sorted(maps.Keys(s.pages)) {
		s.walk("page "+id, any(s.pages[id]))
	}
	s.notes(answers["v3/memory/graph"])
	if len(s.pages) < 100 {
		t.Errorf("only %d ids were seen: the walk missed the answers", len(s.pages))
	}
}
