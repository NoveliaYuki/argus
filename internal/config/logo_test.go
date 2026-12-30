package config

import (
	"encoding/json"
	"strings"
	"testing"
)

// logo.outfits: off by default, a plain true or false, in the
// schema and the printed settings, and applied on a reload without a
// restart.

func TestLogoOutfits(t *testing.T) {
	const bots = `"bots":[{"id":"a","name":"A"}]`
	if c := mustParse(t, `{"version":1,`+bots+`}`); c.Logo.Outfits {
		t.Error("outfits are on by default")
	}
	if c := mustParse(t, `{"version":1,"logo":{"outfits":true},`+bots+`}`); !c.Logo.Outfits {
		t.Error("logo.outfits true not read")
	}
	if c := mustParse(t, `{"version":1,"logo":{},`+bots+`}`); c.Logo.Outfits {
		t.Error("an empty logo section turned the outfits on")
	}
	expectProblem(t, `{"version":1,"logo":{"outfits":"yes"},`+bots+`}`, "logo.outfits", "true or false")
	expectProblem(t, `{"version":1,"logo":{"outfit":true},`+bots+`}`, "logo", `unknown setting "outfit"`)
	expectProblem(t, `{"version":1,"logo":true,`+bots+`}`, "logo", "")
}

func TestLogoOutfitsPrintedAndInTheSchema(t *testing.T) {
	c := mustParse(t, `{"version":1,"bots":[{"id":"a","name":"A"}]}`)
	out, err := Scrubbed(Effective(c, nil), nil)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(out), `"outfits": false`) {
		t.Errorf("printed settings do not show logo.outfits:\n%s", out)
	}
	var schema map[string]any
	if err := json.Unmarshal(SchemaJSON(), &schema); err != nil {
		t.Fatal(err)
	}
	logo := schema["properties"].(map[string]any)["logo"].(map[string]any)["properties"].(map[string]any)
	o, ok := logo["outfits"].(map[string]any)
	if !ok || o["type"] != "boolean" || o["default"] != false || !strings.Contains(o["description"].(string), "Off by default") || strings.Contains(o["description"].(string), "outfits.html") {
		t.Errorf("schema: %v", logo["outfits"])
	}
}

func TestLogoOutfitsReloadWithoutARestart(t *testing.T) {
	off := mustParse(t, `{"version":1,"bots":[{"id":"a","name":"A"}]}`)
	on := mustParse(t, `{"version":1,"logo":{"outfits":true},"bots":[{"id":"a","name":"A"}]}`)
	m, restart := Merge(off, on)
	if len(restart) != 0 || !m.Logo.Outfits {
		t.Errorf("merge on: outfits %v, restart %v", m.Logo.Outfits, restart)
	}
	m2, restart := Merge(m, off)
	if len(restart) != 0 || m2.Logo.Outfits {
		t.Errorf("merge off: outfits %v, restart %v", m2.Logo.Outfits, restart)
	}
}
