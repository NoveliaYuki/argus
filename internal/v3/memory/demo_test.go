package memory

import (
	"encoding/json"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"time"
)

// The demo's dates move so that the newest note is of the day it is read, all
// by the same number of days.
func TestDemoDatesMoveWithToday(t *testing.T) {
	var file []*demoNote
	if err := json.Unmarshal(demoNotes, &file); err != nil {
		t.Fatal(err)
	}
	newest := ""
	for _, n := range file {
		newest = max(newest, n.Date)
	}
	day := func(s string) int {
		d, err := time.Parse(time.DateOnly, s)
		if err != nil {
			t.Fatalf("date %q: %v", s, err)
		}
		return int(d.Unix() / 86400)
	}
	types := func(edges []edge) map[string]int {
		m := map[string]int{}
		for _, e := range edges {
			m[e.Type]++
		}
		return m
	}
	// the file as it stands: read on the day of its newest note
	at, _ := time.Parse(time.DateOnly, newest)
	as := newDemoStore(at.Add(12 * time.Hour))
	byTitle := map[string]*demoNote{}
	for _, n := range as.order {
		byTitle[n.Title] = n
	}
	for _, n := range file {
		if !reflect.DeepEqual(n, byTitle[n.Title]) {
			t.Fatalf("read on %s, %q differs from the file", newest, n.Title)
		}
	}
	for _, now := range []time.Time{
		time.Date(2031, 3, 1, 0, 30, 0, 0, time.FixedZone("east", 13*3600)), // the day of its own zone counts
		time.Date(2020, 1, 5, 23, 30, 0, 0, time.FixedZone("west", -11*3600)),
	} {
		today := now.Format(time.DateOnly)
		by := day(today) - day(newest)
		moved := func(what, old, got string) {
			if day(got)-day(old) != by {
				t.Errorf("%s: %s became %s on %s, not %d days later", what, old, got, today, by)
			}
		}
		d := newDemoStore(now)
		if len(d.order) != len(as.order) || d.order[len(d.order)-1].Date != today {
			t.Fatalf("the newest of %d notes is of %s, not %s", len(d.order), d.order[len(d.order)-1].Date, today)
		}
		for i, n := range d.order {
			old := as.order[i]
			if n.Title != old.Title {
				t.Fatalf("the order changed at %d: %q for %q", i, n.Title, old.Title)
			}
			checkMovedNote(t, d, old, n, moved)
		}
		if !reflect.DeepEqual(types(d.edges), types(as.edges)) {
			t.Errorf("links %v, were %v", types(d.edges), types(as.edges))
		}
	}
}

func checkMovedNote(t *testing.T, d *demoStore, old, n *demoNote, moved func(what, old, got string)) {
	t.Helper()
	full := regexp.MustCompile(`[0-9]{4}-[0-9]{2}-[0-9]{2}`)
	moved(n.Title+" date", old.Date, n.Date)
	for what, p := range map[string][2]*string{"review": {old.ReviewDate, n.ReviewDate}, "expires": {old.Expires, n.Expires}} {
		if (p[0] == nil) != (p[1] == nil) {
			t.Fatalf("%s: %s date lost or made", n.Title, what)
		}
		if p[0] != nil {
			moved(n.Title+" "+what, *p[0], *p[1])
		}
	}
	if !strings.HasPrefix(n.ID, strings.ReplaceAll(n.Date, "-", "")+"-") || d.notes[n.ID] != n {
		t.Errorf("%s: id %s does not begin with its date %s", n.Title, n.ID, n.Date)
	}
	was, is := full.FindAllString(old.Body, -1), full.FindAllString(n.Body, -1)
	if len(was) != len(is) {
		t.Fatalf("%s: dates in the text %v, were %v", n.Title, is, was)
	}
	for j := range was {
		moved(n.Title+" text", was[j], is[j])
	}
	for _, id := range idInText.FindAllString(n.Body, -1) {
		if d.notes[id] == nil {
			t.Errorf("%s: its text names %s, which is no note", n.Title, id)
		}
	}
}
