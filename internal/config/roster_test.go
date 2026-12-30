package config

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

// A roster file next to the configuration: its bot list is read at start
// and when it changes, merged into the setup; the configuration's own
// settings stay and nothing is written. Every name here is invented.

// ownConfig is a configuration with a project "pond" (a lead, Heron, and a
// reviewer) and a project "dune" split into parts, its own colour and label.
const ownConfig = `{
  "version": 1,
  "source": {"kind": "demo"},
  "projects": [
    {"key": "pond", "label": "Pond", "color": "#4fd1c5"},
    {"key": "dune", "label": "Dune", "color": "#f6a560", "parts": [{"key": "site"}, {"key": "tool"}]}
  ],
  "bots": [
    {"id": "hub", "name": "Hub", "role": "coordinator"},
    {"id": "heron", "name": "Heron", "parent": "hub", "role": "lead", "project": "pond"},
    {"id": "newt", "name": "Newt", "parent": "hub", "role": "reviewer", "project": "pond"},
    {"id": "sand", "name": "Sand", "parent": "hub", "role": "lead", "project": "dune", "part": "site"},
    {"id": "wind", "name": "Wind", "parent": "hub", "role": "reviewer", "project": "dune", "part": "tool"}
  ]
}`

func rosterJSON(bots ...string) string {
	return `{"schema_version": 1, "app": {"port": 9}, "source": {"adapter": "x"}, "show_unlisted": false,
	  "groups": [{"id": "heron", "label": "Pond"}], "mail_kinds": {"PING": "pinged {to}"}, "bots": [` + strings.Join(bots, ",") + `]}`
}

func ids(c *Config) []string {
	var out []string
	for _, b := range c.Bots {
		out = append(out, b.ID)
	}
	return out
}

func setup(t *testing.T, cfg, roster string) (cfgPath string) {
	t.Helper()
	dir := t.TempDir()
	cfgPath = writeFile(t, dir, "team.json", cfg)
	if roster != "" {
		writeFile(t, dir, "config.json", roster)
	}
	return cfgPath
}

// checkOwnUntouched checks that the configuration's own bots and settings are
// as they were written.
func checkOwnUntouched(t *testing.T, c *Config) {
	t.Helper()
	if b, _ := c.Bot("hub"); b.Name != "Hub" || b.Role != "coordinator" {
		t.Errorf("a bot of the configuration was changed: %+v", b)
	}
	if b, _ := c.Bot("heron"); b.Name != "Heron" {
		t.Errorf("a bot of the configuration was changed: %+v", b)
	}
	if len(c.Projects) != 2 || c.Projects[0].Color != "#4fd1c5" || c.Projects[0].Label != "Pond" || c.SourceKind() != SourceDemo || c.EffectivePort() != DefaultPort {
		t.Errorf("settings of the configuration changed: %+v port %d", c.Projects, c.EffectivePort())
	}
}

func TestRosterAddsTheBotsTheConfigurationLacks(t *testing.T) {
	p := setup(t, ownConfig, rosterJSON(
		`{"id":"hub","name":"Renamed hub","role":"x"}`,
		`{"id":"heron","name":"Other Heron","parent":"hub","role":"lead"}`,
		`{"id":"ferret","name":"Ferret","parent":"hub","role":"release","description":"Releases it.","model":"m1","roleKey":"helper","accessory":"hat","character":"slime","folder":"ferret","side":"left","future":{"a":1}}`,
		`{"id":"otter","name":"Otter","parent":"hub","role":"helper","side":"right"}`))
	c, _, err := Resolve(ResolveOptions{ConfigFlag: p, Getenv: noEnv})
	if err != nil {
		t.Fatal(err)
	}
	if got, want := ids(c), []string{"hub", "heron", "newt", "sand", "wind", "ferret", "otter"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("bots %v, want %v", got, want)
	}
	checkOwnUntouched(t, c)
	f, _ := c.Bot("ferret")
	if f.Name != "Ferret" || f.Role != "release" || f.Description != "Releases it." || f.Model != "m1" || f.Folder != "ferret" || f.Parent != "hub" || f.Side != "left" || f.Item != "" || f.Character != "" {
		t.Errorf("ferret: %+v", f)
	}
	if o, _ := c.Bot("otter"); o.Side != "right" {
		t.Errorf("otter: %+v", o)
	}
}

func TestRosterBotOfALeadsGroupTakesTheLeadsProject(t *testing.T) {
	cases := map[string]string{
		"its own project":         `{"id":"ferret","name":"Ferret","parent":"hub","role":"release","project":"pond"}`,
		"its group":               `{"id":"ferret","name":"Ferret","parent":"hub","role":"release","group":"HERON"}`,
		"a parent with a project": `{"id":"ferret","name":"Ferret","parent":"heron","role":"release"}`,
		"a parent chain":          `{"id":"ferret","name":"Ferret","parent":"mole","role":"release"}`,
	}
	for name, bot := range cases {
		t.Run(name, func(t *testing.T) {
			mole := `{"id":"mole","name":"Mole","parent":"heron","role":"helper"}`
			p := setup(t, ownConfig, rosterJSON(bot, mole))
			c, o, err := Resolve(ResolveOptions{ConfigFlag: p, Getenv: noEnv})
			if err != nil || o.Roster.Note != "" {
				t.Fatalf("%v %q", err, o.Roster.Note)
			}
			f, _ := c.Bot("ferret")
			if f.Project != "pond" || f.Parent != "hub" || f.Part != "" {
				t.Errorf("ferret: %+v", f)
			}
			// right after the lead (or after the bots of the lead's roster already placed), before the other bots
			hi, fi := indexOf(c, "heron"), indexOf(c, "ferret")
			if name != "its own project" && fi != hi+1 && fi != hi+2 {
				t.Errorf("ferret is not beside the lead: %v", ids(c))
			}
			if m, _ := c.Bot("mole"); m.Project != "pond" || m.Parent != "hub" {
				t.Errorf("mole (a bot under the lead) should join the lead's project: %+v", m)
			}
			boxes := c.EffectiveBoxes()
			if len(boxes) != 3 || boxes[0].Key != "pond" {
				t.Errorf("boxes %+v", boxes)
			}
		})
	}
}

func indexOf(c *Config, id string) int {
	for i, b := range c.Bots {
		if b.ID == id {
			return i
		}
	}
	return -1
}

func TestRosterBotOfAProjectWithPartsTakesTheLeadsPart(t *testing.T) {
	p := setup(t, ownConfig, rosterJSON(
		`{"id":"ferret","name":"Ferret","parent":"sand","role":"release"}`,
		`{"id":"moth","name":"Moth","parent":"hub","role":"release","project":"dune","part":"tool"}`,
		`{"id":"lark","name":"Lark","parent":"hub","role":"release","project":"dune"}`))
	c, o, err := Resolve(ResolveOptions{ConfigFlag: p, Getenv: noEnv})
	if err != nil || o.Roster.Note != "" {
		t.Fatalf("%v %q", err, o.Roster.Note)
	}
	if f, _ := c.Bot("ferret"); f.Project != "dune" || f.Part != "site" {
		t.Errorf("ferret: %+v", f)
	}
	if m, _ := c.Bot("moth"); m.Project != "dune" || m.Part != "tool" {
		t.Errorf("moth: %+v", m)
	}
	// "dune" is split into parts and lark names none: it stands under its parent, outside any box.
	if l, _ := c.Bot("lark"); l.Project != "" || l.Parent != "hub" {
		t.Errorf("lark: %+v", l)
	}
}

func TestRosterOrderParentsFirstAndUnknownParents(t *testing.T) {
	p := setup(t, ownConfig, rosterJSON(
		`{"id":"b","name":"B","parent":"a","role":"x"}`,
		`{"id":"a","name":"A","parent":"hub","role":"x"}`,
		`{"id":"c","name":"C","parent":"nobody","role":"x"}`,
		`{"id":"loop1","name":"L1","parent":"loop2"}`,
		`{"id":"loop2","name":"L2","parent":"loop1"}`,
		`{"id":"self","name":"Self","parent":"self"}`,
		`{"id":"top","name":"Top"}`,
		`{"id":"bad id","name":"x"}`,
		`{"id":"A","name":"duplicate in another case"}`,
		`{"id":"hub-x","name":"Hub X","parent":"hub","folder":"a/b"}`,
		`{"id":"hub-w","name":"Hub W","parent":"hub","folder":"a\nb"}`,
		`{"id":"hub-y","name":"Hub Y","parent":"hub","folder":"~/y","side":"up"}`,
		`{"id":"hub-z","name":"Hub Z","parent":"heron","folder":"..","group":"unknown"}`,
		"7", `"text"`))
	c, o, err := Resolve(ResolveOptions{ConfigFlag: p, Getenv: noEnv})
	if err != nil || o.Roster.Note != "" {
		t.Fatalf("%v %q", err, o.Roster.Note)
	}
	for id, parent := range map[string]string{"a": "hub", "b": "a", "c": "hub", "loop1": "hub", "self": "hub", "top": "hub", "hub-x": "hub"} {
		if b, ok := c.Bot(id); !ok || b.Parent != parent {
			t.Errorf("%s: %+v", id, b)
		}
	}
	if indexOf(c, "a") > indexOf(c, "b") {
		t.Errorf("a parent is listed after its child: %v", ids(c))
	}
	if _, ok := c.Bot("bad id"); ok {
		t.Error("an invalid id was taken")
	}
	if b, _ := c.Bot("a"); b.Name != "A" {
		t.Errorf("the second a (another case) replaced the first: %+v", b)
	}
	if b, _ := c.Bot("hub-x"); b.Folder != "" {
		t.Errorf("an unusable folder was taken: %+v", b)
	}
	if b, _ := c.Bot("hub-y"); b.Folder != "~/y" || b.Side != "" {
		t.Errorf("hub-y: %+v", b)
	}
	if b, _ := c.Bot("hub-z"); b.Folder != "" || b.Project != "pond" {
		t.Errorf("hub-z: %+v", b)
	}
	if o.Roster.Added != len(c.Bots)-5 {
		t.Errorf("added %d of %d", o.Roster.Added, len(c.Bots))
	}
}

func TestRosterOfKnownBotsOnlyChangesNothing(t *testing.T) {
	p := setup(t, ownConfig, rosterJSON(`{"id":"hub","name":"Other"}`, `{"id":"HERON","name":"Other","parent":"hub"}`))
	c, o, err := Resolve(ResolveOptions{ConfigFlag: p, Getenv: noEnv})
	if err != nil || len(c.Bots) != 5 || o.Roster.Added != 0 || o.Roster.Note != "" {
		t.Fatalf("%v %d %+v", err, len(c.Bots), o.Roster)
	}
	if b, _ := c.Bot("hub"); b.Name != "Hub" {
		t.Errorf("%+v", b)
	}
}

func TestRosterTextIsOneShortLine(t *testing.T) {
	long := strings.Repeat("x", 500)
	p := setup(t, ownConfig, rosterJSON(
		fmt.Sprintf(`{"id":"ferret","name":"Fer\nret\u0000 %s","parent":"hub","role":"re\tlease","description":%q,"model":"� bad é"}`, long, long)))
	c, _, _ := Resolve(ResolveOptions{ConfigFlag: p, Getenv: noEnv})
	f, ok := c.Bot("ferret")
	if !ok || strings.ContainsAny(f.Name+f.Role+f.Description, "\n\t\x00") || len([]rune(f.Name)) > maxName || len([]rune(f.Description)) > maxDescription || f.Role != "re lease" {
		t.Errorf("ferret: %+v", f)
	}
	if got := oneLine("a\xffb", 10); got != "ab" {
		t.Errorf("invalid UTF-8: %q", got)
	}
}

func TestRosterOnlyWhenItIsOneAndNeverFailsTheLoad(t *testing.T) {
	cases := []struct {
		name, roster, note string // note: part of the note an explicit roster gets ("" none)
		listedDefault      bool   // the note is also told for the default file
	}{
		{"an ordinary configuration file", `{"version": 1, "bots": [{"id":"x"}]}`, "not a roster", false},
		{"another schema version", `{"schema_version": 2, "bots": [{"id":"x"}]}`, "schema_version", true},
		{"not JSON", `{"schema_version": 1, "bots": [`, "not a JSON object", true},
		{"a list", `[1]`, "not a JSON object", true},
		{"no bots", `{"schema_version": 1}`, "", false},
		{"empty", ` `, "not a JSON object", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p := setup(t, ownConfig, tc.roster)
			c, o, err := Resolve(ResolveOptions{ConfigFlag: p, Getenv: noEnv})
			if err != nil || len(c.Bots) != 5 {
				t.Fatalf("the load failed or changed: %v %d", err, len(c.Bots))
			}
			if tc.listedDefault != (o.Roster.Note != "") || (tc.listedDefault && !strings.Contains(o.Roster.Note, tc.note)) {
				t.Errorf("default note %q", o.Roster.Note)
			}
			// the same file named in the configuration
			explicit := strings.Replace(ownConfig, `"version": 1,`, `"version": 1, "roster": {"file": "`+filepath.ToSlash(filepath.Join(filepath.Dir(p), "config.json"))+`"},`, 1)
			p2 := writeFile(t, filepath.Dir(p), "team2.json", explicit)
			c, o, err = Resolve(ResolveOptions{ConfigFlag: p2, Getenv: noEnv})
			if err != nil || len(c.Bots) != 5 {
				t.Fatalf("the load failed or changed: %v %d", err, len(c.Bots))
			}
			if (tc.note != "") != (o.Roster.Note != "") || !strings.Contains(o.Roster.Note, tc.note) {
				t.Errorf("explicit note %q", o.Roster.Note)
			}
		})
	}
}

func TestRosterFindingTheFile(t *testing.T) {
	dir := t.TempDir()
	// the configuration is config.json itself: no roster, whatever it holds
	self := writeFile(t, dir, "config.json", rosterJSON(`{"id":"x"}`))
	if p, _ := RosterPath(&Config{}, self); p != "" {
		t.Errorf("path %q", p)
	}
	own := writeFile(t, dir, "team.json", ownConfig)
	if p, ex := RosterPath(mustParse(t, ownConfig), own); p != self || ex {
		t.Errorf("default %q %v", p, ex)
	}
	if p, _ := RosterPath(mustParse(t, ownConfig), self); p != "" {
		t.Errorf("the configuration file itself is no roster: %q", p)
	}
	// the same file reached by another name
	link := filepath.Join(dir, "link.json")
	if err := os.Link(self, link); err == nil {
		if p, _ := RosterPath(mustParse(t, ownConfig), link); p != "" {
			t.Errorf("a second name of the configuration is no roster: %q", p)
		}
	}
	if p, _ := RosterPath(mustParse(t, ownConfig), ""); p != "" {
		t.Errorf("an example has no roster: %q", p)
	}
}

func TestRosterSwitchedOffOrNamed(t *testing.T) {
	dir := t.TempDir()
	self := writeFile(t, dir, "config.json", rosterJSON(`{"id":"x"}`))
	own := writeFile(t, dir, "team.json", ownConfig)
	off := mustParse(t, strings.Replace(ownConfig, `"version": 1,`, `"version": 1, "roster": {"enabled": false},`, 1))
	if off.RosterOn() {
		t.Error("enabled false is on")
	}
	if p, _ := RosterPath(off, own); p != "" {
		t.Errorf("switched off: %q", p)
	}
	c, o, _ := Resolve(ResolveOptions{ConfigFlag: own, Getenv: noEnv})
	if o.Roster.Path != self || o.Roster.Added != 1 || len(c.Bots) != 6 {
		t.Errorf("the roster read: %+v", o.Roster)
	}
	named := mustParse(t, strings.Replace(ownConfig, `"version": 1,`, `"version": 1, "roster": {"file": "~/team/roster.json"},`, 1))
	if p, ex := RosterPath(named, own); !ex || !strings.HasSuffix(filepath.ToSlash(p), "/team/roster.json") || strings.Contains(p, "~") {
		t.Errorf("named %q %v", p, ex)
	}
	expectProblem(t, strings.Replace(ownConfig, `"version": 1,`, `"version": 1, "roster": {"file": "roster.json"},`, 1), "roster.file", "full path")
	expectProblem(t, strings.Replace(ownConfig, `"version": 1,`, `"version": 1, "roster": {"files": "x"},`, 1), "roster", "unknown setting")
	expectProblem(t, strings.Replace(ownConfig, `"version": 1,`, `"version": 1, "roster": {"enabled": "no"},`, 1), "roster.enabled", "true or false")
	// a switched-off roster adds nothing even when it exists
	writeFile(t, dir, "config.json", rosterJSON(`{"id":"ferret","name":"Ferret","parent":"hub"}`))
	offFile := writeFile(t, dir, "off.json", strings.Replace(ownConfig, `"version": 1,`, `"version": 1, "roster": {"enabled": false},`, 1))
	if c, _, _ := Resolve(ResolveOptions{ConfigFlag: offFile, Getenv: noEnv}); len(c.Bots) != 5 {
		t.Errorf("a switched-off roster added bots: %v", ids(c))
	}
	if c, _, _ := Resolve(ResolveOptions{ConfigFlag: own, Getenv: noEnv}); len(c.Bots) != 6 {
		t.Errorf("the default roster added nothing: %v", ids(c))
	}
}

func TestRosterFileProblems(t *testing.T) {
	dir := t.TempDir()
	cfg := mustParse(t, strings.Replace(ownConfig, `"version": 1,`, `"version": 1, "roster": {"file": "`+filepath.ToSlash(dir)+`/r.json"},`, 1))
	p := filepath.Join(dir, "r.json")
	cfgPath := filepath.Join(dir, "team.json")
	_, o := WithRoster(cfg, cfgPath)
	if !strings.Contains(o.Note, "does not exist") {
		t.Errorf("a missing named roster: %q", o.Note)
	}
	if err := os.Mkdir(p, 0o700); err != nil {
		t.Fatal(err)
	}
	if _, o := WithRoster(cfg, cfgPath); !strings.Contains(o.Note, "not a file") {
		t.Errorf("a folder: %q", o.Note)
	}
	must(t, os.Remove(p))
	writeFile(t, dir, "r.json", `{"schema_version":1,"pad":"`+strings.Repeat("x", MaxFileSize)+`"}`)
	if _, o := WithRoster(cfg, cfgPath); !strings.Contains(o.Note, "1 MiB") {
		t.Errorf("too large: %q", o.Note)
	}
	// a missing default roster is no problem
	if _, o := WithRoster(mustParse(t, ownConfig), cfgPath); o.Note != "" {
		t.Errorf("default: %q", o.Note)
	}
	if err := os.Chmod(p, 0); err == nil && os.Getuid() != 0 {
		if _, o := WithRoster(cfg, cfgPath); !strings.Contains(o.Note, "cannot be opened") {
			t.Errorf("unreadable: %q", o.Note)
		}
	}
}

func TestRosterThatWouldMakeTheSetupInvalidAddsNothing(t *testing.T) {
	var bots []string
	for i := 0; i < maxBots; i++ {
		bots = append(bots, fmt.Sprintf(`{"id":"r%d","parent":"hub"}`, i))
	}
	p := setup(t, ownConfig, rosterJSON(bots...))
	c, o, err := Resolve(ResolveOptions{ConfigFlag: p, Getenv: noEnv})
	if err != nil || len(c.Bots) != 5 || o.Roster.Added != 0 || !strings.Contains(o.Roster.Note, "could not be added") || !strings.Contains(o.Roster.Note, "bots") {
		t.Fatalf("%v %d %+v", err, len(c.Bots), o.Roster)
	}
	// More bots than the limit in the file: the rest is left out, bounded memory.
	over := append(bots, `{"id":"extra"}`, `{"id":"extra2"}`)
	rd := loadRosterFile(setupRoster(t, rosterJSON(over...)))
	if rd.data == nil || len(rd.data.bots) != maxBots || rd.data.cut != 2 {
		t.Errorf("limit: %+v", rd.data)
	}
}

func setupRoster(t *testing.T, content string) string {
	t.Helper()
	return writeFile(t, t.TempDir(), "r.json", content)
}

// The roster is read, never copied: neither file is written.
func TestRosterNeverWritesTheConfiguration(t *testing.T) {
	dir := t.TempDir()
	p := writeFile(t, dir, "team.json", ownConfig)
	rp := writeFile(t, dir, "config.json", rosterJSON(`{"id":"ferret","name":"Ferret","parent":"heron","role":"release"}`))
	before, _ := os.ReadFile(p)
	beforeR, _ := os.ReadFile(rp)
	st, _ := os.Stat(p)
	c, _, err := Resolve(ResolveOptions{ConfigFlag: p, Getenv: noEnv})
	if err != nil || indexOf(c, "ferret") < 0 {
		t.Fatalf("%v %v", err, ids(c))
	}
	w := NewWatcher(p)
	writeFile(t, dir, "config.json", rosterJSON(`{"id":"ferret","name":"Ferret","parent":"heron","role":"release"}`, `{"id":"otter","name":"Otter","parent":"hub"}`))
	later := time.Now().Add(time.Hour)
	must(t, os.Chtimes(rp, later, later))
	if m, changed, err := w.Check(); !changed || err != nil || indexOf(m, "otter") < 0 {
		t.Fatalf("reload: %v %v", changed, err)
	}
	if _, err := Scrubbed(c, nil); err != nil {
		t.Fatal(err)
	}
	after, _ := os.ReadFile(p)
	st2, _ := os.Stat(p)
	if !bytes.Equal(before, after) || !st.ModTime().Equal(st2.ModTime()) {
		t.Error("the configuration file was written")
	}
	if !bytes.Equal(beforeR, []byte(rosterJSON(`{"id":"ferret","name":"Ferret","parent":"heron","role":"release"}`))) {
		t.Error("test setup")
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 2 {
		t.Errorf("a file was written beside the configuration: %v", entries)
	}
}

// followRoster starts a watcher over a configuration with a roster of these
// bots beside it. touch moves a file's time on, so that it is looked at again.
func followRoster(t *testing.T, bots ...string) (dir, p, rp string, w *Watcher, touch func(string)) {
	t.Helper()
	dir = t.TempDir()
	p = writeFile(t, dir, "team.json", ownConfig)
	rp = writeFile(t, dir, "config.json", rosterJSON(bots...))
	tick := 0
	touch = func(path string) {
		tick++
		at := time.Now().Add(time.Duration(tick) * time.Minute)
		must(t, os.Chtimes(path, at, at))
	}
	w = NewWatcher(p)
	if _, changed, err := w.Check(); changed || err != nil {
		t.Fatalf("baseline: %v %v", changed, err)
	}
	return dir, p, rp, w, touch
}

func TestWatcherFollowsTheRoster(t *testing.T) {
	dir, p, rp, w, touch := followRoster(t, `{"id":"ferret","name":"Ferret","parent":"heron","role":"release"}`)

	// A roster that gains a bot.
	writeFile(t, dir, "config.json", rosterJSON(`{"id":"ferret","name":"Ferret","parent":"heron","role":"release"}`, `{"id":"otter","name":"Otter","parent":"hub"}`))
	touch(rp)
	c, changed, err := w.Check()
	if !changed || err != nil || indexOf(c, "otter") < 0 || indexOf(c, "ferret") < 0 {
		t.Fatalf("roster gained a bot: %v %v %v", changed, err, c)
	}
	if _, changed, _ := w.Check(); changed {
		t.Fatal("reported twice")
	}
	// A touch without a change is nothing.
	touch(rp)
	if _, changed, _ := w.Check(); changed {
		t.Fatal("a touch is no change")
	}

	// A configuration change keeps the roster's bots.
	writeFile(t, dir, "team.json", strings.Replace(ownConfig, `"Pond"`, `"Pond Two"`, 1))
	touch(p)
	c, changed, err = w.Check()
	if !changed || err != nil || indexOf(c, "otter") < 0 || c.Projects[0].Label != "Pond Two" {
		t.Fatalf("configuration change: %v %v", changed, err)
	}
}

func TestWatcherKeepsTheLastGoodRoster(t *testing.T) {
	dir, _, rp, w, touch := followRoster(t,
		`{"id":"ferret","name":"Ferret","parent":"heron","role":"release"}`,
		`{"id":"otter","name":"Otter","parent":"hub"}`)
	// A roster with a problem: the last good bots stay, and it is said.
	writeFile(t, dir, "config.json", `{"schema_version": 1, "bots": [`)
	touch(rp)
	c, changed, err := w.Check()
	if !changed || err != nil || indexOf(c, "otter") < 0 || !strings.Contains(w.RosterNote(), "last good") {
		t.Fatalf("a broken roster: %v %v %q", changed, err, w.RosterNote())
	}
	// Mended: the note goes.
	writeFile(t, dir, "config.json", rosterJSON(`{"id":"otter","name":"Otter","parent":"hub"}`))
	touch(rp)
	c, changed, err = w.Check()
	if !changed || err != nil || indexOf(c, "ferret") >= 0 || indexOf(c, "otter") < 0 || w.RosterNote() != "" {
		t.Fatalf("mended: %v %v %q %v", changed, err, w.RosterNote(), ids(c))
	}
	// Removed: the last good bots stay, quietly, and nothing is reported.
	must(t, os.Remove(rp))
	if _, changed, _ := w.Check(); changed {
		t.Fatal("a removed roster is no change")
	}
	writeFile(t, dir, "config.json", rosterJSON(`{"id":"mole","name":"Mole","parent":"hub"}`))
	touch(rp)
	if c, changed, _ := w.Check(); !changed || indexOf(c, "mole") < 0 || indexOf(c, "otter") >= 0 {
		t.Fatalf("back again: %v", changed)
	}
}

func TestWatcherRosterAndTheConfiguration(t *testing.T) {
	dir, p, rp, w, touch := followRoster(t, `{"id":"ferret","name":"Ferret","parent":"heron","role":"release"}`)
	// A configuration with a problem: the roster is not applied until it is mended.
	writeFile(t, dir, "team.json", `{"version": 1, "bots": [}`)
	touch(p)
	if _, changed, err := w.Check(); !changed || err == nil {
		t.Fatalf("bad configuration: %v %v", changed, err)
	}
	writeFile(t, dir, "config.json", rosterJSON(`{"id":"mole","name":"Mole","parent":"hub"}`, `{"id":"newt2","name":"Newt Two","parent":"hub"}`))
	touch(rp)
	if _, changed, err := w.Check(); changed || err != nil {
		t.Fatalf("a roster change under a bad configuration: %v %v", changed, err)
	}
	writeFile(t, dir, "team.json", ownConfig)
	touch(p)
	if c, changed, err := w.Check(); !changed || err != nil || indexOf(c, "newt2") < 0 || indexOf(c, "mole") < 0 {
		t.Fatalf("mended configuration: %v %v", changed, err)
	}

	// Switching the roster off in the configuration drops its bots; naming
	// another file reads that one.
	writeFile(t, dir, "team.json", strings.Replace(ownConfig, `"version": 1,`, `"version": 1, "roster": {"enabled": false},`, 1))
	touch(p)
	if c, changed, _ := w.Check(); !changed || len(c.Bots) != 5 {
		t.Fatalf("switched off: %v", changed)
	}
	other := writeFile(t, dir, "other.json", rosterJSON(`{"id":"wren","name":"Wren","parent":"hub"}`))
	writeFile(t, dir, "team.json", strings.Replace(ownConfig, `"version": 1,`, `"version": 1, "roster": {"file": "`+filepath.ToSlash(other)+`"},`, 1))
	touch(p)
	if c, changed, _ := w.Check(); !changed || indexOf(c, "wren") < 0 || indexOf(c, "mole") >= 0 {
		t.Fatalf("another file: %v", changed)
	}
}

func TestWatcherTellsAMissingNamedRoster(t *testing.T) {
	dir := t.TempDir()
	cfg := strings.Replace(ownConfig, `"version": 1,`, `"version": 1, "roster": {"file": "`+filepath.ToSlash(dir)+`/r.json"},`, 1)
	p := writeFile(t, dir, "team.json", cfg)
	w := NewWatcher(p)
	if !strings.Contains(w.RosterNote(), "does not exist") {
		t.Fatalf("note %q", w.RosterNote())
	}
	writeFile(t, dir, "r.json", rosterJSON(`{"id":"ferret","name":"Ferret","parent":"hub"}`))
	c, changed, err := w.Check()
	if !changed || err != nil || indexOf(c, "ferret") < 0 || w.RosterNote() != "" {
		t.Fatalf("created: %v %v %q", changed, err, w.RosterNote())
	}
	// a file that is not a roster after it was one: noted, its bots stay
	writeFile(t, dir, "r.json", `{"version":1}`)
	must(t, os.Chtimes(filepath.Join(dir, "r.json"), time.Now().Add(time.Hour), time.Now().Add(time.Hour)))
	c, changed, _ = w.Check()
	if !changed || indexOf(c, "ferret") < 0 || !strings.Contains(w.RosterNote(), "not a roster") {
		t.Fatalf("foreign: %v %q", changed, w.RosterNote())
	}
	// and a default-named foreign file after a roster is just gone from the setup
	var r rosterWatch
	d2 := t.TempDir()
	rp := writeFile(t, d2, "config.json", rosterJSON(`{"id":"ferret"}`))
	r.point(rp, false)
	if r.data == nil {
		t.Fatal("not read")
	}
	writeFile(t, d2, "config.json", `{"version":1,"bots":[]}`)
	must(t, os.Chtimes(rp, time.Now().Add(2*time.Hour), time.Now().Add(2*time.Hour)))
	if !r.check() || r.data != nil || r.note != "" {
		t.Errorf("foreign default: %+v", r)
	}
	if r.check() {
		t.Error("twice")
	}
	var none rosterWatch
	if none.check() {
		t.Error("no file")
	}
}

func TestMergeKeepsTheRosterSetting(t *testing.T) {
	run := mustParse(t, ownConfig)
	next := mustParse(t, strings.Replace(ownConfig, `"version": 1,`, `"version": 1, "roster": {"enabled": false},`, 1))
	m, restart := Merge(run, next)
	if m.RosterOn() || len(restart) != 0 {
		t.Errorf("%v %v", m.RosterOn(), restart)
	}
}

func TestRosterIsInTheSchemaAndPrintedSettings(t *testing.T) {
	var schema map[string]any
	if err := json.Unmarshal(SchemaJSON(), &schema); err != nil {
		t.Fatal(err)
	}
	r, ok := schema["properties"].(map[string]any)["roster"].(map[string]any)
	if !ok || r["additionalProperties"] != false {
		t.Fatalf("schema: %v", r)
	}
	if e := Effective(mustParse(t, ownConfig), nil); e.Roster.Enabled == nil || !*e.Roster.Enabled {
		t.Errorf("printed: %+v", e.Roster)
	}
}
