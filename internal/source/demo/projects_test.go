package demo

import (
	"encoding/json"
	"reflect"
	"testing"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
)

// withLooseBot is an invented setup with projects and a loose bot (a bot of
// the top bot with no project and no bots under it) beside the top bot.
func withLooseBot() *config.Config {
	bot := func(id, project, role string) config.Bot {
		return config.Bot{ID: id, Name: id, Parent: "top", Project: project, Role: role}
	}
	return &config.Config{
		Version:  config.Version,
		Source:   config.Source{Kind: config.SourceDemo, Seed: 9},
		Projects: []config.Project{{Key: "dune"}, {Key: "reef"}},
		Bots: []config.Bot{
			{ID: "top", Name: "Top", Role: "coordinator"},
			bot("d1", "dune", "builder"), bot("d2", "dune", "builder"), bot("d3", "dune", "builder"), bot("d4", "dune", "reviewer"),
			bot("r1", "reef", "writer"),
			{ID: "archivist", Name: "Archivist", Parent: "top", Role: "archivist"},
		},
	}
}

// storyOf returns the whole story the demo tells for c in 30 minutes: every
// reading's bots (with their sessions and activity), mails and happenings,
// as JSON, one reading a line.
func storyOf(t *testing.T, c *config.Config) []string {
	t.Helper()
	d := New(c.Seed(), t0)
	var out []string
	for now := t0; now.Before(t0.Add(30 * time.Minute)); now = now.Add(4 * time.Second) {
		raw, err := json.Marshal(read(t, d, c, now))
		if err != nil {
			t.Fatal(err)
		}
		out = append(out, string(raw))
	}
	return out
}

// With projects there are no managers below the top bot, so the demo also
// invents reviews between the bots of every project box and a little mail
// between the loose bot and the top bot or a few other bots; the boxes'
// arcs and the loose bot's lines then appear by themselves.
// boxMail counts who the demo's messages go between: within a project's box,
// to and from the loose bot, and to and from the top bot.
type boxMail struct {
	inBox, verdict, loose, fromTop int
	partners                       map[string]bool // the bots the loose bot writes to
}

// count adds one message, and refuses one between two boxes.
func (n *boxMail) count(t *testing.T, m model.Mail, top string, box map[string]string) {
	t.Helper()
	switch {
	case box[m.From] != "" && box[m.From] == box[m.To]:
		n.inBox++
		if m.Verdict != "" {
			n.verdict++
		}
	case m.From == "archivist" || m.To == "archivist":
		n.loose++
		other := m.From
		if other == "archivist" {
			other = m.To
		}
		n.partners[other] = true
	case m.From == top || m.To == top:
		n.fromTop++
	}
	if box[m.From] != "" && box[m.To] != "" && box[m.From] != box[m.To] {
		t.Errorf("mail between two project boxes: %+v", m)
	}
}

func TestProjectsActivity(t *testing.T) {
	c := withLooseBot()
	box := map[string]string{}
	for _, b := range c.Bots {
		box[b.ID] = config.BoxOf(b)
	}
	n := boxMail{partners: map[string]bool{}}
	d := New(c.Seed(), t0)
	seen := map[string]bool{}
	for now := t0; now.Before(t0.Add(30 * time.Minute)); now = now.Add(4 * time.Second) {
		for _, m := range read(t, d, c, now).Mails {
			if seen[m.ID] {
				continue
			}
			seen[m.ID] = true
			n.count(t, m, c.Root(), box)
		}
	}
	if n.inBox < 4 || n.verdict < 2 || n.loose < 2 || n.fromTop < 4 {
		t.Errorf("in box %d (verdicts %d), loose bot %d, top %d in 30 minutes", n.inBox, n.verdict, n.loose, n.fromTop)
	}
	// The loose bot writes to the top bot and to a few others, not to
	// everyone.
	delete(n.partners, c.Root())
	if len(n.partners) > looseFriends {
		t.Errorf("the loose bot wrote to %d bots besides the top bot: %v", len(n.partners), n.partners)
	}
}

// The story follows the structure only: the same setup with other role
// words (or none) tells exactly the same story, every reading alike (the
// bots' work, the mail and the happenings).
func TestRolesCarryNoMeaning(t *testing.T) {
	for name, c := range map[string]*config.Config{"projects": withLooseBot(), "tree": treeConfig(), "studio": studio()} {
		want := storyOf(t, c)
		for _, role := range []string{"", "reviewer", "keeper"} {
			other := *c
			other.Bots = append([]config.Bot(nil), c.Bots...)
			for i := range other.Bots {
				other.Bots[i].Role = role
			}
			got := storyOf(t, &other)
			if len(got) != len(want) {
				t.Fatalf("%s: %d readings, want %d", name, len(got), len(want))
			}
			for i := range got {
				if got[i] != want[i] {
					t.Errorf("%s: with every role %q reading %d differs:\n got %.300s\nwant %.300s", name, role, i, got[i], want[i])
					break
				}
			}
		}
	}
}

// Setups without projects have no box reviews and no loose bots: those
// need projects.
func TestNoProjectEpisodesWithoutProjects(t *testing.T) {
	solo, _ := config.Example(config.ExampleSolo)
	for name, c := range map[string]*config.Config{"tree": treeConfig(), "solo": solo} {
		tr := makeTree(c)
		if len(tr.boxes) != 0 || len(tr.loose) != 0 {
			t.Errorf("%s: boxes %v loose %v", name, tr.boxes, tr.loose)
		}
	}
	tr := makeTree(withLooseBot())
	if len(tr.boxes) != 1 || len(tr.boxes[0]) != 4 || !reflect.DeepEqual(tr.loose, []string{"archivist"}) || len(tr.friends["archivist"]) != looseFriends {
		t.Errorf("with a loose bot: boxes %v loose %v friends %v", tr.boxes, tr.loose, tr.friends)
	}
	// The studio: boxes of three, two and one bots (nobody to review the
	// one bot's work), no loose bot.
	tr = makeTree(studio())
	if len(tr.boxes) != 2 || len(tr.loose) != 0 {
		t.Errorf("studio: boxes %v loose %v", tr.boxes, tr.loose)
	}
}

// The top bot (and now and then a loose bot beside it) works with up to
// three short-lived helpers, so the tree's cluster beside their cards
// shows by itself.
func TestTopBotHelpers(t *testing.T) {
	c := withLooseBot()
	d := New(c.Seed(), t0)
	most := map[string]int{}
	for now := t0; now.Before(t0.Add(60 * time.Minute)); now = now.Add(10 * time.Second) {
		for id, b := range read(t, d, c, now).Bots {
			for _, s := range b.Sessions {
				n := 0
				for _, h := range s.Helpers {
					if h.Running {
						n++
					}
				}
				if s.Running && n > most[id] {
					most[id] = n
				}
			}
		}
	}
	if most["top"] != 3 {
		t.Errorf("the top bot never ran three helpers at once (most %d)", most["top"])
	}
	if most["archivist"] < 1 {
		t.Errorf("the loose bot never ran a helper")
	}
	if most["top"] > 3 || most["archivist"] > 3 {
		t.Errorf("more than three helpers: %v", most)
	}
}
