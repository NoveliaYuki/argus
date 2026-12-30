package theme

import (
	"encoding/json"
	"strings"
	"testing"
)

// An invented cup with a straw for the logo's drink.
const cupSVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><g class="t-cup">
  <path class="t-straw" d="M118 96 L114 66" stroke="#e66" stroke-width="2" fill="none"/>
  <rect x="110" y="80" width="16" height="21" rx="2" fill="#cde"/>
  <rect class="t-tea" x="111" y="86" width="14" height="14" fill="#c96"/>
</g></svg>`

// drinkTheme is the base pack with a sunny outfit whose cup is a prop
// with a drink, and a transition that ends with a last sip.
func drinkTheme() map[string]any {
	th := baseTheme()
	th["logo"] = map[string]any{
		"item": "badge",
		"outfits": map[string]any{
			"sunny": map[string]any{"label": "Sunny", "props": []any{map[string]any{"name": "cup", "drawing": "logo/cup.svg", "origin": []any{118, 101}}}},
			"night": map[string]any{"label": "Night", "worn": []any{map[string]any{"name": "cap", "drawing": "items/hat.svg", "origin": []any{58.8, 30}}}},
		},
		"props": map[string]any{"cup": map[string]any{
			"outfit": "sunny", "part": "cup", "tip": "Cup: click for a sip", "hit": []any{108, 64, 22, 40}, "ms": 1600,
			"steps": []any{map[string]any{"target": "t-tea", "at": 400, "ms": 700, "keyframes": []any{map[string]any{"transform": "translateY(0px)"}, map[string]any{"transform": "translateY(5px)"}}}},
			"drink": map[string]any{"carry": "t-cup", "touch": []any{114, 66}, "turn": -10, "reach": 350, "hold": 700, "back": 350, "lift": 6, "lean": 5, "swallows": []any{500, 800}},
		}},
		"transitions": map[string]any{"sunny>night": map[string]any{"ms": 1600, "face": 1300, "drink": map[string]any{"prop": "cup", "at": 0}, "steps": []any{
			map[string]any{"part": "sunny.cup", "at": 1400, "ms": 200, "keyframes": []any{map[string]any{"opacity": 1}, map[string]any{"opacity": 0}}},
		}}},
	}
	return th
}

func drinkFiles(th map[string]any) map[string]string {
	files := packFiles(th)
	files["logo/cup.svg"] = cupSVG
	return files
}

func TestDrinkIsAccepted(t *testing.T) {
	p := mustLoad(t, drinkFiles(drinkTheme()))
	d := p.Theme.Logo.Props["cup"].Drink
	if d == nil || d.Carry != "t-cup" || len(d.Swallows) != 2 {
		t.Fatalf("drink: %+v", d)
	}
	at, touch, leave, end := d.Times()
	if at != 0 || touch != 350 || leave != 1050 || end != 1400 {
		t.Errorf("times %v %v %v %v", at, touch, leave, end)
	}
	if sd := p.Theme.Logo.Transitions["sunny>night"].Drink; sd == nil || sd.Prop != "cup" || sd.At != 0 {
		t.Errorf("scene drink: %+v", sd)
	}
}

// The page gets the drink as written.
func TestDrinkIsInTheBundle(t *testing.T) {
	p := mustLoad(t, drinkFiles(drinkTheme()))
	var b struct {
		Logo struct {
			Props       map[string]map[string]any `json:"props"`
			Transitions map[string]map[string]any `json:"transitions"`
		} `json:"logo"`
	}
	if err := json.Unmarshal(p.Bundle(), &b); err != nil {
		t.Fatal(err)
	}
	if dr, ok := b.Logo.Props["cup"]["drink"].(map[string]any); !ok || dr["carry"] != "t-cup" || dr["lean"] != 5.0 {
		t.Errorf("bundle drink: %v", b.Logo.Props["cup"]["drink"])
	}
	if sd, ok := b.Logo.Transitions["sunny>night"]["drink"].(map[string]any); !ok || sd["prop"] != "cup" {
		t.Errorf("bundle scene drink: %v", b.Logo.Transitions["sunny>night"]["drink"])
	}
}

// A drink that says only what it carries and where takes the usual times.
func TestDrinkTimesByDefault(t *testing.T) {
	th := drinkTheme()
	cup := th["logo"].(map[string]any)["props"].(map[string]any)["cup"].(map[string]any)
	cup["drink"] = map[string]any{"carry": "t-cup", "touch": []any{114, 66}}
	cup["ms"] = 1700
	th["logo"].(map[string]any)["transitions"] = map[string]any{"sunny>night": map[string]any{"ms": 1900, "drink": map[string]any{"prop": "cup", "at": 0}, "steps": []any{
		map[string]any{"part": "sunny.cup", "at": 1700, "ms": 200, "keyframes": []any{map[string]any{"opacity": 1}, map[string]any{"opacity": 0}}},
	}}}
	p := mustLoad(t, drinkFiles(th))
	if _, touch, leave, end := p.Theme.Logo.Props["cup"].Drink.Times(); touch != DrinkReach || leave != DrinkReach+DrinkHold || end != DrinkReach+DrinkHold+DrinkBack {
		t.Errorf("default times %v %v %v", touch, leave, end)
	}
}

func TestDrinkProblems(t *testing.T) {
	type mut func(cup, drink, scene map[string]any)
	cases := []struct {
		name string
		mut  mut
		want string
	}{
		{"carry not a class", func(cup, d, sc map[string]any) { d["carry"] = "cup" }, `logo.props.cup.drink.carry: "cup" must be a class of the pack`},
		{"carry not drawn", func(cup, d, sc map[string]any) { d["carry"] = "t-mug" }, `logo.props.cup.drink.carry: the drawing of part "cup" has no class "t-mug"`},
		{"touch missing", func(cup, d, sc map[string]any) { delete(d, "touch") }, "logo.props.cup.drink.touch: is missing"},
		{"touch size", func(cup, d, sc map[string]any) { d["touch"] = []any{1} }, "logo.props.cup.drink.touch: must be a point [x, y]"},
		{"unknown field", func(cup, d, sc map[string]any) { d["sip"] = 1 }, `logo.props.cup.drink: unknown field "sip"`},
		{"reach too short", func(cup, d, sc map[string]any) { d["reach"] = 50 }, "logo.props.cup.drink.reach: is 50; it must be from 200 to 3000"},
		{"lean too far", func(cup, d, sc map[string]any) { d["lean"] = 30 }, "logo.props.cup.drink.lean: is 30; it must be from 0 to 10"},
		{"turn too far", func(cup, d, sc map[string]any) { d["turn"] = 120 }, "logo.props.cup.drink.turn: is 120"},
		{"bad easing", func(cup, d, sc map[string]any) { d["easing"] = "wobbly" }, `"wobbly" is not an easing`},
		{"click too short", func(cup, d, sc map[string]any) { cup["ms"] = 1000 }, "logo.props.cup.ms: is 1000; the drink is back at its place only at 1400 ms"},
		{"no ms", func(cup, d, sc map[string]any) { delete(cup, "ms"); delete(cup, "steps") }, "logo.props.cup.ms: is missing; say how long the click takes"},
		{"swallow before the touch", func(cup, d, sc map[string]any) { d["swallows"] = []any{100} }, "logo.props.cup.drink.swallows[0]: is 100; a swallow (240 ms) happens while the drink touches the mouth, from 350 to 810 ms"},
		{"swallow after it left", func(cup, d, sc map[string]any) { d["swallows"] = []any{900} }, "logo.props.cup.drink.swallows[0]: is 900"},
		{"swallows overlap", func(cup, d, sc map[string]any) { d["swallows"] = []any{400, 500} }, "logo.props.cup.drink.swallows[1]: is 500; swallows come one after the other, at least 240 ms apart"},
		{"too many swallows", func(cup, d, sc map[string]any) { d["swallows"] = []any{400, 450, 500, 550, 600} }, "logo.props.cup.drink.swallows: has more than 4 swallows"},
		{"scene prop unknown", func(cup, d, sc map[string]any) { sc["drink"] = map[string]any{"prop": "kettle", "at": 0} }, `logo.transitions.sunny>night.drink.prop: "kettle" is not a prop of logo.props`},
		{"scene prop without drink", func(cup, d, sc map[string]any) { delete(cup, "drink") }, `logo.transitions.sunny>night.drink.prop: the prop "cup" has no drink`},
		{"scene drink too late", func(cup, d, sc map[string]any) { sc["drink"] = map[string]any{"prop": "cup", "at": 700} }, "logo.transitions.sunny>night.drink.at: is 700; the drink of \"cup\" leaves the mouth only at 1750 ms, after the transition (1600 ms) has ended"},
		{"scene moves the cup meanwhile", func(cup, d, sc map[string]any) {
			sc["steps"] = []any{map[string]any{"part": "sunny.cup", "at": 900, "ms": 600, "keyframes": []any{map[string]any{"opacity": 1}, map[string]any{"opacity": 0}}}}
		}, "logo.transitions.sunny>night.steps[0]: moves sunny.cup from 900 to 1500 ms, while the drink of \"cup\" is on its way to the mouth or at it (0 to 1050 ms)"},
		{"scene moves the slime meanwhile", func(cup, d, sc map[string]any) {
			sc["steps"] = append(sc["steps"].([]any), map[string]any{"part": "act", "at": 200, "ms": 300, "keyframes": []any{map[string]any{"transform": "scale(1.1)"}}})
		}, "logo.transitions.sunny>night.steps[1]: moves act from 200 to 500 ms"},
		{"scene leaves the cup", func(cup, d, sc map[string]any) { sc["steps"] = []any{} }, "logo.transitions.sunny>night.drink: the scene has no step for sunny.cup"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			th := drinkTheme()
			lg := th["logo"].(map[string]any)
			cup := lg["props"].(map[string]any)["cup"].(map[string]any)
			var d map[string]any
			if x, ok := cup["drink"].(map[string]any); ok {
				d = x
			}
			c.mut(cup, d, lg["transitions"].(map[string]any)["sunny>night"].(map[string]any))
			got := loadProblems(t, drinkFiles(th))
			if !strings.Contains(got, c.want) {
				t.Errorf("problems lack %q:\n%s", c.want, got)
			}
		})
	}
	// A prop of an outfit the transition neither leaves nor comes to.
	th := drinkTheme()
	lg := th["logo"].(map[string]any)
	lg["transitions"] = map[string]any{"night>none": map[string]any{"ms": 1600, "drink": map[string]any{"prop": "cup", "at": 0}}}
	if got := loadProblems(t, drinkFiles(th)); !strings.Contains(got, `the prop "cup" belongs to outfit "sunny", not to the outfit this transition leaves (night) or comes to (none)`) {
		t.Errorf("problems: %s", got)
	}
}

// A pack's stylesheet may follow the drink: the slime while it drinks
// (m-drinking), while its drinking face shows (m-sip), the props' layer
// while a drink is carried (mo-drinking).
func TestDrinkHooksInStylesheet(t *testing.T) {
	src := ".mascot.m-sip .t-hat { transform: rotate(4deg); }\n.mascot.m-drinking .t-hat { opacity: .9; }\n.mo-props.mo-drinking .t-cup { opacity: 1; }\n"
	if _, ps := sanitizeCSS("theme.css", []byte(src)); ps != nil {
		t.Fatalf("refused: %v", ps)
	}
}

// A switch that comes off ("initial": "off") with its button elsewhere
// while it is off ("hitOff"): an umbrella closed at the side, open over
// the head.
func TestSwitchInitialAndHitOff(t *testing.T) {
	toSwitch := func(th map[string]any) map[string]any {
		cup := th["logo"].(map[string]any)["props"].(map[string]any)["cup"].(map[string]any)
		cup["switch"] = true
		cup["initial"] = "off"
		cup["tipOff"] = "Cup: click to lift it"
		cup["hitOff"] = []any{100, 70, 20, 30}
		return cup
	}
	th := drinkTheme()
	toSwitch(th)
	p := mustLoad(t, drinkFiles(th))
	if pr := p.Theme.Logo.Props["cup"]; pr.Initial != "off" || len(pr.HitOff) != 4 {
		t.Errorf("prop: %+v", pr)
	}
	cases := []struct {
		name string
		mut  func(cup map[string]any)
		want string
	}{
		{"initial word", func(c map[string]any) { c["initial"] = "closed" }, `logo.props.cup.initial: must be "on" or "off"`},
		{"initial without switch", func(c map[string]any) { delete(c, "switch"); delete(c, "tipOff"); delete(c, "hitOff") }, `logo.props.cup.initial: is only for a prop with "switch": true`},
		{"hitOff without switch", func(c map[string]any) { delete(c, "switch"); delete(c, "tipOff"); delete(c, "initial") }, `logo.props.cup.hitOff: is only for a prop with "switch": true`},
		{"hitOff size", func(c map[string]any) { c["hitOff"] = []any{1, 2, 3} }, "logo.props.cup.hitOff: must be 4 numbers, not 3"},
		{"hitOff empty", func(c map[string]any) { c["hitOff"] = []any{1, 2, 0, 3} }, "logo.props.cup.hitOff: needs a width and a height above 0"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			th := drinkTheme()
			c.mut(toSwitch(th))
			if got := loadProblems(t, drinkFiles(th)); !strings.Contains(got, c.want) {
				t.Errorf("problems lack %q:\n%s", c.want, got)
			}
		})
	}
}
