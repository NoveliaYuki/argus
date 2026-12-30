package stacks

import (
	"fmt"
	"sort"
	"strings"
)

// The flow collections of the YAML reader: [a, b] and {a: b}, on one line or
// over several.

// flow reads a flow collection ([a, b] or {a: b}); it may continue on the
// following lines until its brackets close.
func (p *yamlReader) flow(s string) any {
	line0 := p.i
	var text strings.Builder
	text.WriteString(s)
	starts := []int{0}
	var open bracketScan
	open.feed(s)
	for open.d > 0 && p.i < len(p.lines) {
		more := " " + strings.TrimSpace(stripComment(p.lines[p.i]))
		starts = append(starts, text.Len()+1)
		text.WriteString(more)
		open.feed(more)
		p.i++
	}
	if open.d != 0 {
		panic(yamlError(fmt.Sprintf("line %d: %s", line0, unbalanced(open.d))))
	}
	f := &flowReader{s: text.String(), p: p, line0: line0, starts: starts}
	v := f.value()
	f.space()
	if f.pos < len(f.s) {
		f.fail("unexpected text after a flow collection")
	}
	return v
}

// unbalanced words the error for d brackets left open (or, below zero,
// closed more often than they were opened).
func unbalanced(d int) string {
	if d < 0 {
		return "unexpected closing bracket after a flow collection"
	}
	return "a flow collection is not closed"
}

// bracketScan counts the brackets still open in text that is fed to it a
// piece at a time (quotes respected), so that a collection that runs over
// many lines is scanned once, not once per line.
type bracketScan struct {
	d     int  // brackets open
	q     byte // the quote that is open, if any
	carry int  // characters of the next piece an escape has already used
}

func (b *bracketScan) feed(s string) {
	i := b.carry
	b.carry = 0
	for ; i < len(s); i++ {
		c := s[i]
		switch {
		case b.q != 0:
			if c == '\\' && b.q == '"' {
				i++
			} else if c == b.q {
				b.q = 0
			}
		case c == '"' || c == '\'':
			b.q = c
		case c == '[' || c == '{':
			b.d++
		case c == ']' || c == '}':
			b.d--
		}
	}
	if i > len(s) {
		b.carry = i - len(s)
	}
}

type flowReader struct {
	s      string
	pos    int
	p      *yamlReader
	lvl    int
	line0  int   // the line (1-based) the collection starts on
	starts []int // where each line of s begins in s
}

// lineAt is the line (1-based) of the document that holds position pos of
// the collection's text, which may run over several lines.
func (f *flowReader) lineAt(pos int) int {
	i := sort.Search(len(f.starts), func(i int) bool { return f.starts[i] > pos })
	return f.line0 + i - 1
}

// opened says where a collection that went wrong began (the position
// open), when that is not the line of the error.
func (f *flowReader) opened(open int) string {
	if line := f.lineAt(open); line != f.lineAt(f.pos) {
		return fmt.Sprintf(" (opened on line %d)", line)
	}
	return ""
}

func (f *flowReader) fail(format string, a ...any) {
	panic(yamlError(fmt.Sprintf("line %d: %s", f.lineAt(f.pos), fmt.Sprintf(format, a...))))
}

// progressed fails when a turn of a loop did not move the reader forward,
// so that no input can make a loop spin without end.
func (f *flowReader) progressed(start int) {
	if f.pos <= start {
		f.fail("cannot read the flow collection here")
	}
}

func (f *flowReader) space() {
	for f.pos < len(f.s) && (f.s[f.pos] == ' ' || f.s[f.pos] == '\t') {
		f.pos++
	}
}

func (f *flowReader) value() any {
	f.lvl++
	defer func() { f.lvl-- }()
	if f.lvl > maxYAMLDepth {
		f.p.fail("nested too deeply")
	}
	f.space()
	if f.pos >= len(f.s) {
		return nil
	}
	switch f.s[f.pos] {
	case '[':
		return f.list()
	case '{':
		return f.mapping()
	}
	return scalar(f.token(",]}"))
}

// list reads a flow list from its opening bracket.
func (f *flowReader) list() any {
	open := f.pos
	f.pos++
	out := []any{}
	for !f.closed(open, "list", ']', '}') {
		f.p.count()
		start := f.pos
		out = append(out, f.value())
		f.comma()
		f.progressed(start)
	}
	return out
}

// mapping reads a flow map from its opening brace.
func (f *flowReader) mapping() any {
	open := f.pos
	f.pos++
	out := map[string]any{}
	for !f.closed(open, "map", '}', ']') {
		f.p.count()
		start := f.pos
		k := f.token(":,}")
		f.space()
		var v any
		if f.pos < len(f.s) && f.s[f.pos] == ':' {
			f.pos++
			v = f.value()
		}
		out[fmt.Sprint(scalar(k))] = v
		f.comma()
		f.progressed(start)
	}
	return out
}

// closed reads the bracket that ends the collection opened at open, when it
// comes next; the end of the text and the bracket of the other kind fail.
func (f *flowReader) closed(open int, kind string, end, other byte) bool {
	f.space()
	if f.pos >= len(f.s) {
		f.fail("a flow %s is not closed%s", kind, f.opened(open))
	}
	switch f.s[f.pos] {
	case end:
		f.pos++
		return true
	case other:
		f.fail("a flow %s is closed by %c instead of %c%s", kind, other, end, f.opened(open))
	}
	return false
}

// comma passes the comma after an entry, if there is one.
func (f *flowReader) comma() {
	f.space()
	if f.pos < len(f.s) && f.s[f.pos] == ',' {
		f.pos++
	}
}

// token reads a scalar up to one of the stop characters (quotes respected).
func (f *flowReader) token(stops string) string {
	f.space()
	start := f.pos
	var q byte
	for ; f.pos < len(f.s); f.pos++ {
		c := f.s[f.pos]
		if q != 0 {
			if c == '\\' && q == '"' {
				f.pos++
			} else if c == q {
				q = 0
			}
		} else if (c == '"' || c == '\'') && f.pos == start {
			q = c
		} else if f.stopsHere(stops) {
			break
		}
	}
	if f.pos > len(f.s) {
		f.pos = len(f.s)
	}
	return strings.TrimSpace(f.s[start:f.pos])
}

// stopsHere tells whether the character at the reader ends a plain scalar:
// one of stops, a colon only before a space, a comma, a brace or the end.
func (f *flowReader) stopsHere(stops string) bool {
	c := f.s[f.pos]
	if strings.IndexByte(stops, c) < 0 {
		return false
	}
	return c != ':' || f.pos+1 >= len(f.s) || strings.IndexByte(" ,}", f.s[f.pos+1]) >= 0
}
