package config

import (
	"encoding/json"
	"strings"
	"testing"
)

// ui.theme: "dark" by default, "light" or "system", strictly
// checked, in the schema and the printed settings, and applied on a reload
// without a restart.

func TestUITheme(t *testing.T) {
	const bots = `"bots":[{"id":"a","name":"A"}]`
	if c := mustParse(t, `{"version":1,`+bots+`}`); c.UITheme() != "dark" {
		t.Errorf("default ui.theme %q, want dark", c.UITheme())
	}
	for _, v := range []string{"dark", "light", "system"} {
		if c := mustParse(t, `{"version":1,"ui":{"theme":"`+v+`"},`+bots+`}`); c.UITheme() != v {
			t.Errorf("ui.theme %q read as %q", v, c.UITheme())
		}
	}
	if c := mustParse(t, `{"version":1,"ui":{},`+bots+`}`); c.UITheme() != "dark" {
		t.Error("an empty ui section is not dark")
	}
	expectProblem(t, `{"version":1,"ui":{"theme":"Light"},`+bots+`}`, "ui.theme", `"dark" (the default), "light" or "system"`)
	expectProblem(t, `{"version":1,"ui":{"theme":"auto"},`+bots+`}`, "ui.theme", `is "auto"`)
	expectProblem(t, `{"version":1,"ui":{"theme":true},`+bots+`}`, "ui.theme", "")
	expectProblem(t, `{"version":1,"ui":{"colour":"dark"},`+bots+`}`, "ui", `unknown setting "colour"`)
}

func TestUIThemePrintedAndInTheSchema(t *testing.T) {
	c := mustParse(t, `{"version":1,"bots":[{"id":"a","name":"A"}]}`)
	out, err := Scrubbed(Effective(c, nil), nil)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(out), `"theme": "dark"`) || !strings.Contains(string(out), `"ui"`) {
		t.Errorf("printed settings do not show ui.theme:\n%s", out)
	}
	back := mustParse(t, string(out))
	if back.UITheme() != "dark" {
		t.Errorf("printed settings read back as %q", back.UITheme())
	}
	var schema map[string]any
	if err := json.Unmarshal(SchemaJSON(), &schema); err != nil {
		t.Fatal(err)
	}
	ui := schema["properties"].(map[string]any)["ui"].(map[string]any)
	if ui["additionalProperties"] != false {
		t.Errorf("schema: ui accepts unknown settings: %v", ui)
	}
	th := ui["properties"].(map[string]any)["theme"].(map[string]any)
	enum, _ := json.Marshal(th["enum"])
	if string(enum) != `["dark","light","system"]` || th["default"] != "dark" {
		t.Errorf("schema: %v", th)
	}
}

func TestUIThemeReloadWithoutARestart(t *testing.T) {
	dark := mustParse(t, `{"version":1,"bots":[{"id":"a","name":"A"}]}`)
	light := mustParse(t, `{"version":1,"ui":{"theme":"light"},"bots":[{"id":"a","name":"A"}]}`)
	m, restart := Merge(dark, light)
	if len(restart) != 0 || m.UITheme() != "light" {
		t.Errorf("merge light: %q, restart %v", m.UITheme(), restart)
	}
	m2, restart := Merge(m, dark)
	if len(restart) != 0 || m2.UITheme() != "dark" {
		t.Errorf("merge back: %q, restart %v", m2.UITheme(), restart)
	}
}
