package stacks

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// A small reader for the YAML a compose file uses: block maps and lists,
// flow lists and maps on one line, quoted and plain scalars, block scalars
// (| and >), comments, anchors, aliases and merge keys. Everything is only
// read and turned into map[string]any, []any and string (nil for an empty
// value); tags are ignored. It never executes or fetches anything.

const (
	maxYAMLDepth   = 40
	maxYAMLAliases = 2000
	maxYAMLItems   = 100000
)

type yamlReader struct {
	lines   []string
	i       int
	anchors map[string]any
	aliases int
	items   int
}

// parseYAML reads one document.
func parseYAML(text string) (v any, err error) {
	defer func() {
		if r := recover(); r != nil {
			if e, ok := r.(yamlError); ok {
				v, err = nil, errors.New(string(e))
				return
			}
			panic(r)
		}
	}()
	text = strings.TrimPrefix(text, "\xef\xbb\xbf")
	text = strings.ReplaceAll(text, "\r\n", "\n")
	p := &yamlReader{lines: strings.Split(text, "\n"), anchors: map[string]any{}}
	if _, _, ok := p.peek(); !ok {
		return nil, nil
	}
	v = p.block(0, 0)
	if _, _, ok := p.peek(); ok {
		p.fail("unexpected content")
	}
	return v, nil
}

type yamlError string

func (p *yamlReader) fail(format string, a ...any) {
	panic(yamlError(fmt.Sprintf("line %d: %s", p.i+1, fmt.Sprintf(format, a...))))
}

// count notes one more entry of a list or map (block or flow) and fails
// when a document has more than maxYAMLItems of them.
func (p *yamlReader) count() {
	p.items++
	if p.items > maxYAMLItems {
		p.fail("too many items (more than %d)", maxYAMLItems)
	}
}

// peek returns the next meaningful line: its indentation and its text
// without the comment; blank lines, comment lines and document markers
// are skipped.
func (p *yamlReader) peek() (indent int, text string, ok bool) {
	for p.i < len(p.lines) {
		raw := p.lines[p.i]
		t := strings.TrimLeft(raw, " ")
		if strings.HasPrefix(t, "\t") {
			p.fail("tabs cannot indent")
		}
		t = stripComment(strings.TrimRight(t, " \t"))
		if t == "" || t == "---" || t == "..." || strings.HasPrefix(t, "%") && p.i == 0 {
			p.i++
			continue
		}
		return len(raw) - len(strings.TrimLeft(raw, " ")), t, true
	}
	return 0, "", false
}

// stripComment removes a trailing " # comment" outside quotes.
func stripComment(s string) string {
	var q byte
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case q != 0:
			if c == '\\' && q == '"' {
				i++
			} else if c == q {
				q = 0
			}
		case c == '"' || c == '\'':
			if i == 0 || strings.ContainsRune(" \t[{,:-", rune(s[i-1])) {
				q = c
			}
		case c == '#' && (i == 0 || s[i-1] == ' ' || s[i-1] == '\t'):
			return strings.TrimRight(s[:i], " \t")
		}
	}
	return s
}

// block reads the node that starts at the next meaningful line, which is
// indented at least min.
func (p *yamlReader) block(min, depth int) any {
	if depth > maxYAMLDepth {
		p.fail("nested too deeply")
	}
	indent, text, ok := p.peek()
	if !ok || indent < min {
		return nil
	}
	if isItem(text) {
		return p.seq(indent, depth)
	}
	if _, _, isKey := splitKey(text); isKey {
		return p.mapping(indent, depth)
	}
	p.i++
	return p.value(text, indent, depth)
}

func (p *yamlReader) seq(indent, depth int) any {
	out := []any{}
	for {
		in, text, ok := p.peek()
		if !ok || in != indent || !isItem(text) {
			if ok && in > indent {
				p.fail("bad indentation")
			}
			return out
		}
		p.count()
		rest := strings.TrimLeft(strings.TrimPrefix(text, "-"), " ")
		if rest == "" {
			p.i++
			// The item is on the following lines, indented deeper.
			if in2, _, ok2 := p.peek(); ok2 && in2 > indent {
				out = append(out, p.block(in2, depth+1))
			} else {
				out = append(out, nil)
			}
			continue
		}
		// "- key: value" and "- - x": the rest of the line becomes a line
		// of its own, indented past the dash.
		off := len(text) - len(rest)
		p.lines[p.i] = strings.Repeat(" ", indent+off) + rest
		out = append(out, p.block(indent+off, depth+1))
	}
}

func (p *yamlReader) mapping(indent, depth int) any {
	out := map[string]any{}
	var merges []any
	for {
		in, text, ok := p.peek()
		if !ok || in != indent {
			if ok && in > indent {
				p.fail("bad indentation")
			}
			break
		}
		key, rest, isKey := splitKey(text)
		if !isKey {
			p.fail("expected a key")
		}
		p.count()
		p.i++
		val := p.entry(rest, indent, depth)
		if key == "<<" {
			merges = append(merges, val)
			continue
		}
		out[key] = val
	}
	p.merge(out, merges)
	return out
}

// entry reads the value of the key on the line just passed, rest being what
// follows the key on it.
func (p *yamlReader) entry(rest string, indent, depth int) any {
	if rest != "" {
		return p.value(rest, indent, depth)
	}
	// A nested block, or a list at the same indentation, or nothing.
	if in2, t2, ok2 := p.peek(); ok2 && (in2 > indent || in2 == indent && isItem(t2)) {
		return p.block(in2, depth+1)
	}
	return nil
}

// merge adds what the "<<" keys of a map name, without replacing its own.
func (p *yamlReader) merge(into map[string]any, merges []any) {
	for _, m := range merges {
		from, ok := m.([]any)
		if !ok {
			from = []any{m}
		}
		for _, f := range from {
			fm, _ := f.(map[string]any)
			for k, v := range fm {
				p.count()
				if _, set := into[k]; !set {
					into[k] = v
				}
			}
		}
	}
}

// isItem tells whether a line is an entry of a block list.
func isItem(text string) bool { return text == "-" || strings.HasPrefix(text, "- ") }

// value reads what follows "key:" or stands alone on a line: anchors,
// aliases, tags, block scalars, flow collections and plain or quoted
// scalars. parent is the indentation of the line it sits on.
func (p *yamlReader) value(s string, parent, depth int) any {
	anchor, s := properties(strings.TrimSpace(s))
	v := p.node(s, anchor != "", parent, depth)
	if anchor != "" {
		p.anchors[anchor] = v
	}
	return v
}

// properties takes the anchors and tags off the front of a value; of the
// anchors the last counts.
func properties(s string) (anchor, rest string) {
	for s != "" && (s[0] == '&' || s[0] == '!') {
		word := s
		if end := strings.IndexAny(s, " \t"); end < 0 {
			s = ""
		} else {
			word, s = s[:end], strings.TrimSpace(s[end:])
		}
		if word[0] == '&' {
			anchor = word[1:]
		}
	}
	return anchor, s
}

// node reads a value without its properties.
func (p *yamlReader) node(s string, anchored bool, parent, depth int) any {
	switch {
	case s == "" && anchored:
		if in2, _, ok := p.peek(); ok && in2 > parent {
			return p.block(in2, depth+1)
		}
		return nil
	case s == "":
		return nil
	case s[0] == '*':
		return p.alias(strings.TrimSpace(s[1:]))
	case s[0] == '|' || s[0] == '>':
		return p.blockScalar(s, parent)
	case s[0] == '[' || s[0] == '{':
		return p.flow(s)
	}
	return scalar(s)
}

// alias is what the anchor of that name stands for.
func (p *yamlReader) alias(name string) any {
	p.aliases++
	if p.aliases > maxYAMLAliases {
		p.fail("too many aliases")
	}
	v, ok := p.anchors[name]
	if !ok {
		p.fail("unknown alias %q", name)
	}
	return v
}

// blockScalar reads the lines after "|" or ">" that are indented deeper
// than parent.
func (p *yamlReader) blockScalar(head string, parent int) any {
	fold := head[0] == '>'
	var lines []string
	block := -1
	for p.i < len(p.lines) {
		raw := p.lines[p.i]
		if strings.TrimSpace(raw) == "" {
			lines = append(lines, "")
			p.i++
			continue
		}
		in := len(raw) - len(strings.TrimLeft(raw, " "))
		if in <= parent {
			break
		}
		if block < 0 {
			block = in
		}
		if in < block {
			break
		}
		lines = append(lines, raw[block:])
		p.i++
	}
	for len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	sep := "\n"
	if fold {
		sep = " "
	}
	return strings.Join(lines, sep)
}

// scalar turns a plain or quoted scalar into its text (nil for ~ and null
// written plain, and for nothing).
func scalar(s string) any {
	s = strings.TrimSpace(s)
	if s == "" || s == "~" || s == "null" {
		return nil
	}
	if len(s) >= 2 && s[0] == '"' && s[len(s)-1] == '"' {
		if u, err := strconv.Unquote(s); err == nil {
			return u
		}
		return s[1 : len(s)-1]
	}
	if len(s) >= 2 && s[0] == '\'' && s[len(s)-1] == '\'' {
		return strings.ReplaceAll(s[1:len(s)-1], "''", "'")
	}
	return s
}

// splitKey splits "key: rest" (the colon outside quotes, followed by a
// space or the end).
func splitKey(text string) (key, rest string, ok bool) {
	if text == "" || strings.IndexByte("[{*|>", text[0]) >= 0 {
		return "", "", false
	}
	colon := keyColon(text)
	if colon < 0 {
		return "", "", false
	}
	key, _ = scalar(text[:colon]).(string) // a null key is the empty one
	return key, strings.TrimSpace(text[colon+1:]), true
}

// keyColon is where the colon that ends a key stands, -1 when there is none.
func keyColon(text string) int {
	var q byte
	for i := 0; i < len(text); i++ {
		c := text[i]
		switch {
		case q != 0:
			if c == '\\' && q == '"' {
				i++
			} else if c == q {
				q = 0
			}
		case (c == '"' || c == '\'') && i == 0:
			q = c
		case c == ':' && (i+1 == len(text) || text[i+1] == ' '):
			return i
		}
	}
	return -1
}

func asMap(v any) map[string]any {
	m, _ := v.(map[string]any)
	return m
}

func asList(v any) []any {
	l, _ := v.([]any)
	return l
}

func asString(v any) string {
	s, _ := v.(string)
	return s
}
