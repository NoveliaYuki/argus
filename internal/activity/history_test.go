package activity

import (
	"testing"
	"time"

	"agentmonitor/internal/model"
)

var histBase = time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)

func histEvent(id string, minutes int, bot string, teams ...string) model.Event {
	return model.Event{ID: id, Time: histBase.Add(time.Duration(minutes) * time.Minute), Kind: model.KindMail, Bot: bot, Teams: teams, Text: id}
}

func TestHistoryHasGetAndOldest(t *testing.T) {
	h := NewHistory(10, 5)
	if !h.Oldest().IsZero() {
		t.Fatal("an empty history has no oldest time")
	}
	h.Add(histEvent("b", 5, "lead", "t1"))
	h.Add(histEvent("a", 1, "lead", "t1"))
	if !h.Has("a") || h.Has("zzz") {
		t.Fatal("Has must find held ids only")
	}
	if got := h.Oldest(); !got.Equal(histBase.Add(time.Minute)) {
		t.Fatalf("oldest = %v", got)
	}
	e, ok := h.Get("b")
	if !ok || e.Text != "b" {
		t.Fatalf("Get(b) = %+v, %v", e, ok)
	}
	if _, ok := h.Get("missing"); ok {
		t.Fatal("Get must not invent an event")
	}
}

func TestHistoryGetFindsEventKeptOnlyForItsTeam(t *testing.T) {
	// The overall list keeps 2; the team list of "quiet" keeps its own
	// older event after busy events pushed it out of the overall list.
	h := NewHistory(2, 5)
	h.Add(histEvent("old", 1, "q", "quiet"))
	h.Add(histEvent("n1", 10, "b", "busy"))
	h.Add(histEvent("n2", 11, "b", "busy"))
	h.Add(histEvent("n3", 12, "b", "busy"))
	if e, ok := h.Get("old"); !ok || e.ID != "old" {
		t.Fatalf("a quiet team's event must stay reachable: %+v %v", e, ok)
	}
	if !h.Has("old") {
		t.Fatal("Has must look in the team lists")
	}
	if got := h.Oldest(); !got.Equal(histBase.Add(11 * time.Minute)) {
		t.Fatalf("Oldest looks at the overall list only, got %v", got)
	}
}

func TestHistoryRemove(t *testing.T) {
	h := NewHistory(10, 5)
	h.Add(histEvent("a", 1, "lead", "t1", "t2"))
	h.Add(histEvent("b", 2, "lead", "t1"))
	if !h.Remove("a") {
		t.Fatal("Remove must report the event it held")
	}
	if h.Has("a") {
		t.Fatal("the event must be gone from every list")
	}
	if h.Remove("a") {
		t.Fatal("removing twice must report nothing held")
	}
	if h.Len() != 1 {
		t.Fatalf("len = %d, want 1", h.Len())
	}
}

func TestHistoryReplace(t *testing.T) {
	h := NewHistory(10, 5)
	first := histEvent("day", 1, "lead", "t1")
	if !h.Replace(first) {
		t.Fatal("replacing an event the history does not hold adds it")
	}
	if h.Replace(first) {
		t.Fatal("the same event again changes nothing")
	}
	newer := first
	newer.Text = "counted on"
	newer.Time = histBase.Add(30 * time.Minute)
	if !h.Replace(newer) {
		t.Fatal("a changed event must be reported")
	}
	if h.Len() != 1 {
		t.Fatalf("the old version must be gone, len = %d", h.Len())
	}
	got, _ := h.Get("day")
	if got.Text != "counted on" || !got.Time.Equal(newer.Time) {
		t.Fatalf("kept the wrong version: %+v", got)
	}
	// A new subject alone is a change too.
	subj := newer
	subj.Subject = "why"
	if !h.Replace(subj) {
		t.Fatal("a new subject is a change")
	}
}

func TestHistoryNewestOf(t *testing.T) {
	h := NewHistory(10, 5)
	if !h.NewestOf("lead", "").IsZero() {
		t.Fatal("no events, no time")
	}
	h.Add(histEvent("a", 1, "lead", "t1"))
	to := histEvent("b", 5, "other", "t1")
	to.To = []string{"x", "lead"}
	h.Add(to)
	last := histEvent("c", 9, "lead", "t1")
	last.Kind = model.KindReport
	h.Add(last)
	h.Add(histEvent("d", 20, "unrelated", "t1"))

	if got := h.NewestOf("lead", ""); !got.Equal(histBase.Add(9 * time.Minute)) {
		t.Fatalf("newest of lead = %v", got)
	}
	if got := h.NewestOf("lead", model.KindReport); !got.Equal(histBase.Add(5 * time.Minute)) {
		t.Fatalf("an excepted kind must be skipped, and a receiver counts: %v", got)
	}
	if !h.NewestOf("nobody", "").IsZero() {
		t.Fatal("a bot in no event has no time")
	}
}

func TestHistoryRetainDropsRemovedTeams(t *testing.T) {
	h := NewHistory(1, 5)
	h.Add(histEvent("gone", 1, "a", "removed"))
	h.Add(histEvent("kept", 2, "a", "stays"))
	h.Add(histEvent("loose", 3, "a"))
	h.Retain([]string{"stays"})
	if h.Has("gone") {
		t.Fatal("an event only a removed team kept must be dropped")
	}
	if !h.Has("kept") {
		t.Fatal("a team still configured keeps its events")
	}
}

func TestRoundAndHelperSentences(t *testing.T) {
	cases := []struct{ got, want string }{
		{HelperFinished("Keeper", 1), "Keeper's helper finished"},
		{HelperFinished("Keeper", 3), "Keeper's 3 helpers finished"},
		{FinishedRound("Keeper"), "Keeper finished its round"},
		{RoundFailed("Keeper", "patrol"), "Keeper's patrol failed"},
		{RoundFailed("Keeper", "  "), "Keeper's round failed"},
		{ChecksSummary("Compass", 1), "Compass checked once, nothing to do"},
		{ChecksSummary("Compass", 2), "Compass checked twice, nothing to do"},
		{ChecksSummary("Compass", 38), "Compass checked 38 times, nothing to do"},
		{LastActive("Keeper"), "Keeper was last active"},
	}
	for _, c := range cases {
		if c.got != c.want {
			t.Errorf("got %q, want %q", c.got, c.want)
		}
	}
}
