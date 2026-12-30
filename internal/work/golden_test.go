package work

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

// Every mix of a task, an option and words, several of them wrong twice over,
// keeps its refusal: the first fault found is the one told.
func TestAnswerRefusalsGolden(t *testing.T) {
	tasks := []string{"T-41", "T-42", "T-9999", "t-1", "", "T-41; x"}
	options := []string{"", "  ", "Left", " Left ", "Right", "-x", "a\nb", "a\tb", "\xff", strings.Repeat("o", MaxOptionRunes), strings.Repeat("o", MaxOptionRunes+1), "-" + strings.Repeat("o", MaxOptionRunes)}
	words := []string{"", "  ", "go on", "-rf", "a\nb\tc", "a\x00", "\x7f", "\xff", strings.Repeat("w", MaxWordsRunes), strings.Repeat("w", MaxWordsRunes+1), "-" + strings.Repeat("w", MaxWordsRunes)}
	got := ""
	for _, set := range []struct {
		name string
		o    Options
	}{
		{"a words box", Options{Command: []string{"unused"}, AnswerCommand: []string{"tool", "{task}", "{option}", "{words}"}}},
		{"options only", Options{Command: []string{"unused"}, AnswerCommand: []string{"tool", "{task}", "{option}"}}},
		{"demo", Options{Demo: true}},
		{"off", Options{}},
	} {
		s := New(set.o)
		s.snap = map[string]json.RawMessage{"needs_owner": json.RawMessage(`[{"task":"T-41","options":["Left","Up"]},{"task":"T-42"}]`)}
		h := sha256.New()
		for _, task := range tasks {
			for _, option := range options {
				for _, w := range words {
					a, code, msg := s.check(Answer{Task: task, Option: option, Words: w})
					fmt.Fprintf(h, "%q %q %d %s\n", a.Option, a.Words, code, msg)
				}
			}
		}
		got += fmt.Sprintf("%s %x\n", set.name, h.Sum(nil)[:12])
	}
	const want = "a words box f254a9c43f2916b28abcb448\noptions only 893fd1c2694306fd110f3f6b\ndemo f254a9c43f2916b28abcb448\noff 8ee5afa21b1b2509c17d6e4e\n"
	if got != want {
		t.Errorf("the refusals changed:\n%s", got)
	}
}

func BenchmarkCheckAnswer(b *testing.B) {
	s := New(Options{Command: []string{"unused"}, AnswerCommand: []string{"tool", "{task}", "{option}", "{words}"}})
	s.snap = map[string]json.RawMessage{"needs_owner": json.RawMessage(`[{"task":"T-41","options":["Left","Up"]}]`)}
	a := Answer{Task: "T-41", Option: "Left", Words: "go on"}
	for b.Loop() {
		if _, code, msg := s.check(a); code != 0 {
			b.Fatal(msg)
		}
	}
}
