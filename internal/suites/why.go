package suites

import (
	"strings"

	"agentmonitor/internal/redact"
)

// buildWhy validates and bounds a run's why; nil when the queue says none.
func buildWhy(r *rawWhy) *Why {
	if r == nil {
		return nil
	}
	w := &Why{Text: redact.Line(r.Text, 160)}
	if k := strings.ToLower(r.Kind); whyKinds[k] {
		w.Kind = k
	}
	for _, p := range []struct {
		from string
		to   *string
	}{{r.Draft, &w.Draft}, {r.Card, &w.Card}, {r.After, &w.After}, {r.Of, &w.Of}} {
		if idRe.MatchString(p.from) {
			*p.to = p.from
		}
	}
	for i, m := range r.Merges {
		if i >= 20 {
			break
		}
		sha := strings.ToLower(strings.TrimSpace(m.SHA))
		if !hexSHA.MatchString(sha) {
			continue
		}
		mm := Merge{SHA: sha, Subject: redact.Line(m.Subject, 160)}
		if idRe.MatchString(m.Card) {
			mm.Card = m.Card
		}
		w.Merges = append(w.Merges, mm)
	}
	if w.Kind == "" && w.Text == "" {
		return nil
	}
	return w
}
