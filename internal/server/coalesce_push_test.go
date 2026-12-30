package server

import "testing"

// The pushed events keep only the newest of each name, with its rev, and an
// activity merge takes the newer rev.
func TestCoalesceNewestWinsForThePushedEvents(t *testing.T) {
	for _, ev := range []string{"work", "pipeline", "memory", "usage", "system"} {
		var c coalescer
		a, b := msg(ev, `{"n":1}`), msg(ev, `{"n":2}`)
		a.Rev, b.Rev = 5, 9
		c.add(a)
		c.add(msg("other", `{}`))
		c.add(b)
		n := 0
		for _, m := range c.take() {
			if m.Event != ev {
				continue
			}
			n++
			if m.Rev != 9 || string(m.Data) != `{"n":2}` {
				t.Errorf("%s: kept rev %d %s, want the newest", ev, m.Rev, m.Data)
			}
		}
		if n != 1 {
			t.Errorf("%s: %d messages waited, want 1", ev, n)
		}
	}
	var c coalescer
	x, y := msg("activity", `{"events":[{"id":"a"}]}`), msg("activity", `{"events":[{"id":"b"}]}`)
	x.Rev, y.Rev = 3, 4
	c.add(x)
	c.add(y)
	if got := c.take(); len(got) != 1 || got[0].Rev != 4 {
		t.Errorf("merged activity: %+v", got)
	}
}
