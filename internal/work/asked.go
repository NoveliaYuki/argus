package work

import (
	"encoding/json"
	"slices"
)

// maxAsked bounds the questions remembered as read for.
const maxAsked = 1000

// A question as the diagram holds it; since is when it was asked, "" when the
// diagram does not say.
type question struct{ task, words, since string }

// Asked takes the lanes of a reading of the pipeline, which the Agents page
// reads every 5 s while the feed may be read far less often, and has the feed
// read again at once where the two differ, so the page's list, which is the
// feed's, is not behind: for a question there that the feed does not list, one
// time for each (the same words asked later are another question), and for one
// the diagram held at its last reading, holds no more and the feed still lists.
func (s *Service) Asked(lanes json.RawMessage) {
	if s.kind == SourceOff {
		return
	}
	held, ok := laneQuestions(lanes)
	if !ok {
		return
	}
	listed := s.listed()
	for _, q := range held {
		if !lists(listed, q) && s.first(q) {
			s.Poke()
		}
	}
	for _, q := range s.left(held) {
		if lists(listed, q) {
			s.Poke()
		}
	}
}

// lists says whether q is among the listed: its task and words, asked at the
// same time where both say one.
func lists(listed []listedQuestion, q question) bool {
	return slices.ContainsFunc(listed, func(n listedQuestion) bool {
		since, _ := n.Since.(string)
		return n.Task == q.task && (q.words == "" || n.Question == q.words) && (since == "" || q.since == "" || since == q.since)
	})
}

// first says whether q was not read for before, and notes that it is now.
func (s *Service) first(q question) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.readFor == nil || len(s.readFor) >= maxAsked {
		s.readFor = map[question]bool{}
	}
	had := s.readFor[q]
	s.readFor[q] = true
	return !had
}

// left notes what the diagram holds now and gives what it held before and no
// longer does.
func (s *Service) left(held []question) (gone []question) {
	now := make(map[question]bool, len(held))
	for _, q := range held {
		now[q] = true
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for q := range s.drawn {
		if !now[q] {
			gone = append(gone, q)
		}
	}
	s.drawn = now
	return gone
}

// laneQuestions are the questions the lanes hold; a lane or task of another
// shape costs no other its question. ok is false when raw is no list of lanes.
func laneQuestions(raw json.RawMessage) (out []question, ok bool) {
	var lanes []struct {
		Tasks []json.RawMessage `json:"tasks"`
	}
	if json.Unmarshal(raw, &lanes) != nil {
		return nil, false
	}
	for _, l := range lanes {
		for _, e := range l.Tasks {
			var t struct {
				Task  string `json:"task"`
				Needs *struct {
					Question string `json:"question"`
					Since    any    `json:"since"`
				} `json:"needs_owner"`
			}
			if json.Unmarshal(e, &t) == nil && t.Needs != nil {
				since, _ := t.Needs.Since.(string)
				out = append(out, question{t.Task, t.Needs.Question, since})
			}
		}
	}
	return out, true
}
