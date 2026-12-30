package prdrafts

// The writing of the Markdown renderer: blocks and inline nodes as HTML.

import (
	"html"
	"strconv"
	"strings"

	"agentmonitor/internal/redact"
)

type mdRenderer struct {
	doc    *mdDoc
	before int // bytes written ahead of out: a footnote's text comes after the rest
	out    strings.Builder
	cut    bool // something was left out because of mdMaxOutput
}

// full reports whether the output has passed its limit, so that what is
// still to be written is left out.
func (r *mdRenderer) full() bool {
	if r.room() < 0 {
		r.cut = true
	}
	return r.cut
}

// room is how much may still be written, negative past the limit.
func (r *mdRenderer) room() int { return mdMaxOutput - r.before - r.out.Len() }

// inlineWriter collects what a block contains: its HTML up to a limit, and
// all of its visible text, because the check for secrets needs the whole.
type inlineWriter struct {
	html, vis strings.Builder
	room      int
	cut       bool // some HTML was left out
}

func (w *inlineWriter) full() bool {
	if w.html.Len() > w.room {
		w.cut = true
	}
	return w.cut
}

func (w *inlineWriter) put(html string) {
	if html != "" && !w.full() {
		w.html.WriteString(html)
	}
}

// enclose writes what is inside between two tags, both or none of them.
func (w *inlineWriter) enclose(open, end string, inside func()) {
	if w.full() {
		inside()
		return
	}
	w.html.WriteString(open)
	inside()
	w.html.WriteString(end)
}

func esc(s string) string { return html.EscapeString(s) }

func (r *mdRenderer) blocks(bs []*mdBlock, tight bool) {
	for _, b := range bs {
		if r.full() {
			return
		}
		switch b.kind {
		case mdPara:
			if tight {
				r.out.WriteString(r.inline(b.text))
				r.out.WriteByte('\n')
			} else {
				r.out.WriteString("<p>" + r.inline(b.text) + "</p>\n")
			}
		case mdHeading:
			if r.doc.gh {
				r.ghHeading(b)
				continue
			}
			h := strconv.Itoa(b.level)
			r.out.WriteString("<h" + h + ">" + r.inline(b.text) + "</h" + h + ">\n")
		case mdHR:
			r.out.WriteString("<hr>\n")
		case mdHTML, mdMath, mdAlert:
			r.ghBlock(b)
		case mdCode:
			if r.doc.gh {
				r.ghCode(b)
				continue
			}
			code := b.text
			if code != "" {
				code += "\n"
			}
			r.out.WriteString("<pre><code>" + esc(redact.String(code)) + "</code></pre>\n")
		case mdQuote:
			r.out.WriteString("<blockquote>\n")
			r.blocks(b.children, false)
			r.out.WriteString("</blockquote>\n")
		case mdList:
			r.list(b)
		case mdTable:
			r.table(b)
		}
	}
}

func (r *mdRenderer) list(b *mdBlock) {
	tag := "ul"
	if b.ordered {
		tag = "ol"
	}
	open := "<" + tag
	for _, it := range b.children {
		if it.task != 0 {
			open += ` class="contains-task-list"`
			break
		}
	}
	if b.ordered && b.start != 1 {
		open += ` start="` + strconv.Itoa(b.start) + `"`
	}
	r.out.WriteString(open + ">\n")
	for _, it := range b.children {
		if r.full() {
			break
		}
		switch it.task {
		case 0:
			r.out.WriteString("<li>")
		case 1:
			r.out.WriteString(`<li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled> `)
		case 2:
			r.out.WriteString(`<li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled checked> `)
		}
		if len(it.children) > 0 && !(b.tight && it.children[0].kind == mdPara) {
			r.out.WriteByte('\n')
		}
		r.blocks(it.children, b.tight)
		r.out.WriteString("</li>\n")
	}
	r.out.WriteString("</" + tag + ">\n")
}

func (r *mdRenderer) table(b *mdBlock) {
	r.out.WriteString("<table>\n<thead>\n")
	cell := func(tag, align, text string) {
		r.out.WriteString("<" + tag)
		if align != "" {
			r.out.WriteString(` class="md-align-` + align + `"`)
		}
		r.out.WriteString(">" + r.inline(text) + "</" + tag + ">\n")
	}
	body := false
	for i, row := range b.rows {
		if i > 0 && r.full() {
			break
		}
		if i == 1 {
			r.out.WriteString("<tbody>\n")
			body = true
		}
		r.out.WriteString("<tr>\n")
		for c, text := range row {
			if i == 0 {
				cell("th", b.align[c], text)
			} else {
				cell("td", b.align[c], text)
			}
		}
		r.out.WriteString("</tr>\n")
		if i == 0 {
			r.out.WriteString("</thead>\n")
		}
	}
	if body {
		r.out.WriteString("</tbody>\n")
	}
	r.out.WriteString("</table>\n")
}

// inline renders inline markdown. When the visible text, read as a whole,
// still contains something redaction would mask (a secret split by markup,
// or assembled from escapes), the block falls back to plain redacted text.
func (r *mdRenderer) inline(src string) string {
	out, _ := r.inlineVis(src)
	return out
}

// inlineVis is inline that also returns the visible text.
func (r *mdRenderer) inlineVis(src string) (string, string) {
	root := parseInline(src, r.doc)
	w := &inlineWriter{room: r.room()}
	r.renderInline(w, root, false, 0)
	v := w.vis.String()
	if redact.String(v) == v {
		r.cut = r.cut || w.cut
		return w.html.String(), v
	}
	var plain strings.Builder
	plainText(&plain, root)
	p := redact.String(plain.String())
	return strings.ReplaceAll(esc(p), "\n", "<br>\n"), p
}

func plainText(b *strings.Builder, n *inode) {
	for c := n.first; c != nil; c = c.next {
		switch c.kind {
		case iText, iCode, iEmoji, iMath:
			b.WriteString(c.text)
		case iBreak:
			b.WriteByte('\n')
		default:
			plainText(b, c)
		}
	}
}

func (r *mdRenderer) renderInline(w *inlineWriter, n *inode, inLink bool, depth int) {
	for c := n.first; c != nil; c = c.next {
		switch c.kind {
		case iText:
			c = r.textRun(w, c, inLink)
		case iCode:
			t := redact.String(c.text)
			w.vis.WriteString(t)
			w.put("<code>" + esc(t) + "</code>")
		case iBreak:
			w.vis.WriteByte('\n')
			w.put("<br>\n")
		case iEmph, iStrong, iDel:
			r.emphasis(w, c, inLink, depth)
		case iLink:
			r.link(w, c, inLink, depth)
		case iImage:
			r.image(w, c)
		default:
			r.ghInlineNode(w, c)
		}
	}
}

// textRun writes c and the text nodes that follow it as one piece, so that
// it is redacted as a whole, and returns the last of them.
func (r *mdRenderer) textRun(w *inlineWriter, c *inode, inLink bool) *inode {
	t := c.text
	if c.next != nil && c.next.kind == iText {
		var m strings.Builder
		m.WriteString(t)
		for c.next != nil && c.next.kind == iText {
			c = c.next
			m.WriteString(c.text)
		}
		t = m.String()
	}
	t = redact.String(t)
	w.vis.WriteString(t)
	if r.doc.gh && !inLink && strings.IndexByte(t, '@') > 0 {
		w.put(ghEmailLinks(t))
		return c
	}
	w.put(esc(t))
	return c
}

func (r *mdRenderer) emphasis(w *inlineWriter, c *inode, inLink bool, depth int) {
	tag := map[ikind]string{iEmph: "em", iStrong: "strong", iDel: "del"}[c.kind]
	if depth >= mdMaxInlineDepth {
		r.renderInline(w, c, inLink, depth)
		return
	}
	w.enclose("<"+tag+">", "</"+tag+">", func() { r.renderInline(w, c, inLink, depth+1) })
}

// link writes a link, or only its text when its address may not be one.
func (r *mdRenderer) link(w *inlineWriter, c *inode, inLink bool, depth int) {
	tag := ""
	switch {
	case inLink: // links may not contain links
	case c.ref != nil:
		tag = c.ref.tag
	default:
		tag = linkTag(c.dest, c.title, r.doc.gh)
	}
	if tag == "" {
		r.renderInline(w, c, inLink, depth)
		return
	}
	w.enclose(tag, "</a>", func() { r.renderInline(w, c, true, depth) })
}

// linkTag is the "<a ...>" of a link, its address and title redacted; "" when
// the address may not be a link.
func linkTag(dest, title string, gh bool) string {
	href := redact.String(strings.TrimSpace(dest))
	if gh && strings.HasPrefix(href, "#") {
		if h, ok := ghHref(href); ok {
			return `<a href="` + esc(h) + `">`
		}
	}
	if !SafeURL(href) {
		return ""
	}
	tag := `<a href="` + esc(href) + `" target="_blank" rel="noopener noreferrer nofollow"`
	if title != "" {
		tag += ` title="` + esc(redact.Line(title, 300)) + `"`
	}
	return tag + ">"
}

// image writes the placeholder of an image, which is never fetched.
func (r *mdRenderer) image(w *inlineWriter, c *inode) {
	var alt strings.Builder
	plainText(&alt, c)
	a := redact.Line(alt.String(), 300)
	w.vis.WriteString(a)
	if r.doc.gh {
		w.put(ghImage(a))
		return
	}
	label := a
	if label == "" {
		label = "image"
	}
	w.put(`<span class="md-image" title="Image not loaded">` + esc(label) + `</span>`)
}
