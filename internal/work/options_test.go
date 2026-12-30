package work

import "testing"

// The questions and their options are written by hand: an entry or an option of
// another kind costs no other question the check of its answer.
func TestAnOptionThatIsNoTextCostsNoOtherItsCheck(t *testing.T) {
	snap, _, err := Parse([]byte(`{"schema":1,"needs_owner":["a line",{"task":7,"options":["x"]},` +
		`{"task":"T-1","options":["yes",2,2.50,true,null,["x"],{"a":1},""]},{"task":"T-2","options":["go",1e21,1e-7,-0]},{"task":"T-3","options":"wait"}]}`))
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{snap: snap}
	for _, c := range []struct {
		task, option string
		taken        bool
	}{
		{"T-1", "yes", true}, {"T-1", "2", true}, {"T-1", "2.5", true}, {"T-1", "true", true},
		{"T-1", "no", false}, {"T-1", "x", false}, {"T-2", "go", true}, {"T-2", "no", false},
		// spelled as the page spells them
		{"T-2", "1e+21", true}, {"T-2", "1e-7", true}, {"T-2", "0", true},
		{"T-3", "wait", false}, {"T-4", "anything", false}, {"T-4", "", true},
	} {
		if got := s.offers(Answer{Task: c.task, Option: c.option}); got != c.taken {
			t.Errorf("%s offers %q: %v, want %v", c.task, c.option, got, c.taken)
		}
	}
}
