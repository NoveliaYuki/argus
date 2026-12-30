package theme

import (
	"regexp"
	"strings"
)

// Hooks the slime and the logo set, which a selector may name before the
// element it styles.
var (
	hookClasses = map[string]bool{
		"mascot": true, "m-hover": true, "m-away": true, "m-spin-rest": true, "m-assist": true, "m-assist-still": true, "m-roam-up": true, "m-roam-fly": true, "m-roam-hover": true, "m-roam-launch": true, "m-roam-land": true,
		"m-flash-ok": true, "m-flash-no": true, "m-flash-ok-still": true, "m-flash-no-still": true,
		"m-paused": true, "m-odot": true, "m-lit": true, "m-lit-still": true, "m-sip": true, "m-drinking": true,
		"mo-props": true, "mo-worn": true, "mo-still": true, "mo-paused": true, "mo-drinking": true,
	}
	hookAttrs = map[string]bool{
		"data-face": true, "data-mood-face": true, "data-mood": true, "data-outfit": true,
		"data-outfit-prev": true, "data-outfit-playing": true, "data-prop-playing": true,
		// The page's theme: [data-theme="light"] or "dark",
		// usually as :root[data-theme="light"] before the slime's hooks.
		"data-theme": true,
	}
	// themeValues: the values [data-theme] may have.
	themeValues  = map[string]bool{"light": true, "dark": true}
	switchAttrRe = regexp.MustCompile(`^data-switch-([a-z][a-z0-9-]{0,39})$`)
	attrValueRe  = regexp.MustCompile(`^[a-z0-9-]{1,40}$`)
	nthRe        = regexp.MustCompile(`^(?:odd|even|[+-]?\d{0,3}n(?:[+-]\d{1,3})?|[+-]?\d{1,3})$`)
)

// selectorList checks a list of selectors and writes it anew. The last
// compound of each selector (the element styled) must hold a class of the
// pack; everything else may only name the engine's hooks.
func selectorList(toks []cssTok, line int) (string, *cssError) {
	var out []string
	for _, sel := range splitTop(toks) {
		s, err := complexSelector(trimWS(sel), line)
		if err != nil {
			return "", err
		}
		out = append(out, s)
	}
	return strings.Join(out, ", "), nil
}

// splitTop splits tokens at commas outside parentheses.
func splitTop(toks []cssTok) [][]cssTok {
	var parts [][]cssTok
	depth, start := 0, 0
	for i, t := range toks {
		switch t.kind {
		case tFunc, tLParen, tLBracket:
			depth++
		case tRParen, tRBracket:
			depth--
		case tComma:
			if depth == 0 {
				parts = append(parts, toks[start:i])
				start = i + 1
			}
		}
	}
	return append(parts, toks[start:])
}

func complexSelector(toks []cssTok, line int) (string, *cssError) {
	if len(toks) == 0 {
		return "", cssFail(line, "an empty selector")
	}
	var b strings.Builder
	i := 0
	subjectHasClass := false
	for {
		s, hasClass, next, err := compound(toks, i, true)
		if err != nil {
			return "", err
		}
		b.WriteString(s)
		subjectHasClass = hasClass
		i = next
		if i >= len(toks) {
			break
		}
		comb, next := combinator(toks, i)
		i = next
		if i >= len(toks) {
			return "", cssFail(toks[len(toks)-1].line, "a selector ends with a combinator")
		}
		b.WriteString(comb)
	}
	if !subjectHasClass {
		return "", cssFail(toks[0].line, "the selector %q must end with an element of the pack: its last part needs a class starting with \"t-\"", short(tokText(toks)))
	}
	return b.String(), nil
}

func isCombinator(t cssTok) bool {
	return t.kind == tDelim && (t.text == ">" || t.text == "+" || t.text == "~")
}

func skipSpace(toks []cssTok, i int) int {
	for i < len(toks) && toks[i].kind == tWS {
		i++
	}
	return i
}

// combinator reads the white space, '>', '+' or '~' at toks[i:] and returns
// it as it is written anew, with the index after it.
func combinator(toks []cssTok, i int) (string, int) {
	i = skipSpace(toks, i)
	if i < len(toks) && isCombinator(toks[i]) {
		return " " + toks[i].text + " ", skipSpace(toks, i+1)
	}
	return " ", i
}

// compound reads simple selectors from toks[i:] until white space, a
// combinator or the end. It reports whether one of them is a class of the
// pack. allowNot is false inside :not().
func compound(toks []cssTok, i int, allowNot bool) (string, bool, int, *cssError) {
	var b strings.Builder
	hasClass := false
	start := i
	for i < len(toks) && toks[i].kind != tWS && !isCombinator(toks[i]) {
		var (
			s    string
			next int
			err  *cssError
		)
		switch t := toks[i]; {
		case t.kind == tDelim && t.text == ".":
			var ours bool
			s, ours, next, err = classSelector(toks, i)
			hasClass = hasClass || ours
		case t.kind == tLBracket:
			s, next, err = bracketSelector(toks, i)
		case t.kind == tColon:
			s, next, err = pseudoClass(toks, i, allowNot)
		default:
			err = cssFail(t.line, "%q is not allowed in a selector; name the pack's classes (.t-...) and the slime's hooks", t.text)
		}
		if err != nil {
			return "", false, 0, err
		}
		b.WriteString(s)
		i = next
	}
	if i == start {
		return "", false, 0, cssFail(toks[min(i, len(toks)-1)].line, "an empty part in a selector")
	}
	return b.String(), hasClass, i, nil
}

// classSelector reads the "." and name at toks[i:] and reports whether the
// class is the pack's own.
func classSelector(toks []cssTok, i int) (string, bool, int, *cssError) {
	t := toks[i]
	if i+1 >= len(toks) || toks[i+1].kind != tIdent {
		return "", false, 0, cssFail(t.line, "a '.' must be followed by a class name")
	}
	c := toks[i+1].text
	ours := classRe.MatchString(c)
	if !ours && !hookClasses[c] {
		return "", false, 0, cssFail(t.line, "the class .%s is neither the pack's (t-...) nor one of the slime's hooks", c)
	}
	return "." + c, ours, i + 2, nil
}

// bracketSelector reads the [ ... ] at toks[i:].
func bracketSelector(toks []cssTok, i int) (string, int, *cssError) {
	t := toks[i]
	end := i + 1
	for end < len(toks) && toks[end].kind != tRBracket {
		end++
	}
	if end >= len(toks) {
		return "", 0, cssFail(t.line, "a [ is not closed")
	}
	s, err := attrSelector(toks[i+1:end], t.line)
	return s, end + 1, err
}

// pseudoClass reads the ":" and what follows it at toks[i:].
func pseudoClass(toks []cssTok, i int, allowNot bool) (string, int, *cssError) {
	t := toks[i]
	if i+1 >= len(toks) {
		return "", 0, cssFail(t.line, "a ':' must be followed by a pseudo-class")
	}
	pt := toks[i+1]
	switch {
	case pt.kind == tIdent && (pt.text == "first-child" || pt.text == "last-child" || pt.text == "root"):
		return ":" + pt.text, i + 2, nil
	case pt.kind == tFunc && (pt.text == "nth-child" || pt.text == "not"):
		end := closing(toks, i+1)
		if end < 0 {
			return "", 0, cssFail(pt.line, ":%s( is not closed", pt.text)
		}
		inner := trimWS(toks[i+2 : end])
		var s string
		var err *cssError
		switch {
		case pt.text == "nth-child":
			s, err = nthChild(inner, pt.line)
		case !allowNot:
			err = cssFail(pt.line, ":not() cannot hold another :not()")
		default:
			s, err = notList(inner, pt.line)
		}
		return s, end + 1, err
	}
	return "", 0, cssFail(t.line, "the pseudo-class :%s is not allowed (allowed: :root, :not(), :first-child, :last-child, :nth-child())", pt.text)
}

func nthChild(inner []cssTok, line int) (string, *cssError) {
	arg := strings.ReplaceAll(tokText(inner), " ", "")
	if !nthRe.MatchString(arg) {
		return "", cssFail(line, ":nth-child() takes odd, even or a formula like 2n+1")
	}
	return ":nth-child(" + arg + ")", nil
}

// notList checks the simple selectors :not() holds.
func notList(inner []cssTok, line int) (string, *cssError) {
	var list []string
	for _, part := range splitTop(inner) {
		part = trimWS(part)
		if len(part) == 0 {
			return "", cssFail(line, "an empty part in a selector")
		}
		s, _, next, err := compound(part, 0, false)
		if err != nil {
			return "", err
		}
		if next != len(part) || s == "" {
			return "", cssFail(line, ":not() may only hold simple selectors, without combinators")
		}
		list = append(list, s)
	}
	return ":not(" + strings.Join(list, ", ") + ")", nil
}

// attrSelector checks what stands between [ and ].
func attrSelector(inner []cssTok, line int) (string, *cssError) {
	var toks []cssTok
	for _, t := range inner {
		if t.kind != tWS {
			toks = append(toks, t)
		}
	}
	if len(toks) == 0 || toks[0].kind != tIdent {
		return "", cssFail(line, "an attribute selector needs a name")
	}
	name := toks[0].text
	isSwitch := switchAttrRe.MatchString(name)
	if !hookAttrs[name] && !isSwitch {
		return "", cssFail(line, "the attribute [%s] is not one of the slime's hooks", name)
	}
	if len(toks) == 1 {
		return "[" + name + "]", nil
	}
	if !isEquals(toks) {
		return "", cssFail(line, "an attribute selector is [name] or [name=\"value\"]")
	}
	v := toks[2].text
	badSwitch := isSwitch && v != "on" && v != "off"
	badTheme := name == "data-theme" && !themeValues[v]
	if !attrValueRe.MatchString(v) || badSwitch || badTheme {
		return "", cssFail(line, "the value %q of [%s] is not allowed", short(v), name)
	}
	return "[" + name + `="` + v + `"]`, nil
}

// isEquals reports whether the tokens read name=value or name="value".
func isEquals(toks []cssTok) bool {
	return len(toks) == 3 && toks[1].kind == tDelim && toks[1].text == "=" &&
		(toks[2].kind == tString || toks[2].kind == tIdent)
}

func tokText(toks []cssTok) string {
	var b strings.Builder
	for _, t := range toks {
		switch t.kind {
		case tFunc:
			b.WriteString(t.text + "(")
		case tAt:
			b.WriteString("@" + t.text)
		case tHash:
			b.WriteString("#" + t.text)
		case tString:
			b.WriteString(`"` + t.text + `"`)
		default:
			b.WriteString(t.text)
		}
	}
	return b.String()
}
