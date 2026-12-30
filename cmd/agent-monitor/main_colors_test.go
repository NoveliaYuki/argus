package main

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"testing"

	"agentmonitor/internal/theme"
)

// Every colour of the page comes from the colour tokens, one set
// per theme. These tests read every stylesheet the program serves (but the
// vendored KaTeX, whose own sheet colours nothing of the page) and list
// every colour written anywhere else.

// cssNamedColours are CSS's colour keywords (transparent and currentColor
// name no colour of their own and are allowed).
var cssNamedColours = strings.Fields(`aliceblue antiquewhite aqua aquamarine azure beige bisque black
blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue
cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta
darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray
darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick
floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew
hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral
lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen
lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon
mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen
mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive
olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip
peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon
sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen
steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen`)

var (
	colourLiteral = regexp.MustCompile(`#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(`)
	identRe       = regexp.MustCompile(`-*[A-Za-z][A-Za-z0-9_-]*`)
	commentRe     = regexp.MustCompile(`(?s)/\*.*?\*/`)
	stringRe      = regexp.MustCompile(`"[^"]*"|'[^']*'`)
)

// tokenScopes are the selectors a token block may have: the page's root
// for each theme. The key is the scope, the value the theme.
var tokenScopes = map[string][2]string{
	`:root`:                      {"", "dark"},
	`:root, [data-theme="dark"]`: {"", "dark"},
	`[data-theme="dark"]`:        {"", "dark"},
	`[data-theme="light"]`:       {"", "light"},
}

type cssDecl struct {
	file, selector, prop, value string
	line                        int
}

// cssDecls lists the declarations of a stylesheet with the selector of
// their rule ("@keyframes ..." and "@media ..." blocks are entered).
func cssDecls(file, src string) []cssDecl {
	// Keep line numbers: blank out comments and strings with spaces.
	blank := func(m string) string {
		return strings.Map(func(r rune) rune {
			if r == '\n' {
				return r
			}
			return ' '
		}, m)
	}
	src = commentRe.ReplaceAllStringFunc(src, blank)
	var out []cssDecl
	var stack []string
	start, line := 0, 1
	for i := 0; i < len(src); i++ {
		switch src[i] {
		case '{':
			stack = append(stack, strings.Join(strings.Fields(src[start:i]), " "))
			start = i + 1
		case '}':
			body := src[start:i]
			sel := ""
			if len(stack) > 0 {
				sel = stack[len(stack)-1]
				stack = stack[:len(stack)-1]
			}
			out = append(out, declsOf(file, sel, body, line-strings.Count(body, "\n"))...)
			start = i + 1
		case ';':
			if len(stack) > 0 {
				// A declaration ends; it is read with its block.
				continue
			}
			start = i + 1
		case '\n':
			line++
		}
	}
	return out
}

func declsOf(file, sel, body string, line int) []cssDecl {
	var out []cssDecl
	for _, part := range strings.Split(body, ";") {
		n := line
		line += strings.Count(part, "\n")
		k := strings.Index(part, ":")
		if k < 0 {
			continue
		}
		prop := strings.TrimSpace(part[:k])
		if prop == "" || strings.ContainsAny(prop, "{}") {
			continue
		}
		n += strings.Count(part[:len(part)-len(strings.TrimLeft(part, " \n\t"))], "\n")
		out = append(out, cssDecl{file: file, selector: sel, prop: prop, value: strings.TrimSpace(part[k+1:]), line: n})
	}
	return out
}

func hasColour(value string) bool {
	value = stringRe.ReplaceAllString(value, `""`)
	if colourLiteral.MatchString(value) {
		return true
	}
	for _, w := range identRe.FindAllString(value, -1) {
		if strings.HasPrefix(w, "-") {
			continue // a custom property's name (var(--green)) or a vendor word
		}
		if slices.Contains(cssNamedColours, strings.ToLower(w)) {
			return true
		}
	}
	return false
}

func pageStylesheets(t *testing.T) map[string]string {
	t.Helper()
	out := map[string]string{}
	err := fs.WalkDir(webFS(), ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(p, ".css") || strings.HasPrefix(p, "vendor/") {
			return err
		}
		b, err := fs.ReadFile(webFS(), p)
		out[p] = string(b)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(out) < 5 {
		t.Fatalf("only %d stylesheets found", len(out))
	}
	return out
}

func TestNoHardCodedColours(t *testing.T) {
	var bad []string
	for file, src := range pageStylesheets(t) {
		for _, d := range cssDecls(file, src) {
			if !hasColour(d.value) {
				continue
			}
			_, scoped := tokenScopes[d.selector]
			if strings.HasPrefix(d.prop, "--") && scoped {
				continue
			}
			bad = append(bad, file+":"+itoa(d.line)+": "+d.selector+" { "+d.prop+": "+d.value+" }")
		}
	}
	sort.Strings(bad)
	for _, b := range bad {
		t.Errorf("a colour outside the token definitions (use a token of web/app/tokens.css): %s", b)
	}
}

// Every colour token has a value in both themes, and every token a pack
// may use (theme.PageTokens) is one of them.
func TestTokensForBothThemes(t *testing.T) {
	defined := colourTokens(t)
	if len(defined[""]["dark"]) < 40 {
		t.Fatalf("token blocks not found: %v", defined)
	}
	for scope, th := range defined {
		dark, light := th["dark"], th["light"]
		for _, tok := range dark {
			if !slices.Contains(light, tok) {
				t.Errorf("%s %s has a dark value but no light one", scope, tok)
			}
		}
		for _, tok := range light {
			if !slices.Contains(dark, tok) {
				t.Errorf("%s %s has a light value but no dark one", scope, tok)
			}
		}
	}
	for _, tok := range theme.PageTokens {
		if !slices.Contains(defined[""]["dark"], tok) || !slices.Contains(defined[""]["light"], tok) {
			t.Errorf("the pack token %s is not defined for both themes in web/app/tokens.css", tok)
		}
	}
}

// colourTokens lists the tokens that hold a colour, by scope and theme.
func colourTokens(t *testing.T) map[string]map[string][]string {
	t.Helper()
	defined := map[string]map[string][]string{}
	for file, src := range pageStylesheets(t) {
		for _, d := range cssDecls(file, src) {
			sc, ok := tokenScopes[d.selector]
			if !ok || !strings.HasPrefix(d.prop, "--") || !hasColour(d.value) {
				continue
			}
			if defined[sc[0]] == nil {
				defined[sc[0]] = map[string][]string{}
			}
			defined[sc[0]][sc[1]] = append(defined[sc[0]][sc[1]], d.prop)
		}
	}
	return defined
}

// docs/THEMES.md lists exactly the tokens a pack may use, with the values
// tokens.css gives them.
func TestTokensDocumented(t *testing.T) {
	values := map[string]map[string]string{"dark": {}, "light": {}}
	for file, src := range pageStylesheets(t) {
		for _, d := range cssDecls(file, src) {
			if sc, ok := tokenScopes[d.selector]; ok && sc[0] == "" && strings.HasPrefix(d.prop, "--") {
				values[sc[1]][d.prop] = d.value
			}
		}
	}
	doc, err := os.ReadFile(filepath.Join(repoRoot, "docs", "THEMES.md"))
	if err != nil {
		t.Fatal(err)
	}
	row := regexp.MustCompile("(?m)^\\| `(--[a-z0-9-]+)` \\| `([^`]+)` \\| `([^`]+)` \\|")
	var listed []string
	for _, m := range row.FindAllStringSubmatch(string(doc), -1) {
		listed = append(listed, m[1])
		if values["dark"][m[1]] != m[2] || values["light"][m[1]] != m[3] {
			t.Errorf("THEMES.md says %s is %s / %s; tokens.css: %s / %s", m[1], m[2], m[3], values["dark"][m[1]], values["light"][m[1]])
		}
	}
	if strings.Join(listed, ",") != strings.Join(theme.PageTokens, ",") {
		t.Errorf("THEMES.md lists %v, the packs may use %v", listed, theme.PageTokens)
	}
}

// The checker itself finds what it must.
func TestColourCheckerFinds(t *testing.T) {
	src := `/* #fff in a comment */
.a { color: #fff; }
.b { background: rgba(0, 0, 0, .5); content: "#fff"; }
.c { border: 1px solid white; white-space: nowrap; }
@media (max-width: 600px) {
  .d { fill: hsl(0 0% 0%); }
}
[data-theme="light"] { --x: #000; }
.e { --y: #000; color: var(--x); background: transparent; }
.f { color: var(--green); border-color: currentColor; }
`
	var got []string
	for _, d := range cssDecls("t.css", src) {
		if hasColour(d.value) {
			_, scoped := tokenScopes[d.selector]
			if !(strings.HasPrefix(d.prop, "--") && scoped) {
				got = append(got, itoa(d.line)+" "+d.prop)
			}
		}
	}
	want := []string{"2 color", "3 background", "4 border", "6 fill", "9 --y"}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Errorf("found %v, want %v", got, want)
	}
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	s := ""
	for n > 0 {
		s = string(rune('0'+n%10)) + s
		n /= 10
	}
	return s
}
