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

// An invented theme pack in a folder.
const (
	packJSON = `{"format":"agent-monitor-theme/1","name":"%s",
	  "items":{"badge":{"kind":"worn","parts":[{"drawing":"badge.svg"}]},"pin":{"kind":"worn","parts":[{"drawing":"badge.svg"}]}},
	  "looks":{"roles":[{"words":["lead"],"item":"badge"}],"emblems":["pin"]},
	  "logo":{"item":"badge"}}`
	badgeSVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><circle r="3"/></svg>`
)

func writeFile(t *testing.T, path, text string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	// Written in one step with a later time, whatever the file system's resolution.
	if err := putFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

func themePack(t *testing.T, name string) string {
	t.Helper()
	dir := t.TempDir()
	writeFile(t, filepath.Join(dir, "theme.json"), strings.Replace(packJSON, "%s", name, 1))
	writeFile(t, filepath.Join(dir, "badge.svg"), badgeSVG)
	return dir
}

func snapshotOf(t *testing.T, ms []Message) *model.Snapshot {
	t.Helper()
	for _, m := range ms {
		if m.Event == EventSnapshot {
			var s model.Snapshot
			if err := json.Unmarshal(m.Data, &s); err != nil {
				t.Fatal(err)
			}
			return &s
		}
	}
	return nil
}

func notice(s model.State, id string) string {
	for _, n := range s.Notices {
		if n.ID == id {
			return n.Text
		}
	}
	return ""
}

// A changed pack reaches an open page as a fresh snapshot with a new
// app.theme id; a broken one keeps the last good pack and says why; the
// fix clears the notice.
func TestThemeReloadWhileWatched(t *testing.T) {
	dir := themePack(t, "First")
	cfg := testConfig()
	cfg.Theme = config.ThemeSetting{Dir: dir}
	m := theme.NewManager(cfg.ThemeSource(), theme.ManagerOptions{MinInterval: time.Nanosecond})
	c, _, clk := newTest(t, func(o *Options) { o.Config = cfg; o.Theme = m })
	sub, _ := c.Subscribe()
	defer sub.Close()
	first := snapshotOf(t, []Message{sub.Snapshot})
	if first.App.Theme.Name != "First" || first.App.Theme.ID == "" || first.App.Theme.Builtin != "" || first.App.Theme.Problem != "" {
		t.Fatalf("theme %+v", first.App.Theme)
	}
	if first.Bots[1].Item != "badge" { // the lead
		t.Errorf("look %q", first.Bots[1].Item)
	}
	c.tickChecked()
	drain(sub)

	writeFile(t, filepath.Join(dir, "theme.json"), strings.Replace(strings.Replace(packJSON, "%s", "Second", 1), `"item":"badge"}],"emblems"`, `"item":"pin"}],"emblems"`, 1))
	clk.Add(time.Second)
	c.tickChecked()
	snap := snapshotOf(t, drain(sub))
	if snap == nil || snap.App.Theme.Name != "Second" || snap.App.Theme.ID == first.App.Theme.ID {
		t.Fatalf("after a change: %+v", snap)
	}
	if snap.Bots[1].Item != "pin" {
		t.Errorf("the new looks are not applied: %q", snap.Bots[1].Item)
	}

	checkBrokenThenFixed(t, c, clk, sub, dir)
}

// checkBrokenThenFixed breaks the pack, then mends it, and checks what is shown.
func checkBrokenThenFixed(t *testing.T, c *Collector, clk *clock, sub *Subscription, dir string) {
	var snap *model.Snapshot
	// Broken: the last good pack stays; the notice and app.theme.problem
	// say why (redacted).
	writeFile(t, filepath.Join(dir, "theme.json"), `{"format":"sk-abcdefghijklmnop1234567890","name":"x","items":{"badge":{"kind":"worn","parts":[{"drawing":"badge.svg"}]}},"logo":{"item":"badge"}}`)
	clk.Add(time.Second)
	c.tickChecked()
	snap = snapshotOf(t, drain(sub))
	if snap == nil || snap.App.Theme.Name != "Second" || !strings.Contains(snap.App.Theme.Problem, "theme.json: ") {
		t.Fatalf("broken: %+v", snap)
	}
	text := notice(snap.State, "theme")
	if !strings.HasPrefix(text, "The theme in ") || !strings.Contains(text, " has a problem: theme.json: format: ") || !strings.HasSuffix(text, "The last good version is shown.") {
		t.Errorf("notice %q", text)
	}
	if strings.Contains(snap.App.Theme.Problem+text, "sk-abc") || !strings.Contains(snap.App.Theme.Problem, "[redacted]") {
		t.Errorf("not redacted: %q / %q", snap.App.Theme.Problem, text)
	}

	// Fixed.
	writeFile(t, filepath.Join(dir, "theme.json"), strings.Replace(packJSON, "%s", "Third", 1))
	clk.Add(time.Second)
	c.tickChecked()
	snap = snapshotOf(t, drain(sub))
	if snap == nil || snap.App.Theme.Name != "Third" || snap.App.Theme.Problem != "" || notice(snap.State, "theme") != "" {
		t.Fatalf("fixed: %+v", snap)
	}
	// Nothing changed: no snapshot.
	clk.Add(time.Second)
	c.tickChecked()
	if s := snapshotOf(t, drain(sub)); s != nil {
		t.Error("a snapshot without a change")
	}
}

// Nothing of the pack is looked at while no page is open; the first page
// gets the version on disk.
func TestThemeNotLookedAtWithoutPage(t *testing.T) {
	dir := themePack(t, "Before")
	cfg := testConfig()
	cfg.Theme = config.ThemeSetting{Dir: dir}
	m := theme.NewManager(cfg.ThemeSource(), theme.ManagerOptions{MinInterval: time.Nanosecond})
	c, _, _ := newTest(t, func(o *Options) { o.Config = cfg; o.Theme = m; o.Now = time.Now; o.Interval = 20 * time.Millisecond })
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { _ = c.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()
	writeFile(t, filepath.Join(dir, "theme.json"), strings.Replace(packJSON, "%s", "After", 1))
	time.Sleep(150 * time.Millisecond)
	if got := m.Info().Name; got != "Before" {
		t.Fatalf("the pack was looked at with nobody watching: %q", got)
	}
	sub, _ := c.Subscribe()
	defer sub.Close()
	deadline := time.Now().Add(2 * time.Second)
	for m.Info().Name != "After" && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if m.Info().Name != "After" {
		t.Fatal("the change was not picked up while watched")
	}
}

// A configuration reload that chooses another pack applies it without a
// restart; a reload that names a design the pack it chooses does not have
// is refused (the last good settings stay, a notice names the
// project or bot and the missing name); a pack that stops having a name
// the configuration uses is a notice, and those bots wear nothing for it.
func TestThemeSettingReloadAndDesigns(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")
	cfg := &config.Config{Version: 1,
		Projects: []config.Project{{Key: "alpha", Emblem: "pin"}},
		Bots: []config.Bot{
			{ID: "boss", Name: "Boss", Role: "lead"},
			{ID: "a1", Name: "Ada", Parent: "boss", Project: "alpha", Role: "builder"},
		},
	}
	dir := themePack(t, "Mine")
	cfg.Theme = config.ThemeSetting{Dir: dir}
	save := func(c *config.Config) {
		b, _ := json.Marshal(c)
		writeFile(t, path, string(b))
	}
	save(cfg)
	m := theme.NewManager(cfg.ThemeSource(), theme.ManagerOptions{MinInterval: time.Nanosecond})
	c, _, clk := newTest(t, func(o *Options) { o.Config = cfg; o.Theme = m; o.Watcher = config.NewWatcher(path) })
	sub, _ := c.Subscribe()
	defer sub.Close()
	s := snapshotOf(t, []Message{sub.Snapshot})
	if s.Bots[1].Item != "pin" || notice(s.State, "designs") != "" {
		t.Fatalf("start: %q %+v", s.Bots[1].Item, s.State.Notices)
	}
	c.tickChecked()
	drain(sub)
	step := func() *model.Snapshot {
		clk.Add(time.Second)
		c.tickChecked()
		drain(sub)
		snap := c.Snapshot(context.Background())
		return &snap
	}

	// The built-in example does not offer "pin": the reload is refused,
	// "Mine" and the look stay.
	ex := *cfg
	ex.Theme = config.ThemeSetting{Builtin: theme.BuiltinExample}
	save(&ex)
	snap := step()
	text := notice(snap.State, "config")
	if !strings.Contains(text, "the last good settings stay in use") || !strings.Contains(text, `projects[0] ("alpha").emblem: "pin" is not an emblem of the theme "Example", which offers none`) {
		t.Errorf("refused reload notice %q", text)
	}
	if snap.App.Theme.Name != "Mine" || snap.Bots[1].Item != "pin" {
		t.Errorf("the last good settings did not stay: %q %q", snap.App.Theme.Name, snap.Bots[1].Item)
	}

	// A bot's own item the pack does not have: refused too.
	ghost := *cfg
	ghost.Bots = append([]config.Bot(nil), cfg.Bots...)
	ghost.Bots[0].Item = "ghost"
	save(&ghost)
	snap = step()
	if text := notice(snap.State, "config"); !strings.Contains(text, `bots[0] ("boss").item: "ghost" is not an item of the theme "Mine"; choose one of: badge, pin (or "none")`) {
		t.Errorf("item notice %q", text)
	}
	if snap.Bots[0].Item != "badge" {
		t.Errorf("look %q after a refused reload", snap.Bots[0].Item)
	}

	// A good configuration again: applied, the notice gone.
	good := *cfg
	good.Bots = append([]config.Bot(nil), cfg.Bots...)
	good.Bots[0].Item = "pin"
	save(&good)
	snap = step()
	if notice(snap.State, "config") != "" || snap.Bots[0].Item != "pin" {
		t.Errorf("good again: %+v %q", snap.State.Notices, snap.Bots[0].Item)
	}

	// The pack gains an item and the configuration names it at the same
	// time: the reload is judged against the pack as it is now, and applied.
	writeFile(t, filepath.Join(dir, "theme.json"), strings.Replace(strings.Replace(packJSON, "%s", "Mine", 1), `"items":{`, `"items":{"comet":{"kind":"worn","parts":[{"drawing":"badge.svg"}]},`, 1))
	both := good
	both.Bots = append([]config.Bot(nil), good.Bots...)
	both.Bots[0].Item = "comet"
	save(&both)
	snap = step()
	if notice(snap.State, "config") != "" || notice(snap.State, "designs") != "" || snap.Bots[0].Item != "comet" {
		t.Errorf("pack and configuration changed together: %+v %q", snap.State.Notices, snap.Bots[0].Item)
	}
	save(&good)
	step()

	checkEmblemDropped(t, dir, step)
}

// checkEmblemDropped makes the pack stop offering the configured emblem, the
// configuration unchanged: a notice, and those bots wear no emblem.
func checkEmblemDropped(t *testing.T, dir string, step func() *model.Snapshot) {
	var text string
	var snap *model.Snapshot
	writeFile(t, filepath.Join(dir, "theme.json"), strings.Replace(strings.Replace(packJSON, "%s", "Mine", 1), `"emblems":["pin"]`, `"emblems":["badge"]`, 1))
	snap = step()
	text = notice(snap.State, "designs")
	if !strings.Contains(text, `projects[0] ("alpha").emblem: "pin" is not an emblem of the theme "Mine"; choose one of: badge`) || !strings.Contains(text, "those bots wear nothing for it") {
		t.Errorf("designs notice %q", text)
	}
	if strings.HasPrefix(snap.Bots[1].Item, "pin") {
		t.Errorf("a bot still wears the emblem the pack dropped: %q", snap.Bots[1].Item)
	}
	for _, n := range snap.State.Notices {
		if n.ID == "restart" {
			t.Errorf("a theme change asks for a restart: %q", n.Text)
		}
	}
}
