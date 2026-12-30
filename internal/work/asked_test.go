package work

import (
	"encoding/json"
	"testing"
)

func TestAQuestionOfTheDiagramHasTheFeedReadOnce(t *testing.T) {
	s := New(Options{Command: []string{"no-such-command"}})
	s.snap = map[string]json.RawMessage{"needs_owner": json.RawMessage(`[{"task":"T-1","question":"Left?"},{"task":"T-1","question":"Up?"}]`)}
	read := func(lanes string) bool {
		s.force.Store(false)
		s.Asked(json.RawMessage(lanes))
		return s.force.Load()
	}
	if read(`[{"tasks":[{"task":"T-1","needs_owner":{"question":"Up?"}},{"task":"T-2","needs_owner":null},"a line"]}]`) {
		t.Error("read again for a question the feed lists")
	}
	lanes := `[{"tasks":[{"task":"T-2","needs_owner":{"question":"Down?"}}]}]`
	if !read(lanes) {
		t.Error("a new question of the diagram did not have the feed read")
	}
	if read(lanes) {
		t.Error("read again for the same question")
	}
	if read(`{"not":"lanes"}`) {
		t.Error("read for lanes of another shape")
	}
}

// The same words asked again have the feed read again, whether the feed lists
// the older asking or none; so has a question of the feed that the diagram held
// and holds no more, but not one it never held.
func TestAQuestionAskedAgainOrGoneHasTheFeedRead(t *testing.T) {
	s := New(Options{Command: []string{"no-such-command"}})
	listed := func(since string) {
		s.snap = map[string]json.RawMessage{"needs_owner": json.RawMessage(`[{"task":"T-1","question":"Left?","since":"` + since + `"},{"task":"T-1","question":"Up?"}]`)}
	}
	listed("2026-01-10T10:00:00Z")
	asks := func(since string) string {
		return `[{"tasks":[{"task":"T-1","needs_owner":{"question":"Left?","since":"` + since + `"}}]}]`
	}
	none := `[{"tasks":[{"task":"T-1","needs_owner":null}]}]`
	read := func(lanes string) bool {
		s.force.Store(false)
		s.Asked(json.RawMessage(lanes))
		return s.force.Load()
	}
	for i, c := range []struct {
		lanes string
		read  bool
	}{
		{asks("2026-01-10T10:00:00Z"), false},
		// Asked again while the feed still lists the older asking.
		{asks("2026-01-10T11:00:00Z"), true},
		{asks("2026-01-10T11:00:00Z"), false},
		{asks("2026-01-10T10:00:00Z"), false},
		// Answered elsewhere: the feed lists what the diagram holds no more.
		{none, true},
		{none, false},
		{`{"not":"lanes"}`, false},
	} {
		if got := read(c.lanes); got != c.read {
			t.Errorf("%d %s: read again %v, want %v", i, c.lanes, got, c.read)
		}
	}
	// The feed dropped the words, and the task asks them once more.
	s.snap = nil
	if !read(asks("2026-01-10T12:00:00Z")) || read(asks("2026-01-10T12:00:00Z")) || !read(asks("2026-01-10T13:00:00Z")) {
		t.Error("the same words asked again did not each have the feed read once")
	}
}
