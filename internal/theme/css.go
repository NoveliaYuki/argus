package theme

import (
	"regexp"
	"strconv"
	"strings"
)

// The stylesheet is tokenized, parsed into rules and checked against
// allowlists; what is served is written anew from the checked rules.

var reducedMotion = map[string]string{
	"(prefers-reduced-motion:reduce)":        "(prefers-reduced-motion: reduce)",
	"(prefers-reduced-motion:no-preference)": "(prefers-reduced-motion: no-preference)",
}

type cssParser struct {
	toks []cssTok
	i    int
	out  strings.Builder
}

// sanitizeCSS checks the stylesheet and returns it written anew from the
// checked rules.
func sanitizeCSS(name string, data []byte) ([]byte, Problems) {
	src := strings.TrimPrefix(string(data), string(bom))
	toks, err := tokenizeCSS(src)
	if err == nil {
		p := &cssParser{toks: toks}
		err = p.rules(false)
		if err == nil {
			return []byte(p.out.String()), nil
		}
	}
	return nil, Problems{{File: name, Line: err.line, Message: err.msg}}
}

func (p *cssParser) eof() bool { return p.i >= len(p.toks) }

func (p *cssParser) peek() cssTok {
	if p.eof() {
		return cssTok{kind: -1}
	}
	return p.toks[p.i]
}

func (p *cssParser) lastLine() int {
	if len(p.toks) == 0 {
		return 1
	}
	if p.i < len(p.toks) {
		return p.toks[p.i].line
	}
	return p.toks[len(p.toks)-1].line
}

func (p *cssParser) skipWS() {
	for !p.eof() && p.toks[p.i].kind == tWS {
		p.i++
	}
}

// until collects the tokens up to (not including) the next token of kind
// stop at the top level of parentheses and brackets, and steps over it.
// Braces and semicolons in between are an error.
func (p *cssParser) until(stop tokKind, what string) ([]cssTok, *cssError) {
	start := p.i
	depth := 0
	for !p.eof() {
		t := p.toks[p.i]
		switch t.kind {
		case tFunc, tLParen, tLBracket:
			depth++
		case tRParen, tRBracket:
			depth--
		}
		if t.kind == stop && depth <= 0 {
			p.i++
			return p.toks[start : p.i-1], nil
		}
		if t.kind == tLBrace || t.kind == tRBrace || t.kind == tSemi {
			return nil, cssFail(t.line, "unexpected %q in %s", t.text, what)
		}
		p.i++
	}
	return nil, cssFail(p.lastLine(), "the stylesheet ends inside %s", what)
}

// rules parses rules until the end (or a closing brace inside @media).
func (p *cssParser) rules(inMedia bool) *cssError {
	for {
		p.skipWS()
		if p.eof() {
			if inMedia {
				return cssFail(p.lastLine(), "an @media block is not closed with }")
			}
			return nil
		}
		t := p.peek()
		switch {
		case t.kind == tRBrace && inMedia:
			p.i++
			return nil
		case t.kind == tRBrace:
			return cssFail(t.line, "a } without its {")
		case t.kind == tAt:
			if inMedia {
				return cssFail(t.line, "only style rules are allowed inside @media")
			}
			if err := p.atRule(); err != nil {
				return err
			}
		default:
			if err := p.styleRule(inMedia); err != nil {
				return err
			}
		}
	}
}

func (p *cssParser) atRule() *cssError {
	t := p.peek()
	p.i++
	switch strings.ToLower(t.text) {
	case "keyframes":
		return p.keyframesRule(t.line)
	case "property":
		return p.propertyRule(t.line)
	case "media":
		return p.mediaRule(t.line)
	case "import":
		return cssFail(t.line, "@import is not allowed; a pack has one stylesheet")
	}
	return cssFail(t.line, "@%s is not allowed (allowed: @keyframes t-..., @property --t-..., @media (prefers-reduced-motion: ...))", t.text)
}

// ruleName reads the name of an @keyframes or @property rule, which must
// match pattern, and the { of its block.
func (p *cssParser) ruleName(line int, rule string, pattern *regexp.Regexp, need string) (cssTok, *cssError) {
	p.skipWS()
	name := p.peek()
	if name.kind != tIdent || !pattern.MatchString(name.text) {
		return name, cssFail(line, "@%s needs %s", rule, need)
	}
	p.i++
	p.skipWS()
	if p.peek().kind != tLBrace {
		return name, cssFail(line, "@%s %s needs a { block }", rule, name.text)
	}
	p.i++
	return name, nil
}

func (p *cssParser) keyframesRule(line int) *cssError {
	name, err := p.ruleName(line, "keyframes", classRe, "a name of the pack, starting with \"t-\"")
	if err != nil {
		return err
	}
	p.out.WriteString("@keyframes " + name.text + " {\n")
	for {
		p.skipWS()
		if p.eof() {
			return cssFail(p.lastLine(), "@keyframes %s is not closed with }", name.text)
		}
		if p.peek().kind == tRBrace {
			p.i++
			break
		}
		if err := p.keyframe(name.line); err != nil {
			return err
		}
	}
	p.out.WriteString("}\n")
	return nil
}

// keyframe reads one selector and block of @keyframes; line is the rule's.
func (p *cssParser) keyframe(line int) *cssError {
	sel, err := p.until(tLBrace, "a keyframe selector")
	if err != nil {
		return err
	}
	s, err := keyframeSelector(sel, line)
	if err != nil {
		return err
	}
	p.out.WriteString("  " + s + " {")
	if err := p.declarations(false); err != nil {
		return err
	}
	p.out.WriteString(" }\n")
	return nil
}

func (p *cssParser) propertyRule(line int) *cssError {
	name, err := p.ruleName(line, "property", varNameRe, "a custom property of the pack, starting with \"--t-\"")
	if err != nil {
		return err
	}
	p.out.WriteString("@property " + name.text + " {")
	if err := p.declarations(true); err != nil {
		return err
	}
	p.out.WriteString(" }\n")
	return nil
}

func (p *cssParser) mediaRule(line int) *cssError {
	prelude, err := p.until(tLBrace, "an @media rule")
	if err != nil {
		return err
	}
	var b strings.Builder
	for _, t := range prelude {
		if t.kind != tWS {
			b.WriteString(strings.ToLower(t.text))
			if t.kind == tFunc {
				b.WriteString("(")
			}
		}
	}
	query, ok := reducedMotion[b.String()]
	if !ok {
		return cssFail(line, "@media may only ask (prefers-reduced-motion: reduce) or (prefers-reduced-motion: no-preference)")
	}
	p.out.WriteString("@media " + query + " {\n")
	if err := p.rules(true); err != nil {
		return err
	}
	p.out.WriteString("}\n")
	return nil
}

// keyframeSelector checks a list of from, to and percentages.
func keyframeSelector(toks []cssTok, line int) (string, *cssError) {
	var parts []string
	cur := ""
	for _, t := range toks {
		switch t.kind {
		case tWS:
		case tComma:
			if cur == "" {
				return "", cssFail(t.line, "an empty keyframe selector")
			}
			parts, cur = append(parts, cur), ""
		case tIdent:
			low := strings.ToLower(t.text)
			if cur != "" || (low != "from" && low != "to") {
				return "", cssFail(t.line, "a keyframe selector is from, to or a percentage, not %q", t.text)
			}
			cur = low
		case tPercent:
			f, err := strconv.ParseFloat(strings.TrimSuffix(t.text, "%"), 64)
			if cur != "" || err != nil || f < 0 || f > 100 {
				return "", cssFail(t.line, "a keyframe percentage is from 0%% to 100%%, not %q", t.text)
			}
			cur = t.text
		default:
			return "", cssFail(t.line, "a keyframe selector is from, to or a percentage, not %q", t.text)
		}
	}
	if cur == "" {
		return "", cssFail(line, "an empty keyframe selector")
	}
	return strings.Join(append(parts, cur), ", "), nil
}

func (p *cssParser) styleRule(inMedia bool) *cssError {
	line := p.peek().line
	sel, err := p.until(tLBrace, "a selector")
	if err != nil {
		return err
	}
	s, err := selectorList(sel, line)
	if err != nil {
		return err
	}
	if inMedia {
		p.out.WriteString("  ")
	}
	p.out.WriteString(s + " {")
	if err := p.declarations(false); err != nil {
		return err
	}
	p.out.WriteString(" }\n")
	return nil
}

// declarations parses a { block } of declarations (the { is already
// read); descriptors are those of @property.
func (p *cssParser) declarations(descriptors bool) *cssError {
	seen := map[string]bool{}
	for {
		p.skipWS()
		if p.eof() {
			return p.unclosedBlock()
		}
		t := p.peek()
		switch t.kind {
		case tRBrace:
			p.i++
			if descriptors && (!seen["syntax"] || !seen["inherits"]) {
				return cssFail(t.line, "@property needs syntax and inherits")
			}
			return nil
		case tSemi:
			p.i++
		case tIdent:
			if err := p.oneDeclaration(descriptors, seen); err != nil {
				return err
			}
		default:
			return cssFail(t.line, "expected a property name, not %q", t.text)
		}
	}
}

func (p *cssParser) unclosedBlock() *cssError {
	return cssFail(p.lastLine(), "a { block } is not closed with }")
}

// oneDeclaration reads "name: value" and writes it once it is checked.
func (p *cssParser) oneDeclaration(descriptors bool, seen map[string]bool) *cssError {
	t := p.peek()
	p.i++
	name := t.text
	p.skipWS()
	if p.peek().kind != tColon {
		return cssFail(t.line, "%s needs a ':' and a value", name)
	}
	p.i++
	value, err := p.valueTokens(name)
	if err != nil {
		return err
	}
	var out string
	if descriptors {
		out, err = descriptor(name, value, t.line, seen)
	} else {
		out, err = declaration(name, value, t.line)
	}
	if err != nil {
		return err
	}
	p.out.WriteString(" " + name + ": " + out + ";")
	return nil
}

// valueTokens collects a value up to the ; or } that ends it.
func (p *cssParser) valueTokens(name string) ([]cssTok, *cssError) {
	start := p.i
	depth := 0
	for !p.eof() {
		k := p.toks[p.i].kind
		if k == tFunc || k == tLParen || k == tLBracket {
			depth++
		} else if k == tRParen || k == tRBracket {
			depth--
		}
		if depth <= 0 && (k == tSemi || k == tRBrace) {
			break
		}
		if k == tLBrace {
			return nil, cssFail(p.toks[p.i].line, "a { inside the value of %s (nested rules are not allowed)", name)
		}
		p.i++
	}
	if p.eof() {
		return nil, p.unclosedBlock()
	}
	return p.toks[start:p.i], nil
}
