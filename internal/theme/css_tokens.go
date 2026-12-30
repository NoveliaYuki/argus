package theme

import (
	"fmt"
	"strings"
)

type tokKind int

const (
	tIdent   tokKind = iota
	tFunc            // name( ; text is the name
	tAt              // @name ; text is the name
	tHash            // #name ; text is the name
	tString          // text is the content without quotes
	tNumber          // text as written
	tPercent         // text as written, with %
	tDim             // text as written, unit in unit
	tWS              // a run of white space
	tColon
	tSemi
	tComma
	tLBrace
	tRBrace
	tLParen
	tRParen
	tLBracket
	tRBracket
	tDelim // any other single character, in text
)

// punctuation are the characters that are a kind of token by themselves.
var punctuation = map[byte]tokKind{
	':': tColon, ';': tSemi, ',': tComma, '{': tLBrace, '}': tRBrace,
	'(': tLParen, ')': tRParen, '[': tLBracket, ']': tRBracket,
}

type cssTok struct {
	kind tokKind
	text string
	unit string
	line int
}

// cssError is a problem at a line of the stylesheet.
type cssError struct {
	line int
	msg  string
}

// Error is the message without the line, which Problem carries by itself.
func (e *cssError) Error() string { return e.msg }

func cssFail(line int, format string, args ...any) *cssError {
	return &cssError{line: line, msg: fmt.Sprintf(format, args...)}
}

func isNameStart(c byte) bool {
	return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c == '_'
}

func isNameChar(c byte) bool {
	return isNameStart(c) || c >= '0' && c <= '9' || c == '-'
}

func isDigit(c byte) bool { return c >= '0' && c <= '9' }

func isSpace(c byte) bool { return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f' }

// refusedChar says why a character may not stand outside comments and
// strings; "" when it may.
func refusedChar(c byte) string {
	switch {
	case c == '\\':
		return "escapes (\\) are not allowed in the stylesheet"
	case c >= 0x80:
		return "only plain ASCII characters are allowed outside comments"
	case c < 0x20 || c == 0x7f:
		return "control characters are not allowed in the stylesheet"
	case c == '<':
		return "the character < is not allowed in the stylesheet"
	case c == '!':
		return "!important (and any '!') is not allowed in the stylesheet"
	}
	return ""
}

// cssScanner reads a stylesheet into tokens, with one method for each kind.
type cssScanner struct {
	src  string
	i    int
	line int
	toks []cssTok
}

// tokenizeCSS splits the stylesheet into tokens. Comments are left out.
// Escapes, '<' outside strings, '!' (as in !important) and characters
// outside ASCII are refused here.
func tokenizeCSS(src string) ([]cssTok, *cssError) {
	s := &cssScanner{src: src, line: 1}
	for s.i < len(s.src) {
		if err := s.next(); err != nil {
			return nil, err
		}
	}
	return s.toks, nil
}

func (s *cssScanner) next() *cssError {
	c := s.src[s.i]
	switch {
	case c == '/' && s.at(s.i+1) == '*':
		return s.comment()
	case isSpace(c):
		s.space()
	case refusedChar(c) != "":
		return cssFail(s.line, "%s", refusedChar(c))
	case c == '"' || c == '\'':
		return s.quoted()
	case s.numberAt(s.i):
		s.number()
	case s.identAt(s.i):
		s.ident()
	case c == '@' && s.identAt(s.i+1):
		s.prefixed(tAt)
	case c == '#' && isNameChar(s.at(s.i+1)):
		s.prefixed(tHash)
	default:
		s.punctuation()
	}
	return nil
}

// at is the byte at j, 0 past the end.
func (s *cssScanner) at(j int) byte {
	if j < len(s.src) {
		return s.src[j]
	}
	return 0
}

func (s *cssScanner) identAt(j int) bool {
	c, after := s.at(j), s.at(j+1)
	return isNameStart(c) || c == '-' && (isNameStart(after) || after == '-')
}

func (s *cssScanner) numberAt(j int) bool {
	if c := s.at(j); c == '+' || c == '-' {
		j++
	}
	return isDigit(s.at(j)) || s.at(j) == '.' && isDigit(s.at(j+1))
}

func (s *cssScanner) nameEnd(j int) int {
	for isNameChar(s.at(j)) {
		j++
	}
	return j
}

func (s *cssScanner) digitsEnd(j int) int {
	for isDigit(s.at(j)) {
		j++
	}
	return j
}

// emit adds a token that ends before end.
func (s *cssScanner) emit(t cssTok, end int) {
	t.line = s.line
	s.toks = append(s.toks, t)
	s.i = end
}

func (s *cssScanner) comment() *cssError {
	end := strings.Index(s.src[s.i+2:], "*/")
	if end < 0 {
		return cssFail(s.line, "a comment is not closed with */")
	}
	next := s.i + 2 + end + 2
	s.line += strings.Count(s.src[s.i:next], "\n")
	s.i = next
	return nil
}

func (s *cssScanner) space() {
	j, lines := s.i, 0
	for ; isSpace(s.at(j)); j++ {
		if s.src[j] == '\n' {
			lines++
		}
	}
	s.emit(cssTok{kind: tWS, text: " "}, j)
	s.line += lines
}

func (s *cssScanner) quoted() *cssError {
	quote := s.src[s.i]
	j := s.i + 1
	for ; j < len(s.src) && s.src[j] != quote; j++ {
		if s.src[j] == '\n' || s.src[j] == '\\' {
			return cssFail(s.line, "a string must end on its line, without escapes")
		}
		if s.src[j] >= 0x80 || s.src[j] < 0x20 {
			return cssFail(s.line, "a string may only hold plain ASCII characters")
		}
	}
	if j >= len(s.src) {
		return cssFail(s.line, "a string is not closed")
	}
	s.emit(cssTok{kind: tString, text: s.src[s.i+1 : j]}, j+1)
	return nil
}

// number reads a number, a percentage or a number with its unit.
func (s *cssScanner) number() {
	j := s.i
	if c := s.src[j]; c == '+' || c == '-' {
		j++
	}
	j = s.digitsEnd(j)
	if s.at(j) == '.' && isDigit(s.at(j+1)) {
		j = s.digitsEnd(j + 1)
	}
	j = s.exponentEnd(j)
	num := s.src[s.i:j]
	switch {
	case s.at(j) == '%':
		s.emit(cssTok{kind: tPercent, text: num + "%"}, j+1)
	case s.identAt(j):
		k := s.nameEnd(j)
		s.emit(cssTok{kind: tDim, text: s.src[s.i:k], unit: s.src[j:k]}, k)
	default:
		s.emit(cssTok{kind: tNumber, text: num}, j)
	}
}

// exponentEnd steps over an exponent like e-3, if there is one at j.
func (s *cssScanner) exponentEnd(j int) int {
	if c := s.at(j); c != 'e' && c != 'E' {
		return j
	}
	k := j + 1
	if c := s.at(k); c == '+' || c == '-' {
		k++
	}
	if !isDigit(s.at(k)) {
		return j
	}
	return s.digitsEnd(k)
}

// ident reads a name, or the name and ( of a function.
func (s *cssScanner) ident() {
	j := s.nameEnd(s.i)
	if s.at(j) == '(' {
		s.emit(cssTok{kind: tFunc, text: s.src[s.i:j]}, j+1)
		return
	}
	s.emit(cssTok{kind: tIdent, text: s.src[s.i:j]}, j)
}

// prefixed reads an @name or a #name.
func (s *cssScanner) prefixed(kind tokKind) {
	j := s.nameEnd(s.i + 1)
	s.emit(cssTok{kind: kind, text: s.src[s.i+1 : j]}, j)
}

func (s *cssScanner) punctuation() {
	c := s.src[s.i]
	kind, ok := punctuation[c]
	if !ok {
		kind = tDelim
	}
	s.emit(cssTok{kind: kind, text: string(c)}, s.i+1)
}
