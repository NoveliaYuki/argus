package theme

import (
	"strings"
	"testing"
)

const svgOpen = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">`

func TestSVGKeptByteForByte(t *testing.T) {
	src := "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n" +
		`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 120 120" width="120" height="120">` + "\n" +
		"  <!-- comments go -->\n" +
		"  <defs>\n" +
		`    <linearGradient id="g1" x1="0" y1="0" x2="0" y2="1" gradientUnits="objectBoundingBox">` + "\n" +
		`      <stop offset="0%" stop-color="var(--project)" stop-opacity="0.9"/>` + "\n" +
		`      <stop offset="100%" stop-color="#4fd1c580"></stop>` + "\n" +
		"    </linearGradient>\n" +
		`    <clipPath id="c"><rect x="0" y="0" width="60" height="120"/></clipPath>` + "\n" +
		`    <path id="leaf" d="M0 0 C 1.25e-3,-2.50 3.333 -4.0 5 0z"/>` + "\n" +
		"  </defs>\n" +
		`  <g class="t-a  t-b" transform="matrix(1,0,0,1,0.5,-2) rotate(30 60 60)" clip-path="url(#c)" data-hit="no">` + "\n" +
		"    <path d=\"M10 10\n      L20.000 20\tZ\" fill=\"url(#g1)\" stroke=\"rgb(10, 20, 30)\" stroke-width=\".5\" fill-rule=\"evenodd\"/>\n" +
		`    <use href="#leaf" x="3" y="4"/>` + "\n" +
		`    <use xlink:href="#leaf" x="5"/>` + "\n" +
		`    <circle cx="1" cy="2" r="3" data-radius="12" data-spin="" data-follow="yes"/>` + "\n" +
		"  </g>\n" +
		"</svg>\n"
	d, ps := sanitizeSVG("items/x.svg", []byte(src))
	if ps != nil {
		t.Fatalf("refused: %v", ps)
	}
	want := `<defs><linearGradient id="g1" x1="0" y1="0" x2="0" y2="1" gradientUnits="objectBoundingBox"><stop offset="0%" stop-color="var(--project)" stop-opacity="0.9"/><stop offset="100%" stop-color="#4fd1c580"/></linearGradient><clipPath id="c"><rect x="0" y="0" width="60" height="120"/></clipPath><path id="leaf" d="M0 0 C 1.25e-3,-2.50 3.333 -4.0 5 0z"/></defs>` +
		`<g class="t-a  t-b" transform="matrix(1,0,0,1,0.5,-2) rotate(30 60 60)" clip-path="url(#c)" data-hit="no">` +
		"<path d=\"M10 10\n      L20.000 20\tZ\" fill=\"url(#g1)\" stroke=\"rgb(10, 20, 30)\" stroke-width=\".5\" fill-rule=\"evenodd\"/>" +
		`<use href="#leaf" x="3" y="4"/><use xlink:href="#leaf" x="5"/><circle cx="1" cy="2" r="3" data-radius="12" data-spin="" data-follow="yes"/></g>`
	if d.Markup != want {
		t.Errorf("markup\n got %q\nwant %q", d.Markup, want)
	}
	if !d.Classes["t-a"] || !d.Classes["t-b"] || !d.Spin || !d.Follow {
		t.Errorf("drawing info %+v", d)
	}
	// Windows line endings are fine.
	if _, ps := sanitizeSVG("x.svg", []byte(strings.ReplaceAll(src, "\n", "\r\n"))); ps != nil {
		t.Errorf("CRLF refused: %v", ps)
	}
	// An empty drawing is fine, a byte order mark too.
	if d, ps := sanitizeSVG("x.svg", []byte("\xef\xbb\xbf"+svgOpen+"</svg>")); ps != nil || d.Markup != "" {
		t.Errorf("empty: %v %+v", ps, d)
	}
}

func TestSVGRefused(t *testing.T) {
	cases := []struct {
		name, svg, want string
	}{
		{"script", svgOpen + "\n<script>alert(1)</script></svg>", "items/x.svg: line 2: <script> is not allowed in a drawing"},
		{"onload", svgOpen + `<circle r="1" onload="alert(1)"/></svg>`, "event attributes like onload are not allowed"},
		{"onclick upper", svgOpen + `<circle r="1" ONCLICK="x"/></svg>`, "event attributes like ONCLICK"},
		{"onload on root", `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" onload="x"></svg>`, "the root <svg> may only carry"},
		{"javascript href", svgOpen + `<use href="javascript:alert(1)"/></svg>`, `href="javascript:alert(1)" is not allowed`},
		{"external href", svgOpen + `<use href="other.svg#a"/></svg>`, "it may only refer to an element of this drawing"},
		{"external url", svgOpen + `<rect fill="url(https://example.invalid/x#a)"/></svg>`, "is not allowed: give a colour"},
		{"url to other file", svgOpen + `<rect fill="url(other.svg#a)"/></svg>`, "is not allowed"},
		{"url in a plain attribute", svgOpen + `<rect width="url(#a)"/></svg>`, "it may only hold numbers"},
		{"dangling url", svgOpen + `<rect fill="url(#nope)"/></svg>`, "refers to #nope, which is not an id of this drawing"},
		{"dangling href", svgOpen + `<use href="#nope"/></svg>`, "refers to #nope"},
		{"foreignObject", svgOpen + `<foreignObject><div/></foreignObject></svg>`, "<foreignObject> is not allowed"},
		{"style attribute", svgOpen + `<rect style="fill:red"/></svg>`, "style attributes are not allowed"},
		{"style element", svgOpen + `<style>rect{fill:red}</style></svg>`, "<style> is not allowed"},
		{"doctype", `<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY a "b">]>` + svgOpen + `</svg>`, "declarations like <!DOCTYPE>"},
		{"doctype plain", `<!DOCTYPE svg>` + svgOpen + `</svg>`, "declarations like <!DOCTYPE>"},
		{"entity", svgOpen + `<rect width="&a;"/></svg>`, "uses a character reference or an entity"},
		{"char ref", svgOpen + `<rect fill="&#106;avascript"/></svg>`, "uses a character reference"},
		{"cdata", svgOpen + `<g><![CDATA[x]]></g></svg>`, "CDATA sections are not allowed"},
		{"processing instruction", svgOpen + `<?php echo 1 ?></svg>`, "processing instructions"},
		{"stylesheet instruction", `<?xml-stylesheet href="x.css"?>` + svgOpen + `</svg>`, "processing instructions"},
		{"image", svgOpen + `<image href="x.png"/></svg>`, "<image> is not allowed"},
		{"data uri", svgOpen + `<rect fill="url(data:image/png;base64,AAAA)"/></svg>`, "is not allowed"},
		{"data uri href", svgOpen + `<use href="data:image/svg+xml,x"/></svg>`, "may only refer to an element of this drawing"},
		{"text", svgOpen + `<text>hi</text></svg>`, "<text> is not allowed"},
		{"loose text", svgOpen + `hello</svg>`, "text is not allowed in a drawing"},
		{"animate", svgOpen + `<rect><animate attributeName="x"/></rect></svg>`, "<animate> is not allowed"},
		{"set", svgOpen + `<set attributeName="x"/></svg>`, "<set> is not allowed"},
		{"link", svgOpen + `<a href="#x"><rect/></a></svg>`, "<a> is not allowed"},
		{"xml base", svgOpen + `<rect xml:base="https://example.invalid/"/></svg>`, "xml:base on <rect> is from another namespace"},
		{"other namespace element", `<svg xmlns="http://www.w3.org/2000/svg" xmlns:h="http://www.w3.org/1999/xhtml" viewBox="0 0 120 120"></svg>`, "declares the namespace xmlns:h"},
		{"undeclared prefix", svgOpen + `<x:rect/></svg>`, "<x:rect> is not an SVG element"},
		{"inkscape attribute", svgOpen + `<rect inkscape:label="x"/></svg>`, "from another namespace"},
		{"non t class", svgOpen + `<rect class="hat"/></svg>`, `the class "hat" is not allowed`},
		{"mixed class", svgOpen + `<rect class="t-a mascot"/></svg>`, `the class "mascot" is not allowed`},
		{"other data attribute", svgOpen + `<rect data-x="1"/></svg>`, "data-x is not one of the engine's markers"},
		{"bad data-hit", svgOpen + `<rect data-hit="yes"/></svg>`, `data-hit can only be "no"`},
		{"data-radius NaN", svgOpen + `<g data-radius="NaN"/></svg>`, "data-radius is a number above 0"},
		{"data-radius hex", svgOpen + `<g data-radius="0x1p3"/></svg>`, "data-radius is a number above 0"},
		{"data-radius zero", svgOpen + `<g data-radius="0"/></svg>`, "data-radius is a number above 0"},
		{"var elsewhere", svgOpen + `<rect fill-opacity="var(--project)"/></svg>`, "it may only hold numbers"},
		{"var other name", svgOpen + `<rect fill="var(--secret)"/></svg>`, "give a colour"},
		{"var with more", svgOpen + `<rect fill="var(--project) red"/></svg>`, "give a colour"},
		{"transform with url", svgOpen + `<g transform="url(#a)"/></svg>`, "a transform may only use"},
		{"href on rect", svgOpen + `<rect href="#a" id="a"/></svg>`, "href is only allowed on <use> and gradients"},
		{"no viewBox", `<svg xmlns="http://www.w3.org/2000/svg"></svg>`, `needs viewBox="0 0 120 120"`},
		{"other viewBox", `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"></svg>`, "every drawing is made in the slime's own box"},
		{"no namespace", `<svg viewBox="0 0 120 120"></svg>`, "it must be <svg xmlns="},
		{"not svg root", `<html xmlns="http://www.w3.org/2000/svg"></html>`, "the root element is <html>"},
		{"two roots", svgOpen + `</svg>` + svgOpen + `</svg>`, "more than one root element"},
		{"not closed", svgOpen + `<g>`, "is not well-formed XML"},
		{"duplicate id", svgOpen + `<rect id="a"/><rect id="a"/></svg>`, `the id "a" is already used`},
		{"nested use", svgOpen + `<g id="a"><rect/></g><g id="b"><use href="#a"/></g><use href="#b"/></svg>`, "<use> refers to #b, which holds a <use> itself"},
		{"use of ancestor", svgOpen + `<g id="a"><use href="#a"/></g></svg>`, "which holds a <use> itself"},
		{"use of use", svgOpen + `<rect id="r"/><use id="u" href="#r"/><use href="#u"/></svg>`, "which holds a <use> itself"},
		{"not utf8", svgOpen + "<rect id=\"\xff\"/></svg>", "is not UTF-8"},
		{"root text attr", `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" fill="red"></svg>`, "put it on a <g> inside"},
		// A browser keeps the first of two, so #b would be outside the drawing.
		{"attribute twice", svgOpen + `<rect id="a" id="b"/><use href="#b"/></svg>`, "<rect> gives the attribute id twice"},
		{"link twice", svgOpen + `<rect id="a"/><use xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="#a" xlink:href="#a"/></svg>`, "<use> gives the attribute xlink:href twice"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			d, ps := sanitizeSVG("items/x.svg", []byte(c.svg))
			if ps == nil {
				t.Fatalf("accepted: %q", d.Markup)
			}
			if got := ps.Error(); !strings.Contains(got, c.want) {
				t.Errorf("got %q, want %q", got, c.want)
			}
			if !strings.HasPrefix(ps.Error(), "items/x.svg") {
				t.Errorf("the problem does not name the file: %q", ps.Error())
			}
		})
	}
}

func TestSVGLimits(t *testing.T) {
	many := svgOpen + strings.Repeat(`<rect/>`, MaxElements+1) + `</svg>`
	if _, ps := sanitizeSVG("x.svg", []byte(many)); ps == nil || !strings.Contains(ps.Error(), "more than 4000 elements") {
		t.Errorf("many elements: %v", ps)
	}
	ok := svgOpen + strings.Repeat(`<rect/>`, MaxElements) + `</svg>`
	if _, ps := sanitizeSVG("x.svg", []byte(ok)); ps != nil {
		t.Errorf("4000 elements refused: %v", ps)
	}
	deep := svgOpen + strings.Repeat(`<g>`, MaxDepth+1) + strings.Repeat(`</g>`, MaxDepth+1) + `</svg>`
	if _, ps := sanitizeSVG("x.svg", []byte(deep)); ps == nil || !strings.Contains(ps.Error(), "nests elements more than 32 deep") {
		t.Errorf("deep: %v", ps)
	}
	if _, ps := sanitizeSVG("x.svg", []byte(svgOpen+strings.Repeat(`<g>`, MaxDepth)+strings.Repeat(`</g>`, MaxDepth)+`</svg>`)); ps != nil {
		t.Errorf("32 deep refused: %v", ps)
	}
	attrs := svgOpen + `<rect` + strings.Repeat(` x="1"`, 1) + strings.Repeat(` y="1"`, 0) + `/></svg>`
	if _, ps := sanitizeSVG("x.svg", []byte(attrs)); ps != nil {
		t.Errorf("attrs: %v", ps)
	}
}

func TestSVGEscapesWhatItWrites(t *testing.T) {
	// Values that reach the output never hold markup characters, because
	// every value is checked against its grammar first; the escaper is the
	// second line of defence.
	if got := escapeAttr(`a"<b>&`); got != "a&quot;&lt;b&gt;&amp;" {
		t.Errorf("escapeAttr = %q", got)
	}
	if got := escapeAttr("M0 0\nL1 1"); got != "M0 0\nL1 1" {
		t.Errorf("escapeAttr changed plain text: %q", got)
	}
}
