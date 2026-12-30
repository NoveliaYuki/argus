package prdrafts

// A small, safe renderer for GitHub-flavoured markdown, written for the
// PR previews. It follows the CommonMark and GFM rules where they matter
// for pull-request descriptions (headings, emphasis, strikethrough, links,
// autolinks, lists, task lists, code spans, fenced and indented code, block
// quotes, tables, horizontal rules, line breaks) and is safe by
// construction:
//
//   - all text is escaped; the only tags in the output are the ones the
//     renderer writes, with fixed attributes;
//   - raw HTML in the source is shown as text;
//   - links are kept only for http, https and mailto addresses and open in
//     a new tab without referrer; other links show their text;
//   - images are never fetched: a small placeholder shows the alt text;
//   - all text is redacted: the whole source first, then every piece of
//     text and every address again as it is written, and a block whose
//     visible text still reveals a secret is shown as plain redacted text;
//   - work is bounded: nesting depth, delimiters, brackets, table cells and
//     the scanning of link destinations and autolinks have fixed budgets, a
//     reference definition is redacted and checked once for all its uses, and
//     the output has a limit, so hostile input takes time linear in its size.
//     The limit cuts inside paragraphs, headings, lists, tables, quotes,
//     footnotes, raw HTML and suggestions. A diff, highlighted or plain code,
//     a diagram and a formula are written whole: they grow by no more than a
//     fixed factor of their own text, and the next block is cut.

import (
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"

	"agentmonitor/internal/redact"
)

// Limits of the renderer.
const (
	mdMaxDepth       = 16      // nested block quotes and lists
	mdMaxRefs        = 1000    // link reference definitions
	mdMaxTableCols   = 64      // columns of one table
	mdMaxTableCells  = 50000   // cells of all tables together
	mdMaxDelims      = 4000    // emphasis delimiter runs per paragraph
	mdMaxBrackets    = 1000    // open "[" per paragraph
	mdMaxOutput      = 8 << 20 // rendered bytes
	mdMaxLabel       = 999     // characters of a link label
	mdMaxParenDepth  = 32      // nested parentheses in a link destination
	mdMaxInlineDepth = 64      // nested emphasis written as tags
)

// RenderMarkdown renders GitHub-flavoured markdown as safe HTML. Input
// longer than MaxBodySize is cut.
func RenderMarkdown(src string) string { return renderMarkdown(src, false) }

func renderMarkdown(src string, gh bool) string {
	if len(src) > MaxBodySize {
		src = src[:MaxBodySize]
	}
	src = strings.ToValidUTF8(src, "�")
	src = strings.ReplaceAll(src, "\x00", "�")
	src = redact.String(src)
	src = strings.ReplaceAll(src, "\r\n", "\n")
	src = strings.ReplaceAll(src, "\r", "\n")
	lines := strings.Split(src, "\n")
	for i, l := range lines {
		lines[i] = expandTabs(l)
	}
	d := &mdDoc{refs: map[string]*mdRef{}, gh: gh}
	blocks, _ := d.parseBlocks(lines, 0)
	r := &mdRenderer{doc: d}
	r.blocks(blocks, false)
	if gh {
		r.footnotes()
	}
	if r.cut {
		return balanced(r.out.String()) + `<p class="md-cut">The rest of the description is too long to show.</p>` + "\n"
	}
	return r.out.String()
}

// balanced closes what a cut output left open, because the limit fell between
// the two tags of an element of raw HTML: before the closing tag of what is
// around it, or at the end, so that the cut notice is never inside.
func balanced(out string) string {
	var b strings.Builder
	var open []string
	count := map[string]int{}
	closeDownTo := func(name string) {
		for len(open) > 0 {
			top := open[len(open)-1]
			open = open[:len(open)-1]
			count[top]--
			if top == name {
				return
			}
			b.WriteString("</" + top + ">")
		}
	}
	// Text and attribute values are escaped, so every "<" starts a tag.
	last := 0
	for at := 0; ; at++ {
		i := strings.IndexByte(out[at:], '<')
		if i < 0 {
			break
		}
		at += i
		end := strings.IndexByte(out[at:], '>')
		if end < 0 {
			break
		}
		name, closing := strings.CutPrefix(out[at+1:at+end], "/")
		name, _, _ = strings.Cut(name, " ")
		switch {
		case !closing:
			if !ghVoid[name] && name != "input" {
				open = append(open, name)
				count[name]++
			}
		case count[name] > 0:
			b.WriteString(out[last:at])
			closeDownTo(name)
			last = at
		}
	}
	b.WriteString(out[last:])
	closeDownTo("")
	return b.String()
}

// SafeURL reports whether u may become a link: http and https addresses
// with a host, and mailto addresses. Control characters and white space
// anywhere refuse it.
func SafeURL(u string) bool {
	if u == "" || len(u) > 8192 || strings.IndexFunc(u, refusedInURL) >= 0 {
		return false
	}
	i := strings.IndexByte(u, ':')
	if i <= 0 {
		return false
	}
	switch strings.ToLower(u[:i]) {
	case "http", "https":
		if !strings.HasPrefix(u[i+1:], "//") {
			return false
		}
		p, err := url.Parse(u)
		return err == nil && p.Host != "" && p.Hostname() != "" && p.User == nil
	case "mailto":
		return len(u) > i+1 && !strings.ContainsAny(u[i+1:], "<>\"")
	}
	return false
}

func refusedInURL(r rune) bool {
	return r < 0x21 || r == 0x7f || unicode.IsSpace(r) || r == utf8.RuneError || (r >= 0x80 && r <= 0x9f)
}
