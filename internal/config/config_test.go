package config

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"time"
)

const minimal = `{
  "version": 1,
  "bots": [
    {"id": "hub", "name": "Hub"},
    {"id": "spoke", "name": "Spoke", "parent": "hub", "role": "builder", "team": "alpha"}
  ]
}`

func mustParse(t *testing.T, s string) *Config {
	t.Helper()
	c, err := Parse([]byte(s))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	return c
}

func problemsOf(t *testing.T, s string) Problems {
	t.Helper()
	_, err := Parse([]byte(s))
	if err == nil {
		t.Fatalf("Parse accepted invalid input:\n%s", s)
	}
	var ps Problems
	if !errors.As(err, &ps) {
		t.Fatalf("error is %T, want Problems: %v", err, err)
	}
	return ps
}

func expectProblem(t *testing.T, s string, where, contains string) {
	t.Helper()
	ps := problemsOf(t, s)
	for _, p := range ps {
		if p.Where == where && strings.Contains(p.Message, contains) {
			if strings.Contains(p.Message, "json:") {
				t.Errorf("message leaks Go wording: %q", p.Message)
			}
			return
		}
	}
	t.Fatalf("no problem at %q containing %q; got:\n%s", where, contains, ps.Error())
}

func TestParseMinimalAndDefaults(t *testing.T) {
	c := mustParse(t, minimal)
	if c.EffectivePort() != DefaultPort {
		t.Errorf("port = %d", c.EffectivePort())
	}
	if c.SourceKind() != SourceOrca {
		t.Errorf("kind = %q", c.SourceKind())
	}
	if c.OrcaCommand() != "orca" || c.Seed() != 1 || c.StaleAfterMinutes() != 30 || !c.ContainersEnabled() {
		t.Errorf("defaults wrong: %q %d %d %v", c.OrcaCommand(), c.Seed(), c.StaleAfterMinutes(), c.ContainersEnabled())
	}
	if c.Root() != "hub" || !reflect.DeepEqual(c.Children("hub"), []string{"spoke"}) {
		t.Errorf("tree wrong: root %q children %v", c.Root(), c.Children("hub"))
	}
}

func TestParseMinimalBotsAndTeams(t *testing.T) {
	c := mustParse(t, minimal)
	home, _ := os.UserHomeDir()
	if got := c.BotFolder(c.Bots[1]); got != filepath.Join(home, ".orca", "bots", "spoke") {
		t.Errorf("BotFolder = %q", got)
	}
	if got := c.Phrases()["TASK"]; got != "delivered a task to {to}" {
		t.Errorf("phrase TASK = %q", got)
	}
	if EffectiveCharacter(c.Bots[0]) != "slime" {
		t.Errorf("character default wrong")
	}
	if src := c.ThemeSource(); src.Builtin != "default" || src.Dir != "" {
		t.Errorf("theme default = %+v", src)
	}
	teams := c.EffectiveTeams()
	if len(teams) != 1 || teams[0].Label != "alpha" || teams[0].Color == "" {
		t.Errorf("teams = %+v", teams)
	}
}

func TestBotFolderSettings(t *testing.T) {
	c := &Config{Source: Source{BotsDir: "/srv/bots"}}
	if got := c.BotFolder(Bot{ID: "a"}); got != filepath.Join("/srv/bots", "a") {
		t.Errorf("default folder = %q", got)
	}
	if got := c.BotFolder(Bot{ID: "a", Folder: "Alpha"}); got != filepath.Join("/srv/bots", "Alpha") {
		t.Errorf("named folder = %q", got)
	}
	abs := filepath.Join(string(filepath.Separator)+"elsewhere", "x")
	if got := c.BotFolder(Bot{ID: "a", Folder: abs}); filepath.IsAbs(abs) && got != abs {
		t.Errorf("absolute folder = %q", got)
	}
}

func TestPhrasesMergeOverDefaults(t *testing.T) {
	c := mustParse(t, `{"version":1,"mailPhrases":{"TASK":"handed {to} a job","PING":"pinged {to}"},"bots":[{"id":"a","name":"A"}]}`)
	p := c.Phrases()
	if p["TASK"] != "handed {to} a job" || p["PING"] != "pinged {to}" || p["ROUTE"] == "" {
		t.Errorf("merge wrong: %v", p)
	}
	if DefaultMailPhrases["TASK"] != "delivered a task to {to}" {
		t.Error("defaults were mutated")
	}
}

func TestSyntaxErrorsArePlain(t *testing.T) {
	ps := problemsOf(t, "{\n  \"version\": 1,\n  \"bots\": [\n    {\"id\": \"a\" \"name\": \"A\"}\n  ]\n}")
	if !strings.Contains(ps[0].Message, "line 4") || !strings.Contains(ps[0].Message, "not valid JSON") {
		t.Errorf("message: %q", ps[0].Message)
	}
	ps = problemsOf(t, `{"version": 1, "bots": [`)
	if !strings.Contains(ps[0].Message, "ends too early") {
		t.Errorf("message: %q", ps[0].Message)
	}
	ps = problemsOf(t, minimal+` {"x": 1}`)
	if !strings.Contains(ps[0].Message, "more text after the end") {
		t.Errorf("message: %q", ps[0].Message)
	}
	ps = problemsOf(t, "   \n")
	if !strings.Contains(ps[0].Message, "empty") {
		t.Errorf("message: %q", ps[0].Message)
	}
	ps = problemsOf(t, `[1,2]`)
	if !strings.Contains(ps[0].Message, "should be an object") {
		t.Errorf("message: %q", ps[0].Message)
	}
}

func TestByteOrderMarkTolerated(t *testing.T) {
	mustParse(t, "\xef\xbb\xbf"+minimal)
}

func TestUnknownSettingsAreErrors(t *testing.T) {
	expectProblem(t, `{"version":1,"colour":"x","bots":[{"id":"a","name":"A"}]}`, "", `unknown setting "colour"`)
	expectProblem(t, `{"version":1,"bots":[{"id":"a","name":"A","prent":"x"}]}`, "bots[0]", `did you mean "parent"`)
	expectProblem(t, `{"version":1,"source":{"kind":"demo","BotsDir":"/x"},"bots":[{"id":"a","name":"A"}]}`, "source", `did you mean "botsDir"`)
	expectProblem(t, `{"version":1,"weather":{"enabled":false,"city":"x"},"bots":[{"id":"a","name":"A"}]}`, "weather", `unknown setting "city"`)
	expectProblem(t, `{"version":1,"teams":[{"key":"a","name":"x"}],"bots":[{"id":"a","name":"A","team":"a"}]}`, "teams[0]", `unknown setting "name"`)
}

func TestWrongTypes(t *testing.T) {
	expectProblem(t, `{"version":"1","bots":[{"id":"a","name":"A"}]}`, "version", "whole number")
	expectProblem(t, `{"version":1,"port":"80","bots":[{"id":"a","name":"A"}]}`, "port", "whole number")
	expectProblem(t, `{"version":1,"port":80.5,"bots":[{"id":"a","name":"A"}]}`, "port", "whole number")
	expectProblem(t, `{"version":1,"bots":{"id":"a"}}`, "bots", "should be a list")
	expectProblem(t, `{"version":1,"bots":[{"id":1,"name":"A"}]}`, "bots[0].id", "text in quotes")
	expectProblem(t, `{"version":1,"containers":{"enabled":"yes"},"bots":[{"id":"a","name":"A"}]}`, "containers.enabled", "true or false")
	expectProblem(t, `{"version":1,"weather":{"latitude":"x"},"bots":[{"id":"a","name":"A"}]}`, "weather.latitude", "should be a number")
	expectProblem(t, `{"version":1,"mailPhrases":{"TASK":3},"bots":[{"id":"a","name":"A"}]}`, "mailPhrases.TASK", "text in quotes")
	expectProblem(t, `{"version":1,"source":null,"bots":[{"id":"a","name":"A"}]}`, "source", "is null")
}

func TestVersionAndPort(t *testing.T) {
	expectProblem(t, `{"bots":[{"id":"a","name":"A"}]}`, "version", "is missing")
	expectProblem(t, `{"version":2,"bots":[{"id":"a","name":"A"}]}`, "version", "reads version 1")
	expectProblem(t, `{"version":1,"port":0,"bots":[{"id":"a","name":"A"}]}`, "port", "between 1 and 65535")
	expectProblem(t, `{"version":1,"port":70000,"bots":[{"id":"a","name":"A"}]}`, "port", "between 1 and 65535")
	c := mustParse(t, `{"version":1,"port":8100,"bots":[{"id":"a","name":"A"}]}`)
	if c.EffectivePort() != 8100 {
		t.Errorf("port = %d", c.EffectivePort())
	}
}

func TestTreeRules(t *testing.T) {
	expectProblem(t, `{"version":1,"bots":[]}`, "bots", "empty")
	expectProblem(t, `{"version":1,"bots":[{"id":"a","name":"A"},{"id":"b","name":"B"}]}`, "bots", "2 bots have no parent")
	expectProblem(t, `{"version":1,"bots":[{"id":"a","name":"A","parent":"b"},{"id":"b","name":"B","parent":"a"}]}`, "bots", "no bot is at the top")
	expectProblem(t, `{"version":1,"bots":[{"id":"r","name":"R"},{"id":"a","name":"A","parent":"b"},{"id":"b","name":"B","parent":"a"}]}`, `bots[1] ("A").parent`, "loop")
	expectProblem(t, `{"version":1,"bots":[{"id":"a","name":"A"},{"id":"b","name":"B","parent":"zzz"}]}`, `bots[1] ("B").parent`, `"zzz" is not the id`)
	expectProblem(t, `{"version":1,"bots":[{"id":"a","name":"A"},{"id":"b","name":"B","parent":"b"}]}`, `bots[1] ("B").parent`, "its own parent")
	expectProblem(t, `{"version":1,"bots":[{"id":"a","name":"A"},{"id":"A","name":"B","parent":"a"}]}`, `bots[1] ("B").id`, "already used")
	expectProblem(t, `{"version":1,"bots":[{"id":"a b","name":"A"}]}`, `bots[0] ("A").id`, "may only use")
	if c := mustParse(t, `{"version":1,"bots":[{"id":"a"}]}`); c.Bots[0].Name != "" {
		t.Errorf("a bot without a name got %q", c.Bots[0].Name)
	}
	expectProblem(t, `{"version":1,"bots":[{"name":"A"}]}`, `bots[0] ("A").id`, "missing")
}

func TestBotFields(t *testing.T) {
	long := strings.Repeat("x", 400)
	expectProblem(t, `{"version":1,"bots":[{"id":"a","name":"A","description":"`+long+`"}]}`, `bots[0] ("A").description`, "keep it to 300")
	expectProblem(t, `{"version":1,"bots":[{"id":"a","name":"A\nB"}]}`, `bots[0] ("A\nB").name`, "one line")
	expectProblem(t, `{"version":1,"bots":[{"id":"a","name":"A","item":"Big Hat"}]}`, `bots[0] ("A").item`, "lower-case")
	// Up to three items joined by "+", each a short lower-case name, each
	// once; the names are free (the theme decides what they show).
	for _, ok := range []string{"hat", "mushroom+pinwheel", "party-hat+lantern+star", "none+bell", "anything-at-all"} {
		mustParse(t, `{"version":1,"bots":[{"id":"a","name":"A","item":"`+ok+`"}]}`)
	}
	for _, bad := range []string{"hat+", "+bell", "hat++bell", "hat+Bell", "hat + bell", "hat,bell"} {
		expectProblem(t, `{"version":1,"bots":[{"id":"a","name":"A","item":"`+bad+`"}]}`, `bots[0] ("A").item`, `or up to 3 such names joined by "+"`)
	}
	// The side of a staff bot beside the top bot.
	for _, ok := range []string{"left", "right"} {
		mustParse(t, `{"version":1,"bots":[{"id":"t","name":"T"},{"id":"a","name":"A","parent":"t","side":"`+ok+`"}]}`)
	}
	expectProblem(t, `{"version":1,"bots":[{"id":"t","name":"T"},{"id":"a","name":"A","parent":"t","side":"up"}]}`, `bots[1] ("A").side`, `must be "left" or "right"`)
	expectProblem(t, `{"version":1,"bots":[{"id":"a","name":"A","item":"hat+bell+star+cloud"}]}`, `bots[0] ("A").item`, "combines 4 items; a mascot wears at most 3 at once")
	expectProblem(t, `{"version":1,"bots":[{"id":"a","name":"A","item":"bell+hat+bell"}]}`, `bots[0] ("A").item`, `names "bell" twice`)
	expectProblem(t, `{"version":1,"bots":[{"id":"a","name":"A","character":"SLIME"}]}`, `bots[0] ("A").character`, "lower-case")
	expectProblem(t, `{"version":1,"bots":[{"id":"a","name":"A","team":"Team A"}]}`, `bots[0] ("A").team`, "lower-case")
	expectProblem(t, `{"version":1,"bots":[{"id":"a","name":"A","folder":"../x"}]}`, `bots[0] ("A").folder`, "folder name inside")
	mustParse(t, `{"version":1,"bots":[{"id":"a","name":"A","folder":"Some Folder"}]}`)
	mustParse(t, `{"version":1,"bots":[{"id":"a","name":"A","folder":"~/elsewhere/a"}]}`)
}

func TestTeams(t *testing.T) {
	expectProblem(t, `{"version":1,"teams":[{"key":"x"}],"bots":[{"id":"a","name":"A"}]}`, `teams[0] ("x").key`, "not used by any bot")
	expectProblem(t, `{"version":1,"teams":[{"key":"x"},{"key":"x"}],"bots":[{"id":"a","name":"A","team":"x"}]}`, `teams[1] ("x").key`, "listed twice")
	expectProblem(t, `{"version":1,"teams":[{"key":"x","color":"red"}],"bots":[{"id":"a","name":"A","team":"x"}]}`, `teams[0] ("x").color`, "colour like")
	expectProblem(t, `{"version":1,"teams":[{}],"bots":[{"id":"a","name":"A"}]}`, `teams[0].key`, "missing")
	c := mustParse(t, `{"version":1,"teams":[{"key":"x","label":"Team X","color":"#abc"}],"bots":[{"id":"a","name":"A","team":"x"},{"id":"b","name":"B","parent":"a","team":"y"}]}`)
	got := c.EffectiveTeams()
	if len(got) != 2 || got[0].Key != "x" || got[0].Label != "Team X" || got[0].Color != "#abc" || got[1].Label != "y" || got[1].Color == "" {
		t.Errorf("teams = %+v", got)
	}
}

func TestSourceSettings(t *testing.T) {
	expectProblem(t, `{"version":1,"source":{"kind":"live"},"bots":[{"id":"a","name":"A"}]}`, "source.kind", `"orca"`)
	expectProblem(t, `{"version":1,"source":{"botsDir":"bots"},"bots":[{"id":"a","name":"A"}]}`, "source.botsDir", "full path")
	expectProblem(t, `{"version":1,"source":{"orcaCommand":"orca; rm -rf x"},"bots":[{"id":"a","name":"A"}]}`, "source.orcaCommand", "plain command name")
	expectProblem(t, `{"version":1,"source":{"orcaCommand":"/usr/bin/orca$(x)"},"bots":[{"id":"a","name":"A"}]}`, "source.orcaCommand", "shell symbols")
	expectProblem(t, `{"version":1,"source":{"staleAfterMinutes":-1},"bots":[{"id":"a","name":"A"}]}`, "source.staleAfterMinutes", "between 1")
	expectProblem(t, `{"version":1,"source":{"seed":-3},"bots":[{"id":"a","name":"A"}]}`, "source.seed", "positive")
	expectProblem(t, `{"version":1,"prDrafts":{"dir":"drafts"},"bots":[{"id":"a","name":"A"}]}`, "prDrafts.dir", "full path")
	expectProblem(t, `{"version":1,"containers":{"socket":"docker.sock"},"bots":[{"id":"a","name":"A"}]}`, "containers.socket", "full path")
	c := mustParse(t, `{"version":1,"source":{"kind":"demo","orcaCommand":"/opt/Orca Tools/orca","botsDir":"~/bots","seed":9},"containers":{"enabled":false},"bots":[{"id":"a","name":"A"}]}`)
	if c.SourceKind() != SourceDemo || c.Seed() != 9 || c.ContainersEnabled() {
		t.Errorf("source settings not read: %+v", c.Source)
	}
}

func TestWeather(t *testing.T) {
	expectProblem(t, `{"version":1,"weather":{"enabled":true},"bots":[{"id":"a","name":"A"}]}`, "weather.label", "needed")
	expectProblem(t, `{"version":1,"weather":{"enabled":true,"label":"Town","latitude":91,"longitude":10,"timeZone":"UTC"},"bots":[{"id":"a","name":"A"}]}`, "weather.latitude", "between -90 and 90")
	expectProblem(t, `{"version":1,"weather":{"enabled":true,"label":"Town","latitude":40,"longitude":10,"timeZone":"Mars/Base"},"bots":[{"id":"a","name":"A"}]}`, "weather.timeZone", "not a known time zone")
	mustParse(t, `{"version":1,"weather":{"enabled":true,"label":"Town","latitude":40.5,"longitude":-3.7,"timeZone":"Europe/Madrid"},"bots":[{"id":"a","name":"A"}]}`)
	// Off: nothing else is required.
	mustParse(t, `{"version":1,"weather":{"enabled":false},"bots":[{"id":"a","name":"A"}]}`)
}

func TestMailPhrases(t *testing.T) {
	expectProblem(t, `{"version":1,"mailPhrases":{"task":"x {to}"},"bots":[{"id":"a","name":"A"}]}`, "mailPhrases.task", "upper-case words")
	// Several words: single spaces, no leading, trailing or double spaces,
	// at most six words and 64 characters.
	mustParse(t, `{"version":1,"mailPhrases":{"NEEDS REVIEW":"asked {to} for a look","NIGHT SHIFT REPORT":"sent {to} the night report","STAGE 2 DONE":"finished stage two"},"bots":[{"id":"a","name":"A"}]}`)
	for _, bad := range []string{"NEEDS  REVIEW", " NEEDS REVIEW", "NEEDS REVIEW ", "Needs Review", "NEEDS: REVIEW", "A B C D E F G",
		"ABCDEFGHIJKLMNOPQRSTUVWXYZ ABCDEFGHIJKLMNOPQRSTUVWXYZ ABCDEFGHIJKLM"} {
		expectProblem(t, `{"version":1,"mailPhrases":{"`+bad+`":"x {to}"},"bots":[{"id":"a","name":"A"}]}`, "mailPhrases."+bad, "upper-case words")
	}
	expectProblem(t, `{"version":1,"mailPhrases":{"TASK":"gave {receiver} a task"},"bots":[{"id":"a","name":"A"}]}`, "mailPhrases.TASK", "unknown placeholder {receiver}")
	expectProblem(t, `{"version":1,"mailPhrases":{"TASK":"  "},"bots":[{"id":"a","name":"A"}]}`, "mailPhrases.TASK", "empty")
	expectProblem(t, `{"version":1,"mailPhrases":{"TASK":"{to} and {to}"},"bots":[{"id":"a","name":"A"}]}`, "mailPhrases.TASK", "more than once")
	mustParse(t, `{"version":1,"mailPhrases":{"VERIFY":"asked {to} to verify","DONE":"finished a job"},"bots":[{"id":"a","name":"A"}]}`)
}

func TestManyProblemsReportedTogether(t *testing.T) {
	ps := problemsOf(t, `{"version":1,"port":0,"source":{"kind":"x"},"bots":[{"id":"a","name":"A"},{"id":"b","name":"B"}]}`)
	if len(ps) < 3 {
		t.Fatalf("want at least 3 problems, got:\n%s", ps.Error())
	}
}

func TestExamplesAreValid(t *testing.T) {
	names := ExampleNames()
	if !reflect.DeepEqual(names, []string{"solo", "studio"}) {
		t.Fatalf("names = %v", names)
	}
	for _, n := range names {
		c, ok := Example(n)
		if !ok {
			t.Fatalf("Example(%q) missing", n)
		}
		if ps := Validate(c, nil); len(ps) > 0 {
			t.Errorf("example %q invalid:\n%s", n, ps.Error())
		}
		if c.SourceKind() != SourceDemo {
			t.Errorf("example %q is not a demo", n)
		}
		// Round trip through JSON and the strict parser.
		data, err := json.Marshal(c)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := Parse(data); err != nil {
			t.Errorf("example %q does not survive Parse: %v", n, err)
		}
	}
	studio, _ := Example("studio")
	if len(studio.Bots) != 7 || len(studio.Projects) != 3 {
		t.Errorf("studio example has %d bots", len(studio.Bots))
	}
	solo, _ := Example("solo")
	if len(solo.Bots) != 1 || solo.Theme != (ThemeSetting{}) {
		t.Errorf("solo example: %+v", solo)
	}
	studio.Bots[0].Name = "changed"
	studio.Projects[0].Label = "changed"
	again, _ := Example("studio")
	if again.Bots[0].Name == "changed" || again.Projects[0].Label == "changed" {
		t.Error("Example returns shared state")
	}
	if _, ok := Example("nope"); ok {
		t.Error("unknown example found")
	}
}

// themeBots is the one bot the theme settings are tried with.
const themeBots = `"bots":[{"id":"a","name":"A"}]`

// The theme setting: a folder or a built-in pack, never both.
func TestThemeSetting(t *testing.T) {
	expectProblem(t, `{"version":1,"theme":{"dir":"~/t","builtin":"example"},`+themeBots+`}`, "theme", `either "dir"`)
	expectProblem(t, `{"version":1,"theme":{"builtin":"fancy"},`+themeBots+`}`, "theme.builtin", `"fancy" is not a built-in theme; choose one of: default, example`)
	expectProblem(t, `{"version":1,"theme":{"dir":"themes/mine"},`+themeBots+`}`, "theme.dir", "full path")
	expectProblem(t, `{"version":1,"theme":{"folder":"~/t"},`+themeBots+`}`, "theme", `unknown setting "folder"`)
	expectProblem(t, `{"version":1,"theme":"example",`+themeBots+`}`, "theme", "should be an object")
	c := mustParse(t, `{"version":1,"theme":{"dir":"~/my-theme"},`+themeBots+`}`)
	home, _ := os.UserHomeDir()
	if src := c.ThemeSource(); src.Dir != filepath.Join(home, "my-theme") || src.Shown != "~/my-theme" || src.Builtin != "" {
		t.Errorf("dir source %+v", src)
	}
	c = mustParse(t, `{"version":1,"theme":{"builtin":"example"},`+themeBots+`}`)
	if src := c.ThemeSource(); src.Builtin != "example" || src.Dir != "" {
		t.Errorf("builtin source %+v", src)
	}
	c = mustParse(t, `{"version":1,"theme":{},`+themeBots+`}`)
	if src := c.ThemeSource(); src.Builtin != "default" {
		t.Errorf("empty theme setting %+v", src)
	}
}

func TestThemeSettingIsKept(t *testing.T) {
	c := mustParse(t, `{"version":1,"theme":{},`+themeBots+`}`)
	// The schema knows it: a folder or a built-in name, one of them.
	th := Schema()["properties"].(map[string]any)["theme"].(map[string]any)
	if th["maxProperties"] != 1 || th["additionalProperties"] != false {
		t.Errorf("schema theme = %v", th)
	}
	// A reload applies another theme without a restart.
	run := mustParse(t, `{"version":1,`+themeBots+`}`)
	m, restart := Merge(run, c)
	if len(restart) != 0 || m.Theme.Builtin != "" {
		t.Errorf("merge to an empty setting: %v %+v", restart, m.Theme)
	}
	m, restart = Merge(run, mustParse(t, `{"version":1,"theme":{"dir":"/srv/look"},`+themeBots+`}`))
	if len(restart) != 0 || m.Theme.Dir != "/srv/look" {
		t.Errorf("merge to a folder: %v %+v", restart, m.Theme)
	}
	// Printed with the built-in default spelled out, and read back.
	out, err := Scrubbed(run, nil)
	if err != nil || !strings.Contains(string(out), `"builtin": "default"`) {
		t.Fatalf("printed: %v\n%s", err, out)
	}
	if back, err := Parse(out); err != nil || back.ThemeBuiltin() != "default" {
		t.Errorf("printed back: %v", err)
	}
}

func writeFile(t *testing.T, dir, name, content string) string {
	t.Helper()
	p := filepath.Join(dir, name)
	if err := os.WriteFile(p, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func noEnv(string) string { return "" }

// resolvePlaces makes a good and a bad settings file and names a default
// location that has no file yet.
func resolvePlaces(t *testing.T) (good, bad, defPath string, def func() (string, error)) {
	t.Helper()
	dir := t.TempDir()
	good = writeFile(t, dir, "good.json", minimal)
	bad = writeFile(t, dir, "bad.json", `{"version":1}`)
	defPath = filepath.Join(dir, "default", "config.json")
	return good, bad, defPath, func() (string, error) { return defPath, nil }
}

func TestResolve(t *testing.T) {
	good, _, _, def := resolvePlaces(t)
	// Example flag wins.
	c, o, err := Resolve(ResolveOptions{ExampleFlag: "studio", ConfigFlag: good, Getenv: noEnv, DefaultPath: def})
	if err != nil || o.Example != "studio" || len(c.Bots) != 7 || o.Path != "" {
		t.Fatalf("example flag: %v %+v", err, o)
	}
	// example: prefix.
	_, o, err = Resolve(ResolveOptions{ConfigFlag: "example:solo", Getenv: noEnv, DefaultPath: def})
	if err != nil || o.Example != "solo" {
		t.Fatalf("example prefix: %v %+v", err, o)
	}
	// Unknown example.
	if _, _, err = Resolve(ResolveOptions{ExampleFlag: "huge", Getenv: noEnv, DefaultPath: def}); err == nil || !strings.Contains(err.Error(), "solo, studio") {
		t.Fatalf("unknown example: %v", err)
	}
	// A path given as an example's name is no example, and no file is read.
	if _, _, err = Resolve(ResolveOptions{ConfigFlag: "example:../../" + filepath.Base(good), Getenv: noEnv, DefaultPath: def}); err == nil || !strings.Contains(err.Error(), "solo, studio") {
		t.Fatalf("a path as an example: %v", err)
	}
}

func TestResolveConfigFlag(t *testing.T) {
	good, bad, _, def := resolvePlaces(t)
	// -config file.
	c, o, err := Resolve(ResolveOptions{ConfigFlag: good, Getenv: noEnv, DefaultPath: def})
	if err != nil || o.Path != good || c.Root() != "hub" || o.Demo {
		t.Fatalf("config flag: %v %+v", err, o)
	}
	// -config file missing is an error, not demo mode.
	_, _, err = Resolve(ResolveOptions{ConfigFlag: filepath.Join(filepath.Dir(good), "none.json"), Getenv: noEnv, DefaultPath: def})
	if err == nil || !strings.Contains(err.Error(), "-config flag") {
		t.Fatalf("missing config flag file: %v", err)
	}
	// Invalid file reports problems.
	_, _, err = Resolve(ResolveOptions{ConfigFlag: bad, Getenv: noEnv, DefaultPath: def})
	var ps Problems
	if !errors.As(err, &ps) {
		t.Fatalf("bad file: %v", err)
	}
}

func TestResolveEnvironment(t *testing.T) {
	good, bad, _, def := resolvePlaces(t)
	// Environment variable.
	env := func(k string) string {
		if k == EnvConfig {
			return good
		}
		return ""
	}
	_, o, err := Resolve(ResolveOptions{Getenv: env, DefaultPath: def})
	if err != nil || o.Path != good {
		t.Fatalf("env: %v %+v", err, o)
	}
	// Flag beats environment.
	envBad := func(k string) string {
		if k == EnvConfig {
			return bad
		}
		return ""
	}
	_, o, err = Resolve(ResolveOptions{ConfigFlag: good, Getenv: envBad, DefaultPath: def})
	if err != nil || o.Path != good {
		t.Fatalf("flag over env: %v %+v", err, o)
	}
	// A variable that names a bad or a missing file is an error, not demo mode.
	var ps Problems
	if _, _, err = Resolve(ResolveOptions{Getenv: envBad, DefaultPath: def}); !errors.As(err, &ps) {
		t.Fatalf("bad file named by the variable: %v", err)
	}
	envGone := func(k string) string {
		if k == EnvConfig {
			return good + ".gone"
		}
		return ""
	}
	if _, _, err = Resolve(ResolveOptions{Getenv: envGone, DefaultPath: def}); err == nil || !strings.Contains(err.Error(), EnvConfig) {
		t.Fatalf("missing file named by the variable: %v", err)
	}
}

func TestResolveDefaultLocation(t *testing.T) {
	_, _, defPath, def := resolvePlaces(t)
	// No file at the default location: demo mode.
	c, o, err := Resolve(ResolveOptions{Getenv: noEnv, DefaultPath: def})
	if err != nil || !o.Demo || o.Example != ExampleStudio || c.SourceKind() != SourceDemo || !strings.Contains(o.Note, "demo mode") {
		t.Fatalf("demo mode: %v %+v", err, o)
	}
	// File at the default location.
	if err := os.MkdirAll(filepath.Dir(defPath), 0o700); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Dir(defPath), "config.json", minimal)
	_, o, err = Resolve(ResolveOptions{Getenv: noEnv, DefaultPath: def})
	if err != nil || o.Path != defPath || o.Demo {
		t.Fatalf("default file: %v %+v", err, o)
	}
}

func TestDefaultPathUsesUserConfigDir(t *testing.T) {
	tmp := t.TempDir()
	t.Setenv("HOME", tmp)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(tmp, "xdg"))
	t.Setenv("AppData", filepath.Join(tmp, "appdata"))
	p, err := DefaultPath()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(p, tmp) || filepath.Base(p) != "config.json" || filepath.Base(filepath.Dir(p)) != "agent-monitor" {
		t.Errorf("DefaultPath = %q", p)
	}
}

func TestResolvePort(t *testing.T) {
	c := &Config{Port: 9000}
	env := func(v string) func(string) string {
		return func(k string) string {
			if k == EnvPort {
				return v
			}
			return ""
		}
	}
	check := func(flagSet bool, flag int, e func(string) string, want int, wantErr bool) {
		t.Helper()
		got, err := ResolvePort(flagSet, flag, e, c)
		if (err != nil) != wantErr || (!wantErr && got != want) {
			t.Errorf("ResolvePort(%v,%d) = %d, %v; want %d err=%v", flagSet, flag, got, err, want, wantErr)
		}
	}
	check(true, 8123, env("8200"), 8123, false)
	check(true, 0, env("8200"), 0, false)
	check(false, 0, env("8200"), 8200, false)
	check(false, 0, env("abc"), 0, true)
	check(false, 0, env("70000"), 0, true)
	check(true, -1, noEnv, 0, true)
	check(false, 0, noEnv, 9000, false)
	got, _ := ResolvePort(false, 0, noEnv, &Config{})
	if got != DefaultPort {
		t.Errorf("default port = %d", got)
	}
}

func TestWatcher(t *testing.T) {
	dir := t.TempDir()
	p := writeFile(t, dir, "config.json", minimal)
	w := NewWatcher(p)
	if _, changed, err := w.Check(); changed || err != nil {
		t.Fatalf("baseline reported change: %v %v", changed, err)
	}
	bump := func() {
		// Make sure the modification time moves even on coarse clocks.
		later := time.Now().Add(time.Duration(len(t.Name())) * time.Second)
		if err := os.Chtimes(p, later, later); err != nil {
			t.Fatal(err)
		}
	}

	// Same content, new time: not a reload.
	bump()
	if _, changed, err := w.Check(); changed || err != nil {
		t.Fatalf("touch reported change: %v %v", changed, err)
	}

	// Valid change.
	writeFile(t, dir, "config.json", strings.Replace(minimal, `"Spoke"`, `"Spoke Two"`, 1))
	bump()
	c, changed, err := w.Check()
	if !changed || err != nil || c.Bots[1].Name != "Spoke Two" {
		t.Fatalf("valid change: %v %v %+v", changed, err, c)
	}
	if _, changed, _ := w.Check(); changed {
		t.Fatal("second check reported change again")
	}
}

func TestWatcherBadAndRemovedFile(t *testing.T) {
	dir := t.TempDir()
	p := writeFile(t, dir, "config.json", minimal)
	w := NewWatcher(p)
	// Invalid change.
	writeFile(t, dir, "config.json", `{"version": 1, "bots": [}`)
	must(t, os.Chtimes(p, time.Now().Add(time.Hour), time.Now().Add(time.Hour)))
	c, changed, err := w.Check()
	if !changed || err == nil || c != nil {
		t.Fatalf("invalid change: %v %v", changed, err)
	}

	// Removed.
	must(t, os.Remove(p))
	_, changed, err = w.Check()
	if !changed || err == nil || !strings.Contains(err.Error(), "removed") {
		t.Fatalf("removal: %v %v", changed, err)
	}
	if _, changed, _ := w.Check(); changed {
		t.Fatal("removal reported twice")
	}

	// Back again.
	writeFile(t, dir, "config.json", minimal)
	c, changed, err = w.Check()
	if !changed || err != nil || c == nil {
		t.Fatalf("re-created: %v %v", changed, err)
	}
}

func TestMerge(t *testing.T) {
	run := mustParse(t, minimal)
	re := mustParse(t, strings.Replace(minimal, `"Spoke"`, `"Renamed"`, 1))
	m, restart := Merge(run, re)
	if m.Bots[1].Name != "Renamed" || len(restart) != 0 {
		t.Fatalf("merge looks: %+v %v", m.Bots, restart)
	}
	re2 := mustParse(t, `{"version":1,"port":9001,"source":{"kind":"demo"},"weather":{"enabled":false,"label":"x"},"mailPhrases":{"PING":"pinged {to}"},"bots":[{"id":"x","name":"X"}]}`)
	m, restart = Merge(run, re2)
	if m.EffectivePort() != DefaultPort || m.SourceKind() != SourceOrca {
		t.Errorf("restart-only settings applied live: %+v", m)
	}
	if m.Phrases()["PING"] != "pinged {to}" || m.Root() != "x" {
		t.Errorf("looks not applied")
	}
	want := []string{"source", "port", "weather"}
	if !reflect.DeepEqual(restart, want) {
		t.Errorf("restart = %v, want %v", restart, want)
	}
	re2.MailPhrases["PING"] = "mutated"
	if m.Phrases()["PING"] != "pinged {to}" {
		t.Error("Merge shares the phrase map")
	}
}

func TestScrubbed(t *testing.T) {
	home, err := os.UserHomeDir()
	if err != nil {
		t.Skip("no home folder")
	}
	c := mustParse(t, `{"version":1,"source":{"botsDir":"`+filepath.ToSlash(filepath.Join(home, "bots"))+`"},
	  "bots":[{"id":"a","name":"A","description":"uses sk-abcdefghijklmnop1234567890 daily"}]}`)
	before := c.Bots[0].Description
	out, err := Scrubbed(c, nil)
	if err != nil {
		t.Fatal(err)
	}
	s := string(out)
	if strings.Contains(s, "sk-abc") || !strings.Contains(s, "[redacted]") {
		t.Errorf("secret not scrubbed:\n%s", s)
	}
	if strings.Contains(s, home) {
		t.Errorf("home folder printed:\n%s", s)
	}
	for _, want := range []string{`"port": 7842`, `"kind": "orca"`, `"orcaCommand": "orca"`, `"character": "slime"`, `"TASK"`, `"enabled": true`} {
		if !strings.Contains(s, want) {
			t.Errorf("effective output lacks %s:\n%s", want, s)
		}
	}
	if c.Bots[0].Description != before || c.Port != 0 || c.Containers.Enabled != nil {
		t.Error("Scrubbed changed the running configuration")
	}
	// The printed configuration is itself a valid configuration.
	if _, err := Parse(out); err != nil {
		t.Errorf("printed configuration does not parse: %v", err)
	}
}

func TestSchemaMatchesStructs(t *testing.T) {
	var any1 any
	if err := json.Unmarshal(SchemaJSON(), &any1); err != nil {
		t.Fatalf("schema is not JSON: %v", err)
	}
	compareSchema(t, "config", Schema(), reflect.TypeOf(Config{}))
}

// The schema's item pattern accepts what the program accepts (one to three
// "+"-joined names) and nothing longer.
func TestSchemaItemPattern(t *testing.T) {
	bots := Schema()["properties"].(map[string]any)["bots"].(map[string]any)
	item := bots["items"].(map[string]any)["properties"].(map[string]any)["item"].(map[string]any)
	re := regexp.MustCompile(item["pattern"].(string))
	for s, want := range map[string]bool{"hat": true, "hat+bell": true, "a+b+c": true, "a+b+c+d": false, "hat+": false, "Hat": false} {
		if re.MatchString(s) != want {
			t.Errorf("schema item pattern on %q: %v, want %v", s, !want, want)
		}
		if ps := Validate(&Config{Version: Version, Bots: []Bot{{ID: "a", Name: "A", Item: s}}}, nil); (len(ps) == 0) != want {
			t.Errorf("validation of item %q disagrees with the schema: %v", s, ps)
		}
	}
}

func compareSchema(t *testing.T, where string, s map[string]any, typ reflect.Type) {
	t.Helper()
	props, _ := s["properties"].(map[string]any)
	if s["additionalProperties"] != false {
		t.Errorf("%s: additionalProperties must be false", where)
	}
	fields := jsonFields(typ)
	for name, f := range fields {
		p, ok := props[name]
		if !ok {
			t.Errorf("%s: schema lacks %q", where, name)
			continue
		}
		ft := f.Type
		if ft.Kind() == reflect.Pointer {
			ft = ft.Elem()
		}
		pm := p.(map[string]any)
		switch ft.Kind() {
		case reflect.Struct:
			compareSchema(t, where+"."+name, pm, ft)
		case reflect.Slice:
			if ft.Elem().Kind() == reflect.Struct {
				compareSchema(t, where+"."+name+"[]", pm["items"].(map[string]any), ft.Elem())
			}
		}
	}
	for name := range props {
		if _, ok := fields[name]; !ok {
			t.Errorf("%s: schema has %q but the format does not", where, name)
		}
	}
}

func TestProblemsError(t *testing.T) {
	ps := Problems{{Where: "a", Message: "is bad"}, {Message: "whole file"}}
	if ps.Error() != "a: is bad\nwhole file" {
		t.Errorf("Error() = %q", ps.Error())
	}
}

func TestLoadErrors(t *testing.T) {
	dir := t.TempDir()
	if _, err := Load(dir); err == nil || !strings.Contains(err.Error(), "folder") {
		t.Errorf("folder: %v", err)
	}
	big := writeFile(t, dir, "big.json", `{"version":1,"x":"`+strings.Repeat("a", MaxFileSize)+`"}`)
	if _, err := Load(big); err == nil || !strings.Contains(err.Error(), "larger than") {
		t.Errorf("big: %v", err)
	}
	if _, err := Load(filepath.Join(dir, "missing.json")); err == nil {
		t.Error("missing file accepted")
	}
}

func TestExpandHome(t *testing.T) {
	home, err := os.UserHomeDir()
	if err != nil {
		t.Skip()
	}
	if ExpandHome("~") != home || ExpandHome("~/x") != filepath.Join(home, "x") || ExpandHome("/abs") != "/abs" || ExpandHome("~user") != "~user" {
		t.Error("ExpandHome wrong")
	}
}

func TestProjectRepos(t *testing.T) {
	expectProblem(t, `{"version":1,"projects":[{"key":"p","repos":["not a repo"]}],"bots":[{"id":"t","name":"T"},{"id":"a","name":"A","parent":"t","project":"p"}]}`, `projects[0] ("p").repos[0]`, "owner/name")
	c := mustParse(t, `{"version":1,"projects":[{"key":"p","repos":["acme/widgets"]}],"bots":[{"id":"t","name":"T"},{"id":"a","name":"A","parent":"t","project":"p"}]}`)
	got := c.EffectiveTeams()
	if len(got) != 1 || len(got[0].Repos) != 1 || got[0].Repos[0] != "acme/widgets" {
		t.Errorf("teams = %+v", got)
	}
}
