package theme

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"testing/fstest"
)

// A small invented pack used throughout these tests.
const hatSVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
  <!-- a hat -->
  <g class="t-hat" transform="translate(1 2)">
    <path d="M40 32 Q58.8 10 77.6 32 Z" fill="var(--project)"/>
  </g>
</svg>
`

const logoSVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><circle cx="60" cy="14" r="5" fill="#c9d1d9"/></svg>`

func baseTheme() map[string]any {
	return map[string]any{
		"format": Format,
		"name":   "Test pack",
		"items": map[string]any{
			"badge": map[string]any{"kind": "worn", "body": "flat", "parts": []any{map[string]any{"drawing": "logo.svg"}}},
			"hat":   map[string]any{"kind": "worn", "parts": []any{map[string]any{"drawing": "items/hat.svg"}}},
		},
		"logo": map[string]any{"item": "badge"},
	}
}

func packFiles(theme map[string]any) map[string]string {
	b, _ := json.MarshalIndent(theme, "", "  ")
	return map[string]string{"theme.json": string(b), "logo.svg": logoSVG, "items/hat.svg": hatSVG}
}

// writePack writes files into a new folder and returns it.
func writePack(t *testing.T, files map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	for name, text := range files {
		p := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func writeFile(t *testing.T, path, text string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

func link(t *testing.T, target, name string) {
	t.Helper()
	if err := os.Symlink(target, name); err != nil {
		t.Fatal(err)
	}
}

func mustLoad(t *testing.T, files map[string]string) *Pack {
	t.Helper()
	p, _, err := LoadDir(writePack(t, files))
	if err != nil {
		t.Fatalf("pack refused:\n%v", err)
	}
	return p
}

func loadProblems(t *testing.T, files map[string]string) string {
	t.Helper()
	_, _, err := LoadDir(writePack(t, files))
	if err == nil {
		t.Fatal("the pack was accepted")
	}
	var ps Problems
	if !errors.As(err, &ps) || len(ps) == 0 {
		t.Fatalf("error is not Problems: %v", err)
	}
	return err.Error()
}

func TestBuiltinPacksLoad(t *testing.T) {
	for _, name := range BuiltinNames() {
		p, err := LoadBuiltin(name)
		if err != nil {
			t.Fatalf("built-in %q:\n%v", name, err)
		}
		if p.Builtin != name || p.ID == "" || p.Dir != "" {
			t.Errorf("%s: builtin %q id %q dir %q", name, p.Builtin, p.ID, p.Dir)
		}
		if p.Theme.Logo.Item != "" {
			if _, ok := p.Theme.Items[p.Theme.Logo.Item]; !ok {
				t.Errorf("%s: the logo item %q is missing", name, p.Theme.Logo.Item)
			}
		}
		var b map[string]any
		if err := json.Unmarshal(p.Bundle(), &b); err != nil {
			t.Fatalf("%s: bundle is not JSON: %v", name, err)
		}
		for _, k := range []string{"id", "builtin", "stylesheet", "drawings", "items", "logo", "looks", "aliases", "projectColor", "name", "about", "format"} {
			if _, ok := b[k]; !ok {
				t.Errorf("%s: bundle lacks %q", name, k)
			}
		}
		if b["id"] != p.ID || b["builtin"] != name {
			t.Errorf("%s: bundle id/builtin = %v/%v", name, b["id"], b["builtin"])
		}
	}
	if _, err := LoadBuiltin("nope"); err == nil || !strings.Contains(err.Error(), "default, example") {
		t.Errorf("unknown built-in: %v", err)
	}
}

// Both built-in packs ship empty (no slime designs or SVG drawings): empty
// items, empty logo item and outfits, no roles or emblems, and HasSlimes false.
func checkEmptyBuiltinPack(t *testing.T, name string, p *Pack) {
	t.Helper()
	if p.HasSlimes() {
		t.Errorf("%s: built-in pack must report HasSlimes() == false", name)
	}
	if len(p.Theme.Items) != 0 {
		t.Errorf("%s: expected no items, got %v", name, p.Theme.Items)
	}
	if p.Theme.Logo.Item != "" {
		t.Errorf("%s: expected empty logo item, got %q", name, p.Theme.Logo.Item)
	}
	if len(p.Drawings) != 0 {
		t.Errorf("%s: expected no drawings, got %v", name, p.Drawings)
	}
	checkEmptyBuiltinMetadata(t, name, p)
}

func checkEmptyBuiltinMetadata(t *testing.T, name string, p *Pack) {
	t.Helper()
	if len(p.Theme.Logo.Outfits) != 0 || len(p.Theme.Logo.Props) != 0 || len(p.Theme.Logo.Transitions) != 0 {
		t.Errorf("%s: built-in pack must have no logo outfits, props, or transitions", name)
	}
	if len(p.Theme.Looks.Roles) != 0 || len(p.Theme.Looks.Markers) != 0 || len(p.Theme.Looks.Emblems) != 0 {
		t.Errorf("%s: built-in pack must have empty looks", name)
	}
	var b map[string]any
	if err := json.Unmarshal(p.Bundle(), &b); err != nil {
		t.Fatalf("%s: bundle: %v", name, err)
	}
	if b["hasSlimes"] != false {
		t.Errorf("%s: bundle hasSlimes = %v, want false", name, b["hasSlimes"])
	}
}

func TestBuiltinPackNames(t *testing.T) {
	for _, name := range BuiltinNames() {
		p, err := LoadBuiltin(name)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		checkEmptyBuiltinPack(t, name, p)
	}
}

// An external pack that defines any item other than "plain" reports HasSlimes true.
func TestHasSlimesForExternalPack(t *testing.T) {
	p := mustLoad(t, packFiles(baseTheme()))
	if !p.HasSlimes() {
		t.Error("expected HasSlimes() == true for pack with hat item")
	}
	var b map[string]any
	if err := json.Unmarshal(p.Bundle(), &b); err != nil {
		t.Fatal(err)
	}
	if b["hasSlimes"] != true {
		t.Errorf("bundle hasSlimes = %v, want true", b["hasSlimes"])
	}
}

// looks.top and the values of looks.designs may combine items with "+".
func TestLooksCombinations(t *testing.T) {
	th := baseTheme()
	th["looks"] = map[string]any{
		"top":     "hat+badge",
		"emblems": []any{"hat", "badge"},
		"designs": map[string]any{"north": "hat+badge", "harbor": "badge"},
	}
	p := mustLoad(t, packFiles(th))
	if p.Theme.Looks.Top != "hat+badge" || p.Theme.Looks.Designs["north"] != "hat+badge" {
		t.Errorf("combinations lost: %+v", p.Theme.Looks)
	}
}

func TestValidPackAndBundle(t *testing.T) {
	th := baseTheme()
	th["aliases"] = map[string]any{"cap": "hat"}
	th["looks"] = map[string]any{"roles": []any{map[string]any{"words": []any{"lead"}, "item": "hat"}}, "emblems": []any{"hat"}}
	p := mustLoad(t, packFiles(th))
	want := `<g class="t-hat" transform="translate(1 2)"><path d="M40 32 Q58.8 10 77.6 32 Z" fill="var(--project)"/></g>`
	if got := p.Drawings["items/hat.svg"]; got != want {
		t.Errorf("hat markup\n got %s\nwant %s", got, want)
	}
	var b struct {
		ID           string            `json:"id"`
		Builtin      string            `json:"builtin"`
		Stylesheet   bool              `json:"stylesheet"`
		ProjectColor string            `json:"projectColor"`
		Aliases      map[string]string `json:"aliases"`
		Drawings     map[string]string `json:"drawings"`
		Looks        *Looks            `json:"looks"`
		Items        map[string]*Item  `json:"items"`
	}
	if err := json.Unmarshal(p.Bundle(), &b); err != nil {
		t.Fatal(err)
	}
	if b.ID != p.ID || b.Builtin != "" || b.Stylesheet || b.ProjectColor != DefaultProjectColor || b.Aliases["cap"] != "hat" {
		t.Errorf("bundle %+v", b)
	}
	if b.Drawings["items/hat.svg"] != want || len(b.Drawings) != 2 {
		t.Errorf("bundle drawings %v", b.Drawings)
	}
	if b.Looks == nil || b.Looks.Markers == nil || len(b.Looks.Roles) != 1 {
		t.Errorf("bundle looks %+v", b.Looks)
	}
	if bytes.Contains(p.Bundle(), []byte(`\u003c`)) {
		t.Error("the bundle escapes < needlessly")
	}
}

// An alias stands for its item.
func TestAliasResolves(t *testing.T) {
	th := baseTheme()
	th["aliases"] = map[string]any{"cap": "hat"}
	th["looks"] = map[string]any{"emblems": []any{"hat"}}
	p := mustLoad(t, packFiles(th))
	if p.Theme.Item("cap"); p.Theme.Aliases["cap"] != "hat" {
		t.Error("alias lost")
	}
	if item, ok := p.Theme.Emblem("cap"); !ok || item != "hat" {
		t.Errorf("emblem through alias: %q %v", item, ok)
	}
	if _, ok := p.Theme.Emblem("badge"); ok {
		t.Error("badge is not an emblem")
	}
}

// The id changes with any file, and only then.
func TestPackID(t *testing.T) {
	th := baseTheme()
	p := mustLoad(t, packFiles(th))
	p2 := mustLoad(t, packFiles(th))
	if p2.ID != p.ID {
		t.Error("the same files gave another id")
	}
	files := packFiles(th)
	files["items/hat.svg"] = strings.Replace(hatSVG, "77.6", "77.7", 1)
	if mustLoad(t, files).ID == p.ID {
		t.Error("a changed drawing kept the id")
	}
}

func TestThemeFileProblems(t *testing.T) {
	type mut func(m map[string]any)
	item := func(m map[string]any, name string) map[string]any {
		return m["items"].(map[string]any)[name].(map[string]any)
	}
	cases := []struct {
		name string
		mut  mut
		want string
	}{
		{"unknown top field", func(m map[string]any) { m["colour"] = "x" }, `theme.json: unknown field "colour"`},
		{"unknown item field", func(m map[string]any) { item(m, "hat")["size"] = 2 }, `theme.json: items.hat: unknown field "size"`},
		{"misspelt field", func(m map[string]any) { item(m, "hat")["knd"] = "worn" }, `did you mean "kind"?`},
		{"missing name", func(m map[string]any) { delete(m, "name") }, "theme.json: name: is missing"},
		{"wrong format", func(m map[string]any) { m["format"] = "other/2" }, `theme.json: format: is "other/2"`},
		{"wrong type", func(m map[string]any) { m["name"] = 3 }, "theme.json: name: should be text in quotes"},
		{"bad kind", func(m map[string]any) { item(m, "hat")["kind"] = "flying" }, `items.hat.kind: is "flying"`},
		{"bad item name", func(m map[string]any) { m["items"].(map[string]any)["Big Hat"] = item(m, "hat") }, `"Big Hat" must start with a lower-case letter`},
		{"reserved none", func(m map[string]any) { m["items"].(map[string]any)["none"] = item(m, "hat") }, `"none" is reserved`},
		{"scale range", func(m map[string]any) { item(m, "hat")["place"] = map[string]any{"scale": 9} }, "items.hat.place.scale: is 9; it must be from 0.1 to 4"},
		{"point size", func(m map[string]any) { item(m, "hat")["place"] = map[string]any{"at": []any{1}} }, "items.hat.place.at: must be a point [x, y]"},
		{"companion without spring", func(m map[string]any) { item(m, "hat")["kind"] = "companion" }, "items.hat.spring: is missing"},
		{"spring on worn", func(m map[string]any) {
			item(m, "hat")["spring"] = map[string]any{"anchor": []any{1, 2}, "frequency": 2, "damping": 0.5}
		}, "items.hat.spring: is only for companions"},
		{"spring frequency", func(m map[string]any) {
			item(m, "hat")["kind"] = "companion"
			item(m, "hat")["spring"] = map[string]any{"anchor": []any{1, 2}, "frequency": 20, "damping": 0.5}
		}, "items.hat.spring.frequency: is 20"},
		{"float on worn", func(m map[string]any) {
			item(m, "hat")["float"] = map[string]any{"period": 2, "path": []any{map[string]any{"at": 0, "x": 0, "y": 0}}}
		}, "items.hat.float: is only for companions and independent items"},
		{"spin speed", func(m map[string]any) {
			item(m, "hat")["spin"] = map[string]any{"origin": []any{1, 2}, "period": 2, "speeds": map[string]any{"working": 30}}
		}, "items.hat.spin.speeds.working: is 30"},
		{"spin state", func(m map[string]any) {
			item(m, "hat")["spin"] = map[string]any{"origin": []any{1, 2}, "period": 2, "speeds": map[string]any{"dancing": 1}}
		}, `"dancing" is not a state with a speed`},
		{"spin needs a marker", func(m map[string]any) {
			item(m, "hat")["spin"] = map[string]any{"origin": []any{1, 2}, "period": 2}
		}, "items.hat.spin: turns the elements marked data-spin, but no drawing of this item marks one"},
		{"jump lift", func(m map[string]any) {
			item(m, "hat")["jump"] = map[string]any{"lift": 5, "ms": 2000, "climb": []any{0.2}}
		}, "items.hat.jump.lift: is 5"},
		{"jump airtime", func(m map[string]any) {
			item(m, "hat")["jump"] = map[string]any{"lift": 1.5, "ms": 500, "climb": []any{0.2}}
		}, "items.hat.jump.ms: is 500"},
		{"jump needs a beat", func(m map[string]any) {
			item(m, "hat")["jump"] = map[string]any{"lift": 1.5, "ms": 2000, "climb": []any{}}
		}, "items.hat.jump.climb: needs 1 to 5 moments"},
		{"jump beats in order", func(m map[string]any) {
			item(m, "hat")["jump"] = map[string]any{"lift": 1.5, "ms": 2400, "climb": []any{0.2, 0.22}}
		}, "less than 150 ms after the beat before it"},
		{"jump first beat after the crouch", func(m map[string]any) {
			item(m, "hat")["jump"] = map[string]any{"lift": 1.5, "ms": 1500, "climb": []any{0.1}}
		}, "before the crouch is over"},
		{"jump keeps room to land", func(m map[string]any) {
			item(m, "hat")["jump"] = map[string]any{"lift": 1.5, "ms": 2000, "climb": []any{0.2}, "hover": []any{0.5}}
		}, "leaves less than 1600 ms after the last beat"},
		{"roams without roam", func(m map[string]any) {
			item(m, "hat")["parts"] = []any{map[string]any{"drawing": "items/hat.svg", "roams": true}}
		}, "items.hat.parts[0].roams: is only for the parts of an item that declares roam"},
		{"roam needs a flier", func(m map[string]any) {
			item(m, "hat")["kind"] = "independent"
			item(m, "hat")["roam"] = map[string]any{"center": []any{60, 60}, "radius": 10, "zone": map[string]any{"left": 1, "right": 1, "above": 1, "below": 0}}
		}, `needs a part with "roams": true`},
		{"roam only independent", func(m map[string]any) {
			item(m, "hat")["roam"] = map[string]any{"center": []any{60, 60}, "radius": 10, "zone": map[string]any{"left": 1, "right": 1, "above": 1, "below": 0}}
		}, "items.hat.roam: is only for independent items"},
		{"roam zone", func(m map[string]any) {
			item(m, "hat")["kind"] = "independent"
			item(m, "hat")["roam"] = map[string]any{"center": []any{60, 60}, "radius": 10, "zone": map[string]any{"left": 5, "right": 1, "above": 1, "below": 0}}
		}, "items.hat.roam.zone.left: is 5"},
		{"roam zone right", func(m map[string]any) {
			item(m, "hat")["kind"] = "independent"
			item(m, "hat")["roam"] = map[string]any{"center": []any{60, 60}, "radius": 10, "zone": map[string]any{"left": 1, "right": 7, "above": 1, "below": 0}}
		}, "items.hat.roam.zone.right: is 7"},
		{"roam shrink", func(m map[string]any) {
			item(m, "hat")["kind"] = "independent"
			item(m, "hat")["roam"] = map[string]any{"center": []any{60, 60}, "radius": 10, "zone": map[string]any{"left": 1, "right": 1, "above": 1, "below": 0}, "shrink": 1.5}
		}, "items.hat.roam.shrink: is 1.5"},
		{"roam shrink too small", func(m map[string]any) {
			item(m, "hat")["kind"] = "independent"
			item(m, "hat")["roam"] = map[string]any{"center": []any{60, 60}, "radius": 10, "zone": map[string]any{"left": 1, "right": 1, "above": 1, "below": 0}, "shrink": 0.05}
		}, "items.hat.roam.shrink: is 0.05"},
		{"roam below", func(m map[string]any) {
			item(m, "hat")["kind"] = "independent"
			item(m, "hat")["roam"] = map[string]any{"center": []any{60, 60}, "radius": 10, "zone": map[string]any{"left": 1, "right": 1, "above": 1, "below": 4}}
		}, "items.hat.roam.zone.below: is 4"},
		{"roam speed order", func(m map[string]any) {
			item(m, "hat")["kind"] = "independent"
			item(m, "hat")["roam"] = map[string]any{"center": []any{60, 60}, "radius": 10, "zone": map[string]any{"left": 1, "right": 1, "above": 1, "below": 0}, "speed": []any{0.8, 0.2}}
		}, "items.hat.roam.speed: has its least above its most"},
		{"roam state", func(m map[string]any) {
			item(m, "hat")["kind"] = "independent"
			item(m, "hat")["roam"] = map[string]any{"center": []any{60, 60}, "radius": 10, "zone": map[string]any{"left": 1, "right": 1, "above": 1, "below": 0}, "when": []any{"sleeping"}}
		}, `"sleeping" is not a state it can roam in`},
		{"roam face", func(m map[string]any) {
			item(m, "hat")["kind"] = "independent"
			item(m, "hat")["roam"] = map[string]any{"center": []any{60, 60}, "radius": 10, "zone": map[string]any{"left": 1, "right": 1, "above": 1, "below": 0}, "face": "up"}
		}, `items.hat.roam.face: must be "left" or "right"`},
		{"roam layer", func(m map[string]any) {
			item(m, "hat")["kind"] = "independent"
			item(m, "hat")["roam"] = map[string]any{"center": []any{60, 60}, "radius": 10, "zone": map[string]any{"left": 1, "right": 1, "above": 1, "below": 0}, "layer": "front"}
		}, `items.hat.roam.layer: must be "tree"`},
		{"follow needs a marker", func(m map[string]any) { item(m, "hat")["follow"] = map[string]any{"range": 3} }, "data-follow"},
		{"bad easing", func(m map[string]any) {
			item(m, "hat")["flash"] = map[string]any{"approve": map[string]any{"ms": 500, "animate": []any{map[string]any{"target": "t-hat", "ms": 100, "easing": "url(x)", "keyframes": []any{map[string]any{"opacity": 1}}}}}}
		}, `"url(x)" is not an easing`},
		{"bad transform", func(m map[string]any) {
			item(m, "hat")["flash"] = map[string]any{"approve": map[string]any{"ms": 500, "animate": []any{map[string]any{"target": "t-hat", "ms": 100, "keyframes": []any{map[string]any{"transform": "translate(1em, 2px)"}}}}}}
		}, "is not a transform this program accepts"},
		{"flash target missing", func(m map[string]any) {
			item(m, "hat")["flash"] = map[string]any{"sendBack": map[string]any{"ms": 500, "animate": []any{map[string]any{"target": "t-gone", "ms": 100, "keyframes": []any{map[string]any{"opacity": 1}}}}}}
		}, `items.hat.flash.sendBack.animate[0].target: no drawing of this item has the class "t-gone"`},
		{"flash ms", func(m map[string]any) { item(m, "hat")["flash"] = map[string]any{"approve": map[string]any{"ms": 50}} }, "items.hat.flash.approve.ms: is 50"},
		{"brighten without orbit", func(m map[string]any) { item(m, "hat")["brighten"] = map[string]any{"ms": 500} }, "items.hat.brighten: brightens an orbit dot"},
		{"state vars", func(m map[string]any) {
			item(m, "hat")["states"] = map[string]any{"working": map[string]any{"vars": map[string]any{"--x": 1}}}
		}, `"--x" must be a custom property of the pack`},
		{"state name", func(m map[string]any) {
			item(m, "hat")["states"] = map[string]any{"dancing": map[string]any{"vars": map[string]any{"--t-x": 1}}}
		}, `"dancing" is not a state`},
		{"bob on ground", func(m map[string]any) {
			item(m, "hat")["kind"] = "ground"
			item(m, "hat")["parts"] = []any{map[string]any{"drawing": "items/hat.svg", "bob": true}}
		}, "items.hat.parts[0].bob: is only for worn and held items"},
		{"too many parts", func(m map[string]any) {
			var parts []any
			for i := 0; i < 9; i++ {
				parts = append(parts, map[string]any{"drawing": "items/hat.svg"})
			}
			item(m, "hat")["parts"] = parts
		}, "items.hat.parts: needs 1 to 8 parts"},
		{"drawing and orbit", func(m map[string]any) {
			item(m, "hat")["parts"] = []any{map[string]any{"drawing": "items/hat.svg", "orbit": map[string]any{"cx": 1, "cy": 1, "r": 5, "dot": "items/hat.svg"}}}
		}, "has both a drawing and an orbit"},
		{"orbit max", func(m map[string]any) {
			item(m, "hat")["parts"] = []any{map[string]any{"orbit": map[string]any{"cx": 1, "cy": 1, "r": 5, "max": 20, "dot": "items/hat.svg"}}}
		}, "items.hat.parts[0].orbit.max: is 20"},
		{"drawing not in pack", func(m map[string]any) {
			item(m, "hat")["parts"] = []any{map[string]any{"drawing": "items/x.svg"}}
		}, `theme.json: items.hat.parts[0].drawing: "items/x.svg" is not in the pack`},
		{"state drawing not in pack", func(m map[string]any) {
			item(m, "hat")["parts"] = []any{map[string]any{"drawing": "items/hat.svg", "states": map[string]any{"sleeping": "items/hat-dark.svg"}}}
		}, `items.hat.parts[0].states.sleeping: "items/hat-dark.svg" is not in the pack`},
		{"alias to nothing", func(m map[string]any) { m["aliases"] = map[string]any{"cap": "crownless"} }, `theme.json: aliases.cap: "crownless" is not an item of the pack`},
		{"alias shadows item", func(m map[string]any) { m["aliases"] = map[string]any{"hat": "badge"} }, "aliases.hat: is the name of an item"},
		{"looks role item", func(m map[string]any) {
			m["looks"] = map[string]any{"roles": []any{map[string]any{"words": []any{"lead"}, "item": "ghost"}}}
		}, `looks.roles[0].item: "ghost" is not an item of the pack`},
		{"looks word", func(m map[string]any) {
			m["looks"] = map[string]any{"markers": []any{map[string]any{"words": []any{"Big Boss"}, "item": "hat"}}}
		}, `looks.markers[0].words[0]: "Big Boss" must be a lower-case word`},
		{"looks top", func(m map[string]any) { m["looks"] = map[string]any{"top": "ghost"} }, `looks.top: "ghost" is not an item`},
		{"looks top combination item", func(m map[string]any) { m["looks"] = map[string]any{"top": "hat+ghost"} }, `looks.top: "ghost" is not an item`},
		{"looks top four items", func(m map[string]any) { m["looks"] = map[string]any{"top": "hat+badge+hat+badge"} }, `looks.top: "hat+badge+hat+badge" combines 4 items; at most 3 are allowed`},
		{"looks top empty name", func(m map[string]any) { m["looks"] = map[string]any{"top": "hat+"} }, `looks.top: "hat+" has an empty name next to a "+"`},
		{"looks top repeat", func(m map[string]any) { m["looks"] = map[string]any{"top": "hat+hat"} }, `looks.top: "hat+hat" names "hat" twice`},
		{"looks design combination not an emblem", func(m map[string]any) {
			m["looks"] = map[string]any{"emblems": []any{"hat"}, "designs": map[string]any{"north": "hat+badge"}}
		}, `looks.designs.north: "badge" is not one of looks.emblems`},
		{"looks emblem", func(m map[string]any) { m["looks"] = map[string]any{"emblems": []any{"hat", "ghost"}} }, `looks.emblems[1]: "ghost" is not an item`},
		{"looks design key", func(m map[string]any) {
			m["looks"] = map[string]any{"emblems": []any{"hat"}, "designs": map[string]any{"Big Boss": "hat"}}
		}, `looks.designs.Big Boss: the design key must be a lower-case word`},
		{"looks design not an emblem", func(m map[string]any) {
			m["looks"] = map[string]any{"emblems": []any{}, "designs": map[string]any{"north": "hat"}}
		}, `looks.designs.north: "hat" is not one of looks.emblems`},
		{"logo item", func(m map[string]any) { m["logo"] = map[string]any{"item": "ghost"} }, `logo.item: "ghost" is not an item of the pack`},
		{"outfit name", func(m map[string]any) {
			m["logo"].(map[string]any)["outfits"] = map[string]any{"windy": map[string]any{"label": "Windy"}}
		}, `"windy" is not an outfit`},
		{"prop outfit", func(m map[string]any) {
			m["logo"].(map[string]any)["props"] = map[string]any{"candle": map[string]any{"outfit": "night", "part": "candle", "tip": "Candle", "hit": []any{1, 2, 3, 4}}}
		}, `logo.props.candle.outfit: "night" is not an outfit of logo.outfits`},
		{"prop part", func(m map[string]any) {
			lg := m["logo"].(map[string]any)
			lg["outfits"] = map[string]any{"night": map[string]any{"label": "Night", "worn": []any{map[string]any{"name": "cap", "drawing": "items/hat.svg", "origin": []any{1, 2}}}}}
			lg["props"] = map[string]any{"cap": map[string]any{"outfit": "night", "part": "cap", "tip": "Cap", "hit": []any{1, 2, 3, 4}}}
		}, `logo.props.cap.part: "cap" is not one of the props of outfit "night"`},
		{"hit size", func(m map[string]any) {
			lg := m["logo"].(map[string]any)
			lg["outfits"] = map[string]any{"night": map[string]any{"label": "Night", "props": []any{map[string]any{"name": "candle", "drawing": "items/hat.svg", "origin": []any{1, 2}}}}}
			lg["props"] = map[string]any{"candle": map[string]any{"outfit": "night", "part": "candle", "tip": "Candle", "hit": []any{1, 2, 0, 4}}}
		}, "logo.props.candle.hit: needs a width and a height above 0"},
		{"switch to nothing", func(m map[string]any) {
			lg := m["logo"].(map[string]any)
			lg["outfits"] = map[string]any{"night": map[string]any{"label": "Night", "worn": []any{map[string]any{"name": "glow", "drawing": "items/hat.svg", "origin": []any{1, 2}, "switch": "candle", "when": "on"}}}}
		}, `logo.outfits.night.worn[0].switch: "candle" is not a prop with "switch": true`},
		{"transition key", func(m map[string]any) {
			m["logo"].(map[string]any)["transitions"] = map[string]any{"sunny-rain": map[string]any{"ms": 500}}
		}, `"sunny-rain" must be "<from>><to>"`},
		{"transition part", func(m map[string]any) {
			lg := m["logo"].(map[string]any)
			lg["outfits"] = map[string]any{"night": map[string]any{"label": "Night", "worn": []any{map[string]any{"name": "cap", "drawing": "items/hat.svg", "origin": []any{1, 2}}}}}
			lg["transitions"] = map[string]any{"none>night": map[string]any{"ms": 500, "steps": []any{
				map[string]any{"part": "night.scarf", "at": 0, "ms": 100, "keyframes": []any{map[string]any{"opacity": 1}}},
				map[string]any{"part": "rain.cap", "at": 0, "ms": 100, "keyframes": []any{map[string]any{"opacity": 1}}},
				map[string]any{"part": "fx.spark", "at": 0, "ms": 100, "keyframes": []any{map[string]any{"opacity": 1}}},
			}}}
		}, `logo.transitions.none>night.steps[0].part: "scarf" is not a part of outfit "night"`},
		{"transition face", func(m map[string]any) {
			m["logo"].(map[string]any)["transitions"] = map[string]any{"none>night": map[string]any{"ms": 500, "face": 900}}
		}, "logo.transitions.none>night.face: is 900; it must be from 0 to 500"},
		{"stylesheet not in pack", func(m map[string]any) { m["stylesheet"] = "theme.css" }, `theme.json: stylesheet: "theme.css" is not in the pack`},
		{"project colour", func(m map[string]any) { m["projectColor"] = "grey" }, `projectColor: "grey" must be a colour`},
		{"name two lines", func(m map[string]any) { m["name"] = "a\nb" }, "name: must be one line"},
		{"null", func(m map[string]any) { m["about"] = nil }, "about: is null"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			th := baseTheme()
			c.mut(th)
			got := loadProblems(t, packFiles(th))
			if !strings.Contains(got, c.want) {
				t.Errorf("problems lack %q:\n%s", c.want, got)
			}
		})
	}
	// Two problems in other places are both reported.
	th := baseTheme()
	th["colour"] = 1
	item(th, "hat")["kind"] = "nope"
	got := loadProblems(t, packFiles(th))
	if !strings.Contains(got, "colour") {
		t.Errorf("problems: %s", got)
	}
	// Transitions name the other cases too.
	th = baseTheme()
	lg := th["logo"].(map[string]any)
	lg["outfits"] = map[string]any{"night": map[string]any{"label": "Night", "worn": []any{map[string]any{"name": "cap", "drawing": "items/hat.svg", "origin": []any{1, 2}}}}}
	lg["transitions"] = map[string]any{"none>night": map[string]any{"ms": 500, "steps": []any{
		map[string]any{"part": "rain.cap", "at": 0, "ms": 100, "keyframes": []any{map[string]any{"opacity": 1}}},
		map[string]any{"part": "fx.spark", "at": 0, "ms": 100, "keyframes": []any{map[string]any{"opacity": 1}}},
	}}}
	got = loadProblems(t, packFiles(th))
	for _, want := range []string{`"rain.cap" is not part of the outfit this transition leaves (none) or comes to (night)`, `"spark" is not an effect of logo.effects`} {
		if !strings.Contains(got, want) {
			t.Errorf("problems lack %q:\n%s", want, got)
		}
	}
}

func TestThemeFileNotJSON(t *testing.T) {
	files := packFiles(baseTheme())
	files["theme.json"] = "{\n  \"name\": \"x\",\n  oops\n}"
	got := loadProblems(t, files)
	if !strings.Contains(got, "theme.json: line 3: this is not valid JSON") {
		t.Errorf("got %s", got)
	}
	files["theme.json"] = `{"format":"x"} {}`
	if got := loadProblems(t, files); !strings.Contains(got, "more text after the end") {
		t.Errorf("got %s", got)
	}
	delete(files, "theme.json")
	if got := loadProblems(t, files); !strings.Contains(got, "theme.json: is missing") {
		t.Errorf("got %s", got)
	}
	if _, _, err := LoadDir(filepath.Join(t.TempDir(), "nowhere")); err == nil || !strings.Contains(err.Error(), "there is no theme folder at") {
		t.Errorf("missing folder: %v", err)
	}
}

func TestFileNames(t *testing.T) {
	cases := map[string]string{
		"/etc/hat.svg":              "not an absolute path",
		"../hat.svg":                `must not use ".."`,
		"items/../hat.svg":          `must not use ".."`,
		".hidden/hat.svg":           "hidden",
		"items/.hat.svg":            "hidden",
		"items/hat.png":             "must end in .svg",
		"items/Hat.svg":             "lower-case letters",
		"items/my secret.svg":       "lower-case letters",
		"items/secret.svg":          "looks like the name of a secret",
		"items/api.key.svg":         "", // a name that only ends in .svg is fine
		"items//hat.svg":            "empty",
		`items\hat.svg`:             "not an absolute path",
		"c:/hat.svg":                "not an absolute path",
		"items/credentials-hat.svg": "looks like the name of a secret",
	}
	for name, want := range cases {
		got := checkFileName(name, ".svg")
		if want == "" {
			if got != "" {
				t.Errorf("%q refused: %s", name, got)
			}
			continue
		}
		if !strings.Contains(got, want) {
			t.Errorf("%q: %q, want %q", name, got, want)
		}
	}
	if got := checkFileName("style/theme.css", ".css"); got != "" {
		t.Errorf("css: %s", got)
	}
	// Through the theme file, with its place.
	th := baseTheme()
	th["items"].(map[string]any)["hat"].(map[string]any)["parts"] = []any{map[string]any{"drawing": "../outside.svg"}}
	if got := loadProblems(t, packFiles(th)); !strings.Contains(got, `items.hat.parts[0].drawing: "../outside.svg" must not use ".."`) {
		t.Errorf("got %s", got)
	}
}

// recordFS notes every name opened or looked at.
type recordFS struct {
	fstest.MapFS
	seen map[string]bool
}

func (r *recordFS) Open(name string) (fs.File, error) {
	r.seen[name] = true
	return r.MapFS.Open(name)
}

func (r *recordFS) Stat(name string) (fs.FileInfo, error) {
	r.seen[name] = true
	return r.MapFS.Stat(name)
}

func TestOnlyNamedFilesAreRead(t *testing.T) {
	files := packFiles(baseTheme())
	m := fstest.MapFS{}
	for k, v := range files {
		m[k] = &fstest.MapFile{Data: []byte(v)}
	}
	m[".env"] = &fstest.MapFile{Data: []byte("TOKEN=x")}
	m["items/unused.svg"] = &fstest.MapFile{Data: []byte("<script/>")}
	m["notes.txt"] = &fstest.MapFile{Data: []byte("private")}
	r := &recordFS{MapFS: m, seen: map[string]bool{}}
	if _, _, err := Load(r, "", ""); err != nil {
		t.Fatal(err)
	}
	for name := range r.seen {
		if _, ok := files[name]; !ok {
			t.Errorf("%s was read", name)
		}
	}
}

func TestLinkOutOfThePackIsRefused(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symbolic links need extra rights on Windows")
	}
	outside := t.TempDir()
	writeFile(t, filepath.Join(outside, "hat.svg"), hatSVG)
	writeFile(t, filepath.Join(outside, "theme.json"), packFiles(baseTheme())["theme.json"])
	files := packFiles(baseTheme())
	delete(files, "items/hat.svg")
	dir := writePack(t, files)
	if err := os.Symlink(filepath.Join(outside, "hat.svg"), filepath.Join(dir, "items", "hat.svg")); err != nil {
		t.Skip("cannot make a symbolic link:", err)
	}
	_, _, err := LoadDir(dir)
	if err == nil || !strings.Contains(err.Error(), `items.hat.parts[0].drawing: "items/hat.svg" is a link that leads out of the pack's folder`) {
		t.Errorf("got %v", err)
	}
	// The theme file itself as a link out.
	dir2 := writePack(t, map[string]string{"logo.svg": logoSVG, "items/hat.svg": hatSVG})
	link(t, filepath.Join(outside, "theme.json"), filepath.Join(dir2, "theme.json"))
	if _, _, err := LoadDir(dir2); err == nil || !strings.Contains(err.Error(), "theme.json: is a link that leads out") {
		t.Errorf("got %v", err)
	}
	// A link inside the pack is fine.
	dir3 := writePack(t, packFiles(baseTheme()))
	link(t, "hat.svg", filepath.Join(dir3, "items", "cap.svg"))
	th := baseTheme()
	th["items"].(map[string]any)["hat"].(map[string]any)["parts"] = []any{map[string]any{"drawing": "items/cap.svg"}}
	b, _ := json.Marshal(th)
	writeFile(t, filepath.Join(dir3, "theme.json"), string(b))
	if _, _, err := LoadDir(dir3); err != nil {
		t.Errorf("a link inside the pack: %v", err)
	}
}

func TestLimits(t *testing.T) {
	// A drawing above 256 KiB.
	files := packFiles(baseTheme())
	files["items/hat.svg"] = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><!--` + strings.Repeat("x", MaxDrawing) + `--></svg>`
	if got := loadProblems(t, files); !strings.Contains(got, `"items/hat.svg" is 257 KiB; at most 256 KiB are allowed`) {
		t.Errorf("got %s", got)
	}
	// A theme file above 256 KiB.
	files = packFiles(baseTheme())
	files["theme.json"] = strings.Replace(files["theme.json"], "{", "{"+strings.Repeat(" ", MaxThemeFile), 1)
	if got := loadProblems(t, files); !strings.Contains(got, "theme.json: is 257 KiB") {
		t.Errorf("got %s", got)
	}
	// Too many items.
	th := baseTheme()
	items := th["items"].(map[string]any)
	for i := 0; i < MaxItems; i++ {
		items[strings.Repeat("a", 1+i/26)+string(rune('a'+i%26))] = map[string]any{"kind": "worn", "parts": []any{map[string]any{"drawing": "items/hat.svg"}}}
	}
	if got := loadProblems(t, packFiles(th)); !strings.Contains(got, "items: has 202 items; at most 200 are allowed") {
		t.Errorf("got %s", got)
	}
	// Looks.designs: exactly 50 are accepted, 51 are not.
	designs := func(n int) map[string]any {
		m := map[string]any{}
		for i := 0; i < n; i++ {
			m[fmt.Sprintf("team-%02d", i)] = "hat"
		}
		return m
	}
	th = baseTheme()
	th["looks"] = map[string]any{"emblems": []any{"hat"}, "designs": designs(50)}
	mustLoad(t, packFiles(th))
	th = baseTheme()
	th["looks"] = map[string]any{"emblems": []any{"hat"}, "designs": designs(51)}
	if got := loadProblems(t, packFiles(th)); !strings.Contains(got, "looks.designs: has more than 50 entries") {
		t.Errorf("got %s", got)
	}
	// Too many files.
	th = baseTheme()
	files = packFiles(th)
	var parts []any
	items = th["items"].(map[string]any)
	for i := 0; i < MaxFiles+8; i++ {
		name := "items/h" + strings.Repeat("x", i/26) + string(rune('a'+i%26)) + ".svg"
		files[name] = hatSVG
		parts = append(parts, map[string]any{"drawing": name})
		if len(parts) == MaxParts {
			items[strings.Repeat("b", 1+len(items)/26)+string(rune('a'+len(items)%26))] = map[string]any{"kind": "worn", "parts": parts}
			parts = nil
		}
	}
	b, _ := json.Marshal(th)
	files["theme.json"] = string(b)
	if got := loadProblems(t, files); !strings.Contains(got, "the pack names") || !strings.Contains(got, "at most 300 are allowed") {
		t.Errorf("got %s", got)
	}
}

func TestMascotDrawings(t *testing.T) {
	bodySVG := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient></defs><circle cx="60" cy="60" r="30" fill="url(#g)"/></svg>`
	faceSVG := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><circle cx="50" cy="60" r="2" fill="#000"/></svg>`

	th := baseTheme()
	th["mascot"] = map[string]any{
		"body":     "char/round.svg",
		"flatBody": "char/flat.svg",
		"faces": map[string]any{
			"bright":    "char/expr-bright.svg",
			"sleep":     "char/expr-sleep.svg",
			"sad":       "char/expr-sad.svg",
			"calm":      "char/expr-calm.svg",
			"happy":     "char/expr-happy.svg",
			"delighted": "char/expr-delighted.svg",
			"joyful":    "char/expr-joyful.svg",
		},
	}
	files := packFiles(th)
	files["char/round.svg"] = bodySVG
	files["char/flat.svg"] = bodySVG
	for _, f := range []string{"bright", "sleep", "sad", "calm", "happy", "delighted", "joyful"} {
		files["char/expr-"+f+".svg"] = faceSVG
	}
	p := mustLoad(t, files)
	if p.Theme.Mascot == nil || p.Theme.Mascot.Body != "char/round.svg" || p.Theme.Mascot.FlatBody != "char/flat.svg" {
		t.Fatalf("mascot lost: %+v", p.Theme.Mascot)
	}
	var b struct {
		Mascot   *Mascot           `json:"mascot"`
		Drawings map[string]string `json:"drawings"`
	}
	if err := json.Unmarshal(p.Bundle(), &b); err != nil {
		t.Fatal(err)
	}
	if b.Mascot == nil || len(b.Mascot.Faces) != 7 {
		t.Fatalf("bundle mascot: %+v", b.Mascot)
	}
	if b.Drawings["char/round.svg"] == "" || b.Drawings["char/expr-bright.svg"] == "" {
		t.Errorf("bundle drawings missing mascot SVGs: %v", b.Drawings)
	}

	// Reject unknown face names.
	th = baseTheme()
	th["mascot"] = map[string]any{"faces": map[string]any{"angry": "char/expr-angry.svg"}}
	files = packFiles(th)
	files["char/expr-angry.svg"] = faceSVG
	if got := loadProblems(t, files); !strings.Contains(got, `mascot.faces: "angry" is not a face name`) {
		t.Errorf("unknown face: got %s", got)
	}

	// Reject unsafe SVG in mascot.body.
	th = baseTheme()
	th["mascot"] = map[string]any{"body": "char/round.svg"}
	files = packFiles(th)
	badSVG := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><script>alert(1)</script></svg>`
	files["char/round.svg"] = badSVG
	if got := loadProblems(t, files); !strings.Contains(got, "script") {
		t.Errorf("unsafe mascot svg: got %s", got)
	}

	// Reject missing mascot face file.
	th = baseTheme()
	th["mascot"] = map[string]any{"faces": map[string]any{"bright": "char/missing.svg"}}
	if got := loadProblems(t, packFiles(th)); !strings.Contains(got, `mascot.faces.bright: "char/missing.svg" is not in the pack`) {
		t.Errorf("missing face file: got %s", got)
	}

	// Packs without mascot continue working seamlessly and omit mascot from bundle.json.
	p2 := mustLoad(t, packFiles(baseTheme()))
	if p2.Theme.Mascot != nil || bytes.Contains(p2.Bundle(), []byte(`"mascot"`)) {
		t.Errorf("pack without mascot should omit it from bundle: %s", p2.Bundle())
	}
}

func TestMascotStructuralClasses(t *testing.T) {
	bodyWithClasses := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">` +
		`<path class="m-outline" d="M30 60 A30 30 0 1 1 90 60 Z" fill="#fff"/>` +
		`</svg>`
	faceWithClasses := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">` +
		`<g class="m-look"><circle cx="50" cy="60" r="2" fill="#000"/></g>` +
		`<ellipse class="m-blush" cx="42" cy="70" rx="4" ry="2" fill="#fbb"/>` +
		`<path class="m-tear" d="M44 72 Q46 76 44 80 Z" fill="#58a6ff"/>` +
		`</svg>`
	tearSVG := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">` +
		`<path class="m-tear" d="M44 72 Q46 76 44 80 Z" fill="#58a6ff"/>` +
		`</svg>`

	th := baseTheme()
	th["mascot"] = map[string]any{
		"body":     "char/round.svg",
		"flatBody": "char/flat.svg",
		"faces": map[string]any{
			"bright": "char/expr-bright.svg",
			"sad":    "char/expr-sad.svg",
		},
	}
	files := packFiles(th)
	files["char/round.svg"] = bodyWithClasses
	files["char/flat.svg"] = bodyWithClasses
	files["char/expr-bright.svg"] = faceWithClasses
	files["char/expr-sad.svg"] = tearSVG
	p := mustLoad(t, files)
	if !strings.Contains(p.Drawings["char/round.svg"], `class="m-outline"`) {
		t.Errorf("body lost m-outline class: %s", p.Drawings["char/round.svg"])
	}
	if !strings.Contains(p.Drawings["char/expr-bright.svg"], `class="m-look"`) || !strings.Contains(p.Drawings["char/expr-bright.svg"], `class="m-blush"`) || !strings.Contains(p.Drawings["char/expr-bright.svg"], `class="m-tear"`) {
		t.Errorf("face lost structural classes: %s", p.Drawings["char/expr-bright.svg"])
	}
	if !strings.Contains(p.Drawings["char/expr-sad.svg"], `class="m-tear"`) {
		t.Errorf("sad face lost m-tear class: %s", p.Drawings["char/expr-sad.svg"])
	}

	// Arbitrary m-* classes remain rejected in mascot drawings.
	th = baseTheme()
	th["mascot"] = map[string]any{"body": "char/round.svg"}
	files = packFiles(th)
	badClassSVG := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">` +
		`<path class="m-other" d="M10 10 L20 20"/>` +
		`</svg>`
	files["char/round.svg"] = badClassSVG
	if got := loadProblems(t, files); !strings.Contains(got, `the class "m-other" is not allowed`) {
		t.Errorf("m-other in mascot drawing: got %s", got)
	}

	// Structural mascot classes remain rejected in items drawings.
	files = packFiles(baseTheme())
	files["items/hat.svg"] = bodyWithClasses
	if got := loadProblems(t, files); !strings.Contains(got, `the class "m-outline" is not allowed`) {
		t.Errorf("m-outline in items drawing: got %s", got)
	}
	files = packFiles(baseTheme())
	files["items/hat.svg"] = tearSVG
	if got := loadProblems(t, files); !strings.Contains(got, `the class "m-tear" is not allowed`) {
		t.Errorf("m-tear in items drawing: got %s", got)
	}

	// Structural mascot classes remain rejected when a file under char/ is referenced by an item.
	th = baseTheme()
	th["items"].(map[string]any)["hat"].(map[string]any)["parts"] = []any{map[string]any{"drawing": "char/hat.svg"}}
	files = packFiles(th)
	files["char/hat.svg"] = bodyWithClasses
	if got := loadProblems(t, files); !strings.Contains(got, `the class "m-outline" is not allowed`) {
		t.Errorf("m-outline in char/ file used by item: got %s", got)
	}
}
