package main

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
)

// named are the ids in every string and key that v holds.
func named(v any) []string {
	var ids []string
	switch v := v.(type) {
	case string:
		return storyIDs(v)
	case []any:
		for _, x := range v {
			ids = append(ids, named(x)...)
		}
	case map[string]any:
		for k, x := range v {
			ids = append(ids, named(k)...)
			ids = append(ids, named(x)...)
		}
	}
	return ids
}

// opened is when the task of the id was opened; a job stands for its task.
func (s *story) opened(id, where string) (task string, at time.Time) {
	p := s.page(id, where)
	if p != nil && id[0] == 'J' {
		id, _ = p["task"].(string)
		p = s.page(id, where)
	}
	if p == nil {
		return id, time.Time{}
	}
	at, err := time.Parse(time.RFC3339, fmt.Sprint(p["since"]))
	if err != nil {
		s.t.Errorf("%s: the page of %s does not say when it was opened", where, id)
	}
	return id, at
}

// noteDate checks that every task a note names, itself or by a job, was open on
// the note's day. The note's kind and source make no difference.
func (s *story) noteDate(note map[string]any) {
	date, _ := note["date"].(string)
	day, err := time.Parse(time.DateOnly, date)
	if err != nil {
		s.t.Errorf("memory %q: the date is %q", note["title"], date)
		return
	}
	ids := named([]any{note["title"], note["body"], note["task"], note["source"]})
	slices.Sort(ids)
	for _, id := range slices.Compact(ids) {
		if task, at := s.opened(id, "memory"); at.Truncate(24 * time.Hour).After(day) {
			s.t.Errorf("memory %q: written %s, it names %s, opened %s", note["title"], date, task, at.Format(time.DateOnly))
		}
	}
}

// weekDates checks that every task a saved week names, as done, ranked, by a job
// or as a repair task, was open when the week was saved.
func (s *story) weekDates(week map[string]any) {
	key, _ := week["week"].(string)
	saved, err := time.Parse(time.RFC3339, fmt.Sprint(week["saved_at"]))
	if err != nil {
		s.t.Errorf("week %s: saved at %v", key, week["saved_at"])
		return
	}
	ids := named(week)
	slices.Sort(ids)
	for _, id := range slices.Compact(ids) {
		if task, at := s.opened(id, "week "+key); at.After(saved) {
			s.t.Errorf("week %s: saved %s, it names %s, opened %s", key, saved.Format(time.DateOnly), task, at.Format(time.DateOnly))
		}
	}
}

// Nothing in the demo speaks of a task before the task was opened: no memory
// note and no saved week's report.
func TestDemoNamesNoTaskBeforeItWasOpened(t *testing.T) {
	isolate(t)
	base, stop := startWith(t)
	defer stop()
	s := &story{t: t, base: base, pages: map[string]map[string]any{}}
	nodes := arrOf(getJSON(t, base+"api/v3/memory/graph")["nodes"])
	for _, n := range nodes {
		s.noteDate(getJSON(t, base+"api/v3/memory/note/"+n.(map[string]any)["id"].(string)))
	}
	weeks := arrOf(getJSON(t, base+"api/v3/reports/weeks")["weeks"])
	for _, w := range weeks {
		s.weekDates(w.(map[string]any))
		key := w.(map[string]any)["week"].(string)
		one, _ := getJSON(t, base+"api/v3/reports/weeks/"+key)["week"].(map[string]any)
		if !strings.HasPrefix(fmt.Sprint(one["week"]), key) {
			t.Errorf("week %s: its own report is of %v", key, one["week"])
		}
		s.weekDates(one)
	}
	if len(nodes) < 50 || len(weeks) != 5 {
		t.Errorf("only %d notes and %d weeks were read", len(nodes), len(weeks))
	}
}
