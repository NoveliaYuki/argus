package prdrafts

// The "Render like GitHub" mode of the markdown renderer.
//
// RenderMarkdownGitHub is RenderMarkdown plus what GitHub adds when it
// shows a pull request's description: raw HTML from GitHub's allowlist
// (ghhtml.go), headings with anchors, alerts ("> [!NOTE]" and the four
// others), footnotes, emoji shortcodes (the gemoji table), math ("$...$",
// "$$...$$" and ```math blocks), mermaid diagrams, highlighted code
// (highlight.go), ```diff and ```suggestion blocks, and image
// placeholders that say the preview never fetches. It keeps every safety
// rule of the plain renderer: text is escaped and redacted, a block whose
// visible text still reveals a secret falls back to plain redacted text,
// and work and output are bounded.
//
// Math and diagrams are written as their source, marked with classes; the
// page draws math with its own copy of KaTeX and each diagram with its own
// copy of mermaid inside a sandboxed frame (see docs/ARCHITECTURE.md).

import (
	_ "embed"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"unicode"

	"agentmonitor/internal/redact"
)

// Limits of the GitHub mode.
const (
	mdMaxDiagrams = 50   // mermaid blocks drawn; more are shown as code
	mdMaxMath     = 2000 // math expressions drawn; more are shown as code
	mdMaxNotes    = 1000 // footnotes
	mdMaxHTMLLine = 4000 // lines of one raw HTML block
)

// RenderMarkdownGitHub renders GitHub-flavoured markdown the way GitHub
// shows a pull request's description, as safe HTML (see the file comment).
func RenderMarkdownGitHub(src string) string { return renderMarkdown(src, true) }

//go:embed gemoji.tsv
var gemojiTable string

var (
	gemojiOnce sync.Once
	gemojiMap  map[string]string
)

// gemoji returns the emoji of every shortcode name GitHub knows.
func gemoji() map[string]string {
	gemojiOnce.Do(func() {
		gemojiMap = make(map[string]string, 2000)
		for _, l := range strings.Split(gemojiTable, "\n") {
			if name, e, ok := strings.Cut(l, "\t"); ok {
				gemojiMap[name] = e
			}
		}
	})
	return gemojiMap
}

type mdNote struct {
	id     string // the label as it appears in ids
	blocks []*mdBlock
	num    int // its number, 0 while not referenced
	refs   int // references written so far
}

var (
	fnDefRe   = regexp.MustCompile(`^ {0,3}\[\^([^\]\s]{1,100})\]:[ \t]?(.*)$`)
	fnRefRe   = regexp.MustCompile(`^\[\^([^\]\s]{1,100})\]`)
	alertRe   = regexp.MustCompile(`(?i)^[ \t]*\[!(note|tip|important|warning|caution)\][ \t]*$`)
	emojiRe   = regexp.MustCompile(`^:([a-z0-9_+-]{1,40}):`)
	html1Re   = regexp.MustCompile(`(?i)^<(script|pre|style|textarea)(?:[ \t>]|$)`)
	html1End  = regexp.MustCompile(`(?i)</(?:script|pre|style|textarea)>`)
	html6Re   = regexp.MustCompile(`(?i)^</?(address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h1|h2|h3|h4|h5|h6|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[ \t]|/?>|$)`)
	html4Re   = regexp.MustCompile(`^<![A-Za-z]`)
	alertName = map[string]string{"note": "Note", "tip": "Tip", "important": "Important", "warning": "Warning", "caution": "Caution"}
)

// ghBlock reads a block only the GitHub mode knows at lines[i]: a raw HTML
// block, a "$$" math block or a footnote definition (which is stored and
// writes nothing in place, so b is nil). ok is false when lines[i] starts
// none of them.
func (d *mdDoc) ghBlock(lines []string, i int, paraOpen bool, depth int, mathFail *int) (b *mdBlock, next int, ok bool) {
	line := lines[i]
	if indentOf(line) >= 4 {
		return nil, 0, false
	}
	t := strings.TrimLeft(line, " ")
	if strings.HasPrefix(t, "$$") {
		if b, j, ok := d.mathBlock(lines, i, mathFail); ok {
			return b, j, true
		}
	}
	if !paraOpen {
		if m := fnDefRe.FindStringSubmatch(line); m != nil {
			return nil, d.footnoteDef(lines, i, m, depth), true
		}
	}
	if strings.HasPrefix(t, "<") {
		if j, ok := htmlBlockEnd(lines, i, paraOpen); ok {
			return &mdBlock{kind: mdHTML, text: strings.Join(lines[i:j], "\n")}, j, true
		}
	}
	return nil, 0, false
}

// mathBlock reads "$$ ... $$" (one line, or from a line starting with "$$"
// to a line ending with "$$").
func (d *mdDoc) mathBlock(lines []string, i int, mathFail *int) (*mdBlock, int, bool) {
	t := strings.TrimSpace(lines[i])
	if len(t) > 4 && strings.HasSuffix(t, "$$") {
		return &mdBlock{kind: mdMath, text: strings.TrimSpace(t[2 : len(t)-2])}, i + 1, true
	}
	if *mathFail >= 0 && i >= *mathFail {
		return nil, 0, false
	}
	for j := i + 1; j < len(lines); j++ {
		e := strings.TrimSpace(lines[j])
		if strings.HasSuffix(e, "$$") {
			body := []string{strings.TrimSpace(t[2:])}
			body = append(body, lines[i+1:j]...)
			body = append(body, strings.TrimSuffix(e, "$$"))
			tex := strings.TrimSpace(strings.Join(body, "\n"))
			if tex == "" {
				return nil, 0, false
			}
			return &mdBlock{kind: mdMath, text: tex}, j + 1, true
		}
	}
	*mathFail = i
	return nil, 0, false
}

// footnoteDef stores a footnote definition and returns the line after it.
func (d *mdDoc) footnoteDef(lines []string, i int, m []string, depth int) int {
	content, next := footnoteLines(lines, i+1, m[2])
	d.addNote(m[1], content, depth)
	return next
}

// footnoteLines returns a footnote's content from line j on, and the line
// after it. It continues on lines indented by four spaces (blank lines
// between them allowed) and on lazy continuation lines of its paragraph.
func footnoteLines(lines []string, j int, first string) ([]string, int) {
	content := []string{first}
	for j < len(lines) {
		l := lines[j]
		switch {
		case isBlank(l):
			k := j
			for k < len(lines) && isBlank(lines[k]) {
				k++
			}
			if k >= len(lines) || indentOf(lines[k]) < 4 {
				return content, j
			}
			for ; j < k; j++ {
				content = append(content, "")
			}
		case indentOf(l) >= 4:
			content = append(content, cutIndent(l, 4))
			j++
		case continuesNote(content[len(content)-1], l):
			content = append(content, l)
			j++
		default:
			return content, j
		}
	}
	return content, j
}

func continuesNote(last, l string) bool {
	return !isBlank(last) && !startsBlock(l) && !fnDefRe.MatchString(l) && !strings.HasPrefix(strings.TrimSpace(l), "<")
}

// addNote keeps the first definition of a label.
func (d *mdDoc) addNote(name string, content []string, depth int) {
	label := normLabel(name)
	if d.notes == nil {
		d.notes = map[string]*mdNote{}
	}
	if _, dup := d.notes[label]; dup || len(d.notes) >= mdMaxNotes {
		return
	}
	note := &mdNote{id: noteID(name, len(d.notes)+1)}
	d.notes[label] = note
	if depth < mdMaxDepth {
		note.blocks, _ = d.parseBlocks(content, depth+1)
	}
}

// noteID is the n-th footnote's part of its id and address. The label is read
// as text first, so that a token written with an escape or entity, which the
// redaction of the source does not see, gets a number instead.
func noteID(name string, n int) string {
	id := strings.Trim(ghIDRe.ReplaceAllString(strings.ToLower(name), "-"), "-")
	text := unescapeMD(name)
	switch {
	case redact.String(text) != text || redact.String(id) != id:
		return "note-redacted-" + strconv.Itoa(n)
	case id == "":
		return "note"
	}
	return id
}

// htmlBlockEnd: lines[i] starts a raw HTML block (CommonMark's seven
// kinds); end is the index after its last line.
func htmlBlockEnd(lines []string, i int, paraOpen bool) (end int, ok bool) {
	t := strings.TrimLeft(lines[i], " ")
	if closes := htmlBlockCloser(t); closes != nil {
		for j := i; j < len(lines) && j-i < mdMaxHTMLLine; j++ {
			if closes(lines[j]) {
				return j + 1, true
			}
		}
		return min(len(lines), i+mdMaxHTMLLine), true
	}
	// The other kinds end at a blank line.
	if !html6Re.MatchString(t) && (paraOpen || !loneTag(t)) {
		return 0, false
	}
	j := i + 1
	for j < len(lines) && !isBlank(lines[j]) && j-i < mdMaxHTMLLine {
		j++
	}
	return j, true
}

// htmlBlockCloser tells the line that ends a block of kinds 1 to 5, which t
// starts; nil for the other kinds.
func htmlBlockCloser(t string) func(string) bool {
	holds := func(end string) func(string) bool {
		return func(l string) bool { return strings.Contains(l, end) }
	}
	switch {
	case html1Re.MatchString(t):
		return html1End.MatchString
	case strings.HasPrefix(t, "<!--"):
		return holds("-->")
	case strings.HasPrefix(t, "<?"):
		return holds("?>")
	case strings.HasPrefix(t, "<![CDATA["):
		return holds("]]>")
	case html4Re.MatchString(t):
		return holds(">")
	}
	return nil
}

// loneTag is CommonMark's kind 7: a complete open or closing tag alone on
// the line.
func loneTag(t string) bool {
	tag, ok := scanHTML(t, 0, htmlMemo{})
	if !ok || (tag.kind != 'o' && tag.kind != 'c') || !isBlank(t[tag.end:]) {
		return false
	}
	switch tag.name {
	case "script", "style", "pre", "textarea":
		return false
	}
	return true
}

// alertKind: a top-level block quote whose first line is "[!NOTE]" (or
// TIP, IMPORTANT, WARNING, CAUTION) followed by content is an alert.
func (d *mdDoc) alertKind(inner []string, depth int) string {
	if !d.gh || depth != 0 || len(inner) < 2 {
		return ""
	}
	m := alertRe.FindStringSubmatch(inner[0])
	if m == nil {
		return ""
	}
	for _, l := range inner[1:] {
		if !isBlank(l) {
			return strings.ToLower(m[1])
		}
	}
	return ""
}

// ghInline reads an emoji shortcode at ":" or math at "$"; false leaves the
// character as text.
func (p *inlineParser) ghInline(c byte) bool {
	if !p.doc.gh {
		return false
	}
	if c == ':' {
		s := p.src[p.pos:min(len(p.src), p.pos+43)]
		m := emojiRe.FindStringSubmatch(s)
		if m == nil {
			return false
		}
		e, ok := gemoji()[m[1]]
		if !ok {
			return false
		}
		p.root.append(&inode{kind: iEmoji, text: e, title: m[1]})
		p.pos += len(m[0])
		return true
	}
	return p.math()
}

// math reads "$$...$$" (shown as a display formula), "$`...`$" and
// "$...$".
func (p *inlineParser) math() bool {
	if p.memo == nil {
		p.memo = htmlMemo{}
	}
	switch rest := p.src[p.pos:]; {
	case strings.HasPrefix(rest, "$$"):
		return p.fencedMath("$$", true)
	case strings.HasPrefix(rest, "$`"):
		return p.fencedMath("`$", false)
	}
	return p.dollarMath()
}

// fencedMath reads math that starts with two characters and ends at closer.
func (p *inlineParser) fencedMath(closer string, display bool) bool {
	from := p.pos + 2
	e := p.memo.index(p.src, from, closer)
	if e < 0 {
		return false
	}
	return p.addMath(p.src[from:from+e], display, from+e+2)
}

func (p *inlineParser) addMath(tex string, display bool, end int) bool {
	if strings.TrimSpace(tex) == "" {
		return false
	}
	n := &inode{kind: iMath, text: tex}
	if display {
		n.dest = "display"
	}
	p.root.append(n)
	p.pos = end
	return true
}

// dollarMath reads "$...$": the opening "$" not followed by white space, the
// closing one not after white space nor before a digit.
func (p *inlineParser) dollarMath() bool {
	s, i := p.src, p.pos
	if i+1 >= len(s) || isMathSpace(s[i+1]) {
		return false
	}
	k, ok := p.nextDollar(i)
	if !ok || isMathSpace(s[k-1]) || k+1 < len(s) && isDigit(s[k+1]) {
		return false
	}
	return p.addMath(s[i+1:k], false, k+1)
}

func isMathSpace(c byte) bool { return c == ' ' || c == '\t' || c == '\n' }

// nextDollar is the first unescaped "$" after i. The positions are found
// once, so that many "$" cost linear time.
func (p *inlineParser) nextDollar(i int) (int, bool) {
	if p.dollars == nil {
		p.dollars = unescapedDollars(p.src)
	}
	for len(p.dollars) > 0 && p.dollars[0] <= i {
		p.dollars = p.dollars[1:]
	}
	if len(p.dollars) == 0 {
		return 0, false
	}
	return p.dollars[0], true
}

func unescapedDollars(s string) []int {
	at := []int{}
	for k := 0; k < len(s); k++ {
		switch s[k] {
		case '\\':
			k++
		case '$':
			at = append(at, k)
		}
	}
	return at
}

// footnoteRef reads "[^label]" of a defined footnote.
func (p *inlineParser) footnoteRef() bool {
	s := p.src[p.pos:min(len(p.src), p.pos+110)]
	m := fnRefRe.FindStringSubmatch(s)
	if m == nil || p.doc.notes[normLabel(m[1])] == nil {
		return false
	}
	if rest := p.src[p.pos+len(m[0]):]; strings.HasPrefix(rest, "(") || strings.HasPrefix(rest, "[") {
		return false
	}
	p.root.append(&inode{kind: iFootRef, text: normLabel(m[1])})
	p.pos += len(m[0])
	return true
}

// rawHTML reads one raw HTML tag (or comment and the like) at "<" and
// stores its allowed form.
func (p *inlineParser) rawHTML() bool {
	if p.memo == nil {
		p.memo = htmlMemo{}
	}
	t, ok := scanHTML(p.src, p.pos, p.memo)
	if !ok {
		return false
	}
	end := t.end
	if t.kind == 'o' && ghDropContent[t.name] && !t.self {
		if _, e := p.memo.closingTag(p.src, t.end, t.name); e >= 0 {
			end = e
		}
	}
	n := &inode{kind: iHTML, text: ghTagHTML(t)}
	if t.name == "img" && t.kind == 'o' {
		for _, a := range t.attrs {
			if a.name == "alt" {
				n.title = a.value
			}
		}
	}
	p.root.append(n)
	p.pos = end
	return true
}

// ghInlineNode writes the inline nodes only the GitHub mode makes.
func (r *mdRenderer) ghInlineNode(w *inlineWriter, c *inode) {
	d := r.doc
	switch c.kind {
	case iHTML:
		w.put(c.text)
		w.vis.WriteString(c.title)
	case iEmoji:
		w.vis.WriteString(c.text)
		w.put(`<span class="gh-emoji" role="img" aria-label="` + esc(strings.ReplaceAll(c.title, "_", " ")) + `" title=":` + esc(c.title) + `:">` + esc(c.text) + `</span>`)
	case iMath:
		t := redact.String(c.text)
		w.vis.WriteString(t)
		d.maths++
		switch {
		case d.maths > mdMaxMath:
			w.put("<code>" + esc(t) + "</code>")
		case c.dest == "display":
			w.put(`<span class="gh-math-display"><code class="gh-math-tex">` + esc(t) + `</code></span>`)
		default:
			w.put(`<span class="gh-math-inline"><code class="gh-math-tex">` + esc(t) + `</code></span>`)
		}
	case iFootRef:
		n := d.notes[c.text]
		if n == nil {
			return
		}
		if n.num == 0 {
			d.noteOrder = append(d.noteOrder, n)
			n.num = len(d.noteOrder)
		}
		n.refs++
		id := "user-content-fnref-" + n.id
		if n.refs > 1 {
			id += "-" + strconv.Itoa(n.refs)
		}
		num := strconv.Itoa(n.num)
		w.vis.WriteString(num)
		w.put(`<sup><a href="#user-content-fn-` + n.id + `" id="` + id + `" class="gh-fnref" aria-label="Footnote ` + num + `">` + num + `</a></sup>`)
	}
}

// ghEmailLinks writes text with bare e-mail addresses as mailto links
// (GFM's extended e-mail autolinks).
func ghEmailLinks(t string) string {
	var b strings.Builder
	last := 0
	for _, m := range ghEmailRe.FindAllStringIndex(t, 1000) {
		s, e := m[0], m[1]
		for e > s && t[e-1] == '.' {
			e--
		}
		if c := t[e-1]; c == '-' || c == '_' || s > 0 && (isIdent(t[s-1]) || t[s-1] == '/') {
			continue
		}
		addr := t[s:e]
		b.WriteString(esc(t[last:s]))
		b.WriteString(`<a href="mailto:` + esc(addr) + `" target="_blank" rel="noopener noreferrer nofollow">` + esc(addr) + `</a>`)
		last = e
	}
	b.WriteString(esc(t[last:]))
	return b.String()
}

var ghEmailRe = regexp.MustCompile(`[A-Za-z0-9._+-]+@[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+`)

// ghSlug is GitHub's heading anchor: lower case, punctuation removed,
// spaces as "-".
func ghSlug(text string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(text)) {
		switch {
		case r == ' ':
			b.WriteByte('-')
		case r == '-' || r == '_' || unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.Is(unicode.Mn, r) || unicode.Is(unicode.Mc, r):
			b.WriteRune(r)
		}
		if b.Len() > 200 {
			break
		}
	}
	return b.String()
}

// ghHeading writes a heading with its anchor, as GitHub does.
func (r *mdRenderer) ghHeading(b *mdBlock) {
	h, vis := r.inlineVis(b.text)
	slug := ghSlug(vis)
	if slug == "" {
		slug = "heading"
	}
	if r.doc.slugs == nil {
		r.doc.slugs = map[string]int{}
	}
	// A repeated anchor gets "-1", "-2", ... (the counter of each base is
	// kept under "\x00"+base, so many equal headings cost linear time).
	base := slug
	if _, used := r.doc.slugs[slug]; used {
		n := r.doc.slugs["\x00"+base]
		for {
			n++
			slug = base + "-" + strconv.Itoa(n)
			if _, used := r.doc.slugs[slug]; !used {
				break
			}
		}
		r.doc.slugs["\x00"+base] = n
	}
	r.doc.slugs[slug] = 1
	lvl := strconv.Itoa(b.level)
	id := slug // letters, digits, marks, "-" and "_" only (ghSlug)
	r.out.WriteString(`<div class="markdown-heading"><h` + lvl + ` class="heading-element">` + h + `</h` + lvl + `>` +
		`<a id="user-content-` + id + `" class="anchor" aria-label="` + esc("Permalink: "+redact.Line(vis, 200)) + `" href="#` + id + `">` +
		`<span class="gh-icon" data-icon="link"></span></a></div>` + "\n")
}

// ghCode writes a fenced or indented code block: a diagram, a formula, a
// suggestion, a diff or highlighted code.
func (r *mdRenderer) ghCode(b *mdBlock) {
	d := r.doc
	code := redact.String(b.text)
	lang := strings.ToLower(b.info)
	switch lang {
	case "mermaid":
		if d.diagrams < mdMaxDiagrams {
			d.diagrams++
			r.out.WriteString(`<div class="gh-mermaid"><pre class="gh-mermaid-src"><code>` + esc(code) + "</code></pre></div>\n")
			return
		}
	case "math":
		d.maths++
		if d.maths <= mdMaxMath {
			r.out.WriteString(`<div class="gh-math-block"><code class="gh-math-tex">` + esc(code) + "</code></div>\n")
			return
		}
	case "suggestion":
		r.out.WriteString(`<div class="gh-suggestion"><div class="gh-suggestion-head">Suggested change</div><table class="gh-suggestion-lines"><tbody>`)
		for _, l := range strings.Split(code, "\n") {
			if r.full() {
				break
			}
			r.out.WriteString(`<tr class="gh-suggestion-add"><td class="gh-suggestion-sign">+</td><td class="gh-suggestion-code">` + esc(l) + `</td></tr>`)
		}
		r.out.WriteString("</tbody></table></div>\n")
		return
	case "diff", "patch":
		r.out.WriteString(`<div class="highlight highlight-source-diff"><pre>` + highlightDiff(code) + "</pre></div>\n")
		return
	}
	if h, ok := Highlight(lang, code); ok {
		r.out.WriteString(`<div class="highlight highlight-` + HighlightScope(lang) + `"><pre>` + h + "</pre></div>\n")
		return
	}
	r.out.WriteString(`<div class="gh-snippet"><pre><code>` + esc(code) + "</code></pre></div>\n")
}

// ghBlock writes a raw HTML block, a math block or an alert.
func (r *mdRenderer) ghBlock(b *mdBlock) {
	switch b.kind {
	case mdHTML:
		w := &htmlWriter{inlineWriter{room: r.room()}}
		w.sanitize(redact.String(b.text))
		if vis := w.vis.String(); redact.String(vis) != vis {
			r.out.WriteString("<p>" + strings.ReplaceAll(esc(redact.String(vis)), "\n", "<br>\n") + "</p>\n")
			return
		}
		r.cut = r.cut || w.cut
		r.out.WriteString(w.html.String() + "\n")
	case mdMath:
		r.doc.maths++
		t := esc(redact.String(b.text))
		if r.doc.maths > mdMaxMath {
			r.out.WriteString("<pre><code>" + t + "</code></pre>\n")
			return
		}
		r.out.WriteString(`<div class="gh-math-block"><code class="gh-math-tex">` + t + "</code></div>\n")
	case mdAlert:
		r.out.WriteString(`<div class="markdown-alert markdown-alert-` + b.info + `"><p class="markdown-alert-title">` +
			`<span class="gh-icon" data-icon="` + b.info + `"></span>` + alertName[b.info] + "</p>\n")
		r.blocks(b.children, false)
		r.out.WriteString("</div>\n")
	}
}

// footnotes writes the footnotes that were referenced, in the order of
// their first reference, each with a link back to it.
func (r *mdRenderer) footnotes() {
	d := r.doc
	if len(d.noteOrder) == 0 || r.cut {
		return
	}
	r.out.WriteString(`<section class="footnotes" aria-label="Footnotes"><h2 class="sr-only">Footnotes</h2>` + "\n<ol>\n")
	for k := 0; k < len(d.noteOrder) && !r.cut; k++ {
		n := d.noteOrder[k]
		sub := &mdRenderer{doc: d, before: r.before + r.out.Len()}
		sub.blocks(n.blocks, false)
		if sub.cut {
			r.cut = true
		}
		body := sub.out.String()
		back := `<a href="#user-content-fnref-` + n.id + `" class="data-footnote-backref" aria-label="Back to reference ` + strconv.Itoa(n.num) + `">↩</a>`
		if strings.HasSuffix(body, "</p>\n") {
			body = strings.TrimSuffix(body, "</p>\n") + " " + back + "</p>\n"
		} else {
			body += "<p>" + back + "</p>\n"
		}
		r.out.WriteString(`<li id="user-content-fn-` + n.id + `">` + "\n" + body + "</li>\n")
		r.full()
	}
	r.out.WriteString("</ol>\n</section>\n")
}
