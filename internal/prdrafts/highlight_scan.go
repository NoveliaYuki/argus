package prdrafts

// The scanners of the highlighter, one per kind of token. Each is asked at a
// position and, when its token starts there, writes it and returns the
// position after it.

import (
	"strings"
)

// code lexes a C-like, script or data language.
func (h *highlighter) code(s string) {
	h.src = s
	h.first = firstOnLine(s)
	if h.lang.css {
		h.inBlock = insideBraces(s)
	}
	for i := 0; i < len(s); {
		if c := s[i]; c == ' ' || c == '\t' || c == '\n' {
			i++ // no token starts with a blank
			continue
		}
		i = h.token(i)
	}
	h.span("", s[h.plain:])
}

// firstOnLine marks each byte that is the first of its line that is neither a
// space nor a tab.
func firstOnLine(s string) []bool {
	first := make([]bool, len(s)+1)
	bol := true
	for k := 0; k < len(s); k++ {
		switch {
		case s[k] == '\n':
			first[k] = bol
			bol = true
		case bol && s[k] != ' ' && s[k] != '\t':
			first[k] = true
			bol = false
		}
	}
	return first
}

// insideBraces marks each byte inside "{ }" (CSS declarations).
func insideBraces(s string) []bool {
	in := make([]bool, len(s)+1)
	depth := 0
	for k := 0; k < len(s); k++ {
		switch s[k] {
		case '{':
			depth++
		case '}':
			if depth > 0 {
				depth--
			}
		}
		in[k+1] = depth > 0
	}
	return in
}

// put writes the plain text still pending, then s[i:end] in the class.
func (h *highlighter) put(class string, i, end int) int {
	h.span("", h.src[h.plain:i])
	h.span(class, h.src[i:end])
	h.plain = end
	return end
}

// token reads what starts at i and returns where to go on. The order of the
// scanners matters: a "#" or a quote inside a comment is part of it.
func (h *highlighter) token(i int) int {
	c := h.src[i]
	if end, ok := h.comment(i); ok {
		return end
	}
	if end, ok := h.quoted(i); ok {
		return end
	}
	// The next four are asked only where they can apply, for speed.
	if h.lang.keyColon && h.first[i] {
		if end, ok := h.key(i); ok {
			return end
		}
	}
	if c == '$' {
		if end, ok := h.variable(i); ok {
			return end
		}
	}
	if c == '@' {
		if end, ok := h.decorator(i); ok {
			return end
		}
	}
	if c == '.' || isDigit(c) {
		if end, ok := h.number(i); ok {
			return end
		}
	}
	if h.lang.css {
		return h.cssName(i)
	}
	return h.word(i)
}

// lineEnd is the index of the next line break from i, or the end of s.
func lineEnd(s string, i int) int {
	if e := strings.IndexByte(s[i:], '\n'); e >= 0 {
		return i + e
	}
	return len(s)
}

// endAfter is the index after the next closer from i, or the end of s.
func endAfter(s string, i int, closer string) int {
	if e := strings.Index(s[i:], closer); e >= 0 {
		return i + e + len(closer)
	}
	return len(s)
}

func (h *highlighter) comment(i int) (int, bool) {
	if h.lineCommentAt(i) {
		return h.put(plComment, i, lineEnd(h.src, i)), true
	}
	for _, bc := range h.lang.block {
		if strings.HasPrefix(h.src[i:], bc[0]) {
			return h.put(plComment, i, endAfter(h.src, i+len(bc[0]), bc[1])), true
		}
	}
	return 0, false
}

func (h *highlighter) lineCommentAt(i int) bool {
	for _, lc := range h.lang.line {
		if strings.HasPrefix(h.src[i:], lc) && (lc != "#" || h.hashStartsComment(i)) {
			return true
		}
	}
	return false
}

// hashStartsComment tells a comment's "#" from the one of "a#b" or "$#".
func (h *highlighter) hashStartsComment(i int) bool {
	if i == 0 {
		return true
	}
	before := h.src[i-1]
	if h.lang.hashIsLine && before != ' ' && before != '\t' && before != '\n' {
		return false
	}
	return !h.lang.vars || before != '$'
}

// quoted reads a string; in JSON one before ":" is a key.
func (h *highlighter) quoted(i int) (int, bool) {
	l, s := h.lang, h.src
	c := s[i]
	if l.raw != 0 && c == l.raw {
		return h.put(plString, i, endAfter(s, i+1, string(l.raw))), true
	}
	if strings.IndexByte(l.quotes, c) < 0 || c == 0 {
		return 0, false
	}
	end := h.stringEnd(s, i)
	class := plString
	if l.jsonKeys && colonFollows(s, end) {
		class = plTag
	}
	return h.put(class, i, end), true
}

func colonFollows(s string, k int) bool {
	for k < len(s) && (s[k] == ' ' || s[k] == '\t') {
		k++
	}
	return k < len(s) && s[k] == ':'
}

// stringEnd returns the index after the string that starts at s[i].
func (h *highlighter) stringEnd(s string, i int) int {
	q := s[i]
	if h.lang.triple && strings.HasPrefix(s[i:], strings.Repeat(string(q), 3)) {
		return endAfter(s, i+3, strings.Repeat(string(q), 3))
	}
	multiline := q == '`' || h.lang == langShell
	j := i + 1
	for j < len(s) {
		switch s[j] {
		case '\\':
			if q == '\'' && h.lang == langShell {
				break
			}
			j++
		case q:
			return j + 1
		case '\n':
			if !multiline {
				return j
			}
		}
		j++
	}
	return len(s)
}

// key reads a YAML, TOML or INI key or section header at the start of a line.
func (h *highlighter) key(i int) (int, bool) {
	s := h.src
	c := s[i]
	if c == '-' {
		return h.itemKey(i)
	}
	if c == '[' {
		if end := lineEnd(s, i); strings.HasSuffix(strings.TrimRight(s[i:end], " \t\r"), "]") {
			return h.put(plTag, i, end), true
		}
	}
	j := i
	for j < len(s) && s[j] != '\n' && s[j] != ':' && s[j] != '=' && s[j] != '#' && j-i < 200 {
		j++
	}
	if j < len(s) && (s[j] == ':' || s[j] == '=') && j > i {
		return h.put(plTag, i, i+len(strings.TrimRight(s[i:j], " "))), true
	}
	return 0, false
}

// itemKey reads the key of a YAML list item, "- key: value".
func (h *highlighter) itemKey(i int) (int, bool) {
	s := h.src
	if i+1 >= len(s) || s[i+1] != ' ' {
		return 0, false
	}
	j := i + 2
	k := j
	for k < len(s) && s[k] != '\n' && s[k] != ':' && k-j < 200 {
		k++
	}
	if k < len(s) && s[k] == ':' && k > j && isIdentStart(s[j]) {
		return h.put(plTag, j, k), true
	}
	return 0, false
}

// variable reads $name, ${...} and the shell's $1, $? and the like.
func (h *highlighter) variable(i int) (int, bool) {
	s := h.src
	if !h.lang.vars || i+1 >= len(s) {
		return 0, false
	}
	if s[i+1] == '{' {
		if e := strings.IndexByte(s[i:min(len(s), i+200)], '}'); e > 0 {
			return h.put(plVariable, i, i+e+1), true
		}
	}
	if end := variableEnd(s, i); end > i+1 {
		return h.put(plVariable, i, end), true
	}
	return 0, false
}

func variableEnd(s string, i int) int {
	j := i + 1
	for j < len(s) && (isIdent(s[j]) || j == i+1 && strings.IndexByte("@#?*!$0123456789", s[j]) >= 0) {
		j++
		if j == i+2 && !isIdent(s[i+1]) {
			break
		}
	}
	return j
}

func (h *highlighter) decorator(i int) (int, bool) {
	s := h.src
	if !h.lang.at || i+1 >= len(s) || !isIdentStart(s[i+1]) {
		return 0, false
	}
	j := i + 1
	for j < len(s) && (isIdent(s[j]) || s[j] == '.') {
		j++
	}
	return h.put(plEntity, i, j), true
}

func (h *highlighter) number(i int) (int, bool) {
	s := h.src
	if !numberStarts(s, i) {
		return 0, false
	}
	j := i + 1
	for j < len(s) && (isIdent(s[j]) || s[j] == '.' && j+1 < len(s) && isDigit(s[j+1])) {
		j++
	}
	if h.lang.css {
		for j < len(s) && s[j] == '%' {
			j++
		}
	}
	return h.put(plConstant, i, j), true
}

// numberStarts: a digit that is not part of a word or of a longer number, or
// the "." of a number such as ".5".
func numberStarts(s string, i int) bool {
	c := s[i]
	if isDigit(c) && (i == 0 || !isIdent(s[i-1]) && s[i-1] != '.') {
		return true
	}
	return c == '.' && i+1 < len(s) && isDigit(s[i+1]) && (i == 0 || !isIdent(s[i-1]))
}

// cssName reads an at-rule, a colour or id, a property or a selector; any
// other byte stays plain.
func (h *highlighter) cssName(i int) int {
	s := h.src
	c := s[i]
	switch {
	case c == '@':
		return h.put(plKeyword, i, cssNameEnd(s, i))
	case c == '#' && i+1 < len(s) && isIdent(s[i+1]):
		return h.put(h.cssClass(i, plEntity), i, cssNameEnd(s, i))
	case isIdentStart(c) || c == '-' && i+1 < len(s) && (isIdentStart(s[i+1]) || s[i+1] == '-'):
		return h.put(h.cssClass(i, plTag), i, cssNameEnd(s, i))
	}
	return i + 1
}

func cssNameEnd(s string, i int) int {
	j := i + 1
	for j < len(s) && (isIdent(s[j]) || s[j] == '-') {
		j++
	}
	return j
}

// cssClass is the class of a name: a constant inside a declaration, else the
// one it has in a selector.
func (h *highlighter) cssClass(i int, selector string) string {
	if h.inBlock[i] {
		return plConstant
	}
	return selector
}

// word reads an identifier or keyword; any other byte stays plain.
func (h *highlighter) word(i int) int {
	c := h.src[i]
	if !isIdentStart(c) && (c != '#' || h.lang != langC || !h.first[i]) {
		return i + 1
	}
	end := h.wordEnd(i)
	return h.put(h.wordClass(i, end), i, end)
}

func (h *highlighter) wordEnd(i int) int {
	l, s := h.lang, h.src
	j := i + 1
	for j < len(s) && (isIdent(s[j]) || l.dashKeywords && s[j] == '-' && j+1 < len(s) && isIdent(s[j+1])) {
		j++
	}
	if l == langRuby && j < len(s) && (s[j] == '?' || s[j] == '!') {
		j++
	}
	return j
}

// wordClass is the class of the word s[i:j], "" for a plain one.
func (h *highlighter) wordClass(i, j int) string {
	l, s := h.lang, h.src
	w := s[i:j]
	key := w
	if l.fold {
		key = strings.ToLower(w)
	}
	switch {
	case l.keywords[key]:
		return plKeyword
	case l.constants[key] || l.constants[w]:
		return plConstant
	case !l.noFuncCalls && parenFollows(s, j):
		return plEntity
	case l.types[key]:
		return plConstant
	case h.afterDef(s, i):
		return plEntity
	case constantCase(l, w):
		return plConstant
	case l == langShell && h.commandStart(s, i):
		return plEntity
	}
	return ""
}

func parenFollows(s string, k int) bool {
	for k < len(s) && s[k] == ' ' {
		k++
	}
	return k < len(s) && s[k] == '('
}

// constantCase: an ALL_CAPS word, which these languages use for constants.
func constantCase(l *hlLang, w string) bool {
	if l != langRust && l != langJava && l != langCSharp && l != langSwift {
		return false
	}
	return w[0] >= 'A' && w[0] <= 'Z' && len(w) > 1 && strings.ToUpper(w) == w
}

// afterDef: the word follows "func", "def", "function", "fn", "class" and
// the like, so it is a name being defined.
func (h *highlighter) afterDef(s string, i int) bool {
	j := i - 1
	for j >= 0 && s[j] == ' ' {
		j--
	}
	if j == i-1 {
		return false
	}
	k := j
	for k >= 0 && isIdent(s[k]) {
		k--
	}
	switch s[k+1 : j+1] {
	case "func", "def", "function", "fn", "class", "struct", "interface", "trait", "enum", "type", "impl", "module":
		return true
	}
	return false
}

// commandStart: the word is the first word of a shell command.
func (h *highlighter) commandStart(s string, i int) bool {
	j := i - 1
	for j >= 0 && (s[j] == ' ' || s[j] == '\t') {
		j--
	}
	if j < 0 || s[j] == '\n' || s[j] == '|' || s[j] == ';' || s[j] == '&' || s[j] == '(' {
		return true
	}
	// The "$ " prompt of a console session.
	return j >= 1 && s[j] == '$' && (j == 0 || s[j-1] == '\n')
}

// markup lexes HTML and XML: tags, attribute names, attribute values,
// comments and entities.
func (h *highlighter) markup(s string) {
	h.src = s
	for i := 0; i < len(s); {
		if c := s[i]; c != '<' && c != '&' {
			i++ // only these two start something outside a tag
			continue
		}
		i = h.markupToken(i)
	}
	h.span("", s[h.plain:])
}

func (h *highlighter) markupToken(i int) int {
	s := h.src
	switch {
	case strings.HasPrefix(s[i:], "<!--"):
		return h.put(plComment, i, endAfter(s, i+4, "-->"))
	case s[i] == '<' && i+1 < len(s) && (isIdentStart(s[i+1]) || s[i+1] == '/' || s[i+1] == '!' || s[i+1] == '?'):
		return h.tag(i)
	case s[i] == '&':
		if m := entityRe.FindString(s[i:min(len(s), i+40)]); m != "" {
			return h.put(plConstant, i, i+len(m))
		}
	}
	return i + 1
}

// tag writes a tag from its "<" to its ">".
func (h *highlighter) tag(i int) int {
	s := h.src
	h.span("", s[h.plain:i])
	j := i + 1
	for j < len(s) && (s[j] == '/' || s[j] == '!' || s[j] == '?') {
		j++
	}
	h.span("", s[i:j])
	k := j
	for k < len(s) && (isIdent(s[k]) || s[k] == '-' || s[k] == ':' || s[k] == '.') {
		k++
	}
	h.span(plTag, s[j:k])
	for k < len(s) && s[k] != '>' && s[k] != '<' {
		k = h.attribute(k)
	}
	if k < len(s) && s[k] == '>' {
		h.span("", ">")
		k++
	}
	h.plain = k
	return k
}

// attribute writes a value, a name or one other byte inside a tag.
func (h *highlighter) attribute(k int) int {
	s := h.src
	switch {
	case s[k] == '"' || s[k] == '\'':
		end := endAfter(s, k+1, s[k:k+1])
		h.span(plString, s[k:end])
		return end
	case isIdentStart(s[k]):
		a := k
		for k < len(s) && (isIdent(s[k]) || s[k] == '-' || s[k] == ':') {
			k++
		}
		h.span(plAttr, s[a:k])
		return k
	}
	h.span("", s[k:k+1])
	return k + 1
}
