package config

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"agentmonitor/internal/theme"
)

// A small invented setup with projects: a project of three bots, one split
// into three parts, a project of one bot, and the top bot with a team of
// its own.
const withProjects = `{"version":1,
  "teams":[{"key":"core","label":"Coordination","color":"#c4a7e7"}],
  "projects":[
    {"key":"alpha","label":"Alpha","color":"#4fd1c5"},
    {"key":"delta","label":"Delta","color":"#39c5bb","parts":[{"key":"web","label":"Web","color":"#f6a560"},{"key":"app"},{"key":"docs","label":"Docs"}]},
    {"key":"beta"}
  ],
  "bots":[
    {"id":"top","name":"Top","team":"core"},
    {"id":"a1","name":"Ada","parent":"top","project":"alpha","role":"builder"},
    {"id":"a2","name":"Bea","parent":"top","project":"alpha","role":"builder"},
    {"id":"a3","name":"Cy","parent":"top","project":"alpha","role":"reviewer"},
    {"id":"k-app","name":"Dot","parent":"top","project":"delta","part":"app"},
    {"id":"k-web","name":"Eli","parent":"top","project":"delta","part":"web"},
    {"id":"k-docs","name":"Fen","parent":"top","project":"delta","part":"docs"},
    {"id":"b1","name":"Gus","parent":"top","project":"beta"}
  ]}`

// A loose bot beside the top bot: no project, no bots under it.
const withLooseBot = `{"version":1,
  "projects":[{"key":"x","label":"X"}],
  "bots":[
    {"id":"top","name":"Top"},
    {"id":"p","name":"P","parent":"top","project":"x"},
    {"id":"q","name":"Q","parent":"top","project":"x"},
    {"id":"keeper","name":"Keeper","parent":"top","role":"archivist","team":"records"}
  ]}`

func TestProjectsParseAndEffectiveTeams(t *testing.T) {
	c := mustParse(t, withProjects)
	teams := c.EffectiveTeams()
	var keys []string
	for _, tm := range teams {
		keys = append(keys, tm.Key)
	}
	if strings.Join(keys, ",") != "core,alpha,delta,beta" {
		t.Fatalf("teams = %+v", teams)
	}
	if teams[0].Project || !teams[1].Project || teams[1].Label != "Alpha" || teams[1].Color != "#4fd1c5" {
		t.Errorf("teams = %+v", teams)
	}
	// A project without label or colour gets its key and a palette colour.
	if teams[3].Label != "beta" || teams[3].Color == "" || !teams[3].Project {
		t.Errorf("beta = %+v", teams[3])
	}
	// The bots of a project are on the project's team; the others keep theirs.
	for _, b := range c.Bots {
		want := map[string]string{"top": "core", "a1": "alpha", "a2": "alpha", "a3": "alpha", "k-app": "delta", "k-web": "delta", "k-docs": "delta", "b1": "beta"}[b.ID]
		if TeamOf(b) != want {
			t.Errorf("TeamOf(%s) = %q, want %q", b.ID, TeamOf(b), want)
		}
	}
	if BoxOf(c.Bots[4]) != "delta/app" || BoxOf(c.Bots[1]) != "alpha" || BoxOf(c.Bots[0]) != "" {
		t.Errorf("BoxOf wrong")
	}
}

func TestProjectsLooseBot(t *testing.T) {
	// A loose bot keeps its own team and is in no box.
	l := mustParse(t, withLooseBot)
	if keeper := l.Bots[3]; TeamOf(keeper) != "records" || BoxOf(keeper) != "" {
		t.Errorf("loose bot: team %q box %q", TeamOf(keeper), BoxOf(keeper))
	}
	if n := len(l.EffectiveTeams()); n != 2 {
		t.Errorf("loose setup: %d teams", n)
	}
}

func TestEffectiveBoxes(t *testing.T) {
	c := mustParse(t, withProjects)
	got := c.EffectiveBoxes()
	want := []BoxInfo{
		{Key: "alpha", Team: "alpha", Label: "Alpha", Color: "#4fd1c5"},
		// The parts of a project are drawn together, in the order of its
		// parts list (not the order the bots name them).
		{Key: "delta/web", Team: "delta", Label: "Delta · Web", Color: "#f6a560"},
		{Key: "delta/app", Team: "delta", Label: "Delta · app", Color: "#39c5bb"},
		{Key: "delta/docs", Team: "delta", Label: "Delta · Docs", Color: "#39c5bb"},
		{Key: "beta", Team: "beta", Label: "beta", Color: c.EffectiveTeams()[3].Color},
	}
	if len(got) != len(want) {
		t.Fatalf("boxes = %+v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("box %d = %+v, want %+v", i, got[i], want[i])
		}
	}
	// Without projects there are no boxes.
	solo, _ := Example(ExampleSolo)
	if b := solo.EffectiveBoxes(); b != nil {
		t.Errorf("solo example has boxes: %+v", b)
	}
}

func TestProjectProblems(t *testing.T) {
	top := `{"id":"top","name":"Top"}`
	cfg := func(projects, bots string) string {
		return `{"version":1,"projects":[` + projects + `],"bots":[` + top + `,` + bots + `]}`
	}
	cases := []struct{ name, json, where, contains string }{
		{"missing key", cfg(`{"label":"X"}`, `{"id":"a","name":"A","parent":"top"}`), "projects[0].key", "is missing"},
		{"bad key", cfg(`{"key":"Big Delta"}`, `{"id":"a","name":"A","parent":"top"}`), `projects[0] ("Big Delta").key`, "short lower-case key"},
		{"listed twice", cfg(`{"key":"x"},{"key":"x"}`, `{"id":"a","name":"A","parent":"top","project":"x"}`), `projects[1] ("x").key`, "listed twice"},
		{"unused", cfg(`{"key":"x"}`, `{"id":"a","name":"A","parent":"top"}`), `projects[0] ("x").key`, "not used by any bot"},
		{"bad colour", cfg(`{"key":"x","color":"teal"}`, `{"id":"a","name":"A","parent":"top","project":"x"}`), `projects[0] ("x").color`, "colour like"},
		{"long label", cfg(`{"key":"x","label":"`+strings.Repeat("L", 41)+`"}`, `{"id":"a","name":"A","parent":"top","project":"x"}`), `projects[0] ("x").label`, "keep it to 40"},
		{"not listed", cfg(`{"key":"x"}`, `{"id":"a","name":"A","parent":"top","project":"x"},{"id":"b","name":"B","parent":"top","project":"y"}`), `bots[2] ("B").project`, `"y" is not listed under projects`},
		{"team and project", cfg(`{"key":"x"}`, `{"id":"a","name":"A","parent":"top","project":"x","team":"z"}`), `bots[1] ("A").team`, "leave it out"},
		{"project as team", cfg(`{"key":"x"}`, `{"id":"a","name":"A","parent":"top","project":"x"},{"id":"b","name":"B","parent":"top","team":"x"}`), `bots[2] ("B").team`, `write "project": "x" instead`},
		{"top in project", `{"version":1,"projects":[{"key":"x"}],"bots":[{"id":"top","name":"Top","project":"x"}]}`, `bots[0] ("Top").project`, "stands above the projects"},
		{"parent not top", cfg(`{"key":"x"}`, `{"id":"m","name":"M","parent":"top"},{"id":"a","name":"A","parent":"m","project":"x"}`), `bots[2] ("A").parent`, `directly under the top bot; set "parent": "top"`},
		{"bot under a project bot", cfg(`{"key":"x"}`, `{"id":"a","name":"A","parent":"top","project":"x"},{"id":"b","name":"B","parent":"a"}`), `bots[2] ("B").parent`, "have no bots under them"},
		{"project bot under a project bot", cfg(`{"key":"x"}`, `{"id":"a","name":"A","parent":"top","project":"x"},{"id":"b","name":"B","parent":"a","project":"x"}`), `bots[2] ("B").parent`, "have no bots under them"},
		{"also a team", `{"version":1,"teams":[{"key":"x"}],"projects":[{"key":"x"}],"bots":[` + top + `,{"id":"a","name":"A","parent":"top","project":"x"}]}`, `projects[0] ("x").key`, "also listed under teams"},
		{"part without project", cfg(`{"key":"x"}`, `{"id":"a","name":"A","parent":"top","project":"x"},{"id":"b","name":"B","parent":"top","part":"web"}`), `bots[2] ("B").part`, "names no project"},
		{"part missing", cfg(`{"key":"x","parts":[{"key":"web"},{"key":"app"},{"key":"docs"}]}`, `{"id":"a","name":"A","parent":"top","project":"x","part":"web"},{"id":"b","name":"B","parent":"top","project":"x","part":"app"},{"id":"d","name":"D","parent":"top","project":"x","part":"docs"},{"id":"c","name":"C","parent":"top","project":"x"}`), `bots[4] ("C").part`, "split into parts (web, app, docs)"},
		{"unknown part", cfg(`{"key":"x","parts":[{"key":"web"}]}`, `{"id":"a","name":"A","parent":"top","project":"x","part":"web"},{"id":"b","name":"B","parent":"top","project":"x","part":"wbe"}`), `bots[2] ("B").part`, `"wbe" is not a part of project "x" (its parts: web)`},
		{"part of a whole project", cfg(`{"key":"x"}`, `{"id":"a","name":"A","parent":"top","project":"x","part":"web"}`), `bots[1] ("A").part`, "not split into parts"},
		{"unused part", cfg(`{"key":"x","parts":[{"key":"web"},{"key":"app"}]}`, `{"id":"a","name":"A","parent":"top","project":"x","part":"web"}`), `projects[0] ("x").parts[1] ("app").key`, "not used by any bot"},
		{"part twice", cfg(`{"key":"x","parts":[{"key":"web"},{"key":"web"}]}`, `{"id":"a","name":"A","parent":"top","project":"x","part":"web"}`), `projects[0] ("x").parts[1] ("web").key`, "listed twice"},
		{"part colour", cfg(`{"key":"x","parts":[{"key":"web","color":"blue"}]}`, `{"id":"a","name":"A","parent":"top","project":"x","part":"web"}`), `projects[0] ("x").parts[0] ("web").color`, "colour like"},
		{"unknown project setting", cfg(`{"key":"x","colour":"#fff"}`, `{"id":"a","name":"A","parent":"top","project":"x"}`), `projects[0]`, `unknown setting "colour"`},
		{"emblem in capitals", cfg(`{"key":"x","emblem":"Lantern"}`, `{"id":"a","name":"A","parent":"top","project":"x"}`), `projects[0] ("x").emblem`, `"Lantern" must be a short lower-case name of an emblem`},
		{"part emblem with spaces", cfg(`{"key":"x","parts":[{"key":"web","emblem":"big hat"}]}`, `{"id":"a","name":"A","parent":"top","project":"x","part":"web"}`), `projects[0] ("x").parts[0] ("web").emblem`, "short lower-case name"},
		{"emblem on a bot", cfg(`{"key":"x"}`, `{"id":"a","name":"A","parent":"top","project":"x","emblem":"lantern"}`), `bots[1]`, `unknown setting "emblem"`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			expectProblem(t, tc.json, tc.where, tc.contains)
		})
	}
	// Whether the theme offers an emblem is not the file's concern: any
	// short name parses (CheckEmblems compares it with the pack).
	mustParse(t, cfg(`{"key":"x","emblem":"rocket"}`, `{"id":"a","name":"A","parent":"top","project":"x"}`))
}

// A setup with a manager and no projects is a plain tree: no boxes, no
// project teams.
func TestConfigurationsWithoutProjects(t *testing.T) {
	tree := mustParse(t, `{"version":1,
	  "bots":[
	    {"id":"top","name":"Top","role":"coordinator","team":"core"},
	    {"id":"mgr","name":"Mgr","parent":"top","role":"manager","team":"north"},
	    {"id":"hand","name":"Hand","parent":"mgr","role":"builder","team":"north"}
	  ]}`)
	solo, _ := Example(ExampleSolo)
	for name, c := range map[string]*Config{"tree": tree, "solo": solo} {
		if len(c.Projects) != 0 || c.EffectiveBoxes() != nil {
			t.Errorf("%s: has projects", name)
		}
		for _, b := range c.Bots {
			if TeamOf(b) != b.Team || BoxOf(b) != "" {
				t.Errorf("%s: bot %s team %q box %q", name, b.ID, TeamOf(b), BoxOf(b))
			}
		}
		raw, _ := json.Marshal(c.EffectiveTeams())
		if strings.Contains(string(raw), "project") {
			t.Errorf("%s: teams JSON mentions projects: %s", name, raw)
		}
	}
	if got := tree.Children("mgr"); len(got) != 1 || got[0] != "hand" {
		t.Errorf("children of the manager: %v", got)
	}
}

// boxedBots counts the bots of each box, and checks where every bot stands.
func boxedBots(t *testing.T, c *Config) map[string]int {
	t.Helper()
	count := map[string]int{}
	for _, b := range c.Bots {
		if k := BoxOf(b); k != "" {
			count[k]++
			if b.Parent != c.Root() {
				t.Errorf("%s is not under the top bot", b.ID)
			}
		} else if b.Parent != "" {
			t.Errorf("%s stands beside the top bot", b.ID)
		}
		if b.Item != "" {
			t.Errorf("%s names its own item %q", b.ID, b.Item)
		}
	}
	return count
}

// The studio example: a coordinator and three projects of three, two and
// one bots, no project split into parts and no bot beside the top bot.
func TestStudioExample(t *testing.T) {
	c, ok := Example(ExampleStudio)
	if !ok {
		t.Fatal("studio example missing")
	}
	if ps := Validate(c, nil); len(ps) > 0 {
		t.Fatalf("invalid: %s", ps.Error())
	}
	if c.Bots[0].ID != "coordinator" || c.Root() != "coordinator" {
		t.Errorf("top bot %q", c.Root())
	}
	boxes := c.EffectiveBoxes()
	if len(boxes) != 3 {
		t.Fatalf("boxes = %+v", boxes)
	}
	count := boxedBots(t, c)
	for i, want := range []int{3, 2, 1} {
		if count[boxes[i].Key] != want {
			t.Errorf("box %s has %d bots, want %d", boxes[i].Key, count[boxes[i].Key], want)
		}
		if strings.Contains(boxes[i].Label, PartSeparator) || boxes[i].About == "" {
			t.Errorf("box %+v", boxes[i])
		}
	}
	// The chips: every project once, plus the coordinator's team.
	if n := len(c.EffectiveTeams()); n != len(c.Projects)+1 {
		t.Errorf("%d chips", n)
	}
	if c.ThemeSource().Builtin != theme.BuiltinExample {
		t.Errorf("theme %+v", c.ThemeSource())
	}
}

func TestProjectsPrintAndMerge(t *testing.T) {
	c := mustParse(t, withProjects)
	eff := Effective(c, nil)
	for _, tm := range eff.Teams {
		if tm.Key != "core" {
			t.Errorf("printed teams list project %q", tm.Key)
		}
	}
	if len(eff.Projects) != 3 || eff.Projects[2].Label != "beta" || eff.Projects[2].Color == "" ||
		eff.Projects[1].Parts[1].Label != "app" || eff.Projects[1].Parts[1].Color != "#39c5bb" {
		t.Errorf("printed projects = %+v", eff.Projects)
	}
	out, err := Scrubbed(c, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Parse(out); err != nil {
		t.Errorf("printed configuration does not parse: %v", err)
	}
	if c.Projects[2].Label != "" {
		t.Error("Effective changed the running configuration")
	}

	run := mustParse(t, minimal)
	m, restart := Merge(run, c)
	if len(restart) != 0 || len(m.Projects) != 3 || len(m.EffectiveBoxes()) != 5 {
		t.Fatalf("merge: %v %+v", restart, m.Projects)
	}
	c.Projects[1].Parts[0].Label = "mutated"
	if m.Projects[1].Parts[0].Label != "Web" {
		t.Error("Merge shares the parts list")
	}
}

// A project's own name or purpose (about) is the tooltip of its box label
// and is named in its chip's tooltip; a part takes its own, else the
// project's. Without any, nothing changes (TestEffectiveBoxes).
func TestProjectAbout(t *testing.T) {
	c := mustParse(t, `{"version":1,
	  "projects":[
	    {"key":"alpha","label":"Alpha","about":"recipe finder"},
	    {"key":"delta","label":"Delta","about":"boat shop","parts":[{"key":"web","about":"shop website"},{"key":"app"},{"key":"docs"}]},
	    {"key":"beta","parts":[{"key":"one","about":"first part"},{"key":"two","about":"second part"},{"key":"three","about":"third part"}]}
	  ],
	  "bots":[
	    {"id":"top","name":"Top"},
	    {"id":"a","name":"A","parent":"top","project":"alpha"},
	    {"id":"kw","name":"KW","parent":"top","project":"delta","part":"web"},
	    {"id":"ka","name":"KA","parent":"top","project":"delta","part":"app"},
	    {"id":"kd","name":"KD","parent":"top","project":"delta","part":"docs"},
	    {"id":"b1","name":"B1","parent":"top","project":"beta","part":"one"},
	    {"id":"b2","name":"B2","parent":"top","project":"beta","part":"two"},
	    {"id":"b3","name":"B3","parent":"top","project":"beta","part":"three"}
	  ]}`)
	got := map[string]string{}
	for _, b := range c.EffectiveBoxes() {
		got[b.Key] = b.About
	}
	want := map[string]string{"alpha": "recipe finder", "delta/web": "shop website", "delta/app": "boat shop", "delta/docs": "boat shop",
		"beta/one": "first part", "beta/two": "second part", "beta/three": "third part"}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("box %s about = %q, want %q", k, got[k], v)
		}
	}
	teams := map[string]string{}
	for _, tm := range c.EffectiveTeams() {
		teams[tm.Key] = tm.About
	}
	if teams["alpha"] != "recipe finder" || teams["delta"] != "boat shop" || teams["beta"] != "first part, second part, third part" {
		t.Errorf("team abouts = %v", teams)
	}
	raw, _ := json.Marshal(c.EffectiveBoxes()[0])
	if !strings.Contains(string(raw), `"about":"recipe finder"`) {
		t.Errorf("box JSON = %s", raw)
	}
	// Printed back with the about kept, and it parses again.
	out, err := Scrubbed(c, nil)
	if err != nil || !strings.Contains(string(out), `"about": "recipe finder"`) || !strings.Contains(string(out), `"about": "shop website"`) {
		t.Fatalf("printed: %v %s", err, out)
	}
	if _, err := Parse(out); err != nil {
		t.Errorf("printed configuration does not parse: %v", err)
	}
	// Plain text of one line, at most 80 characters.
	top := `{"id":"top","name":"Top"}`
	expectProblem(t, `{"version":1,"projects":[{"key":"x","about":"`+strings.Repeat("a", 81)+`"}],"bots":[`+top+`,{"id":"a","name":"A","parent":"top","project":"x"}]}`,
		`projects[0] ("x").about`, "keep it to 80")
	expectProblem(t, `{"version":1,"projects":[{"key":"x","parts":[{"key":"web","about":"two\nlines"}]}],"bots":[`+top+`,{"id":"a","name":"A","parent":"top","project":"x","part":"web"}]}`,
		`projects[0] ("x").parts[0] ("web").about`, "one line")
	// Schema knows it.
	if s := string(SchemaJSON()); strings.Count(s, `"about"`) < 2 {
		t.Error("schema lacks about")
	}
}

// testTheme is an invented theme's looks, built in code.
func testTheme() *theme.Theme {
	items := map[string]*theme.Item{}
	for _, n := range []string{"hat", "bell", "delta", "globe", "leaf", "torch", "badge", "pin"} {
		items[n] = &theme.Item{Kind: theme.KindWorn}
	}
	return &theme.Theme{
		Name:    "Test looks",
		Items:   items,
		Aliases: map[string]string{"old-leaf": "leaf", "old-hat": "hat"},
		Looks: &theme.Looks{
			Roles:   []*theme.Rule{{Words: []string{"lead", "manager"}, Item: "hat"}, {Words: []string{"builder"}, Item: "torch"}},
			Markers: []*theme.Rule{{Words: []string{"builder", "maker"}, Item: "pin"}, {Words: []string{"reviewer"}, Item: "bell"}, {Words: []string{"flyer"}, Item: "delta"}},
			Top:     "globe",
			Emblems: []string{"leaf", "delta", "badge"},
		},
	}
}

// ItemOf takes every default look from the theme (docs/THEMES.md "Which
// item a bot wears"): the bot's own item, else for a bot of a project its
// emblem with its role's marker, else for the top bot of a setup with
// projects looks.top, else looks.roles.
func TestItemOf(t *testing.T) {
	withEmblems := mustParse(t, `{"version":1,
	  "projects":[
	    {"key":"alpha","emblem":"leaf"},
	    {"key":"delta","emblem":"badge","parts":[{"key":"web","emblem":"delta"},{"key":"app"},{"key":"docs","emblem":"old-leaf"}]},
	    {"key":"plain"},
	    {"key":"odd","emblem":"hat"},
	    {"key":"gone","emblem":"rocket"}
	  ],
	  "bots":[
	    {"id":"top","name":"Top","role":"coordinator"},
	    {"id":"a","name":"A","parent":"top","project":"alpha"},
	    {"id":"kw","name":"KW","parent":"top","project":"delta","part":"web"},
	    {"id":"ka","name":"KA","parent":"top","project":"delta","part":"app"},
	    {"id":"kd","name":"KD","parent":"top","project":"delta","part":"docs"},
	    {"id":"p","name":"P","parent":"top","project":"plain"},
	    {"id":"o","name":"O","parent":"top","project":"odd"},
	    {"id":"g","name":"G","parent":"top","project":"gone"}
	  ]}`)
	noProjects := mustParse(t, minimal)
	th := testTheme()
	noTop := testTheme()
	noTop.Looks.Top = ""
	cases := []struct {
		name string
		cfg  *Config
		th   *theme.Theme
		bot  Bot
		want string
	}{
		// 1. The bot's own item wins over everything, as written.
		{"own item on a project bot", withEmblems, th, Bot{Parent: "top", Project: "alpha", Role: "builder", Item: "bell"}, "bell"},
		{"own combined item", withEmblems, th, Bot{Parent: "top", Project: "alpha", Role: "builder", Item: "delta+old-hat"}, "delta+old-hat"},
		{"own item the theme lacks", withEmblems, th, Bot{Parent: "top", Item: "anything"}, "anything"},
		{"own item on the top bot", withEmblems, th, Bot{Role: "coordinator", Item: "hat"}, "hat"},
		{"own item without projects", noProjects, th, Bot{Parent: "hub", Role: "builder", Item: "leaf"}, "leaf"},
		{"own item without a theme", withEmblems, nil, Bot{Parent: "top", Project: "alpha", Item: "leaf"}, "leaf"},
		// 2. A bot of a project: emblem and role marker.
		{"builder", withEmblems, th, Bot{Parent: "top", Project: "alpha", Role: "builder"}, "leaf+pin"},
		{"builder in mixed case", withEmblems, th, Bot{Parent: "top", Project: "alpha", Role: "Lead Builder"}, "leaf+pin"},
		{"word inside the role", withEmblems, th, Bot{Parent: "top", Project: "alpha", Role: "toymaker"}, "leaf+pin"},
		{"reviewer in capitals", withEmblems, th, Bot{Parent: "top", Project: "alpha", Role: "CODE REVIEWER"}, "leaf+bell"},
		{"part's own emblem wins", withEmblems, th, Bot{Parent: "top", Project: "delta", Part: "web", Role: "builder"}, "delta+pin"},
		{"part without an emblem takes the project's", withEmblems, th, Bot{Parent: "top", Project: "delta", Part: "app", Role: "reviewer"}, "badge+bell"},
		{"emblem through an alias", withEmblems, th, Bot{Parent: "top", Project: "delta", Part: "docs", Role: "builder"}, "leaf+pin"},
		{"emblem and marker the same item", withEmblems, th, Bot{Parent: "top", Project: "delta", Part: "web", Role: "flyer"}, "delta"},
		{"emblem only (role without a marker)", withEmblems, th, Bot{Parent: "top", Project: "alpha", Role: "poet"}, "leaf"},
		{"emblem only (no role)", withEmblems, th, Bot{Parent: "top", Project: "alpha"}, "leaf"},
		{"marker only (no emblem)", withEmblems, th, Bot{Parent: "top", Project: "plain", Role: "builder"}, "pin"},
		{"an item that is not an emblem", withEmblems, th, Bot{Parent: "top", Project: "odd", Role: "reviewer"}, "bell"},
		{"an emblem the theme lacks", withEmblems, th, Bot{Parent: "top", Project: "gone", Role: "reviewer"}, "bell"},
		{"unlisted project: marker only", withEmblems, th, Bot{Parent: "top", Project: "ghost", Role: "builder"}, "pin"},
		{"neither: the role's look", withEmblems, th, Bot{Parent: "top", Project: "plain", Role: "manager"}, "hat"},
		{"neither: the role's look (unlisted project)", withEmblems, th, Bot{Parent: "top", Project: "ghost", Role: "team lead"}, "hat"},
		{"neither, and no look for the role", withEmblems, th, Bot{Parent: "top", Project: "plain", Role: "poet"}, ""},
		{"neither, and no role", withEmblems, th, Bot{Parent: "top", Project: "plain"}, ""},
		{"project bot without a theme", withEmblems, nil, Bot{Parent: "top", Project: "alpha", Role: "builder"}, ""},
		// 3. The top bot of a setup with projects.
		{"top bot with projects", withEmblems, th, Bot{Role: "coordinator"}, "globe"},
		{"top bot with projects, role of a lead", withEmblems, th, Bot{Role: "lead"}, "globe"},
		{"top bot, theme without a top look: the role's look", withEmblems, noTop, Bot{Role: "lead"}, "hat"},
		{"top bot, theme without a top look, no look for the role", withEmblems, noTop, Bot{Role: "coordinator"}, ""},
		// 4. Any other bot: looks.roles.
		{"top bot without projects", noProjects, th, Bot{Role: "team lead"}, "hat"},
		{"loose bot beside the boxes", withEmblems, th, Bot{Parent: "top", Role: "manager"}, "hat"},
		{"builder without projects", noProjects, th, Bot{Parent: "hub", Role: "builder"}, "torch"},
		{"reviewer without projects (markers are for projects)", noProjects, th, Bot{Parent: "hub", Role: "reviewer"}, ""},
		{"no role", noProjects, th, Bot{Parent: "hub"}, ""},
		{"no theme", noProjects, nil, Bot{Parent: "hub", Role: "lead"}, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := tc.cfg.ItemOf(tc.bot, tc.th); got != tc.want {
				t.Errorf("ItemOf(%+v) = %q, want %q", tc.bot, got, tc.want)
			}
		})
	}
}

// Both fallbacks to the role's look, through an invented pack in a folder
// that offers role looks only (no markers, emblems or top look): a bot of
// a project and the top bot of a setup with projects wear what their role
// words pick, as in a setup without projects.
func TestLooksFallBackToRoles(t *testing.T) {
	dir := t.TempDir()
	svg := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><circle r="3"/></svg>`
	files := map[string]string{
		"theme.json": `{"format":"agent-monitor-theme/1","name":"Roles only",
		  "items":{"cap":{"kind":"worn","parts":[{"drawing":"d.svg"}]},"visor":{"kind":"worn","parts":[{"drawing":"d.svg"}]},
		           "monocle":{"kind":"worn","parts":[{"drawing":"d.svg"}]},"plume":{"kind":"worn","parts":[{"drawing":"d.svg"}]}},
		  "looks":{"roles":[{"words":["coordinator"],"item":"plume"},{"words":["lead","manager"],"item":"cap"},
		                    {"words":["builder"],"item":"visor"},{"words":["reviewer"],"item":"monocle"}]},
		  "logo":{"item":"cap"}}`,
		"d.svg": svg,
	}
	for name, text := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	p, _, err := theme.LoadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	c := mustParse(t, `{"version":1,
	  "projects":[{"key":"alpha"},{"key":"beta","emblem":"cap"}],
	  "bots":[
	    {"id":"top","name":"Top","role":"coordinator"},
	    {"id":"a1","name":"A1","parent":"top","project":"alpha","role":"builder"},
	    {"id":"a2","name":"A2","parent":"top","project":"alpha","role":"Code reviewer"},
	    {"id":"a3","name":"A3","parent":"top","project":"alpha","role":"poet"},
	    {"id":"b1","name":"B1","parent":"top","project":"beta","role":"builder"},
	    {"id":"loose","name":"Loose","parent":"top","role":"manager"}
	  ]}`)
	want := map[string]string{
		"top": "plume",                  // no top look: the role's
		"a1":  "visor", "a2": "monocle", // neither emblem nor marker: the role's
		"a3":    "",      // and nothing when no role look matches
		"b1":    "visor", // an emblem the theme does not offer is no emblem
		"loose": "cap",
	}
	for _, b := range c.Bots {
		if got := c.ItemOf(b, p.Theme); got != want[b.ID] {
			t.Errorf("%s wears %q, want %q", b.ID, got, want[b.ID])
		}
	}
	// The printed configuration names the same looks.
	out, err := Scrubbed(c, p.Theme)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range []string{`"item": "plume"`, `"item": "visor"`, `"item": "monocle"`} {
		if !strings.Contains(string(out), s) {
			t.Errorf("printed configuration lacks %s", s)
		}
	}
	// With a top look the top bot wears it, and a marker or an emblem
	// keeps the role's look away from a bot of a project.
	files["theme.json"] = strings.Replace(files["theme.json"], `{"words":["reviewer"],"item":"monocle"}]}`,
		`{"words":["reviewer"],"item":"monocle"}],"markers":[{"words":["builder"],"item":"cap"}],"top":"monocle","emblems":["plume"]}`, 1)
	must(t, os.WriteFile(filepath.Join(dir, "theme.json"), []byte(files["theme.json"]), 0o644))
	p, _, err = theme.LoadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	c.Projects[0].Emblem = "plume"
	want = map[string]string{"top": "monocle", "a1": "plume+cap", "a2": "plume", "a3": "plume", "b1": "cap", "loose": "cap"}
	for _, b := range c.Bots {
		if got := c.ItemOf(b, p.Theme); got != want[b.ID] {
			t.Errorf("with every look: %s wears %q, want %q", b.ID, got, want[b.ID])
		}
	}
}

// CheckEmblems compares the projects' emblems with the theme's.
func TestCheckEmblems(t *testing.T) {
	c := mustParse(t, `{"version":1,
	  "projects":[{"key":"a","emblem":"leaf"},{"key":"b","emblem":"rocket","parts":[{"key":"one","emblem":"hat"},{"key":"two","emblem":"old-leaf"}]}],
	  "bots":[{"id":"top","name":"Top"},{"id":"x","name":"X","parent":"top","project":"a"},
	    {"id":"y","name":"Y","parent":"top","project":"b","part":"one"},{"id":"z","name":"Z","parent":"top","project":"b","part":"two"}]}`)
	ps := CheckEmblems(c, testTheme())
	if len(ps) != 2 {
		t.Fatalf("problems:\n%s", ps.Error())
	}
	if ps[0].Where != `projects[1] ("b").emblem` || ps[0].Message != `"rocket" is not an emblem of the theme "Test looks"; choose one of: leaf, delta, badge` {
		t.Errorf("first: %s", ps[0])
	}
	if ps[1].Where != `projects[1] ("b").parts[0] ("one").emblem` || !strings.Contains(ps[1].Message, `"hat" is not an emblem`) {
		t.Errorf("second: %s", ps[1])
	}
	def, err := theme.LoadBuiltin(theme.BuiltinDefault)
	if err != nil {
		t.Fatal(err)
	}
	ps = CheckEmblems(c, def.Theme)
	if len(ps) != 4 || !strings.Contains(ps[0].Message, `which offers none`) {
		t.Errorf("default theme:\n%s", ps.Error())
	}
	if ps := CheckEmblems(mustParse(t, minimal), def.Theme); ps != nil {
		t.Errorf("no projects: %v", ps)
	}
}

// CheckDesigns also compares every item of a bot's own look
// with the pack: an item or an alias of one, or "none", is fine; another
// name is a problem naming the bot and the name, listing the pack's items.
func TestCheckDesigns(t *testing.T) {
	c := mustParse(t, `{"version":1,
	  "projects":[{"key":"a","emblem":"rocket"}],
	  "bots":[{"id":"top","name":"Top","item":"hat"},{"id":"x","name":"X","parent":"top","project":"a","item":"old-leaf+ghost"},
	    {"id":"y","name":"Y","parent":"top","item":"none"},{"id":"z","name":"Z","parent":"top","item":"crown"},{"id":"w","name":"W","parent":"top"}]}`)
	ps := CheckDesigns(c, testTheme())
	if len(ps) != 3 {
		t.Fatalf("problems:\n%s", ps.Error())
	}
	if ps[0].Where != `projects[0] ("a").emblem` || !strings.Contains(ps[0].Message, `"rocket" is not an emblem of the theme "Test looks"`) {
		t.Errorf("emblem: %s", ps[0])
	}
	want := `"ghost" is not an item of the theme "Test looks"; choose one of: badge, bell, delta, globe, hat, leaf, pin, torch (or "none")`
	if ps[1].Where != `bots[1] ("x").item` || ps[1].Message != want {
		t.Errorf("item: %s", ps[1])
	}
	if ps[2].Where != `bots[3] ("z").item` || !strings.Contains(ps[2].Message, `"crown" is not an item`) {
		t.Errorf("item: %s", ps[2])
	}
	empty := &theme.Theme{Name: "Bare", Items: map[string]*theme.Item{}}
	if ps := CheckDesigns(mustParse(t, `{"version":1,"bots":[{"id":"a","name":"A","item":"hat"}]}`), empty); len(ps) != 1 || !strings.Contains(ps[0].Message, `which has none`) {
		t.Errorf("a pack without items: %v", ps)
	}
	if ps := CheckDesigns(mustParse(t, minimal), testTheme()); ps != nil {
		t.Errorf("nothing named: %v", ps)
	}
	// The built-in examples name only designs of their own packs.
	for _, name := range ExampleNames() {
		ex, _ := Example(name)
		p, err := theme.LoadBuiltin(ex.ThemeBuiltin())
		if err != nil {
			t.Fatal(err)
		}
		if ps := CheckDesigns(ex, p.Theme); ps != nil {
			t.Errorf("%s: %v", name, ps)
		}
	}
}

// The built-in examples have no slime designs in their empty built-in themes.
func TestExampleLooks(t *testing.T) {
	for _, name := range ExampleNames() {
		c, _ := Example(name)
		p, err := theme.LoadBuiltin(c.ThemeBuiltin())
		if err != nil {
			t.Fatal(err)
		}
		if ps := CheckEmblems(c, p.Theme); ps != nil {
			t.Errorf("%s: %v", name, ps)
		}
		if p.HasSlimes() {
			t.Errorf("%s: built-in theme must not have slimes", name)
		}
		for _, b := range c.Bots {
			if got := c.ItemOf(b, p.Theme); got != "" {
				t.Errorf("%s: %s wears %q, want empty in built-in theme", name, b.ID, got)
			}
		}
	}
}

// The printed configuration names every bot's look; fed back, it parses and
// every bot looks the same. A reload carries the emblems and the theme over.
func TestLooksPrintAndMerge(t *testing.T) {
	c, _ := Example(ExampleStudio)
	p := testTheme()
	c.Projects[0].Emblem = "leaf"
	c.Projects[1].Emblem = "delta"
	c.Projects[2].Emblem = "badge"
	eff := Effective(c, p)
	if eff.Projects[0].Emblem != "leaf" || eff.Theme.Builtin != "example" {
		t.Errorf("printed projects = %+v theme %+v", eff.Projects, eff.Theme)
	}
	out, err := Scrubbed(c, p)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range []string{`"emblem": "badge"`, `"builtin": "example"`} {
		if !strings.Contains(string(out), s) {
			t.Errorf("printed configuration lacks %s", s)
		}
	}
	back, err := Parse(out)
	if err != nil {
		t.Fatalf("printed configuration does not parse: %v", err)
	}
	for i, b := range c.Bots {
		if got, want := back.ItemOf(back.Bots[i], p), c.ItemOf(b, p); got != want {
			t.Errorf("%s: printed back wears %q, want %q", b.ID, got, want)
		}
	}
}

func TestLooksPartEmblems(t *testing.T) {
	c, _ := Example(ExampleStudio)
	p := testTheme()
	Effective(c, p)
	// A part without an emblem is printed with its project's.
	split := mustParse(t, `{"version":1,"projects":[{"key":"x","emblem":"leaf","parts":[{"key":"a"},{"key":"b","emblem":"delta"},{"key":"c"}]}],
	  "bots":[{"id":"top","name":"Top"},{"id":"p","name":"P","parent":"top","project":"x","part":"a"},
	    {"id":"q","name":"Q","parent":"top","project":"x","part":"b","role":"builder"},{"id":"r","name":"R","parent":"top","project":"x","part":"c"}]}`)
	if ps := Effective(split, p).Projects[0].Parts; ps[0].Emblem != "leaf" || ps[1].Emblem != "delta" || ps[2].Emblem != "leaf" {
		t.Errorf("printed parts = %+v", ps)
	}
	if got := split.ItemOf(split.Bots[2], p); !strings.HasPrefix(got, "delta") {
		t.Errorf("a part's emblem: %q", got)
	}
	if c.Bots[1].Item != "" || split.Projects[0].Parts[0].Emblem != "" || split.Bots[1].Item != "" {
		t.Error("Effective changed the running configuration")
	}
}

func TestLooksMergeAndSchema(t *testing.T) {
	c, _ := Example(ExampleStudio)
	c.Projects[0].Emblem = "leaf"
	p := testTheme()
	// A reload that gives a project its emblem changes its bots' looks.
	run, _ := Example(ExampleStudio)
	run.Projects[0].Emblem = ""
	if got := run.ItemOf(run.Bots[1], p); got == "" {
		t.Fatalf("without an emblem the first builder has no role look")
	}
	m, restart := Merge(run, c)
	if len(restart) != 0 || m.Projects[0].Emblem != "leaf" {
		t.Fatalf("merge: %v %+v", restart, m.Projects)
	}
	if got := m.ItemOf(m.Bots[1], p); !strings.HasPrefix(got, "leaf+") {
		t.Errorf("after a reload the first builder wears %q", got)
	}
	// The schema takes any short name as an emblem (the theme decides).
	s := string(SchemaJSON())
	if strings.Count(s, `"emblem"`) != 2 {
		t.Errorf("schema emblems")
	}
}
