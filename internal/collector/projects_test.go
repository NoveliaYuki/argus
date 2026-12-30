package collector

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
	"agentmonitor/internal/theme"
)

func projectsConfig() *config.Config {
	return &config.Config{
		Version: 1,
		Teams:   []config.Team{{Key: "core", Label: "Coordination", Color: "#c4a7e7"}},
		Projects: []config.Project{
			{Key: "alpha", Label: "Alpha", Color: "#f6a560"},
			{Key: "delta", Label: "Delta", Color: "#39c5bb", Parts: []config.Part{{Key: "web", Label: "Web"}, {Key: "app", Label: "App"}, {Key: "docs", Label: "Docs"}}},
		},
		Bots: []config.Bot{
			{ID: "boss", Name: "Conductor", Role: "coordinator", Team: "core"},
			{ID: "a1", Name: "Ada", Parent: "boss", Role: "builder", Project: "alpha"},
			{ID: "a2", Name: "Bea", Parent: "boss", Role: "reviewer", Project: "alpha"},
			{ID: "kw", Name: "Kip", Parent: "boss", Role: "builder", Project: "delta", Part: "web"},
			{ID: "ka", Name: "Kat", Parent: "boss", Role: "builder", Project: "delta", Part: "app"},
			{ID: "kd", Name: "Kid", Parent: "boss", Role: "reviewer", Project: "delta", Part: "docs"},
			{ID: "keeper", Name: "Keeper", Parent: "boss", Role: "archivist"},
		},
	}
}

// The snapshot names every bot's project and box and lists the boxes; the
// projects are teams, so mail inside a project or between two parts of one
// project counts for that project's team.
func TestProjectsInSnapshotAndEvents(t *testing.T) {
	c, src, clk := newTest(t, func(o *Options) { o.Config = projectsConfig() })
	src.set(func(o *model.Observation) {
		for _, id := range []string{"a1", "a2", "kw", "ka", "kd", "keeper"} {
			o.Bots[id] = model.BotObservation{Known: true, LastActive: start.Add(-time.Hour)}
		}
	})
	sub, _ := c.Subscribe()
	defer sub.Close()
	c.tick(context.Background())
	drain(sub)

	snap := c.Snapshot(context.Background())
	checkTeamsAndBoxes(t, snap)

	checkProjectViews(t, snap)

	clk.Add(3 * time.Second)
	now := clk.Now()
	src.set(func(o *model.Observation) {
		o.Mails = append(o.Mails,
			model.Mail{ID: "r1", From: "a1", To: "a2", Subject: "REVIEW: the parser", Time: now.Add(-time.Second)},
			model.Mail{ID: "k1", From: "kw", To: "ka", Subject: "FYI: new endpoint", Time: now.Add(-time.Second)},
			model.Mail{ID: "c1", From: "keeper", To: "a2", Subject: "FYI: the archive index", Time: now.Add(-time.Second)})
	})
	c.tick(context.Background())
	got := map[string]string{}
	for _, e := range events(t, drain(sub)) {
		got[e.Bot] = strings.Join(e.Teams, ",")
	}
	if got["a1"] != "alpha" || got["kw"] != "delta" || got["keeper"] != "alpha" {
		t.Errorf("event teams = %v", got)
	}
}

// checkTeamsAndBoxes checks the teams and boxes of the projects.
func checkTeamsAndBoxes(t *testing.T, snap model.Snapshot) {
	var keys []string
	for _, tm := range snap.Teams {
		keys = append(keys, tm.Key)
		if tm.Project != (tm.Key == "alpha" || tm.Key == "delta") {
			t.Errorf("team %+v", tm)
		}
	}
	if strings.Join(keys, ",") != "core,alpha,delta" {
		t.Errorf("teams = %v", keys)
	}
	if len(snap.Boxes) != 4 || snap.Boxes[1].Key != "delta/web" || snap.Boxes[1].Label != "Delta · Web" || snap.Boxes[3].Team != "delta" {
		t.Errorf("boxes = %+v", snap.Boxes)
	}
}

// checkProjectViews checks where each bot stands and the boxes in the JSON.
func checkProjectViews(t *testing.T, snap model.Snapshot) {
	views := map[string]model.BotView{}
	for _, v := range snap.Bots {
		views[v.ID] = v
	}
	if v := views["ka"]; v.Team != "delta" || v.Project != "delta" || v.Box != "delta/app" {
		t.Errorf("ka = %+v", v)
	}
	if v := views["keeper"]; v.Team != "" || v.Box != "" || v.Project != "" {
		t.Errorf("keeper = %+v", v)
	}
	raw, _ := json.Marshal(snap)
	if !strings.Contains(string(raw), `"boxes":[{"key":"alpha","team":"alpha","label":"Alpha","color":"#f6a560"}`) {
		t.Errorf("snapshot JSON lacks the boxes: %s", raw)
	}
}

// The snapshot gives every bot its whole look under the theme in use
// (config.Config.ItemOf): the project's or part's emblem with the role
// marker, the theme's top look for the top bot, the role's look for a loose
// bot.
func TestSnapshotLooks(t *testing.T) {
	dir := t.TempDir()
	svg := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><circle cx="60" cy="60" r="10"/></svg>`
	pack := `{
	  "format":"agent-monitor-theme/1","name":"Synthetic",
	  "items":{
	    "plain":{"kind":"worn","body":"flat","parts":[{"drawing":"a.svg"}]},
	    "topa":{"kind":"worn","parts":[{"drawing":"a.svg"}]},
	    "topb":{"kind":"worn","parts":[{"drawing":"a.svg"}]},
	    "em1":{"kind":"worn","parts":[{"drawing":"a.svg"}]},
	    "em2":{"kind":"worn","parts":[{"drawing":"a.svg"}]},
	    "mk1":{"kind":"worn","parts":[{"drawing":"a.svg"}]},
	    "mk2":{"kind":"worn","parts":[{"drawing":"a.svg"}]},
	    "hat":{"kind":"worn","parts":[{"drawing":"a.svg"}]}
	  },
	  "looks":{
	    "top":"topa+topb",
	    "emblems":["em1","em2"],
	    "roles":[{"words":["manager"],"item":"hat"},{"words":["builder"],"item":"mk1"},{"words":["reviewer"],"item":"mk2"}],
	    "markers":[{"words":["builder"],"item":"mk1"},{"words":["reviewer"],"item":"mk2"}]
	  },
	  "logo":{"item":"plain"}
	}`
	if err := os.WriteFile(filepath.Join(dir, "theme.json"), []byte(pack), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "a.svg"), []byte(svg), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg := projectsConfig()
	cfg.Theme = config.ThemeSetting{Dir: dir}
	cfg.Projects[0].Emblem = "em1"
	cfg.Projects[1].Parts[0].Emblem = "em2"
	cfg.Bots[6].Role = "manager"
	m := theme.NewManager(cfg.ThemeSource(), theme.ManagerOptions{})
	c, _, _ := newTest(t, func(o *Options) { o.Config = cfg; o.Theme = m })
	want := map[string]string{"boss": "topa+topb", "a1": "em1+mk1", "a2": "em1+mk2", "kw": "em2+mk1", "ka": "mk1", "kd": "mk2", "keeper": "hat"}
	snap := c.Snapshot(context.Background())
	if len(snap.Bots) != len(want) {
		t.Fatalf("snapshot has %d bots", len(snap.Bots))
	}
	for _, v := range snap.Bots {
		if v.Item != want[v.ID] {
			t.Errorf("%s wears %q in the snapshot, want %q", v.ID, v.Item, want[v.ID])
		}
	}
}
