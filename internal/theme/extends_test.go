package theme

import (
	"encoding/json"
	"strings"
	"testing"
	"testing/fstest"
)

func extendingPack(th map[string]any, extra map[string]string) map[string]string {
	b, _ := json.MarshalIndent(th, "", "  ")
	files := map[string]string{"theme.json": string(b)}
	for k, v := range extra {
		files[k] = v
	}
	return files
}

func svgOf(inner string) string { return svgOpen + inner + "</svg>" }

// Invented built-in packs, so these tests do not depend on the real art.
var testBases = map[string]map[string]string{
	"default": {
		"theme.json": `{"format":"agent-monitor-theme/1","name":"Base","stylesheet":"base.css","projectColor":"#222222",
		  "items":{
		    "dish":{"kind":"worn","body":"flat","parts":[{"drawing":"logo/dish.svg"}]},
		    "star":{"kind":"worn","parts":[{"drawing":"items/star.svg"}]},
		    "chime":{"kind":"held","parts":[{"drawing":"items/chime.svg"}],
		      "flash":{"approve":{"ms":500,"animate":[{"target":"t-chime","ms":400,"keyframes":[{"opacity":1}]}]}}}},
		  "aliases":{"old-star":"star","shared":"chime"},
		  "looks":{"roles":[{"words":["lead"],"item":"star"}],"markers":[{"words":["builder"],"item":"chime"}],"top":"star","emblems":["star"],"designs":{"north":"star"}},
		  "logo":{"item":"dish",
		    "outfits":{"night":{"label":"Night","worn":[{"name":"hood","drawing":"logo/hood.svg","origin":[1,2]}],
		                         "props":[{"name":"candle","drawing":"logo/candle.svg","origin":[100,100]}]}},
		    "effects":[{"name":"spark","layer":"worn","drawing":"logo/spark.svg","origin":[1,1]}],
		    "act":[58,100],
		    "props":{"candle":{"outfit":"night","part":"candle","tip":"Candle","switch":true,"hit":[90,70,20,30]}},
		    "transitions":{"none>night":{"ms":500,"steps":[{"part":"night.hood","at":0,"ms":300,"keyframes":[{"opacity":1}]},
		                                                  {"part":"fx.spark","at":0,"ms":300,"keyframes":[{"opacity":1}]}]}}}}`,
		"base.css":         ".t-chime { opacity: 0.9; }\n",
		"logo/dish.svg":    svgOf(`<circle cx="60" cy="14" r="5"/>`),
		"items/star.svg":   svgOf(`<circle cx="60" cy="10" r="4" fill="#c4a7e7"/>`),
		"items/chime.svg":  svgOf(`<rect class="t-chime" x="1" y="2" width="3" height="4"/>`),
		"logo/hood.svg":    svgOf(`<path d="M40 32 L80 32 Z"/>`),
		"logo/candle.svg":  svgOf(`<rect x="100" y="80" width="4" height="20"/>`),
		"logo/spark.svg":   svgOf(`<circle cx="70" cy="20" r="2"/>`),
		"logo/unused.svg":  svgOf(`<circle r="1"/>`),
		"items/README.txt": "not read",
	},
	"example": {
		"theme.json": `{"format":"agent-monitor-theme/1","name":"Other","items":{"orb":{"kind":"worn","parts":[{"drawing":"orb.svg"}]}},"logo":{"item":"orb"}}`,
		"orb.svg":    svgOf(`<circle r="3"/>`),
	},
}

// withTestBases makes "default" and "example" the invented packs above
// for one test, each loaded once (so a test can see that a merge leaves
// it alone).
func withTestBases(t *testing.T) map[string]*Pack {
	t.Helper()
	loaded := map[string]*Pack{}
	for name, files := range testBases {
		m := fstest.MapFS{}
		for k, v := range files {
			m[k] = &fstest.MapFile{Data: []byte(v)}
		}
		p, _, err := Load(m, name, "")
		if err != nil {
			t.Fatalf("test base %s: %v", name, err)
		}
		loaded[name] = p
	}
	old := builtinPack
	builtinPack = func(name string) (*Pack, error) { return loaded[name], nil }
	t.Cleanup(func() { builtinPack = old })
	return loaded
}

// A pack that extends a built-in pack and sets nothing else inherits its
// items, aliases, looks, colour, logo and stylesheet; the inherited
// drawings keep the built-in pack's names under "@default/".
func TestExtendsInheritsEverything(t *testing.T) {
	bases := withTestBases(t)
	base := bases["default"]
	p := mustLoad(t, extendingPack(map[string]any{"format": Format, "name": "Mine", "extends": "default"}, nil))
	th := p.Theme
	if len(th.Items) != 3 || th.Logo.Item != "dish" || th.Items["dish"].Body != "flat" {
		t.Fatalf("items %d, logo %q", len(th.Items), th.Logo.Item)
	}
	for name, it := range th.Items {
		for _, f := range itemFiles(it) {
			if !strings.HasPrefix(f, "@default/") {
				t.Errorf("%s names %q", name, f)
			}
		}
	}
	if base.Theme.Items["dish"].Parts[0].Drawing != "logo/dish.svg" {
		t.Error("the merge changed the built-in pack")
	}
}

// The drawings the merged theme uses are served under the built-in pack's
// names, and its looks come with it.
func TestExtendsInheritsDrawingsAndLooks(t *testing.T) {
	base := withTestBases(t)["default"]
	p := mustLoad(t, extendingPack(map[string]any{"format": Format, "name": "Mine", "extends": "default"}, nil))
	th := p.Theme
	want := []string{"items/chime.svg", "items/star.svg", "logo/candle.svg", "logo/dish.svg", "logo/hood.svg", "logo/spark.svg"}
	if len(p.Drawings) != len(want) {
		t.Errorf("drawings %v", keys(p.Drawings))
	}
	for _, f := range want {
		if got := p.Drawings["@default/"+f]; got == "" || got != base.Drawings[f] {
			t.Errorf("drawing %s = %q", f, got)
		}
	}
	if th.Aliases["old-star"] != "star" || th.RoleItem("team lead") != "star" || th.Marker("builder") != "chime" || th.Top() != "star" ||
		strings.Join(th.EmblemNames(), ",") != "star" || th.ProjectColor != "#222222" {
		t.Errorf("aliases %v looks %+v colour %q", th.Aliases, th.Looks, th.ProjectColor)
	}
	if th.Looks.Designs["north"] != "star" {
		t.Errorf("the designs are not inherited: %v", th.Looks.Designs)
	}
}

func TestExtendsInheritsLogoStyleAndBundle(t *testing.T) {
	base := withTestBases(t)["default"]
	p := mustLoad(t, extendingPack(map[string]any{"format": Format, "name": "Mine", "extends": "default"}, nil))
	l := p.Theme.Logo
	if l.Outfits["night"].Worn[0].Drawing != "@default/logo/hood.svg" || l.Effects[0].Drawing != "@default/logo/spark.svg" ||
		l.Props["candle"] == nil || l.Transitions["none>night"] == nil || len(l.Act) != 2 {
		t.Errorf("logo %+v", l)
	}
	if string(p.CSS) != string(base.CSS) || len(p.CSS) == 0 {
		t.Errorf("css %q", p.CSS)
	}
	var b map[string]any
	if err := json.Unmarshal(p.Bundle(), &b); err != nil {
		t.Fatal(err)
	}
	if b["extends"] != "default" || b["builtin"] != "" || b["name"] != "Mine" || b["stylesheet"] != true || b["id"] == base.ID {
		t.Errorf("bundle %v %v %v %v", b["extends"], b["builtin"], b["name"], b["stylesheet"])
	}
	if _, ok := b["drawings"].(map[string]any)["@default/items/star.svg"]; !ok {
		t.Error("the bundle lacks an inherited drawing")
	}
}

// overridingPack sets something of its own in each part of the base.
func overridingPack() map[string]string {
	th := map[string]any{
		"format": Format, "name": "Mine", "extends": "default",
		"projectColor": "#123456",
		"items": map[string]any{
			// Its own item of an inherited name wins.
			"star": map[string]any{"kind": "worn", "parts": []any{map[string]any{"drawing": "items/star.svg"}}},
			// Its own item of a new name, using an inherited drawing too.
			"crest": map[string]any{"kind": "worn", "parts": []any{
				map[string]any{"drawing": "items/crest.svg"},
				map[string]any{"drawing": "@default/items/chime.svg"},
			}},
			// A name the built-in pack uses as an alias.
			"shared": map[string]any{"kind": "held", "parts": []any{map[string]any{"drawing": "items/crest.svg"}}},
		},
		"aliases": map[string]any{"cap": "crest"},
		"looks": map[string]any{
			"roles":   []any{},                                                           // set empty: no role looks
			"markers": []any{map[string]any{"words": []any{"builder"}, "item": "crest"}}, // its own
			"emblems": []any{"crest", "chime"},                                           // its own, naming an inherited item
			"designs": map[string]any{"south": "crest"},                                  // its own
		},
		"logo": map[string]any{
			"outfits": map[string]any{"rain": map[string]any{"label": "Rain", "worn": []any{map[string]any{"name": "brim", "drawing": "items/crest.svg", "origin": []any{1, 2}}}}},
		},
		"stylesheet": "mine.css",
	}
	return extendingPack(th, map[string]string{
		"items/star.svg":  hatSVG,
		"items/crest.svg": hatSVG,
		"mine.css":        ".t-hat { opacity: 0.5; }\n",
	})
}

func TestExtendsOverridesWhatThePackSets(t *testing.T) {
	withTestBases(t)
	it := mustLoad(t, overridingPack()).Theme
	if it.Items["star"].Parts[0].Drawing != "items/star.svg" || it.Items["chime"].Parts[0].Drawing != "@default/items/chime.svg" {
		t.Errorf("items: %+v %+v", it.Items["star"].Parts[0], it.Items["chime"].Parts[0])
	}
	if it.Aliases["cap"] != "crest" || it.Aliases["old-star"] != "star" {
		t.Errorf("aliases %v", it.Aliases)
	}
	if _, ok := it.Aliases["shared"]; ok {
		t.Error("an inherited alias shadows the pack's own item")
	}
	if len(it.Looks.Roles) != 0 || it.Marker("builder") != "crest" || it.Top() != "star" || it.ProjectColor != "#123456" {
		t.Errorf("looks %+v top %q colour %q", it.Looks, it.Top(), it.ProjectColor)
	}
	if len(it.Looks.Designs) != 1 || it.Looks.Designs["south"] != "crest" {
		t.Errorf("designs %v", it.Looks.Designs)
	}
	if e, ok := it.Emblem("chime"); !ok || e != "chime" {
		t.Error("an inherited item as an emblem")
	}
}

func TestExtendsKeepsTheBaseBesideItsOwn(t *testing.T) {
	bases := withTestBases(t)
	files := overridingPack()
	p := mustLoad(t, files)
	it := p.Theme
	if it.Logo.Item != "dish" || it.Logo.Outfits["night"] == nil || it.Logo.Outfits["rain"] == nil || it.Logo.Props["candle"] == nil {
		t.Errorf("logo %+v", it.Logo)
	}
	// The stylesheet: the built-in pack's, then the pack's own.
	if string(p.CSS) != string(bases["default"].CSS)+".t-hat { opacity: 0.5; }\n" {
		t.Errorf("css:\n%s", p.CSS)
	}
	if _, ok := p.Drawings["@default/items/chime.svg"]; !ok {
		t.Error("an inherited drawing the pack names itself is missing")
	}
	// Changing the pack's own file changes the id.
	files["mine.css"] = ".t-hat { opacity: 0.6; }\n"
	if mustLoad(t, files).ID == p.ID {
		t.Error("the id did not change")
	}
}

func TestExtendsProblems(t *testing.T) {
	withTestBases(t)
	cases := []struct {
		name string
		th   map[string]any
		want string
	}{
		{"unknown pack", map[string]any{"format": Format, "name": "M", "extends": "fancy"}, `extends: "fancy" is not a built-in pack; choose one of: default, example`},
		{"unknown pack, nothing to inherit", map[string]any{"format": Format, "name": "M", "extends": "fancy"}, "items: is empty"},
		{"no extends, no logo", map[string]any{"format": Format, "name": "M", "items": map[string]any{}}, "theme.json: logo: is missing"},
		{"inherited drawing that does not exist", map[string]any{"format": Format, "name": "M", "extends": "default",
			"items": map[string]any{"x": map[string]any{"kind": "worn", "parts": []any{map[string]any{"drawing": "@default/items/nope.svg"}}}}},
			`items.x.parts[0].drawing: "@default/items/nope.svg" is not a drawing of the built-in pack this one extends`},
		{"a file the base never names", map[string]any{"format": Format, "name": "M", "extends": "default",
			"items": map[string]any{"x": map[string]any{"kind": "worn", "parts": []any{map[string]any{"drawing": "@default/logo/unused.svg"}}}}},
			"is not a drawing of the built-in pack this one extends"},
		{"drawing of the other built-in pack", map[string]any{"format": Format, "name": "M", "extends": "default",
			"items": map[string]any{"x": map[string]any{"kind": "worn", "parts": []any{map[string]any{"drawing": "@example/orb.svg"}}}}},
			"is not a drawing of the built-in pack this one extends"},
		{"own logo item missing after the merge", map[string]any{"format": Format, "name": "M", "extends": "default", "logo": map[string]any{"item": "ghost"}},
			`logo.item: "ghost" is not an item of the pack`},
		{"own looks name a missing item", map[string]any{"format": Format, "name": "M", "extends": "default", "looks": map[string]any{"top": "ghost"}},
			`looks.top: "ghost" is not an item`},
		{"inherited props lose their outfit part", map[string]any{"format": Format, "name": "M", "extends": "default",
			"logo": map[string]any{"outfits": map[string]any{"night": map[string]any{"label": "Night"}}}},
			`logo.props.candle.part: "candle" is not one of the props of outfit "night"`},
		{"inherited transitions lose their part", map[string]any{"format": Format, "name": "M", "extends": "default",
			"logo": map[string]any{"outfits": map[string]any{"night": map[string]any{"label": "Night",
				"props": []any{map[string]any{"name": "candle", "drawing": "@default/logo/candle.svg", "origin": []any{1, 2}}}}}}},
			`logo.transitions.none>night.steps[0].part: "hood" is not a part of outfit "night"`},
		{"extends is text", map[string]any{"format": Format, "name": "M", "extends": 1}, "extends: should be text"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := loadProblems(t, extendingPack(c.th, nil)); !strings.Contains(got, c.want) {
				t.Errorf("problems lack %q:\n%s", c.want, got)
			}
		})
	}
	// A built-in pack never extends another.
	m := fstest.MapFS{"theme.json": &fstest.MapFile{Data: []byte(`{"format":"` + Format + `","name":"B","extends":"default"}`)}}
	if _, _, err := Load(m, "example", ""); err == nil || !strings.Contains(err.Error(), "a built-in pack cannot extend another") {
		t.Errorf("built-in extending: %v", err)
	}
}

// Only the pack's own files are read; the inherited ones come from the
// program.
func TestExtendsReadsOnlyOwnFiles(t *testing.T) {
	withTestBases(t)
	th := map[string]any{"format": Format, "name": "M", "extends": "default",
		"items": map[string]any{"hat": map[string]any{"kind": "worn", "parts": []any{map[string]any{"drawing": "items/hat.svg"}}}}}
	b, _ := json.Marshal(th)
	m := fstest.MapFS{"theme.json": &fstest.MapFile{Data: b}, "items/hat.svg": &fstest.MapFile{Data: []byte(hatSVG)},
		"logo/dish.svg": &fstest.MapFile{Data: []byte("not read")}}
	r := &recordFS{MapFS: m, seen: map[string]bool{}}
	p, refs, err := Load(r, "", "")
	if err != nil {
		t.Fatal(err)
	}
	if r.seen["logo/dish.svg"] || len(r.seen) != 2 {
		t.Errorf("read %v", r.seen)
	}
	if strings.Join(refs, ",") != "theme.json,items/hat.svg" {
		t.Errorf("refs %v", refs)
	}
	if p.Theme.Items["dish"].Parts[0].Drawing != "@default/logo/dish.svg" {
		t.Error("the logo item is not the built-in pack's")
	}
}

// Each real built-in pack can be extended by a pack that supplies its own
// logo item (since the public built-in packs ship empty): the merge is valid
// and preserves the built-in pack's stylesheet.
func TestEveryBuiltinPackCanBeExtended(t *testing.T) {
	for _, name := range BuiltinNames() {
		base, err := LoadBuiltin(name)
		if err != nil {
			t.Fatal(err)
		}
		th := map[string]any{
			"format":  Format,
			"name":    "Mine",
			"extends": name,
			"items":   map[string]any{"badge": map[string]any{"kind": "worn", "parts": []any{map[string]any{"drawing": "logo.svg"}}}},
			"logo":    map[string]any{"item": "badge"},
		}
		p := mustLoad(t, extendingPack(th, map[string]string{"logo.svg": svgOf(`<circle r="3"/>`)}))
		if len(p.Theme.Items) != 1 || p.Theme.Logo.Item != "badge" {
			t.Errorf("%s: %d items, logo %q", name, len(p.Theme.Items), p.Theme.Logo.Item)
		}
		if string(p.CSS) != string(base.CSS) {
			t.Errorf("%s: the stylesheet differs", name)
		}
	}
}

func keys(m map[string]string) []string {
	var out []string
	for k := range m {
		out = append(out, k)
	}
	return out
}
