package theme

// One invented input for each refusal of the pack reader, with the exact
// answer in testdata/refusals.golden. After a wanted change of a message,
// go test ./internal/theme -run TestRefusals -update writes the file anew.

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"

	"agentmonitor/internal/pics"
)

var update = flag.Bool("update", false, "write testdata/refusals.golden anew")

var cssRefusals = []string{
	"/* open", `.t-a { \ }`, ".t-a { } é", ".t-a { } \x01", ".t-a { } \x7f", "<", ".t-a { opacity: 1 !important }",
	"\".t-a\n", `"a\"`, "\"é\"", "\"a\tb\"", `"open`,
	".t-a ; {}", ".t-a }", ".t-a", "@media (prefers-reduced-motion: reduce) { .t-a { }", "}",
	"@media (prefers-reduced-motion: reduce) { @keyframes t-a {} }",
	"@keyframes spin {}", "@keyframes {}", "@keyframes t-a ;", "@keyframes t-a {", "@keyframes t-a { from }",
	"@keyframes t-a { , from {} }", "@keyframes t-a { middle {} }", "@keyframes t-a { from to {} }",
	"@keyframes t-a { 101% {} }", "@keyframes t-a { -1% {} }", "@keyframes t-a { from 5% {} }",
	"@keyframes t-a { 5 {} }", "@keyframes t-a { from, {} }", "@keyframes t-a { {} }",
	"@keyframes t-a { from { color: red } }",
	"@property --x {}", "@property t-a {}", "@property --t-a ;", "@property --t-a {", "@property --t-a { }",
	`@property --t-a { syntax: "<number>"; syntax: "*" }`, `@property --t-a { syntax: "<url>" }`,
	"@property --t-a { syntax: number }", "@property --t-a { inherits: yes }", `@property --t-a { inherits: "true" }`,
	"@property --t-a { color: red }", "@property --t-a { initial-value: }",
	"@media screen {}", "@media (prefers-reduced-motion: reduce) ;", "@media (prefers-reduced-motion: reduce)",
	`@import "x.css";`, "@font-face {}", "@ x {}",
	".t-a {", ".t-a { opacity: 1", ".t-a { 5: 1 }", ".t-a { opacity 1 }", ".t-a { opacity: { } }",
	".t-a { color: red }", ".t-a { opacity: }", ".t-a { display: block }",
	".t-a { fill: expression }", ".t-a { fill: JavaScript }", ".t-a { opacity: 2vw }", ".t-a { fill: #12 }",
	".t-a { fill: = }", ".t-a { opacity: calc(1 }", ".t-a { fill: url(x) }", ".t-a { fill: var(--x) }",
	".t-a { fill: var() }", ".t-a { fill: var(1) }", ".t-a { fill: \"red\" }", ".t-a { fill: @x }",
	".t-a { fill: [a] }", ".t-a { fill: a:b }", ".t-a { fill: rgb(1,=,2) }",
	"{}", ".t-a, {}", ", .t-a {}", ".t-a > {}", ".mascot {}", ".t-a .mascot {}", ". {}", ".5 {}",
	".other {}", ".t-a[data-mood {}", ".t-a: {}", ".t-a:nth-child(2 {}", ".t-a:nth-child(x) {}",
	".t-a:not(:not(.t-b)) {}", ".t-a:not(.t-b .t-c) {}", ".t-a:not() {}", ".t-a:not(.t-b {}", ".t-a:hover {}",
	".t-a::before {}", "div {}", "#id.t-a {}", "* {}", "> .t-a {}", ".t-a > > .t-b {}",
	".t-a[] {}", ".t-a[=x] {}", ".t-a[href] {}", ".t-a[data-mood~=x] {}", ".t-a[data-mood=1] {}",
	`.t-a[data-mood="A"] {}`, `.t-a[data-theme="blue"] {}`, `.t-a[data-switch-lamp="maybe"] {}`,
	".t-a[data-mood=happy x] {}",
	"/* a\nb */\n\n<", ".t-a[x) {}", ".t-a:nth-child(2] {}", ".t-a { opacity: calc(1] }", ".t-a { opacity: (1] }",
	`#a.mascot:not([data-mood="x"]) 5% {}`, ".mascot:nth-child(2n+1) @x {}", `.mascot "a" {}`,
	// Accepted: what is written anew.
	"\ufeff/* c */\n@keyframes t-k { from, TO { opacity: 0 } 50.5% { transform: translate(1px, -2.5e+1px) rotate(+.5turn) } }\n@property --t-p { syntax: \"<number>\" ;; inherits: false; initial-value: 1E2 }\n@MEDIA ( prefers-reduced-motion : no-preference ) { :root[data-theme = 'dark'] .m-away>.t-a:not(.t-b, [data-mood], :first-child):nth-child( 2n + 1 ) ~ .t-c + .t-d, .t-e{ fill : var( --bg ) ; stroke: #ABCDEF; opacity: calc( (1 + 2) * 3 / 4 - var(--m-x) );display:none; --t-y: max(1em,2rem) 50% } }\n",
}

const refusalRoot = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 120 120">`

// svgRefusals are whole drawings when they start with "<?" or "<svg " or
// "!", else the inside of a root <svg>.
var svgRefusals = []string{
	"!\xff", "!<svg>&amp;</svg>", "!<svg><![CDATA[x]]></svg>", "!<svg", "!", "!<!-- nothing -->",
	"<path></g>", `<?php x ?>`, "!" + refusalRoot + `<?xml version="1.0"?></svg>`, `<!DOCTYPE x>`, `words`,
	"!" + refusalRoot + "</svg>" + refusalRoot + "</svg>", "!" + refusalRoot + "</svg><g/>",
	`<x:g xmlns:x="urn:x"/>`, `<script/>`, `<text/>`, `<svg/>`, `<q:g/>`,
	strings.Repeat("<g/>", MaxElements+1), strings.Repeat("<g>", MaxDepth+1) + strings.Repeat("</g>", MaxDepth+1),
	"<g " + manyAttrs(65) + "/>",
	`<g id="a"/><g id="a"/>`, `<use href="#gone"/>`, `<g fill="url(#gone)"/>`, `<g mask="url(#gone)"/>`,
	`<g id="a"><use href="#a"/></g>`, `<g id="a"><use href="#b"/></g><g id="b"><g><use href="#c"/></g></g><g id="c"/>`,
	`<use id="u" href="#u"/>`,
	"!<g/>", `!<svg viewBox="0 0 120 120"/>`, `!<svg xmlns="urn:x" viewBox="0 0 120 120"/>`,
	`!<s:svg xmlns:s="urn:x"/>`,
	`!<svg xmlns="http://www.w3.org/2000/svg" xmlns="urn:x" viewBox="0 0 120 120"/>`,
	`!<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="urn:x" viewBox="0 0 120 120"/>`,
	`!<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="urn:x" viewBox="0 0 120 120"/>`,
	`!<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"/>`,
	`!<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="a=b"/>`,
	`!<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" onload="x"/>`,
	`!<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" xml:space="preserve"/>`,
	`!<svg xmlns="http://www.w3.org/2000/svg"/>`,
	`<g xmlns:x="urn:x"/>`, `<g xml:space="preserve"/>`, `<g xmlns:y="urn:y" y:a="1"/>`, `<g href="#a"/>`,
	`<path xlink:href="#a"/>`, `<g onclick="x"/>`, `<g OnLoad="x"/>`, `<g style="x"/>`, `<g data-x="1"/>`,
	`<g zoom="1"/>`, `<g x="a(1)"/>`, `<g transform="url(x)"/>`, `<g fill="url(http://x)"/>`,
	`<g stroke="var(--x)"/>`, `<g stop-color="url(#a)"/>`, `<g color="var(--project)"/>`,
	`<g clip-path="x"/>`, `<g id="1a"/>`, `<g class=""/>`, `<g class="` + strings.Repeat("t-a ", 17) + `"/>`,
	`<g class="t-a other"/>`, `<use href="http://x"/>`, `<use xlink:href="#1"/>`, `<g data-hit="yes"/>`,
	`<g data-radius="0"/>`, `<g data-radius="501"/>`, `<g data-radius="1e2"/>`, `<g data-spin="a b"/>`,
	`<g x="` + strings.Repeat("=", 70) + `"/>`,
	`!<svg xmlns="urn:x" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"/>`, `<xlink:a/>`, `<xml:a/>`, `<q:g xmlns:q="http://x/y"/>`, `!<?xml version="1.0" encoding="latin1"?><svg/>`,
	// Accepted: what is written anew.
	"!\ufeff<?xml version=\"1.0\"?>\n" + refusalRoot + "<!-- c -->\n<defs xmlns=\"http://www.w3.org/2000/svg\" xmlns:xlink=\"http://www.w3.org/1999/xlink\"><linearGradient id=\"g\"><stop stop-color=\"var(--project)\" offset=\"0\"/></linearGradient>  </defs><g class=\"t-a t-b\" data-spin=\"\" data-follow=\"y\" data-hit=\"no\" data-radius=\".5\" color=\"red\" mask=\"none\" fill=\"url(#g)\" stroke=\"rgb(1, 2%, 3)\" transform=\"rotate(1) , scale(2)\"><path id=\"p\" d=\"M0 0\"/><use xlink:href=\"#p\"/><circle r='1'></circle></g></svg>\n<!-- end -->",
}

func manyAttrs(n int) string {
	var b strings.Builder
	for i := range n {
		fmt.Fprintf(&b, ` a%d=""`, i)
	}
	return b.String()
}

const kf = `[{"opacity":0},{"opacity":1}]`

// richTheme uses every section of the format and is accepted.
func richTheme() map[string]any {
	th := drinkTheme()
	items := th["items"].(map[string]any)
	for name, src := range map[string]string{
		"moth": `{"kind":"companion","parts":[{"drawing":"moth.svg","states":{"happy":"moth.svg"},"still":{"calm":"moth.svg"}}],
			"spring":{"anchor":[60,20],"frequency":2,"damping":0.5,"keepAbove":{"lowest":40,"gap":4}},
			"float":{"period":4,"delay":1,"easing":"ease","path":[{"at":0,"x":0,"y":0},{"at":1,"x":1,"y":1}]},
			"states":{"happy":{"vars":{"--t-glow":1}}},"place":{"anchor":[60,60],"at":[60,60],"scale":1}}`,
		"wheel": `{"kind":"independent","parts":[{"drawing":"wheel.svg","roams":true},
				{"orbit":{"cx":60,"cy":20,"r":20,"squash":0.5,"turn":10,"max":4,"dot":"logo.svg","trail":[{"behind":10,"drawing":"logo.svg"}],"sample":["#fff"]}}],
			"spin":{"origin":[60,60],"period":4,"speeds":{"working":2},"hover":2,"ramp":1},
			"follow":{"range":4,"reach":2},
			"jump":{"lift":1.5,"ms":3000,"climb":[0.1,0.2],"hover":[0.3]},
			"roam":{"center":[60,60],"radius":12,"zone":{"left":1,"right":1,"above":1,"below":1},"away":0.5,"linger":1,
				"shrink":0.5,"launch":1,"land":1,"face":"left","speed":[0.1,1],"pause":[1,2],"when":["working"]},
			"flash":{"approve":{"ms":500,"animate":[{"target":"t-rim","ms":400,"easing":"linear","delay":10,"keyframes":` + kf + `}]},"sendBack":{"ms":500}},
			"brighten":{"ms":500,"animate":[{"target":"t-rim","ms":400,"keyframes":[{"offset":0,"transform":"scale(1)"}]}]}}`,
	} {
		var v any
		if err := json.Unmarshal([]byte(src), &v); err != nil {
			panic(name + ": " + err.Error())
		}
		items[name] = v
	}
	th["aliases"] = map[string]any{"cap": "hat"}
	th["looks"] = map[string]any{
		"roles": []any{map[string]any{"words": []any{"baker"}, "item": "hat"}}, "markers": []any{},
		"top": "hat+moth", "emblems": []any{"hat", "moth"}, "designs": map[string]any{"north": "hat+moth"},
	}
	logo := th["logo"].(map[string]any)
	logo["act"] = []any{60, 60}
	logo["effects"] = []any{map[string]any{"name": "spark", "layer": "worn", "drawing": "logo.svg", "origin": []any{1, 1}}}
	night := logo["outfits"].(map[string]any)["night"].(map[string]any)
	night["worn"] = append(night["worn"].([]any), map[string]any{"name": "lamp", "drawing": "logo.svg", "origin": []any{1, 1}, "switch": "lamp", "when": "on", "plainDrop": 1})
	night["props"] = []any{map[string]any{"name": "lamp-post", "drawing": "logo/cup.svg", "origin": []any{1, 1}}}
	logo["props"].(map[string]any)["lamp"] = map[string]any{
		"outfit": "night", "part": "lamp-post", "tip": "Lamp", "tipOff": "Dark", "switch": true, "initial": "on",
		"hit": []any{1, 1, 5, 5}, "hitOff": []any{1, 1, 5, 5}, "hitShape": []any{[]any{1, 1}, []any{2, 2}, []any{3, 1}},
		"hover": map[string]any{"transform": "rotate(2deg)", "origin": []any{1, 1}}, "ms": 500,
		"origins": map[string]any{"t-tea": []any{1, 1}}, "still": "t-tea",
	}
	return th
}

func richFiles(th any) fstest.MapFS {
	b, err := json.MarshalIndent(th, "", "  ")
	if err != nil {
		panic(err)
	}
	const open = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">`
	return mapFS(map[string]string{
		"theme.json": string(b), "logo.svg": logoSVG, "items/hat.svg": hatSVG, "logo/cup.svg": cupSVG,
		"moth.svg":  open + `<g class="t-moth"/></svg>`,
		"wheel.svg": open + `<g data-spin="" data-follow=""><circle class="t-rim" r="3"/></g></svg>`,
	})
}

func mapFS(files map[string]string) fstest.MapFS {
	m := fstest.MapFS{}
	for k, v := range files {
		m[k] = &fstest.MapFile{Data: []byte(v)}
	}
	return m
}

// setAt sets the value at a dotted path to the JSON src ("" removes it).
func setAt(node any, path, src string) any {
	head, rest, deeper := strings.Cut(path, ".")
	if i, err := strconv.Atoi(head); err == nil {
		list := node.([]any)
		if deeper {
			list[i] = setAt(list[i], rest, src)
		} else {
			list[i] = jsonValue(src)
		}
		return list
	}
	obj, ok := node.(map[string]any)
	if !ok {
		obj = map[string]any{}
	}
	switch {
	case deeper:
		obj[head] = setAt(obj[head], rest, src)
	case src == "":
		delete(obj, head)
	default:
		obj[head] = jsonValue(src)
	}
	return obj
}

func jsonValue(src string) any {
	var v any
	d := json.NewDecoder(strings.NewReader(src))
	d.UseNumber()
	if err := d.Decode(&v); err != nil {
		panic(src + ": " + err.Error())
	}
	return v
}

// themeRefusals change the rich theme: "path=json; path=json", a path
// without "=" removes the field.
var themeRefusals = []string{
	// The shape of the file.
	"items.hat.kind=null", "items=null", "items=1", "items=[]", "items.hat=null", "items.hat.parts={}", "items.hat.parts=\"a\"",
	"looks=true", "aliases=[]", "aliases.cap=1", "nmae=\"x\"", "Name=\"x\"", "items.hat.partz=1", "zzzzzzzzz=1",
	"format", "name", "items", "logo", "logo.item", "items.moth.spring.damping", "items.hat.kind=1", "name=true",
	"items.hat.parts.0.bob=\"x\"", "items.wheel.parts.1.orbit.max=1.5", "items.wheel.parts.1.orbit.max=2000000",
	"items.wheel.parts.1.orbit.max=\"2\"", "items.hat.parts.0.rise=\"1\"", "items.hat.parts.0.rise=1e999",
	"items.hat.parts.0.pictures={}", "name={}", "logo.act=[null]",
	"format=\"other/1\"", "name=\" \"", "name=\"a\\nb\"", "name=\"" + strings.Repeat("x", 61) + "\"",
	"about=\"" + strings.Repeat("x", 301) + "\"", "stylesheet=\"a.txt\"", "stylesheet=\"../a.css\"", "stylesheet=\"gone.css\"",
	"projectColor=\"red\"", "items={}", "items.Bad={\"kind\":\"worn\",\"parts\":[{\"drawing\":\"logo.svg\"}]}",
	"items.none={\"kind\":\"worn\",\"parts\":[{\"drawing\":\"logo.svg\"}]}",
	"aliases.hat=\"moth\"", "aliases.cap=\"gone\"", "aliases.Cap=\"hat\"", "logo=null",
	"looks.roles.0.words=[]", "looks.roles.0.words=[\"A b\"]", "looks.roles.0.item=\"gone\"",
	"looks.markers=[{\"words\":[\"a\"],\"item\":\"gone\"}]", "looks.top=\"gone\"", "looks.top=\"a+b+c+d\"",
	"looks.top=\"hat+\"", "looks.top=\"hat+hat\"", "looks.emblems=[\"hat\",\"moth\",\"gone\",\"hat\"]",
	"looks.designs={\"No\":\"hat\"}", "looks.designs.north=\"badge\"", "looks.designs.north=\"hat+hat\"",
	"items.hat.label=\"a\\tb\"", "items.hat.kind=\"x\"", "items.hat.parts=[]", "items.hat.parts=[{},{},{},{},{},{},{},{},{}]",
	"items.hat.parts.0={\"drawing\":\"logo.svg\",\"orbit\":{\"cx\":1,\"cy\":1,\"r\":2,\"dot\":\"logo.svg\"}}",
	"items.hat.parts.0={}", "items.hat.parts.0.drawing=\"a.png\"", "items.hat.parts.0.drawing=\"gone.svg\"",
	"items.hat.parts.0.drawing=\"@default/x.svg\"", "items.hat.parts.0.layer=\"top\"", "items.moth.parts.0.bob=true",
	"items.hat.parts.0.rise=101", "items.wheel.parts.1.states={\"happy\":\"logo.svg\"}",
	"items.wheel.parts.1.still={\"odd\":\"logo.svg\"}", "items.moth.parts.0.states.odd=\"logo.svg\"",
	"items.hat.place={\"anchor\":[1],\"at\":[1,2,3],\"scale\":9}", "items.hat.place.at=[1001,-1001]",
	"items.hat.body=\"x\"", "items.hat.spring={\"anchor\":[1,1],\"frequency\":0,\"damping\":3,\"keepAbove\":{\"lowest\":2000,\"gap\":61}}",
	"items.moth.spring", "items.moth.spring.anchor=[1]",
	"items.hat.float={\"period\":0,\"delay\":61,\"easing\":\"bounce\",\"path\":[]}",
	"items.moth.float.path=[{\"at\":0.9,\"x\":61,\"y\":-61},{\"at\":0.1,\"x\":0,\"y\":0},{\"at\":2,\"x\":0,\"y\":0}]",
	"items.moth.float.easing=\"cubic-bezier(2,0,1,1)\"", "items.moth.float.easing=\"steps(0)\"",
	"items.wheel.spin={\"origin\":[1],\"period\":0,\"speeds\":{\"odd\":1,\"calm\":21},\"hover\":21,\"ramp\":11}",
	"items.wheel.follow={\"range\":21,\"reach\":0}", "items.wheel.flash={}",
	"items.wheel.flash.approve={\"ms\":1,\"animate\":[{\"target\":\"x\",\"ms\":0,\"easing\":\"no\",\"delay\":-1,\"keyframes\":[]}]}",
	"items.wheel.flash.sendBack={\"ms\":500,\"animate\":[" + strings.Repeat(`{"target":"t-rim","ms":1,"keyframes":[{}]},`, 16) + `{"target":"t-rim","ms":1,"keyframes":[{}]}]}`,
	"items.wheel.brighten.animate.0.keyframes=[{\"offset\":2,\"opacity\":-1,\"transform\":\"skew(1deg)\"}]",
	"items.wheel.brighten.animate.0.keyframes=[" + strings.Repeat("{},", 32) + "{}]",
	"items.hat.brighten={\"ms\":500}",
	"items.moth.states={\"odd\":{\"vars\":{}},\"calm\":{\"vars\":{}},\"happy\":{\"vars\":{\"x\":1,\"--t-a\":10001}}}",
	"items.wheel.parts.1.orbit={\"cx\":1001,\"cy\":-1001,\"r\":0,\"squash\":0,\"turn\":601,\"max\":13,\"dot\":\"a\",\"trail\":[{\"behind\":361,\"drawing\":\"b\"}],\"sample\":[\"red\"]}",
	"items.wheel.parts.1.orbit.trail=[" + strings.Repeat(`{"behind":1,"drawing":"logo.svg"},`, 8) + `{"behind":1,"drawing":"logo.svg"}]`,
	"items.wheel.parts.1.orbit.sample=[" + strings.Repeat(`"#fff",`, 12) + `"#fff"]`,
	"items.wheel.jump={\"lift\":1,\"ms\":100,\"climb\":[],\"hover\":[0.2,0.3,0.4,0.5,0.6,0.7,0.75]}",
	"items.wheel.jump={\"lift\":2,\"ms\":1500,\"climb\":[0.11,0.12,0.9],\"hover\":[0.7]}",
	"items.wheel.jump.climb=[0.1,0.2,0.3,0.4,0.5,0.6]",
	"items.hat.parts.0.roams=true", "items.hat.roam={\"center\":[1],\"radius\":1,\"zone\":{\"left\":4,\"right\":7,\"above\":4,\"below\":4}}",
	"items.wheel.roam={\"center\":[1,1],\"radius\":301,\"zone\":{\"left\":1,\"right\":1,\"above\":1,\"below\":1},\"away\":0,\"linger\":21,\"shrink\":0,\"launch\":4,\"land\":4,\"layer\":\"sky\",\"face\":\"up\",\"speed\":[1],\"pause\":[3,11],\"when\":[\"calm\"]}",
	"items.wheel.roam.layer=\"tree\"", "items.wheel.roam.speed=[2,1]",
	"logo.item=\"\"", "logo.item=\"gone\"", "logo.act=[1]", "logo.outfits.snow={\"label\":\"x\"}",
	"logo.outfits.night.label=\"\"", "logo.outfits.night.worn.0.name=\"A\"", "logo.outfits.night.worn.0.name=\"lamp\"",
	"logo.outfits.night.worn.0={\"name\":\"cap\",\"drawing\":\"x\",\"origin\":[1],\"plainDrop\":101,\"when\":\"on\"}",
	"logo.outfits.night.worn.1.switch=\"cup\"", "logo.outfits.night.worn.1.when=\"up\"",
	"logo.outfits.night.worn=[" + strings.Repeat(`{"name":"a","drawing":"logo.svg","origin":[1,1]},`, 16) + `{"name":"a","drawing":"logo.svg","origin":[1,1]}]`,
	"logo.effects.0={\"name\":\"A\",\"layer\":\"x\",\"drawing\":\"x\",\"origin\":[1]}",
	"logo.effects=[" + strings.Repeat(`{"name":"a","layer":"worn","drawing":"logo.svg","origin":[1,1]},`, 16) + `{"name":"a","layer":"worn","drawing":"logo.svg","origin":[1,1]}]`,
	"logo.props.Bad={\"outfit\":\"gone\",\"part\":\"x\",\"tip\":\"\",\"hit\":[1]}",
	"logo.props.lamp.part=\"lamp\"", "logo.props.lamp.part=\"gone\"",
	"logo.props.lamp.tip=\"" + strings.Repeat("x", 121) + "\"; logo.props.lamp.tipOff=\"a\\nb\"",
	"logo.props.lamp.switch=false", "logo.props.lamp.hit=[1,1,0,0]; logo.props.lamp.hitOff=[1,1,5,0]",
	"logo.props.lamp.initial=\"up\"", "logo.props.lamp.hitShape=[[1]]",
	"logo.props.lamp.hover={\"transform\":\"x\",\"origin\":[1]}", "logo.props.lamp.ms=1", "logo.props.cup.ms",
	"logo.props.lamp.origins={\"x\":[1]}",
	"logo.props.lamp.steps=[{\"target\":\"x\",\"at\":-1,\"ms\":0,\"easing\":\"no\",\"keyframes\":[]}]",
	"logo.props.lamp.steps=[" + strings.Repeat(`{"target":"t-tea","at":1,"ms":1,"keyframes":[{}]},`, 16) + `{"target":"t-tea","at":1,"ms":1,"keyframes":[{}]}]`,
	"logo.props.lamp.still=\"x\"",
	"logo.props.cup.drink={\"carry\":\"x\",\"touch\":[1],\"turn\":91,\"at\":-1,\"reach\":1,\"hold\":1,\"back\":1,\"lift\":41,\"easing\":\"no\",\"lean\":11}",
	"logo.props.cup.drink.swallows=[1,500,600,900,2000]", "logo.props.cup.ms=1000",
	"logo.transitions={\"sunny\":{\"ms\":500},\"sunny>sunny\":{\"ms\":500},\"sunny>snow\":{\"ms\":500}}",
	"logo.transitions.sunny>night={\"name\":\"a\\nb\",\"ms\":99,\"face\":100,\"steps\":[{\"part\":\"x\",\"at\":100,\"ms\":0,\"easing\":\"no\",\"keyframes\":[]},{\"part\":\"fx.gone\",\"at\":1,\"ms\":1,\"keyframes\":[{}]},{\"part\":\"rain.coat\",\"at\":1,\"ms\":1,\"keyframes\":[{}]},{\"part\":\"night.gone\",\"at\":1,\"ms\":1,\"keyframes\":[{}]},{\"part\":\"fx.spark\",\"at\":1,\"ms\":1,\"keyframes\":[{}]},{\"part\":\"act\",\"at\":1,\"ms\":1,\"keyframes\":[{}]}]}",
	"logo.transitions.sunny>night.steps=[" + strings.Repeat(`{"part":"sunny.cup","at":1400,"ms":1,"keyframes":[{}]},`, 32) + `{"part":"sunny.cup","at":1400,"ms":1,"keyframes":[{}]}]`,
	"logo.transitions.sunny>night.drink.prop=\"gone\"", "logo.transitions.sunny>night.drink.prop=\"lamp\"",
	"logo.transitions.rain>night={\"ms\":1600,\"drink\":{\"prop\":\"cup\",\"at\":0}}",
	"logo.transitions.sunny>night.drink.at=900", "logo.transitions.sunny>night.drink.at=-1",
	"logo.transitions.sunny>night.steps.0={\"part\":\"act\",\"at\":100,\"ms\":200,\"keyframes\":[{}]}",
	// What needs the drawings.
	"items.hat.spin={\"origin\":[1,1],\"period\":1}; items.hat.follow={\"range\":1}",
	"items.wheel.flash.approve.animate.0.target=\"t-gone\"; items.wheel.flash.sendBack.animate=[{\"target\":\"t-gone\",\"ms\":1,\"keyframes\":[{}]}]; items.wheel.brighten.animate.0.target=\"t-gone\"",
	"logo.props.cup.steps.0.target=\"t-gone\"; logo.props.cup.origins={\"t-gone\":[1,1]}; logo.props.cup.drink.carry=\"t-gone\"",
	// Extending, and pictures.
	"items.hat.kind=true", "items.hat.parts=null", "items.hat.label=null", "items.hat.parts.0.bob=null", "items.hat.parts.0.rise=null",
	"items.hat.parts.0={\"drawing\":\"logo.svg\",\"pictures\":{\"fps\":8,\"frame\":[1,1],\"size\":[1,1],\"at\":[1,1],\"clips\":{}}}",
	"logo.props.lamp.hover.transform=\"\"", "logo.props.lamp.hover.transform=\"" + strings.Repeat("rotate(1deg) ", 40) + "\"",
	"logo.props.gone={\"outfit\":\"rain\",\"part\":\"x\",\"tip\":\"t\",\"hit\":[1,1,1,1]}",
	"extends=\"nope\"", "extends=\"" + strings.Repeat("n", 70) + "\"",
	"items.wheel.parts.0.drawing; items.wheel.parts.0.pictures={\"frame\":[2,2],\"size\":[2,2],\"at\":[1,1],\"clips\":{\"fly\":{\"sheet\":\"@default/x.png\",\"frames\":1,\"loop\":true,\"pose\":\"open\"}}}",
	"items.wheel.parts.0.pictures={\"frame\":[2,2],\"size\":[2,2],\"at\":[1,1],\"clips\":{\"fly\":{\"sheet\":\"../x.gif\",\"frames\":1,\"loop\":true,\"pose\":\"open\"}}}",
}

func apply(th map[string]any, change string) {
	for _, one := range strings.Split(change, "; ") {
		path, src, _ := strings.Cut(one, "=")
		setAt(th, path, src)
	}
}

// answer is what loading fsys says: the problems, or the warnings of a pack
// that is accepted.
func answer(fsys fs.FS, builtin string) string {
	p, refs, err := Load(fsys, builtin, "")
	if err != nil {
		var ps Problems
		if !errors.As(err, &ps) {
			return "not Problems: " + err.Error()
		}
		return fmt.Sprintf("%s\n[files %d]", ps.Error(), len(refs))
	}
	return fmt.Sprintf("accepted\n%s", p.Warnings.Error())
}

// oddFS gives one file a fault of the file system.
type oddFS struct {
	fstest.MapFS
	name    string
	openErr error
	body    string // read instead of the file's own bytes
}

func (o oddFS) Open(name string) (fs.File, error) {
	switch {
	case name != o.name:
		return o.MapFS.Open(name)
	case o.openErr != nil:
		return nil, o.openErr
	}
	return fstest.MapFS{name: &fstest.MapFile{Data: []byte(o.body)}}.Open(name)
}

func (o oddFS) Stat(name string) (fs.FileInfo, error) { return o.MapFS.Stat(name) }

func fileAnswers(t *testing.T, say func(string, string)) {
	ok := func() fstest.MapFS { return richFiles(richTheme()) }
	say("the rich pack", answer(ok(), ""))
	if p, _, err := Load(ok(), "", ""); err == nil {
		say("the rich pack as served", p.ID+" "+string(p.Bundle()))
	}
	say("a built-in pack extends", answer(richFiles(setAt(richTheme(), "extends", `"default"`)), "default"))
	for i, src := range []string{"", "  ", "\xef\xbb\xbf", "{", "{\n oops", "[1,]", "{} {}", "{}x", "null", "[]", "1", "\"x\"", "{}", "{\"a\":\x01}", "{\"name\":1e}"} {
		m := ok()
		m[FileName] = &fstest.MapFile{Data: []byte(src)}
		say(fmt.Sprintf("theme.json %d %q", i, src), answer(m, ""))
	}
	for _, name := range []string{FileName, "items/hat.svg", "a.css"} {
		th := richTheme()
		th["stylesheet"] = "a.css"
		m := richFiles(th)
		m["a.css"] = &fstest.MapFile{Data: []byte(".t-a { }")}
		with := func(label string, f *fstest.MapFile, fsys func(fstest.MapFS) fs.FS) {
			c := fstest.MapFS{}
			for k, v := range m {
				c[k] = v
			}
			if f == nil {
				delete(c, name)
			} else {
				c[name] = f
			}
			say(name+" "+label, answer(fsys(c), ""))
		}
		same := func(c fstest.MapFS) fs.FS { return c }
		odd := func(err error, body string) func(fstest.MapFS) fs.FS {
			return func(c fstest.MapFS) fs.FS { return oddFS{c, name, err, body} }
		}
		with("gone", nil, same)
		with("a folder", &fstest.MapFile{Mode: fs.ModeDir}, same)
		with("a pipe", &fstest.MapFile{Mode: fs.ModeNamedPipe}, same)
		with("too large", &fstest.MapFile{Data: make([]byte, MaxThemeFile+1)}, same)
		with("forbidden", m[name], odd(fs.ErrPermission, ""))
		with("leads out", m[name], odd(errors.New("path escapes from parent"), ""))
		with("broken", m[name], odd(&fs.PathError{Op: "open", Path: "/x/y", Err: errors.New("broken disk")}, ""))
		with("grew", m[name], odd(nil, strings.Repeat("x", MaxThemeFile+1)))
	}
	th := richTheme()
	th["stylesheet"] = "a.css"
	m := richFiles(th)
	m["a.css"] = &fstest.MapFile{Data: []byte("div {}")}
	m["items/hat.svg"] = &fstest.MapFile{Data: []byte("<svg/>")}
	say("a bad drawing and stylesheet", answer(m, ""))
	big := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><!--` + strings.Repeat("x", 255<<10) + `--></svg>`
	th, files := baseTheme(), map[string]string{"logo.svg": logoSVG, "items/hat.svg": hatSVG, "z.css": strings.Repeat(" ", 100<<10)}
	manyItems(th, files, 33, big)
	th["stylesheet"] = "z.css"
	b, _ := json.Marshal(th)
	files[FileName] = string(b)
	say("too many bytes", answer(mapFS(files), ""))
	th, files = baseTheme(), map[string]string{"logo.svg": logoSVG, "items/hat.svg": hatSVG}
	manyItems(th, files, 33, "")
	b, _ = json.Marshal(th)
	files[FileName] = string(b)
	say("too many bytes once read", answer(lyingSize{mapFS(files), big}, ""))
	say("a read that fails", answer(failingRead{ok()}, ""))
	say("an error without a path", answer(oddFS{ok(), FileName, errors.New("broken"), ""}, ""))
	say("a field twice", answer(mapFS(map[string]string{FileName: `{"format":"x","name":1,"name":"y","items":{},"logo":{"item":"a"}}`}), ""))
	th = richTheme()
	th["items"].(map[string]any)["glow"] = pictureItem()
	m = richFiles(setAt(th, "items.glow.parts.0.pictures.clips.fly.sheet", `"pics/fly.webp"`))
	for name, w := range map[string]int{"pics/sleep.png": 40, "pics/wake.png": 60, "pics/fly.webp": 60} {
		m[name] = &fstest.MapFile{Data: []byte(sheetPNG(t, w, 10))}
	}
	say("a PNG named as WebP", answer(m, ""))
	th = baseTheme()
	manyItems(th, map[string]string{}, 300, "")
	b, _ = json.Marshal(th)
	say("too many files", answer(mapFS(map[string]string{FileName: string(b)}), ""))
	th = baseTheme()
	for i := range MaxItems {
		th["items"].(map[string]any)[fmt.Sprintf("x%03d", i)] = map[string]any{"kind": "odd", "parts": []any{map[string]any{"drawing": "logo.svg"}}}
	}
	b, _ = json.Marshal(th)
	say("more problems than are told", answer(mapFS(map[string]string{FileName: string(b)}), ""))
	th = baseTheme()
	for i := range 60 {
		th[fmt.Sprintf("x%02d", i)] = 1
	}
	b, _ = json.Marshal(th)
	say("more unknown fields than are told", answer(mapFS(map[string]string{FileName: string(b)}), ""))
	th = baseTheme()
	rules := make([]any, 51)
	for i := range rules {
		rules[i] = map[string]any{"words": []any{"a"}, "item": "hat"}
	}
	th["looks"] = map[string]any{"roles": rules}
	say("51 rules", answer(richFiles(th), ""))
	designs := map[string]any{}
	for i := range 51 {
		designs[fmt.Sprintf("d%02d", i)] = "hat"
	}
	th["looks"] = map[string]any{"emblems": []any{"hat"}, "designs": designs}
	say("51 designs", answer(richFiles(th), ""))
}

// inventedBase stands in for the built-in pack while packs extend it.
func inventedBase(t *testing.T) *Pack {
	th := richTheme()
	th["items"].(map[string]any)["glow"] = pictureItem()
	th["stylesheet"] = "a.css"
	th["projectColor"] = "#123456"
	m := richFiles(th)
	m["a.css"] = &fstest.MapFile{Data: []byte(".t-a { opacity: 1 }")}
	m["pics/sleep.png"] = &fstest.MapFile{Data: []byte(sheetPNG(t, 40, 10))}
	m["pics/wake.png"] = &fstest.MapFile{Data: []byte(sheetPNG(t, 60, 10))}
	m["pics/fly.png"] = &fstest.MapFile{Data: []byte(sheetPNG(t, 60, 10))}
	p, _, err := Load(m, "default", "")
	if err != nil {
		t.Fatal(err)
	}
	return p
}

var extending = []string{
	`{}`,
	`{"name":"Child","aliases":{"top":"hat","moth":"hat"},"looks":{"top":"moth","roles":[]},"logo":{"item":"hat","outfits":{"rain":{"label":"Rain"}},"act":[1,2],"effects":[]},"stylesheet":"b.css"}`,
	`{"items":{"hat":{"kind":"worn","parts":[{"drawing":"@default/items/hat.svg"}]},"own":{"kind":"worn","parts":[{"drawing":"@default/gone.svg"},{"drawing":"logo.svg"}]}},"logo":{"props":{},"transitions":{}},"looks":{"markers":[],"emblems":["hat"],"designs":{"a":"hat"}},"projectColor":""}`,
	`{"items":{"own":{"kind":"independent","parts":[{"roams":true,"pictures":{"frame":[20,10],"size":[20,10],"at":[1,1],"clips":{"fly":{"sheet":"@default/pics/gone.png","frames":3,"loop":true,"pose":"open"}}}}]}}}`,
	`{"items":{"own":{"kind":"worn","parts":[{"pictures":{"frame":[20,10],"size":[20,10],"at":[1,1],"clips":{"fly":{"sheet":"@default/pics/fly.png","frames":3,"loop":true,"pose":"open"}}}}]}}}`,
	`{"looks":{"top":"gone"},"logo":{"item":"gone"}}`,
}

// packID is a pack's ID in its bundle: a hash of its files, among them the
// base's pictures, whose bytes are the PNG encoder's choice. The golden file
// does not hold it.
var packID = regexp.MustCompile(`"id":"[0-9a-f]{16}"`)

func extendAnswers(t *testing.T, say func(string, string)) {
	base := inventedBase(t)
	was := builtinPack
	defer func() { builtinPack = was }()
	builtinPack = func(string) (*Pack, error) { return base, nil }
	for _, src := range extending {
		var th map[string]any
		if err := json.Unmarshal([]byte(src), &th); err != nil {
			t.Fatal(err)
		}
		th["format"], th["extends"] = Format, "default"
		if th["name"] == nil {
			th["name"] = "Child"
		}
		b, _ := json.Marshal(th)
		m := mapFS(map[string]string{FileName: string(b), "logo.svg": logoSVG, "b.css": ".t-b { opacity: 0 }"})
		got := answer(m, "")
		if p, _, err := Load(m, "", ""); err == nil {
			got += fmt.Sprintf("\n%s%s\n%d pictures", packID.ReplaceAll(p.Bundle(), []byte(`"id":"(of the files)"`)), p.CSS, len(p.Pics))
		}
		say("extending "+src, got)
	}
	builtinPack = func(string) (*Pack, error) { return nil, errors.New("it is broken") }
	say("a base that cannot be used", answer(richFiles(setAt(richTheme(), "extends", `"default"`)), ""))
}

// failingRead opens a file whose reading fails.
type failingRead struct{ fstest.MapFS }

type badFile struct{ fs.File }

func (badFile) Read([]byte) (int, error) { return 0, errors.New("broken read") }

func (f failingRead) Open(name string) (fs.File, error) {
	file, err := f.MapFS.Open(name)
	return badFile{file}, err
}

func (f failingRead) Stat(name string) (fs.FileInfo, error) { return f.MapFS.Stat(name) }

// lyingSize gives every drawing of d/ more bytes than it told.
type lyingSize struct {
	fstest.MapFS
	body string
}

func (l lyingSize) Open(name string) (fs.File, error) {
	if strings.HasPrefix(name, "d/") {
		return fstest.MapFS{name: &fstest.MapFile{Data: []byte(l.body)}}.Open(name)
	}
	return l.MapFS.Open(name)
}

func (l lyingSize) Stat(name string) (fs.FileInfo, error) { return l.MapFS.Stat(name) }

// manyItems adds items until the pack names n drawings more.
func manyItems(th map[string]any, files map[string]string, n int, body string) {
	items := th["items"].(map[string]any)
	var parts []any
	for i := range n {
		name := fmt.Sprintf("d/%03d.svg", i)
		files[name] = body
		parts = append(parts, map[string]any{"drawing": name})
		if len(parts) == MaxParts || i == n-1 {
			items[fmt.Sprintf("y%03d", i)] = map[string]any{"kind": "worn", "parts": parts}
			parts = nil
		}
	}
}

func pictureAnswers(t *testing.T, say func(string, string)) {
	good := map[string]string{"pics/sleep.png": sheetPNG(t, 40, 10), "pics/wake.png": sheetPNG(t, 60, 10), "pics/fly.png": sheetPNG(t, 60, 10)}
	sheets := map[string]string{"good": good["pics/fly.png"], "wrong size": sheetPNG(t, 20, 10), "not a picture": "no", "missing": "", "misnamed": "RIFF\x1a\x00\x00\x00WEBPVP8L\x0d\x00\x00\x00\x2f\x3b\x40\x02\x00\x00\x00\x00\x00\x00\x00\x00\x00", "too large": strings.Repeat("x", pics.MaxBytes+1)}
	for _, label := range slices.Sorted(maps.Keys(sheets)) {
		sheet := sheets[label]
		th := baseTheme()
		th["items"].(map[string]any)["moth"] = pictureItem()
		m := richFiles(th)
		for k, v := range good {
			m[k] = &fstest.MapFile{Data: []byte(v)}
		}
		if sheet == "" {
			delete(m, "pics/fly.png")
		} else {
			m["pics/fly.png"] = &fstest.MapFile{Data: []byte(sheet)}
		}
		say("picture "+label, answer(m, ""))
	}
}

func allAnswers(t *testing.T) string {
	var out strings.Builder
	say := func(name, got string) { fmt.Fprintf(&out, "## %s\n%s\n", strconv.QuoteToASCII(name), got) }
	clip := func(s string) string {
		if len(s) > 100 {
			return fmt.Sprintf("%s... (%d bytes)", s[:100], len(s))
		}
		return s
	}
	for _, src := range cssRefusals {
		css, ps := sanitizeCSS("theme.css", []byte(src))
		say("css "+clip(src), ps.Error()+string(css))
	}
	for _, src := range svgRefusals {
		doc := refusalRoot + src + "</svg>"
		if strings.HasPrefix(src, "!") {
			doc = src[1:]
		}
		d, ps := sanitizeSVG("a.svg", []byte(doc))
		got := ps.Error()
		if d != nil {
			got = "accepted " + clip(d.Markup)
		}
		say("svg "+clip(src), got)
	}
	for _, change := range themeRefusals {
		th := richTheme()
		apply(th, change)
		say("theme "+clip(change), answer(richFiles(th), ""))
	}
	fileAnswers(t, say)
	pictureAnswers(t, say)
	for _, name := range []string{"/a.svg", "a\\b.svg", "c:a.svg", "../a.svg", "a//b.svg", "./a.svg", ".a.svg", "A.svg", "secret.svg", "a.png", "", strings.Repeat("a", 201) + ".svg"} {
		say("file name "+clip(name), checkFileName(name, ".svg"))
	}
	_, err := LoadBuiltin("nope")
	say("no such built-in", err.Error())
	dir := t.TempDir()
	_, _, err = LoadDir(filepath.Join(dir, "gone"))
	say("no folder", strings.ReplaceAll(err.Error(), dir, "DIR"))
	if err := os.WriteFile(filepath.Join(dir, "file"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	_, _, err = LoadDir(filepath.Join(dir, "file"))
	say("a file for a folder", strings.ReplaceAll(err.Error(), dir, "DIR"))
	extendAnswers(t, say)
	return out.String()
}

func TestRefusals(t *testing.T) {
	const golden = "testdata/refusals.golden"
	got := allAnswers(t)
	if *update {
		if err := os.WriteFile(golden, []byte(got), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile(golden)
	if err != nil {
		t.Fatal(err)
	}
	gotCases, wantCases := strings.Split(got, "\n## "), strings.Split(string(want), "\n## ")
	for i, c := range gotCases {
		if i >= len(wantCases) || c != wantCases[i] {
			w := ""
			if i < len(wantCases) {
				w = wantCases[i]
			}
			t.Fatalf("case %d differs:\n got %s\nwant %s", i, c, w)
		}
	}
	if len(gotCases) != len(wantCases) {
		t.Fatalf("%d cases, the golden file has %d", len(gotCases), len(wantCases))
	}
}
