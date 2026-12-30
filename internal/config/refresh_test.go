package config

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// source.refreshSeconds: whole seconds from 1 to 600, 15 when
// left out, explained in plain words when wrong, in the schema and the
// printed settings, and applied on a reload without a restart.

func TestRefreshSeconds(t *testing.T) {
	const bots = `"bots":[{"id":"a","name":"A"}]`
	if c := mustParse(t, `{"version":1,`+bots+`}`); c.RefreshSeconds() != 15 || c.Refresh() != 15*time.Second {
		t.Errorf("default: %d", c.RefreshSeconds())
	}
	for _, ok := range []int{1, 2, 15, 600} {
		c := mustParse(t, `{"version":1,"source":{"refreshSeconds":`+itoa(ok)+`},`+bots+`}`)
		if c.RefreshSeconds() != ok || c.Refresh() != time.Duration(ok)*time.Second {
			t.Errorf("%d read as %d", ok, c.RefreshSeconds())
		}
	}
	for _, bad := range []string{"0", "601", "-5", "3600"} {
		expectProblem(t, `{"version":1,"source":{"refreshSeconds":`+bad+`},`+bots+`}`, "source.refreshSeconds", "from 1 to 600")
	}
	expectProblem(t, `{"version":1,"source":{"refreshSeconds":2.5},`+bots+`}`, "source.refreshSeconds", "whole number")
	expectProblem(t, `{"version":1,"source":{"refreshSeconds":"2"},`+bots+`}`, "source.refreshSeconds", "number")
	expectProblem(t, `{"version":1,"source":{"refreshSecond":2},`+bots+`}`, "source", `did you mean "refreshSeconds"`)
	// The message says what the setting does.
	ps := problemsOf(t, `{"version":1,"source":{"refreshSeconds":0},`+bots+`}`)
	if msg := ps[0].Message; !strings.Contains(msg, "re-read") || !strings.Contains(msg, "leave it out for 15") {
		t.Errorf("message %q", msg)
	}
}

func TestRefreshSecondsPrintedAndInTheSchema(t *testing.T) {
	c := mustParse(t, `{"version":1,"bots":[{"id":"a","name":"A"}]}`)
	if e := Effective(c, nil); e.Source.RefreshSeconds != 15 {
		t.Errorf("printed refreshSeconds %d, want 15", e.Source.RefreshSeconds)
	}
	var schema map[string]any
	if err := json.Unmarshal(SchemaJSON(), &schema); err != nil {
		t.Fatal(err)
	}
	src := schema["properties"].(map[string]any)["source"].(map[string]any)["properties"].(map[string]any)
	r, ok := src["refreshSeconds"].(map[string]any)
	if !ok || r["minimum"] != float64(1) || r["maximum"] != float64(600) || r["default"] != float64(15) || r["type"] != "integer" {
		t.Errorf("schema: %v", src["refreshSeconds"])
	}
}

func TestRefreshSecondsReloadsWithoutARestart(t *testing.T) {
	run := mustParse(t, `{"version":1,"source":{"refreshSeconds":15},"bots":[{"id":"a","name":"A"}]}`)
	next := mustParse(t, `{"version":1,"source":{"refreshSeconds":2},"bots":[{"id":"a","name":"A"}]}`)
	m, restart := Merge(run, next)
	if len(restart) != 0 || m.RefreshSeconds() != 2 {
		t.Errorf("merge: refresh %d, restart %v", m.RefreshSeconds(), restart)
	}
	// Left out again: back to the default, still no restart.
	back := mustParse(t, `{"version":1,"bots":[{"id":"a","name":"A"}]}`)
	if m2, restart := Merge(m, back); len(restart) != 0 || m2.RefreshSeconds() != 15 {
		t.Errorf("merge back: refresh %d, restart %v", m2.RefreshSeconds(), restart)
	}
	// Another source setting changed at the same time still needs one.
	other := mustParse(t, `{"version":1,"source":{"refreshSeconds":5,"staleAfterMinutes":9},"bots":[{"id":"a","name":"A"}]}`)
	m3, restart := Merge(run, other)
	if len(restart) != 1 || restart[0] != "source" || m3.RefreshSeconds() != 5 || m3.StaleAfterMinutes() != 30 {
		t.Errorf("merge with another change: refresh %d, stale %d, restart %v", m3.RefreshSeconds(), m3.StaleAfterMinutes(), restart)
	}
}

func itoa(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}
