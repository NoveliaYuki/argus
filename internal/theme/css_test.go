package theme

import (
	"strings"
	"testing"
)

func TestCSSKept(t *testing.T) {
	src := `/* a comment */
@property --t-shade {
  syntax: '<number>';
  inherits: false;
  initial-value: 0;
}
@keyframes t-blink {
  from, 50% { opacity: 1 }
  to { opacity: .5; transform: translate(1px, -2px) rotate(-3deg) scale(1.2, 0.9); }
}
.mascot[data-face=sleep] > .t-shade,
.mascot.m-hover:not(.m-away, [data-mood="working"]) ~ .t-wing:first-child {
  transform:   translateY(calc(var(--t-shade, 0) * 1px));
  fill: rgba(255, 0, 0, 0.5);
  stroke: #4fd1c5;
  animation: t-blink 4s cubic-bezier(0.4, 0, 0.2, 1) infinite;
  transition: --t-shade 0.3s steps(4, end);
  --t-glow: 0.4;
  display: none;
}
.mo-props[data-switch-candle='off'] + .t-candle:nth-child(2n+1) { visibility: hidden; }
@media (prefers-reduced-motion: reduce) {
  .t-wing { animation: none; }
}
@media ( prefers-reduced-motion : no-preference ) { .t-wing { opacity: var(--m-phase); } }
`
	out, ps := sanitizeCSS("theme.css", []byte(src))
	if ps != nil {
		t.Fatalf("refused: %v", ps)
	}
	want := `@property --t-shade { syntax: "<number>"; inherits: false; initial-value: 0; }
@keyframes t-blink {
  from, 50% { opacity: 1; }
  to { opacity: .5; transform: translate(1px, -2px) rotate(-3deg) scale(1.2, 0.9); }
}
.mascot[data-face="sleep"] > .t-shade, .mascot.m-hover:not(.m-away, [data-mood="working"]) ~ .t-wing:first-child { transform: translateY(calc(var(--t-shade, 0) * 1px)); fill: rgba(255, 0, 0, 0.5); stroke: #4fd1c5; animation: t-blink 4s cubic-bezier(0.4, 0, 0.2, 1) infinite; transition: --t-shade 0.3s steps(4, end); --t-glow: 0.4; display: none; }
.mo-props[data-switch-candle="off"] + .t-candle:nth-child(2n+1) { visibility: hidden; }
@media (prefers-reduced-motion: reduce) {
  .t-wing { animation: none; }
}
@media (prefers-reduced-motion: no-preference) {
  .t-wing { opacity: var(--m-phase); }
}
`
	if string(out) != want {
		t.Errorf("css\n got:\n%s\nwant:\n%s", out, want)
	}
	// Written anew, it passes again unchanged.
	again, ps := sanitizeCSS("theme.css", out)
	if ps != nil || string(again) != string(out) {
		t.Errorf("not stable: %v\n%s", ps, again)
	}
	if out, ps := sanitizeCSS("theme.css", []byte("  /* nothing */ ")); ps != nil || len(out) != 0 {
		t.Errorf("empty: %v %q", ps, out)
	}
}

// A pack's stylesheet may use the page's colour tokens and
// write rules for one theme.
func TestCSSThemeRules(t *testing.T) {
	src := `.mascot .t-glow { fill: var(--star-glow); stroke: var(--slime-outline, #aeb6d8); }
:root[data-theme="light"] .mascot .t-glow { opacity: .6; }
[data-theme=dark] .mascot[data-face="sleep"] .t-lamp { fill: var(--card); }
`
	out, ps := sanitizeCSS("theme.css", []byte(src))
	if ps != nil {
		t.Fatalf("refused: %v", ps)
	}
	want := `.mascot .t-glow { fill: var(--star-glow); stroke: var(--slime-outline, #aeb6d8); }
:root[data-theme="light"] .mascot .t-glow { opacity: .6; }
[data-theme="dark"] .mascot[data-face="sleep"] .t-lamp { fill: var(--card); }
`
	if string(out) != want {
		t.Errorf("css\n got:\n%s\nwant:\n%s", out, want)
	}
	for _, tok := range PageTokens {
		if _, ps := sanitizeCSS("theme.css", []byte(".t-a { fill: var("+tok+"); }")); ps != nil {
			t.Errorf("%s refused: %v", tok, ps)
		}
	}
}

func TestCSSRefused(t *testing.T) {
	cases := []struct{ name, css, want string }{
		{"import", `@import "x.css";`, "@import is not allowed"},
		{"import url", "\n@import url(x.css);", "theme.css: line 2: @import is not allowed"},
		{"url", `.t-a { fill: url(#x); }`, "the function url() is not allowed"},
		{"url upper", `.t-a { fill: URL(x); }`, "the function URL() is not allowed"},
		{"important", `.t-a { opacity: 1 !important; }`, "!important"},
		{"escape", `.t-a { opacity: \31 ; }`, "escapes"},
		{"escape in selector", `.t-\61 { opacity: 1 }`, "escapes"},
		{"expression", `.t-a { opacity: expression(alert(1)); }`, "expression() is not allowed"},
		{"javascript", `.t-a { --t-x: javascript; }`, `"javascript" is not allowed`},
		{"attr", `.t-a { opacity: attr(x); }`, "attr() is not allowed"},
		{"image", `.t-a { fill: image(x); }`, "image() is not allowed"},
		{"element", `.t-a { fill: element(#x); }`, "element() is not allowed"},
		{"less than", `.t-a { opacity: 1 } <!-- x -->`, "the character < is not allowed"},
		{"subject not t", `.t-a .mascot { opacity: 1 }`, "must end with an element of the pack"},
		{"subject hook only", `.mascot { opacity: 1 }`, "must end with an element of the pack"},
		{"subject in not only", `.mascot:not(.t-a) { opacity: 1 }`, "must end with an element of the pack"},
		{"type selector", `path.t-a { opacity: 1 }`, `"path" is not allowed in a selector`},
		{"universal", `* { opacity: 1 }`, `"*" is not allowed in a selector`},
		{"id selector", `#a.t-a { opacity: 1 }`, "is not allowed in a selector"},
		{"page class", `.topbar .t-a { opacity: 1 }`, "the class .topbar is neither"},
		{"other attribute", `[href] .t-a { opacity: 1 }`, "[href] is not one of the slime's hooks"},
		{"attr operator", `[data-face^="s"] .t-a { opacity: 1 }`, "[name] or [name=\"value\"]"},
		{"switch value", `[data-switch-candle="maybe"] .t-a { opacity: 1 }`, `the value "maybe"`},
		{"hover pseudo", `.t-a:hover { opacity: 1 }`, "the pseudo-class :hover is not allowed"},
		{"pseudo element", `.t-a::before { opacity: 1 }`, "pseudo-class"},
		{"nested not", `.t-a:not(:not(.m-away)) { opacity: 1 }`, ":not() cannot hold another :not()"},
		{"property", `.t-a { background: red; }`, "the property background is not allowed"},
		{"position", `.t-a { position: fixed; }`, "the property position is not allowed"},
		{"content", `.t-a { content: "x"; }`, "the property content is not allowed"},
		{"custom other", `.t-a { --x: 1; }`, "the property --x is not allowed"},
		{"display block", `.t-a { display: block; }`, "display may only be none or inline"},
		{"string value", `.t-a { --t-x: "hi"; }`, "is not allowed in a value"},
		{"var other", `.t-a { opacity: var(--page-color); }`, "var() may only use --t-..., --m-..., --project or one of the page's colour tokens (--bg, "},
		{"var not a token", `.t-a { fill: var(--box-c); }`, "var() may only use"},
		{"theme value", `:root[data-theme="sepia"] .t-a { opacity: 1 }`, `the value "sepia" of [data-theme]`},
		{"theme alone", `:root[data-theme="light"] { opacity: 1 }`, "must end with an element of the pack"},
		{"root pseudo element", `:root::before .t-a { opacity: 1 }`, "pseudo-class"},
		{"bad unit", `.t-a { stroke-width: 2vw; }`, "the unit of \"2vw\" is not allowed"},
		{"bad hash", `.t-a { fill: #ggg; }`, "is not a colour"},
		{"at rule", `@font-face { font-family: x; }`, "@font-face is not allowed"},
		{"keyframes name", `@keyframes spin { from { opacity: 0 } }`, `@keyframes needs a name of the pack`},
		{"property name", `@property --x { syntax: "*"; inherits: false; }`, `@property needs a custom property of the pack`},
		{"property syntax", `@property --t-x { syntax: "<url>"; inherits: false; }`, "@property syntax must be one of"},
		{"property incomplete", `@property --t-x { syntax: "<number>"; }`, "@property needs syntax and inherits"},
		{"property descriptor", `@property --t-x { syntax: "*"; inherits: false; color: red; }`, "@property may only say"},
		{"media other", `@media screen { .t-a { opacity: 1 } }`, "@media may only ask"},
		{"media in media", `@media (prefers-reduced-motion: reduce) { @media (prefers-reduced-motion: reduce) {} }`, "only style rules are allowed inside @media"},
		{"nesting", `.t-a { .t-b { opacity: 1 } }`, "expected a property name"},
		{"brace in value", `.t-a { opacity: { } }`, "nested rules are not allowed"},
		{"stray brace", `}`, "a } without its {"},
		{"unclosed", `.t-a { opacity: 1`, "is not closed"},
		{"unclosed comment", `/* x`, "a comment is not closed"},
		{"unclosed string", `[data-face="x] .t-a {}`, "a string is not closed"},
		{"non ascii", `.t-a { opacity: 1 } é`, "only plain ASCII"},
		{"keyframe selector", `@keyframes t-a { middle { opacity: 1 } }`, "a keyframe selector is from, to or a percentage"},
		{"keyframe range", `@keyframes t-a { 150% { opacity: 1 } }`, "from 0% to 100%"},
		{"semicolon delim", `.t-a { opacity: 1; } ; .t-b {}`, "unexpected \";\" in a selector"},
		{"colon value", `.t-a { opacity: a:b; }`, "is not allowed in a value"},
		{"behavior", `.t-a { behavior: url(x.htc); }`, "the property behavior is not allowed"},
		{"moz binding", `.t-a { -moz-binding: url(x); }`, "the property -moz-binding is not allowed"},
		{"empty not", `.t-a:not() { opacity: 1 }`, "line 1: an empty part in a selector"},
		{"blank not", ".t-a:not( \n ) {}", "line 1: an empty part in a selector"},
		{"not ending in a comma", `.t-a:not(.t-b,) {}`, "line 1: an empty part in a selector"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			out, ps := sanitizeCSS("theme.css", []byte(c.css))
			if ps == nil {
				t.Fatalf("accepted:\n%s", out)
			}
			if got := ps.Error(); !strings.Contains(got, c.want) || !strings.HasPrefix(got, "theme.css: line ") {
				t.Errorf("got %q, want %q", got, c.want)
			}
		})
	}
}
