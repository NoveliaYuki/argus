package prdrafts

// The inline content of the Markdown renderer: the text of one block into a
// tree of nodes.

import (
	"html"
	"regexp"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

var (
	entityRe  = regexp.MustCompile(`^&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});`)
	uriRe     = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*$`)
	emailRe   = regexp.MustCompile(`^[A-Za-z0-9.!#$%&'*+/=?^_{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$`)
	entTailRe = regexp.MustCompile(`&[A-Za-z0-9]+;$`)
)

type ikind uint8

const (
	iText ikind = iota
	iCode
	iBreak
	iEmph
	iStrong
	iDel
	iLink
	iImage
	iHTML    // GitHub mode: an allowed raw HTML tag, already written safely
	iFootRef // GitHub mode: a footnote reference (text: the label)
	iEmoji   // GitHub mode: text is the emoji, title its name
	iMath    // GitHub mode: text is the TeX source, dest "display" for $$
)

type inode struct {
	kind                    ikind
	text                    string
	dest, title             string
	ref                     *mdRef // the definition a link takes its address from
	first, last, prev, next *inode
}

func (n *inode) append(c *inode) {
	c.prev, c.next = n.last, nil
	if n.last != nil {
		n.last.next = c
	} else {
		n.first = c
	}
	n.last = c
}

func (n *inode) remove(c *inode) {
	if c.prev != nil {
		c.prev.next = c.next
	} else {
		n.first = c.next
	}
	if c.next != nil {
		c.next.prev = c.prev
	} else {
		n.last = c.prev
	}
	c.prev, c.next = nil, nil
}

func (n *inode) insertAfter(at, c *inode) {
	c.prev, c.next = at, at.next
	if at.next != nil {
		at.next.prev = c
	} else {
		n.last = c
	}
	at.next = c
}

type delim struct {
	node        *inode
	ch          byte
	n, orig     int
	open, close bool
	prev, next  *delim
}

type bracket struct {
	node   *inode
	image  bool
	delims *delim // the delimiter stack top when the bracket opened
	links  int    // links made before it opened
	pos    int    // where its label text starts
	prev   *bracket
}

type inlineParser struct {
	src      string
	pos      int
	root     *inode
	top      *delim
	ndelims  int
	brackets *bracket
	nbrack   int
	links    int
	refs     map[string]*mdRef
	budget   int
	ticks    map[int][]int // backtick runs by length: start positions

	// GitHub mode.
	doc     *mdDoc
	spec    *[256]bool
	memo    htmlMemo
	dollars []int // positions of "$" not escaped, for inline math
}

func parseInline(src string, d *mdDoc) *inode {
	p := &inlineParser{src: src, root: &inode{}, refs: d.refs, budget: 2*len(src) + 4096, doc: d, spec: &special}
	if d.gh {
		p.spec = &ghSpecial
	}
	p.run()
	return p.root
}

// charge spends scanning budget; false once it is used up.
func (p *inlineParser) charge(n int) bool {
	p.budget -= n
	return p.budget >= 0
}

var special = func() (t [256]bool) {
	for _, c := range "\n\\`*_~[]!<&" {
		t[c] = true
	}
	return
}()

// ghSpecial adds the characters of emoji (":") and math ("$").
var ghSpecial = func() (t [256]bool) {
	t = special
	t[':'], t['$'] = true, true
	return
}()

func (p *inlineParser) text(s string) *inode {
	n := &inode{kind: iText, text: s}
	p.root.append(n)
	return n
}

func (p *inlineParser) run() {
	for p.pos < len(p.src) {
		p.next()
	}
	p.processEmphasis(nil)
}

// next reads what starts at the position.
func (p *inlineParser) next() {
	switch c := p.src[p.pos]; c {
	case '\n':
		p.lineBreak()
	case '\\':
		p.escape()
	case '`':
		p.codeSpan()
	case '*', '_', '~':
		p.delimRun(c)
	case ':', '$':
		p.emojiOrMath(c)
	case '[':
		p.squareBracket()
	case '!':
		p.bang()
	case ']':
		p.closeBracket()
	case '<':
		p.angle()
	case '&':
		p.entity()
	default:
		p.plain()
	}
}

// literal takes the next n bytes as text.
func (p *inlineParser) literal(n int) {
	p.text(p.src[p.pos : p.pos+n])
	p.pos += n
}

func (p *inlineParser) lineBreak() {
	s := p.src
	if last := p.root.last; last != nil && last.kind == iText {
		last.text = strings.TrimRight(last.text, " \t")
	}
	p.root.append(&inode{kind: iBreak})
	p.pos++
	for p.pos < len(s) && (s[p.pos] == ' ' || s[p.pos] == '\t') {
		p.pos++
	}
}

// escape reads a backslash: a hard break, an escaped character or itself.
func (p *inlineParser) escape() {
	s := p.src
	switch {
	case p.pos+1 < len(s) && s[p.pos+1] == '\n':
		p.root.append(&inode{kind: iBreak})
		p.pos += 2
	case p.pos+1 < len(s) && isASCIIPunct(s[p.pos+1]):
		p.pos++
		p.literal(1)
	default:
		p.literal(1)
	}
}

func (p *inlineParser) emojiOrMath(c byte) {
	if !p.ghInline(c) {
		p.literal(1)
	}
}

// squareBracket reads "[": a footnote reference or the start of a link.
func (p *inlineParser) squareBracket() {
	if p.doc.gh && p.footnoteRef() {
		return
	}
	p.openBracket(false)
}

// bang reads "!": the start of an image, or itself.
func (p *inlineParser) bang() {
	if p.pos+1 < len(p.src) && p.src[p.pos+1] == '[' {
		p.openBracket(true)
		return
	}
	p.literal(1)
}

// angle reads "<": an autolink, raw HTML or itself.
func (p *inlineParser) angle() {
	if !p.angleAutolink() && !(p.doc.gh && p.rawHTML()) {
		p.literal(1)
	}
}

// entity reads "&": a known entity, or itself.
func (p *inlineParser) entity() {
	s := p.src
	end := min(p.pos+40, len(s))
	if m := entityRe.FindString(s[p.pos:end]); m != "" && html.UnescapeString(m) != m {
		p.text(html.UnescapeString(m))
		p.pos += len(m)
		return
	}
	p.literal(1)
}

// plain reads a bare autolink, or the text up to the next character that
// may mean something.
func (p *inlineParser) plain() {
	s := p.src
	if p.autoCandidate(p.pos) && p.extAutolink() {
		return
	}
	start := p.pos
	p.pos++
	for p.pos < len(s) && !p.spec[s[p.pos]] && !p.autoCandidate(p.pos) {
		p.pos++
	}
	p.text(s[start:p.pos])
}

func isASCIIPunct(c byte) bool {
	return c >= '!' && c <= '/' || c >= ':' && c <= '@' || c >= '[' && c <= '`' || c >= '{' && c <= '~'
}

// codeSpan reads a backtick run and the code up to a run of the same
// length (found through an index, so unmatched runs cost no rescanning).
func (p *inlineParser) codeSpan() {
	s := p.src
	start := p.pos
	for p.pos < len(s) && s[p.pos] == '`' {
		p.pos++
	}
	n := p.pos - start
	closeAt := p.findTicks(n, p.pos)
	if closeAt < 0 {
		p.text(s[start:p.pos])
		return
	}
	code := strings.ReplaceAll(s[p.pos:closeAt], "\n", " ")
	if len(code) >= 2 && code[0] == ' ' && code[len(code)-1] == ' ' && strings.Trim(code, " ") != "" {
		code = code[1 : len(code)-1]
	}
	p.root.append(&inode{kind: iCode, text: code})
	p.pos = closeAt + n
}

func (p *inlineParser) findTicks(n, from int) int {
	if p.ticks == nil {
		p.ticks = map[int][]int{}
		s := p.src
		for i := 0; i < len(s); {
			if s[i] != '`' {
				i++
				continue
			}
			j := i
			for j < len(s) && s[j] == '`' {
				j++
			}
			p.ticks[j-i] = append(p.ticks[j-i], i)
			i = j
		}
	}
	list := p.ticks[n]
	k := sort.SearchInts(list, from)
	if k < len(list) {
		return list[k]
	}
	return -1
}

func (p *inlineParser) delimRun(c byte) {
	s := p.src
	start := p.pos
	for p.pos < len(s) && s[p.pos] == c {
		p.pos++
	}
	n := p.pos - start
	node := p.text(s[start:p.pos])
	if (c == '~' && n > 2) || p.ndelims >= mdMaxDelims {
		return
	}
	open, close := flanking(c, s, start, p.pos)
	if !open && !close {
		return
	}
	d := &delim{node: node, ch: c, n: n, orig: n, open: open, close: close, prev: p.top}
	if p.top != nil {
		p.top.next = d
	}
	p.top = d
	p.ndelims++
}

// flanking tells whether the run s[start:end] of c can open and can close
// emphasis (CommonMark's flanking rules).
func flanking(c byte, s string, start, end int) (open, close bool) {
	before, after := ' ', ' '
	if start > 0 {
		before, _ = utf8.DecodeLastRuneInString(s[:start])
	}
	if end < len(s) {
		after, _ = utf8.DecodeRuneInString(s[end:])
	}
	left := !unicode.IsSpace(after) && (!isPunctRune(after) || unicode.IsSpace(before) || isPunctRune(before))
	right := !unicode.IsSpace(before) && (!isPunctRune(before) || unicode.IsSpace(after) || isPunctRune(after))
	if c != '_' {
		return left, right
	}
	return left && (!right || isPunctRune(before)), right && (!left || isPunctRune(after))
}

func isPunctRune(r rune) bool { return unicode.IsPunct(r) || unicode.IsSymbol(r) }

func (p *inlineParser) removeDelim(d *delim) {
	if d.prev != nil {
		d.prev.next = d.next
	}
	if d.next != nil {
		d.next.prev = d.prev
	} else {
		p.top = d.prev
	}
	d.prev, d.next = nil, nil
}

func chIndex(c byte) int {
	switch c {
	case '*':
		return 0
	case '_':
		return 1
	}
	return 2
}

// openersBottom remembers, per kind of closing run, below which run no
// opener is to be found, so that unmatched runs are not searched again.
type openersBottom [3][3][2]*delim

func newOpenersBottom(bottom *delim) *openersBottom {
	var lim openersBottom
	for a := range lim {
		for b := range lim[a] {
			lim[a][b] = [2]*delim{bottom, bottom}
		}
	}
	return &lim
}

func (lim *openersBottom) of(closer *delim) **delim {
	canOpen := 0
	if closer.open {
		canOpen = 1
	}
	return &lim[chIndex(closer.ch)][closer.orig%3][canOpen]
}

// processEmphasis matches the delimiter runs above bottom into emphasis,
// strong emphasis and strikethrough (the CommonMark algorithm, with its
// "openers bottom").
func (p *inlineParser) processEmphasis(bottom *delim) {
	if p.top == bottom {
		return
	}
	cur := p.top
	for cur != nil && cur.prev != bottom {
		cur = cur.prev
	}
	lim := newOpenersBottom(bottom)
	for cur != nil {
		if !cur.close {
			cur = cur.next
			continue
		}
		limit := lim.of(cur)
		if o := findOpener(cur, bottom, *limit); o != nil {
			cur = p.emphasize(o, cur)
			continue
		}
		*limit = cur.prev
		next := cur.next
		if !cur.open {
			p.removeDelim(cur)
		}
		cur = next
	}
	for p.top != nil && p.top != bottom {
		p.removeDelim(p.top)
	}
}

func findOpener(closer, bottom, limit *delim) *delim {
	for o := closer.prev; o != nil && o != bottom && o != limit; o = o.prev {
		if o.ch == closer.ch && o.open && pairs(o, closer) {
			return o
		}
	}
	return nil
}

// pairs tells whether two runs of one character may enclose each other:
// runs of "~" of equal length, else CommonMark's "rule of three".
func pairs(o, closer *delim) bool {
	if closer.ch == '~' {
		return o.n == closer.n
	}
	return !((o.close || closer.open) && (o.orig+closer.orig)%3 == 0 && !(o.orig%3 == 0 && closer.orig%3 == 0))
}

// emphasize encloses what is between the two runs and returns the run to go
// on with: closer while it has characters left.
func (p *inlineParser) emphasize(o, closer *delim) *delim {
	use, kind := 1, iEmph
	switch {
	case closer.ch == '~':
		use, kind = closer.n, iDel
	case o.n >= 2 && closer.n >= 2:
		use, kind = 2, iStrong
	}
	o.n -= use
	closer.n -= use
	o.node.text = o.node.text[:len(o.node.text)-use]
	closer.node.text = closer.node.text[use:]
	p.enclose(&inode{kind: kind}, o.node, closer.node)
	for d := closer.prev; d != nil && d != o; {
		prev := d.prev
		p.removeDelim(d)
		d = prev
	}
	if o.n == 0 {
		p.root.remove(o.node)
		p.removeDelim(o)
	}
	if closer.n > 0 {
		return closer
	}
	next := closer.next
	p.root.remove(closer.node)
	p.removeDelim(closer)
	return next
}

// enclose moves the nodes between from and to into wrap, put after from.
func (p *inlineParser) enclose(wrap, from, to *inode) {
	for n := from.next; n != nil && n != to; {
		next := n.next
		p.root.remove(n)
		wrap.append(n)
		n = next
	}
	p.root.insertAfter(from, wrap)
}

func (p *inlineParser) openBracket(image bool) {
	w := 1
	if image {
		w = 2
	}
	node := p.text(p.src[p.pos : p.pos+w])
	p.pos += w
	if p.nbrack >= mdMaxBrackets {
		return
	}
	p.brackets = &bracket{node: node, image: image, delims: p.top, links: p.links, pos: p.pos, prev: p.brackets}
	p.nbrack++
}

func (p *inlineParser) popBracket() {
	p.brackets = p.brackets.prev
	p.nbrack--
}

func (p *inlineParser) closeBracket() {
	op := p.brackets
	if op == nil {
		p.literal(1)
		return
	}
	if !op.image && op.links < p.links { // links may not contain links
		p.popBracket()
		p.literal(1)
		return
	}
	link, end := p.linkTarget(op)
	if link == nil {
		p.popBracket()
		p.literal(1)
		return
	}
	p.processEmphasis(op.delims)
	p.makeLink(op, link)
	p.popBracket()
	if !op.image {
		p.links++
	}
	p.pos = end
}

// linkTarget reads what follows the "]" that closes op, "(destination)" or a
// reference to a definition, and returns a node that leads there and the
// index after it; nil when neither follows.
func (p *inlineParser) linkTarget(op *bracket) (*inode, int) {
	s := p.src
	after := p.pos + 1
	if after < len(s) && s[after] == '(' {
		if dest, title, end, ok := p.inlineDest(after + 1); ok {
			return &inode{dest: dest, title: title}, end
		}
	}
	return p.referenceTarget(op.pos, after)
}

// referenceTarget looks up "[label]", "[]" or nothing at after; the last two
// take the link's own text, which starts at textStart, as the label.
func (p *inlineParser) referenceTarget(textStart, after int) (*inode, int) {
	s := p.src
	label, end := "", after
	if after < len(s) && s[after] == '[' {
		if l, e, found := p.scanLabel(after + 1); found {
			label, end = l, e
		}
	}
	if label == "" && p.pos-textStart <= mdMaxLabel {
		label = s[textStart:p.pos]
	}
	if r := p.refs[normLabel(label)]; r != nil && label != "" {
		return &inode{ref: r}, end
	}
	return nil, 0
}

// makeLink moves what follows op's "[" into n, a link or an image.
func (p *inlineParser) makeLink(op *bracket, n *inode) {
	n.kind = iLink
	if op.image {
		n.kind = iImage
	}
	for c := op.node.next; c != nil; {
		next := c.next
		p.root.remove(c)
		n.append(c)
		c = next
	}
	p.root.remove(op.node)
	p.root.append(n)
}

// scanLabel reads a link label after "[" up to "]"; ok with "" for "[]".
func (p *inlineParser) scanLabel(i int) (string, int, bool) {
	s := p.src
	j := i
	for j < len(s) && j-i <= mdMaxLabel {
		switch s[j] {
		case '\\':
			j++
		case '[':
			return "", 0, false
		case ']':
			return s[i:j], j + 1, true
		}
		j++
	}
	return "", 0, false
}

func (p *inlineParser) skipSpace(i int) int {
	s := p.src
	nl := false
	for i < len(s) {
		switch s[i] {
		case ' ', '\t':
		case '\n':
			if nl {
				return i
			}
			nl = true
		default:
			return i
		}
		i++
	}
	return i
}

// inlineDest reads "(destination "title")" after "](".
func (p *inlineParser) inlineDest(i int) (dest, title string, end int, ok bool) {
	s := p.src
	i = p.skipSpace(i)
	if i < len(s) && s[i] == ')' {
		return "", "", i + 1, true
	}
	dest, i, ok = p.destination(i)
	if !ok {
		return "", "", 0, false
	}
	title, i, ok = p.linkTitle(i)
	if !ok || i >= len(s) || s[i] != ')' {
		return "", "", 0, false
	}
	return unescapeMD(dest), unescapeMD(title), i + 1, true
}

// destination reads a link's address at i and returns the index after it.
func (p *inlineParser) destination(i int) (string, int, bool) {
	if i < len(p.src) && p.src[i] == '<' {
		return p.angleDestination(i)
	}
	return p.bareDestination(i)
}

func (p *inlineParser) angleDestination(i int) (string, int, bool) {
	s := p.src
	j := i + 1
	for j < len(s) && s[j] != '>' && s[j] != '\n' && s[j] != '<' {
		if s[j] == '\\' && j+1 < len(s) {
			j++
		}
		j++
		if !p.charge(1) {
			return "", 0, false
		}
	}
	if j >= len(s) || s[j] != '>' {
		return "", 0, false
	}
	return s[i+1 : j], j + 1, true
}

// bareDestination reads an address without "<>": it may hold balanced
// parentheses and ends at a space or an unbalanced ")".
func (p *inlineParser) bareDestination(i int) (string, int, bool) {
	s := p.src
	depth, j := 0, i
	for j < len(s) && !endsDestination(s[j], depth) {
		switch c := s[j]; {
		case c == '\\' && j+1 < len(s) && isASCIIPunct(s[j+1]):
			j++
		case c == '(':
			depth++
			if depth > mdMaxParenDepth {
				return "", 0, false
			}
		case c == ')':
			depth--
		}
		j++
		if !p.charge(1) {
			return "", 0, false
		}
	}
	if j == i || depth != 0 {
		return "", 0, false
	}
	return s[i:j], j, true
}

func endsDestination(c byte, depth int) bool {
	return c <= ' ' || c == 0x7f || c == ')' && depth == 0
}

// linkTitle reads an optional title after white space and returns the index
// of what follows it.
func (p *inlineParser) linkTitle(i int) (string, int, bool) {
	s := p.src
	k := p.skipSpace(i)
	if k == i || k >= len(s) || s[k] != '"' && s[k] != '\'' && s[k] != '(' {
		return "", k, true
	}
	closer := s[k]
	if closer == '(' {
		closer = ')'
	}
	j := k + 1
	for j < len(s) && s[j] != closer {
		if s[j] == '\\' && j+1 < len(s) {
			j++
		} else if closer == ')' && s[j] == '(' {
			return "", 0, false
		}
		j++
		if !p.charge(1) {
			return "", 0, false
		}
	}
	if j >= len(s) {
		return "", 0, false
	}
	return s[k+1 : j], p.skipSpace(j + 1), true
}

// angleAutolink reads "<https://...>" or "<name@example.com>".
func (p *inlineParser) angleAutolink() bool {
	s := p.src
	j := p.pos + 1
	for j < len(s) && s[j] != '>' && s[j] != '<' && s[j] > ' ' {
		j++
		if !p.charge(1) {
			return false
		}
	}
	if j >= len(s) || s[j] != '>' {
		return false
	}
	body := s[p.pos+1 : j]
	var dest string
	switch {
	case uriRe.MatchString(body):
		dest = body
	case emailRe.MatchString(body):
		dest = "mailto:" + body
	default:
		return false
	}
	n := &inode{kind: iLink, dest: dest}
	n.append(&inode{kind: iText, text: body})
	p.root.append(n)
	p.pos = j + 1
	return true
}

// autoCandidate: an extended autolink may start here (GFM: at the start,
// after white space or after "*", "_", "~" or "(").
func (p *inlineParser) autoCandidate(i int) bool {
	s := p.src
	c := s[i] | 0x20
	if c != 'h' && c != 'w' {
		return false
	}
	if i > 0 {
		switch s[i-1] {
		case ' ', '\t', '\n', '*', '_', '~', '(':
		default:
			return false
		}
	}
	return hasPrefixFold(s[i:], "http://") || hasPrefixFold(s[i:], "https://") || hasPrefixFold(s[i:], "www.")
}

func hasPrefixFold(s, prefix string) bool {
	return len(s) >= len(prefix) && strings.EqualFold(s[:len(prefix)], prefix)
}

// extAutolink reads a bare "https://..." or "www...." link (GFM extended
// autolinks), trimming trailing punctuation the way GitHub does.
func (p *inlineParser) extAutolink() bool {
	s := p.src[p.pos:]
	skip, www := autolinkScheme(s)
	domainEnd, ok := p.autolinkDomain(s, skip)
	if !ok {
		return false
	}
	i := domainEnd
	for i < len(s) && s[i] != '<' && s[i] != ' ' && s[i] != '\t' && s[i] != '\n' {
		i++
		if !p.charge(1) {
			return false
		}
	}
	end := trimAutolink(s[:i], skip)
	domain := strings.TrimRight(s[skip:min(end, domainEnd)], ".")
	if !strings.Contains(domain, ".") || (www && end <= len("www.")) {
		return false
	}
	text := s[:end]
	dest := text
	if www {
		dest = "http://" + text
	}
	n := &inode{kind: iLink, dest: dest}
	n.append(&inode{kind: iText, text: text})
	p.root.append(n)
	p.pos += end
	return true
}

// autolinkScheme returns where the domain of a bare link starts.
func autolinkScheme(s string) (skip int, www bool) {
	switch {
	case hasPrefixFold(s, "https://"):
		return len("https://"), false
	case hasPrefixFold(s, "http://"):
		return len("http://"), false
	}
	return 0, true
}

// autolinkDomain reads the domain that starts at s[i] and returns its end.
func (p *inlineParser) autolinkDomain(s string, i int) (int, bool) {
	var segs []string
	segStart := i
	for i < len(s) {
		c := s[i]
		if c == '.' {
			segs = append(segs, s[segStart:i])
			segStart = i + 1
		} else if !isDomainChar(c) {
			break
		}
		i++
		if !p.charge(1) {
			return 0, false
		}
	}
	return i, validDomain(append(segs, s[segStart:i]))
}

// isDomainChar: c may stand in a segment of a domain. "_" may, except in the
// last two segments (validDomain), and so may any byte of a character outside
// ASCII.
func isDomainChar(c byte) bool {
	return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_' || c >= 0x80
}

// validDomain asks for two segments or more, with no underscore in the last
// two; a final dot does not count.
func validDomain(segs []string) bool {
	if len(segs) < 2 || segs[len(segs)-1] == "" && len(segs) < 3 {
		return false
	}
	if segs[len(segs)-1] == "" {
		segs = segs[:len(segs)-1]
	}
	for _, seg := range segs[max(0, len(segs)-2):] {
		if seg == "" || strings.Contains(seg, "_") {
			return false
		}
	}
	return true
}

// trimAutolink drops trailing punctuation, unbalanced closing parentheses
// and a trailing entity-like "&name;" from an extended autolink.
func trimAutolink(s string, min int) int {
	opens, closes := strings.Count(s, "("), strings.Count(s, ")")
	end := len(s)
	for end > min {
		c := s[end-1]
		switch {
		case strings.IndexByte("?!.,:*_~'\"", c) >= 0:
			end--
		case c == ')' && closes > opens:
			end--
			closes--
		case c == ';':
			if m := entTailRe.FindStringIndex(s[max(min, end-34):end]); m != nil {
				end = max(min, end-34) + m[0]
			} else {
				return end
			}
		default:
			return end
		}
	}
	return end
}

// unescapeMD resolves backslash escapes and entities (link destinations,
// titles and labels).
func unescapeMD(s string) string {
	if !strings.ContainsAny(s, `\&`) {
		return s
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c == '\\' && i+1 < len(s) && isASCIIPunct(s[i+1]):
			b.WriteByte(s[i+1])
			i++
		case c == '&':
			end := min(len(s), i+40)
			if m := entityRe.FindString(s[i:end]); m != "" {
				b.WriteString(html.UnescapeString(m))
				i += len(m) - 1
			} else {
				b.WriteByte(c)
			}
		default:
			b.WriteByte(c)
		}
	}
	return b.String()
}
