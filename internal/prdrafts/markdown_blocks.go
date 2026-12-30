package prdrafts

// The block structure of the Markdown renderer: lines into blocks.

import (
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

type mdKind uint8

const (
	mdPara mdKind = iota
	mdHeading
	mdHR
	mdCode
	mdQuote
	mdList
	mdItem
	mdTable
	mdHTML  // raw HTML block (GitHub mode)
	mdMath  // $$ ... $$ block (GitHub mode)
	mdAlert // > [!NOTE] and the like (GitHub mode)
)

type mdBlock struct {
	kind     mdKind
	level    int    // heading level
	info     string // fenced code: the language word; alert: its kind
	text     string // paragraph or heading source, code content
	children []*mdBlock
	ordered  bool // list
	start    int  // list start number
	tight    bool // list
	task     int  // item: 0 none, 1 open, 2 done
	align    []string
	rows     [][]string // table: rows[0] is the header
}

// mdRef is a link reference definition, its address and title redacted and
// checked once however often it is used.
type mdRef struct {
	tag string // as linkTag returns it
}

type mdDoc struct {
	refs  map[string]*mdRef
	cells int

	// The "Render like GitHub" mode (markdown_github.go).
	gh        bool
	notes     map[string]*mdNote // footnote definitions by label
	noteOrder []*mdNote          // footnotes in the order of their first reference
	slugs     map[string]int     // heading anchors used so far
	diagrams  int                // mermaid blocks written
	maths     int                // math expressions written
}

var (
	atxRe      = regexp.MustCompile(`^ {0,3}(#{1,6})(?:[ \t]+(.*))?$`)
	atxCloseRe = regexp.MustCompile(`(?:^|[ \t]+)#+[ \t]*$`)
	hrRe       = regexp.MustCompile(`^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$`)
	fenceRe    = regexp.MustCompile("^( {0,3})(`{3,}|~{3,})(.*)$")
	setextRe   = regexp.MustCompile(`^ {0,3}(?:=+|-+)[ \t]*$`)
	refDefRe   = regexp.MustCompile(`^ {0,3}\[((?:[^\\\[\]]|\\.)+)\]:[ \t]*(<[^<>\n]*>|\S+)(?:[ \t]+("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^()\\]|\\.)*\)))?[ \t]*$`)
	taskRe     = regexp.MustCompile(`^\[([ xX])\][ \t]+\S`)
	alignRe    = regexp.MustCompile(`^:?-+:?$`)
)

// expandTabs turns tabs in the leading white space into spaces (tab stops
// every four columns).
func expandTabs(l string) string {
	if !strings.Contains(l, "\t") {
		return l
	}
	var b strings.Builder
	col := 0
	for i := 0; i < len(l); i++ {
		switch l[i] {
		case ' ':
			b.WriteByte(' ')
			col++
		case '\t':
			n := 4 - col%4
			b.WriteString(strings.Repeat(" ", n))
			col += n
		default:
			b.WriteString(l[i:])
			return b.String()
		}
	}
	return b.String()
}

func isBlank(l string) bool { return strings.TrimLeft(l, " \t") == "" }

func indentOf(l string) int {
	n := 0
	for n < len(l) && l[n] == ' ' {
		n++
	}
	return n
}

// cutIndent removes up to n leading spaces.
func cutIndent(l string, n int) string {
	i := 0
	for i < n && i < len(l) && l[i] == ' ' {
		i++
	}
	return l[i:]
}

func stripQuote(l string) (string, bool) {
	ind := indentOf(l)
	if ind > 3 || ind >= len(l) || l[ind] != '>' {
		return "", false
	}
	rest := l[ind+1:]
	if strings.HasPrefix(rest, " ") {
		rest = rest[1:]
	}
	return rest, true
}

type listMarker struct {
	ok, ordered bool
	bullet      byte // '-', '+', '*' or the ordered delimiter '.' / ')'
	start       int
	content     int // column where the item's content starts
	rest        string
	empty       bool
}

func parseMarker(l string) listMarker {
	var m listMarker
	ind := indentOf(l)
	if ind > 3 || ind >= len(l) {
		return m
	}
	s := l[ind:]
	w := m.readSign(s)
	if w == 0 {
		return m
	}
	after := s[w:]
	if after == "" || isBlank(after) {
		m.ok, m.empty, m.content = true, true, ind+w+1
		return m
	}
	if after[0] != ' ' && after[0] != '\t' {
		return m
	}
	sp := 0
	for sp < len(after) && (after[sp] == ' ' || after[sp] == '\t') {
		sp++
	}
	if sp >= 5 {
		sp = 1 // the content is indented code; it starts after one space
	}
	m.ok = true
	m.content = ind + w + sp
	m.rest = after[sp:]
	return m
}

// readSign reads the bullet or number that s starts with and returns its
// width, 0 when there is none.
func (m *listMarker) readSign(s string) int {
	switch c := s[0]; {
	case c == '-' || c == '+' || c == '*':
		m.bullet = c
		return 1
	case c >= '0' && c <= '9':
		return m.readNumber(s)
	}
	return 0
}

func (m *listMarker) readNumber(s string) int {
	w := 0
	for w < len(s) && w < 9 && s[w] >= '0' && s[w] <= '9' {
		w++
	}
	if w >= len(s) || (s[w] != '.' && s[w] != ')') {
		return 0
	}
	m.ordered, m.bullet = true, s[w]
	m.start, _ = strconv.Atoi(s[:w])
	return w + 1
}

// canInterrupt: a list may interrupt a paragraph only with content, and an
// ordered one only when it starts at 1.
func (m listMarker) canInterrupt() bool {
	return m.ok && !m.empty && (!m.ordered || m.start == 1)
}

// fenceOpening matches a line that opens a code fence; nil when it does not.
func fenceOpening(l string) []string {
	m := fenceRe.FindStringSubmatch(l)
	if m == nil || m[2][0] != '~' && strings.Contains(m[3], "`") {
		return nil
	}
	return m
}

// startsBlock reports a line that ends a paragraph (and so is never a
// lazy continuation line).
func startsBlock(l string) bool {
	if indentOf(l) >= 4 {
		return false
	}
	if _, ok := stripQuote(l); ok {
		return true
	}
	return fenceOpening(l) != nil || atxRe.MatchString(l) || hrRe.MatchString(l) || parseMarker(l).canInterrupt()
}

// blockParser collects the blocks of one run of lines: a document, or the
// inside of a quote, a list item or a footnote.
type blockParser struct {
	d        *mdDoc
	lines    []string
	depth    int
	out      []*mdBlock
	para     []string // lines of the paragraph being read
	loose    bool     // blank lines separate two of the blocks
	blank    bool     // blank lines follow the last block
	mathFail int      // GitHub mode: a "$$" block opened at or after this line never closes
}

// parseBlocks parses lines into blocks. It also reports whether blank
// lines separate any two of the blocks (which makes a list loose).
func (d *mdDoc) parseBlocks(lines []string, depth int) ([]*mdBlock, bool) {
	p := &blockParser{d: d, lines: lines, depth: depth, mathFail: -1}
	for i := 0; i < len(lines); {
		i = p.block(i)
	}
	p.flush()
	return p.out, p.loose
}

// block reads what starts at line i and returns the line to go on with. The
// order of the kinds matters: a "---" under a paragraph makes it a heading
// before it can be a rule.
func (p *blockParser) block(i int) int {
	line := p.lines[i]
	if isBlank(line) {
		p.flush()
		p.blank = true
		return i + 1
	}
	if p.setextHeading(line) {
		return i + 1
	}
	if indentOf(line) >= 4 {
		return p.indented(i)
	}
	if j, ok := p.fencedCode(i); ok {
		return j
	}
	if j, ok := p.gitHubBlock(i); ok {
		return j
	}
	if p.heading(line) || p.rule(line) {
		return i + 1
	}
	if p.depth < mdMaxDepth {
		if j, ok := p.quote(i); ok {
			return j
		}
		if j, ok := p.list(i); ok {
			return j
		}
	}
	if j, ok := p.table(i); ok {
		return j
	}
	p.para = append(p.para, line)
	return i + 1
}

func (p *blockParser) emit(b *mdBlock) {
	if p.blank && len(p.out) > 0 {
		p.loose = true
	}
	p.blank = false
	p.out = append(p.out, b)
}

// takePara ends the paragraph being read and returns its text.
func (p *blockParser) takePara() string {
	text := p.d.takeRefs(p.para)
	p.para = nil
	return text
}

func (p *blockParser) flush() {
	if len(p.para) == 0 {
		return
	}
	if text := p.takePara(); text != "" {
		p.emit(&mdBlock{kind: mdPara, text: text})
	}
}

// setextHeading reads a "===" or "---" line under a paragraph. A paragraph
// of reference definitions only is taken, but the line is not.
func (p *blockParser) setextHeading(line string) bool {
	if len(p.para) == 0 || indentOf(line) >= 4 || !setextRe.MatchString(line) {
		return false
	}
	level := 1
	if strings.TrimSpace(line)[0] == '-' {
		level = 2
	}
	text := p.takePara()
	if text == "" {
		return false
	}
	p.emit(&mdBlock{kind: mdHeading, level: level, text: text})
	return true
}

// indented reads a line indented by four: in a paragraph it only continues
// it (lazy continuation), else it starts a code block.
func (p *blockParser) indented(i int) int {
	if len(p.para) > 0 {
		p.para = append(p.para, p.lines[i])
		return i + 1
	}
	var code []string
	j := i
	for j < len(p.lines) && (isBlank(p.lines[j]) || indentOf(p.lines[j]) >= 4) {
		code = append(code, cutIndent(p.lines[j], 4))
		j++
	}
	n := withoutBlankTail(code)
	p.emit(&mdBlock{kind: mdCode, text: strings.Join(code[:n], "\n")})
	if n < len(code) {
		p.blank = true
	}
	return j
}

// withoutBlankTail is the number of lines before the blank ones at the end.
func withoutBlankTail(lines []string) int {
	n := len(lines)
	for n > 0 && isBlank(lines[n-1]) {
		n--
	}
	return n
}

func (p *blockParser) fencedCode(i int) (int, bool) {
	m := fenceOpening(p.lines[i])
	if m == nil {
		return 0, false
	}
	p.flush()
	indent, fence := len(m[1]), m[2]
	var code []string
	j := i + 1
	for ; j < len(p.lines); j++ {
		if closesFence(p.lines[j], fence) {
			j++
			break
		}
		code = append(code, cutIndent(p.lines[j], indent))
	}
	lang := ""
	if f := strings.Fields(unescapeMD(m[3])); len(f) > 0 {
		lang = f[0]
	}
	p.emit(&mdBlock{kind: mdCode, text: strings.Join(code, "\n"), info: lang})
	return j, true
}

func closesFence(l, fence string) bool {
	if indentOf(l) >= 4 {
		return false
	}
	t := strings.TrimLeft(l, " ")
	n := 0
	for n < len(t) && t[n] == fence[0] {
		n++
	}
	return n >= len(fence) && isBlank(t[n:])
}

// gitHubBlock reads a block only the GitHub mode knows.
func (p *blockParser) gitHubBlock(i int) (int, bool) {
	if !p.d.gh {
		return 0, false
	}
	b, j, ok := p.d.ghBlock(p.lines, i, len(p.para) > 0, p.depth, &p.mathFail)
	if !ok {
		return 0, false
	}
	p.flush()
	if b != nil {
		p.emit(b)
	}
	return j, true
}

func (p *blockParser) heading(line string) bool {
	m := atxRe.FindStringSubmatch(line)
	if m == nil {
		return false
	}
	p.flush()
	text := strings.TrimSpace(atxCloseRe.ReplaceAllString(m[2], ""))
	p.emit(&mdBlock{kind: mdHeading, level: len(m[1]), text: text})
	return true
}

func (p *blockParser) rule(line string) bool {
	if !hrRe.MatchString(line) {
		return false
	}
	p.flush()
	p.emit(&mdBlock{kind: mdHR})
	return true
}

// quote reads a block quote, or in the GitHub mode an alert.
func (p *blockParser) quote(i int) (int, bool) {
	if _, ok := stripQuote(p.lines[i]); !ok {
		return 0, false
	}
	p.flush()
	inner, j := quotedLines(p.lines, i)
	if kind := p.d.alertKind(inner, p.depth); kind != "" {
		kids, _ := p.d.parseBlocks(inner[1:], p.depth+1)
		p.emit(&mdBlock{kind: mdAlert, info: kind, children: kids})
		return j, true
	}
	kids, _ := p.d.parseBlocks(inner, p.depth+1)
	p.emit(&mdBlock{kind: mdQuote, children: kids})
	return j, true
}

// quotedLines returns the inside of the quote that starts at lines[j], with
// the lazy continuation lines of its paragraphs, and the line after it.
func quotedLines(lines []string, j int) ([]string, int) {
	var inner []string
	for ; j < len(lines); j++ {
		l := lines[j]
		if q, ok := stripQuote(l); ok {
			inner = append(inner, q)
			continue
		}
		if isBlank(l) || len(inner) == 0 || isBlank(inner[len(inner)-1]) || startsBlock(l) {
			break
		}
		inner = append(inner, l)
	}
	return inner, j
}

func (p *blockParser) list(i int) (int, bool) {
	m := parseMarker(p.lines[i])
	if !m.ok || len(p.para) > 0 && !m.canInterrupt() {
		return 0, false
	}
	p.flush()
	b, j, trailing := p.d.parseList(p.lines, i, m, p.depth)
	p.emit(b)
	if trailing {
		p.blank = true
	}
	return j, true
}

// table reads a table: line i is its delimiter row, the paragraph's last
// line its header.
func (p *blockParser) table(i int) (int, bool) {
	if len(p.para) == 0 || !strings.Contains(p.para[len(p.para)-1], "|") {
		return 0, false
	}
	aligns := tableAligns(p.lines[i])
	if aligns == nil {
		return 0, false
	}
	header := splitRow(p.para[len(p.para)-1])
	if len(header) != len(aligns) || len(aligns) > mdMaxTableCols || p.d.cells+len(aligns) > mdMaxTableCells {
		return 0, false
	}
	p.para = p.para[:len(p.para)-1]
	p.flush()
	p.d.cells += len(aligns)
	t := &mdBlock{kind: mdTable, align: aligns, rows: [][]string{header}}
	j := p.tableRows(t, i+1)
	p.emit(t)
	return j, true
}

// tableRows adds the body rows from line j on and returns the line after.
func (p *blockParser) tableRows(t *mdBlock, j int) int {
	cols := len(t.align)
	for ; j < len(p.lines) && !isBlank(p.lines[j]) && !startsBlock(p.lines[j]); j++ {
		if p.d.cells+cols > mdMaxTableCells {
			break
		}
		row := make([]string, cols)
		copy(row, splitRow(p.lines[j]))
		t.rows = append(t.rows, row)
		p.d.cells += cols
	}
	return j
}

// parseList reads a list starting at lines[i]. It returns the list, the
// index after it, and whether blank lines ended it.
func (d *mdDoc) parseList(lines []string, i int, m listMarker, depth int) (*mdBlock, int, bool) {
	list := &mdBlock{kind: mdList, ordered: m.ordered, start: m.start, tight: true}
	for {
		markerAt := i
		var item []string
		item, i = itemLines(lines, i, m)
		n := withoutBlankTail(item)
		trailing := len(item) - n
		li, loose := d.listItem(item[:n], depth)
		if loose {
			list.tight = false
		}
		list.children = append(list.children, li)
		if i >= len(lines) {
			return list, i, trailing > 0
		}
		next := parseMarker(lines[i])
		if !m.continuedBy(next, lines[i]) {
			// Leave the blank lines to the caller. The marker's own line is
			// taken even when the item is empty, or it would be read again.
			return list, max(i-trailing, markerAt+1), false
		}
		if trailing > 0 {
			list.tight = false
		}
		m = next
	}
}

// itemLines returns the content of the item whose marker m is at lines[i],
// and the index after its last line.
func itemLines(lines []string, i int, m listMarker) ([]string, int) {
	item := []string{m.rest}
	for i++; i < len(lines); i++ {
		l := lines[i]
		switch {
		case isBlank(l):
			item = append(item, "")
		case indentOf(l) >= m.content:
			item = append(item, cutIndent(l, m.content))
		case !isBlank(item[len(item)-1]) && !parseMarker(l).ok && !startsBlock(l):
			// Lazy continuation of the item's paragraph.
			item = append(item, strings.TrimLeft(l, " "))
		default:
			return item, i
		}
	}
	return item, i
}

// listItem parses an item's content; loose as for parseBlocks.
func (d *mdDoc) listItem(content []string, depth int) (li *mdBlock, loose bool) {
	li = &mdBlock{kind: mdItem}
	if len(content) > 0 {
		if tm := taskRe.FindStringSubmatch(content[0]); tm != nil {
			li.task = 1
			if tm[1] != " " {
				li.task = 2
			}
			content[0] = strings.TrimLeft(content[0][3:], " \t")
		}
	}
	li.children, loose = d.parseBlocks(content, depth+1)
	return li, loose
}

// continuedBy reports whether line, which starts with the marker next, is a
// further item of m's list.
func (m listMarker) continuedBy(next listMarker, line string) bool {
	return next.ok && next.ordered == m.ordered && next.bullet == m.bullet && !hrRe.MatchString(line)
}

// takeRefs removes link reference definitions from the start of a
// paragraph and returns the rest as the paragraph's text.
func (d *mdDoc) takeRefs(para []string) string {
	k := 0
	for k < len(para) {
		m := refDefRe.FindStringSubmatch(para[k])
		if m == nil || utf8.RuneCountInString(m[1]) > mdMaxLabel {
			break
		}
		label := normLabel(unescapeMD(m[1]))
		if label == "" {
			break
		}
		if _, dup := d.refs[label]; !dup && len(d.refs) < mdMaxRefs {
			dest := m[2]
			if strings.HasPrefix(dest, "<") {
				dest = dest[1 : len(dest)-1]
			}
			title := ""
			if len(m[3]) >= 2 {
				title = m[3][1 : len(m[3])-1]
			}
			d.refs[label] = &mdRef{tag: linkTag(unescapeMD(dest), unescapeMD(title), d.gh)}
		}
		k++
	}
	rest := para[k:]
	for i, l := range rest {
		rest[i] = strings.TrimLeft(l, " ")
	}
	return strings.TrimRight(strings.Join(rest, "\n"), " \t")
}

func normLabel(s string) string {
	return strings.Join(strings.Fields(strings.ToLower(s)), " ")
}

// tableAligns reads a table delimiter row ("| :-- | :-: | --: |"); nil when
// the line is not one.
func tableAligns(l string) []string {
	if indentOf(l) >= 4 || !strings.Contains(l, "-") {
		return nil
	}
	cells := splitRow(l)
	if len(cells) == 0 {
		return nil
	}
	out := make([]string, len(cells))
	for i, c := range cells {
		if !alignRe.MatchString(c) {
			return nil
		}
		left, right := strings.HasPrefix(c, ":"), strings.HasSuffix(c, ":")
		switch {
		case left && right:
			out[i] = "center"
		case right:
			out[i] = "right"
		case left:
			out[i] = "left"
		}
	}
	return out
}

// splitRow splits a table row at unescaped pipes; "\|" becomes "|".
func splitRow(l string) []string {
	s := strings.TrimSpace(l)
	s = strings.TrimPrefix(s, "|")
	if strings.HasSuffix(s, "|") && !strings.HasSuffix(s, `\|`) {
		s = s[:len(s)-1]
	}
	var cells []string
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		switch {
		case s[i] == '\\' && i+1 < len(s) && s[i+1] == '|':
			b.WriteByte('|')
			i++
		case s[i] == '|':
			cells = append(cells, strings.TrimSpace(b.String()))
			b.Reset()
			if len(cells) > mdMaxTableCols {
				return cells
			}
		default:
			b.WriteByte(s[i])
		}
	}
	return append(cells, strings.TrimSpace(b.String()))
}
