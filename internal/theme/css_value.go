package theme

import (
	"regexp"
	"strings"
)

var (
	engineVarRe = regexp.MustCompile(`^--(?:t|m)-[A-Za-z0-9_-]{1,60}$`)

	cssProperties = map[string]bool{
		"transform": true, "transform-origin": true, "transform-box": true, "opacity": true,
		"fill": true, "fill-opacity": true, "stroke": true, "stroke-opacity": true,
		"stroke-width": true, "stroke-dasharray": true, "stroke-dashoffset": true,
		"visibility": true, "display": true,
		"animation": true, "animation-name": true, "animation-duration": true,
		"animation-timing-function": true, "animation-delay": true,
		"animation-iteration-count": true, "animation-direction": true,
		"animation-fill-mode": true, "animation-play-state": true, "animation-composition": true,
		"transition": true, "transition-property": true, "transition-duration": true,
		"transition-timing-function": true, "transition-delay": true, "transition-behavior": true,
	}
	cssFunctions = map[string]bool{
		"calc": true, "var": true, "clamp": true, "min": true, "max": true,
		"cubic-bezier": true, "steps": true, "rgb": true, "rgba": true, "hsl": true, "hsla": true,
		"translate": true, "translatex": true, "translatey": true, "rotate": true,
		"scale": true, "scalex": true, "scaley": true, "skew": true, "skewx": true, "skewy": true,
		"matrix": true,
	}
	cssUnits = map[string]bool{
		"px": true, "em": true, "rem": true, "deg": true, "rad": true, "grad": true, "turn": true,
		"s": true, "ms": true,
	}
	propertySyntaxes = map[string]bool{
		"<number>": true, "<integer>": true, "<length>": true, "<percentage>": true,
		"<length-percentage>": true, "<angle>": true, "<time>": true, "<color>": true, "*": true,
	}
)

// descriptor checks one line of an @property block.
func descriptor(name string, value []cssTok, line int, seen map[string]bool) (string, *cssError) {
	value = trimWS(value)
	if seen[name] {
		return "", cssFail(line, "@property names %s twice", name)
	}
	seen[name] = true
	switch name {
	case "syntax":
		if len(value) != 1 || value[0].kind != tString || !propertySyntaxes[value[0].text] {
			return "", cssFail(line, "@property syntax must be one of \"<number>\", \"<integer>\", \"<length>\", \"<percentage>\", \"<length-percentage>\", \"<angle>\", \"<time>\", \"<color>\" or \"*\"")
		}
		return `"` + value[0].text + `"`, nil
	case "inherits":
		if len(value) != 1 || value[0].kind != tIdent || (value[0].text != "true" && value[0].text != "false") {
			return "", cssFail(line, "@property inherits must be true or false")
		}
		return value[0].text, nil
	case "initial-value":
		return checkValue(value, "initial-value", line)
	}
	return "", cssFail(line, "@property may only say syntax, inherits and initial-value, not %s", name)
}

// declaration checks one property of a style rule or keyframe.
func declaration(name string, value []cssTok, line int) (string, *cssError) {
	if !cssProperties[name] && !varNameRe.MatchString(name) {
		return "", cssFail(line, "the property %s is not allowed (allowed: transform, transform-origin, transform-box, opacity, fill, fill-opacity, stroke, stroke-opacity, stroke-width, stroke-dasharray, stroke-dashoffset, visibility, display, the animation and transition properties, and --t-... custom properties)", name)
	}
	out, err := checkValue(value, name, line)
	if err != nil {
		return "", err
	}
	if name == "display" && out != "none" && out != "inline" {
		return "", cssFail(line, "display may only be none or inline")
	}
	return out, nil
}

func trimWS(toks []cssTok) []cssTok {
	for len(toks) > 0 && toks[0].kind == tWS {
		toks = toks[1:]
	}
	for len(toks) > 0 && toks[len(toks)-1].kind == tWS {
		toks = toks[:len(toks)-1]
	}
	return toks
}

// checkValue checks a value against the allowlist and writes it anew,
// with white space folded.
func checkValue(toks []cssTok, prop string, line int) (string, *cssError) {
	toks = trimWS(toks)
	if len(toks) == 0 {
		return "", cssFail(line, "%s has no value", prop)
	}
	var b strings.Builder
	if err := writeValue(&b, toks, prop); err != nil {
		return "", err
	}
	return b.String(), nil
}

func writeValue(b *strings.Builder, toks []cssTok, prop string) *cssError {
	for i := 0; i < len(toks); i++ {
		t := toks[i]
		if t.kind != tFunc && t.kind != tLParen {
			if err := writeToken(b, t, prop); err != nil {
				return err
			}
			continue
		}
		end := closing(toks, i)
		if end < 0 {
			return cssFail(t.line, "%s: a ( is not closed", prop)
		}
		if err := writeGroup(b, t, toks[i+1:end], prop); err != nil {
			return err
		}
		i = end
	}
	return nil
}

// writeToken writes a token of a value that opens no parenthesis.
func writeToken(b *strings.Builder, t cssTok, prop string) *cssError {
	switch t.kind {
	case tWS:
		b.WriteByte(' ')
	case tIdent:
		low := strings.ToLower(t.text)
		if strings.Contains(low, "expression") || strings.Contains(low, "javascript") {
			return cssFail(t.line, "%s: %q is not allowed", prop, t.text)
		}
		b.WriteString(t.text)
	case tNumber, tPercent:
		b.WriteString(t.text)
	case tDim:
		if !cssUnits[strings.ToLower(t.unit)] {
			return cssFail(t.line, "%s: the unit of %q is not allowed (px, em, rem, deg, rad, grad, turn, s, ms)", prop, t.text)
		}
		b.WriteString(t.text)
	case tHash:
		if !hexColorRe.MatchString("#" + t.text) {
			return cssFail(t.line, "%s: #%s is not a colour like #4fd1c5", prop, t.text)
		}
		b.WriteString("#" + t.text)
	case tComma:
		b.WriteByte(',')
	case tDelim:
		switch t.text {
		case "/", "+", "-", "*":
			b.WriteString(t.text)
		default:
			return cssFail(t.line, "%s: the character %q is not allowed in a value", prop, t.text)
		}
	default:
		return cssFail(t.line, "%s: %q is not allowed in a value", prop, t.text)
	}
	return nil
}

// writeGroup writes a function call or a parenthesis with what it holds.
func writeGroup(b *strings.Builder, open cssTok, inner []cssTok, prop string) *cssError {
	if open.kind == tFunc {
		fn := strings.ToLower(open.text)
		if !cssFunctions[fn] {
			return cssFail(open.line, "%s: the function %s() is not allowed", prop, open.text)
		}
		if fn == "var" && !allowedVar(trimWS(inner)) {
			return cssFail(open.line, "%s: var() may only use --t-..., --m-..., --project or one of the page's colour tokens (%s)", prop, strings.Join(PageTokens, ", "))
		}
		b.WriteString(open.text + "(")
	} else {
		b.WriteByte('(')
	}
	if err := writeValue(b, trimWS(inner), prop); err != nil {
		return err
	}
	b.WriteByte(')')
	return nil
}

// allowedVar reports whether the arguments of var() start with a property a
// pack may read.
func allowedVar(args []cssTok) bool {
	if len(args) == 0 || args[0].kind != tIdent {
		return false
	}
	name := args[0].text
	return engineVarRe.MatchString(name) || name == "--project" || IsPageToken(name)
}

// closing finds the parenthesis closing the one opened at toks[i].
func closing(toks []cssTok, i int) int {
	depth := 0
	for j := i; j < len(toks); j++ {
		switch toks[j].kind {
		case tFunc, tLParen:
			depth++
		case tRParen:
			depth--
			if depth == 0 {
				return j
			}
		}
	}
	return -1
}
