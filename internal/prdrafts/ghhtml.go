package prdrafts

// Raw HTML in the "Render like GitHub" mode (RenderMarkdownGitHub).
//
// GitHub lets a description use a fixed list of HTML elements and
// attributes and removes everything else. This file recognises raw HTML the
// way CommonMark does (open and closing tags, comments, processing
// instructions, declarations, CDATA) and writes back only the allowed part:
//
//   - allowed elements keep only allowed attributes, re-quoted and escaped,
//     their values redacted; "class", "style", event attributes and
//     anything else are dropped (so a draft can never borrow the page's own
//     classes);
//   - "id" and "name" become ids prefixed "user-content-", as on GitHub;
//   - links keep http, https and mailto addresses and "#fragment" links
//     within the description; other addresses are dropped;
//   - images are never fetched: <img> becomes the bordered placeholder with
//     its alt text, <source> is dropped and <picture> keeps only its
//     fallback;
//   - script, style and the other elements whose content is not text are
//     removed with their content; comments are removed;
//   - every other "<" is written as "&lt;".
//
// The page copies the result through its own allowlist again before
// showing it (web/sections/prrender.js).

import (
	"html"
	"math"
	"regexp"
	"strings"

	"agentmonitor/internal/redact"
)

// ghTags are the elements a description may use (GitHub's allowlist, less
// the form-like ones it never renders).
var ghTags = setOf("h1", "h2", "h3", "h4", "h5", "h6", "br", "b", "i", "strong", "em", "a", "pre", "code",
	"img", "tt", "div", "ins", "del", "sup", "sub", "p", "picture", "ol", "ul", "table", "thead", "tbody",
	"tfoot", "blockquote", "dl", "dt", "dd", "kbd", "q", "samp", "var", "hr", "ruby", "rt", "rp", "li", "tr",
	"td", "th", "s", "strike", "summary", "details", "caption", "figure", "figcaption", "abbr", "bdo", "cite",
	"dfn", "mark", "small", "source", "span", "time", "wbr")

// ghVoid are elements without content or closing tag.
var ghVoid = setOf("br", "hr", "img", "source", "wbr")

// ghBoolean are attributes written without a value.
var ghBoolean = setOf("open", "reversed", "compact", "noshade", "nowrap")

// ghDropContent are elements removed together with what is inside them.
var ghDropContent = setOf("script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes",
	"noscript", "plaintext", "template", "svg", "math", "object", "embed", "select", "option", "frameset",
	"frame", "applet", "head", "audio", "video", "canvas", "dialog", "form", "button", "portal", "slot")

// ghAttrs are the attributes kept on any allowed element (values are
// checked further by ghAttrValue).
var ghAttrs = setOf("abbr", "align", "alt", "aria-hidden", "aria-label", "axis", "border", "cellpadding",
	"cellspacing", "char", "charoff", "clear", "color", "cols", "colspan", "compact", "datetime", "dir",
	"headers", "height", "hspace", "lang", "noshade", "nowrap", "open", "reversed", "rows", "rowspan",
	"rules", "scope", "span", "start", "summary", "title", "type", "valign", "value", "vspace", "width",
	"itemprop", "id", "name", "href", "src", "srcset")

func setOf(names ...string) map[string]bool {
	m := make(map[string]bool, len(names))
	for _, n := range names {
		m[n] = true
	}
	return m
}

// The image placeholder's note.
const ghImageNote = "images load from the network; this preview never fetches"

// htmlAttr is one attribute of a scanned tag ("" value when it had none).
type htmlAttr struct{ name, value string }

// htmlTag is a scanned piece of raw HTML.
type htmlTag struct {
	kind  byte // 'o' open tag, 'c' closing tag, '!' comment, declaration, processing instruction or CDATA
	name  string
	attrs []htmlAttr
	self  bool // "/>"
	end   int  // index after the tag
}

var (
	ghTagNameRe  = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9-]*`)
	ghAttrNameRe = regexp.MustCompile(`^[A-Za-z_:][A-Za-z0-9_.:-]*`)
	ghIDRe       = regexp.MustCompile(`[^A-Za-z0-9_.:-]+`)
	ghNumberRe   = regexp.MustCompile(`^-?[0-9]{1,6}%?$`)
)

// htmlMemo remembers, per text searched for, where it was found and from
// where on it does not occur any more, so that many openers with no end, or
// with the same one far away, cost linear time.
type htmlMemo map[string]*htmlSearch

// htmlSearch is what the searches for one text have shown.
type htmlSearch struct {
	from, at int // the last find: at is the first place from "from" on
	gone     int // the text is not found from here on
	tagEnd   int // closingTag: the index after the tag at at, -1 when it has no end, 0 when not read yet
}

// search returns what find returns, the distance from "from" to the text or
// -1, and calls it only when earlier searches do not tell.
func (m htmlMemo) search(key string, from int, find func() int) int {
	h := m[key]
	if h == nil {
		h = &htmlSearch{at: -1, gone: math.MaxInt}
		m[key] = h
	}
	switch {
	case from >= h.gone:
		return -1
	case from >= h.from && from <= h.at:
		return h.at - from
	}
	j := find()
	if j < 0 {
		h.gone = from
	} else {
		h.from, h.at, h.tagEnd = from, from+j, 0
	}
	return j
}

// index is strings.Index(s[from:], sub) relative to from, or -1.
func (m htmlMemo) index(s string, from int, sub string) int {
	if from > len(s) {
		return -1
	}
	return m.search(sub, from, func() int { return strings.Index(s[from:], sub) })
}

// closingTag finds the first "</name" from "from" on, in any case (name is
// lower case). at is -1 when there is none, end the index after the tag or -1
// when it is not a whole one.
func (m htmlMemo) closingTag(s string, from int, name string) (at, end int) {
	sub := "</" + name
	key := "fold:" + sub
	if m.search(key, from, func() int { return indexFold(s[from:], sub) }) < 0 {
		return -1, -1
	}
	h := m[key]
	if h.tagEnd == 0 {
		h.tagEnd = -1
		if c, ok := scanClosingTag(s[h.at+1:], h.at); ok {
			h.tagEnd = c.end
		}
	}
	return h.at, h.tagEnd
}

// indexFold is strings.Index ignoring ASCII case.
func indexFold(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i]|0x20 == sub[0]|0x20 && strings.EqualFold(s[i:i+len(sub)], sub) {
			return i
		}
	}
	return -1
}

// scanHTML reads a raw HTML construct starting at s[i] == '<' (CommonMark's
// grammar); ok is false when s[i:] is not raw HTML.
func scanHTML(s string, i int, memo htmlMemo) (htmlTag, bool) {
	if i >= len(s) || s[i] != '<' {
		return htmlTag{}, false
	}
	switch rest := s[i+1:]; {
	case strings.HasPrefix(rest, "!"), strings.HasPrefix(rest, "?"):
		return scanSkipped(s, i, memo)
	case strings.HasPrefix(rest, "/"):
		return scanClosingTag(rest, i)
	}
	return scanOpenTag(s, i, memo)
}

// scanSkipped reads a comment, processing instruction, CDATA section or
// declaration at s[i:], which starts with "<!" or "<?".
func scanSkipped(s string, i int, memo htmlMemo) (htmlTag, bool) {
	rest := s[i+1:]
	at := i + 1 // rest[k] is s[at+k]
	switch {
	case strings.HasPrefix(rest, "!--"):
		body := rest[3:]
		if strings.HasPrefix(body, ">") {
			return htmlTag{kind: '!', end: i + 5}, true
		}
		if strings.HasPrefix(body, "->") {
			return htmlTag{kind: '!', end: i + 6}, true
		}
		return memo.skipped(s, at+3, "-->")
	case strings.HasPrefix(rest, "?"):
		return memo.skipped(s, at+1, "?>")
	case strings.HasPrefix(rest, "![CDATA["):
		return memo.skipped(s, at+8, "]]>")
	case len(rest) > 1 && (rest[1]|0x20) >= 'a' && (rest[1]|0x20) <= 'z':
		return memo.skipped(s, at, ">")
	}
	return htmlTag{}, false
}

// skipped is a construct that ends with the next closer from i.
func (m htmlMemo) skipped(s string, i int, closer string) (htmlTag, bool) {
	j := m.index(s, i, closer)
	if j < 0 {
		return htmlTag{}, false
	}
	return htmlTag{kind: '!', end: i + j + len(closer)}, true
}

// scanClosingTag reads "</name>"; rest is what follows the "<" at i.
func scanClosingTag(rest string, i int) (htmlTag, bool) {
	name := ghTagNameRe.FindString(rest[1:])
	if name == "" {
		return htmlTag{}, false
	}
	j := skipHTMLSpace(rest, 1+len(name))
	if j >= len(rest) || rest[j] != '>' {
		return htmlTag{}, false
	}
	return htmlTag{kind: 'c', name: strings.ToLower(name), end: i + 1 + j + 1}, true
}

// scanOpenTag reads an open tag at s[i:] with at most 256 attributes.
func scanOpenTag(s string, i int, memo htmlMemo) (htmlTag, bool) {
	rest := s[i+1:]
	name := ghTagNameRe.FindString(rest)
	if name == "" {
		return htmlTag{}, false
	}
	t := htmlTag{kind: 'o', name: strings.ToLower(name)}
	j := len(name)
	for n := 0; n <= 256; n++ {
		k := skipHTMLSpace(rest, j)
		if k >= len(rest) {
			break
		}
		if rest[k] == '>' {
			t.end = i + 1 + k + 1
			return t, true
		}
		if strings.HasPrefix(rest[k:], "/>") {
			t.self = true
			t.end = i + 1 + k + 2
			return t, true
		}
		if k == j { // attributes need white space before them
			break
		}
		a, next, ok := scanAttribute(s, i+1, k, memo)
		if !ok {
			break
		}
		t.attrs = append(t.attrs, a)
		j = next
	}
	return htmlTag{}, false
}

// scanAttribute reads the attribute at s[at+k:] and returns the index after
// it, counted from at as k is.
func scanAttribute(s string, at, k int, memo htmlMemo) (htmlAttr, int, bool) {
	rest := s[at:]
	name := ghAttrNameRe.FindString(rest[k:])
	if name == "" {
		return htmlAttr{}, 0, false
	}
	k += len(name)
	a := htmlAttr{name: strings.ToLower(name)}
	v := skipHTMLSpace(rest, k)
	if v >= len(rest) || rest[v] != '=' {
		return a, k, true
	}
	v = skipHTMLSpace(rest, v+1)
	if v >= len(rest) {
		return htmlAttr{}, 0, false
	}
	value, end, ok := scanValue(s, at, v, memo)
	a.value = value
	return a, end, ok
}

// scanValue reads a quoted or bare attribute value at s[at+v:].
func scanValue(s string, at, v int, memo htmlMemo) (string, int, bool) {
	rest := s[at:]
	if q := rest[v]; q == '"' || q == '\'' {
		e := memo.index(s, at+v+1, string(q))
		if e < 0 {
			return "", 0, false
		}
		return rest[v+1 : v+1+e], v + 1 + e + 1, true
	}
	e := v
	for e < len(rest) && !isHTMLSpace(rest[e]) && !strings.ContainsRune("\"'=<>`", rune(rest[e])) {
		e++
	}
	if e == v {
		return "", 0, false
	}
	return rest[v:e], e, true
}

func skipHTMLSpace(s string, i int) int {
	for i < len(s) && isHTMLSpace(s[i]) {
		i++
	}
	return i
}

func isHTMLSpace(c byte) bool { return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f' }

// ghUserID turns a draft's id or name into the id GitHub gives it.
func ghUserID(v string) string {
	v = ghIDRe.ReplaceAllString(strings.TrimSpace(v), "-")
	if v == "" || len(v) > 200 {
		return ""
	}
	return "user-content-" + v
}

// ghHref checks a link address for the GitHub mode: http, https and mailto
// addresses, and "#fragment" links inside the description.
func ghHref(v string) (string, bool) {
	v = strings.TrimSpace(v)
	if strings.HasPrefix(v, "#") && len(v) > 1 && len(v) < 300 && !strings.ContainsAny(v, " \t\n\"<>") {
		return v, true
	}
	if SafeURL(v) {
		return v, true
	}
	return "", false
}

// ghAttrValue checks one attribute value; ok false drops the attribute.
func ghAttrValue(tag, name, v string) (string, bool) {
	v = redact.String(html.UnescapeString(v))
	if len(v) > 1000 {
		return "", false
	}
	if ghBoolean[name] {
		return "", true
	}
	switch name {
	case "href", "src", "srcset":
		return "", false // handled by the element
	case "id", "name":
		id := ghUserID(v)
		return id, id != ""
	case "type":
		if tag != "ol" && tag != "ul" && tag != "li" {
			return "", false
		}
	case "start", "value", "colspan", "rowspan", "span", "border", "cellpadding", "cellspacing",
		"width", "height", "hspace", "vspace", "cols", "rows":
		if !ghNumberRe.MatchString(strings.TrimSpace(v)) {
			return "", false
		}
	}
	for _, r := range v {
		if r < 0x20 && r != '\t' {
			return "", false
		}
	}
	return v, true
}

// ghImage is the placeholder written instead of an image.
func ghImage(alt string) string {
	alt = redact.Line(alt, 300)
	label := alt
	if label == "" {
		label = "image"
	}
	return `<span class="gh-image" role="img" aria-label="` + esc("Image (not loaded): "+label) + `">` +
		`<span class="gh-image-alt">` + esc(label) + `</span>` +
		`<span class="gh-image-note">` + ghImageNote + `</span></span>`
}

// ghTagHTML writes the allowed form of one scanned tag ("" when it is
// dropped).
func ghTagHTML(t htmlTag) string {
	if t.kind == '!' || !ghTags[t.name] {
		return ""
	}
	switch t.name {
	case "picture", "source":
		return ""
	case "img":
		return ghImageTag(t)
	}
	if t.kind == 'c' {
		if ghVoid[t.name] {
			return ""
		}
		return "</" + t.name + ">"
	}
	var b strings.Builder
	b.WriteString("<" + t.name)
	ghWriteAttrs(&b, t)
	b.WriteString(">")
	// A self-closed non-void element is opened and closed at once.
	if t.self && !ghVoid[t.name] && t.name != "a" {
		b.WriteString("</" + t.name + ">")
	}
	return b.String()
}

func ghImageTag(t htmlTag) string {
	if t.kind != 'o' {
		return ""
	}
	alt := ""
	for _, a := range t.attrs {
		if a.name == "alt" {
			alt = html.UnescapeString(a.value)
		}
	}
	return ghImage(alt)
}

// ghWriteAttrs writes the allowed attributes of an open tag, each once.
func ghWriteAttrs(b *strings.Builder, t htmlTag) {
	seen := map[string]bool{}
	for _, a := range t.attrs {
		if seen[a.name] || !ghAttrs[a.name] {
			continue
		}
		seen[a.name] = true
		if a.name == "href" {
			ghWriteHref(b, t.name, a.value)
			continue
		}
		v, ok := ghAttrValue(t.name, a.name, a.value)
		if !ok {
			continue
		}
		if a.name == "name" {
			// On a link "name" is the older way to give an id.
			if seen["id"] || t.name != "a" {
				continue
			}
			a.name = "id"
			seen["id"] = true
		}
		b.WriteString(" " + a.name)
		if v != "" || !ghBoolean[a.name] {
			b.WriteString(`="` + esc(v) + `"`)
		}
	}
}

func ghWriteHref(b *strings.Builder, tag, value string) {
	if tag != "a" {
		return
	}
	href, ok := ghHref(redact.String(html.UnescapeString(value)))
	if !ok {
		return
	}
	b.WriteString(` href="` + esc(href) + `"`)
	if !strings.HasPrefix(href, "#") {
		b.WriteString(` target="_blank" rel="noopener noreferrer nofollow"`)
	}
}

// htmlWriter collects an HTML block's allowed form and its visible text.
type htmlWriter struct{ inlineWriter }

// text writes what is between two tags, with "<", ">" and a lone "&"
// escaped.
func (w *htmlWriter) text(s string) {
	w.vis.WriteString(html.UnescapeString(s))
	if s == "" || w.full() {
		return
	}
	for i := 0; i < len(s); i++ {
		switch c := s[i]; c {
		case '<':
			w.html.WriteString("&lt;")
		case '>':
			w.html.WriteString("&gt;")
		case '&':
			if m := entityRe.FindString(s[i:min(len(s), i+40)]); m != "" {
				w.html.WriteString(m)
				i += len(m) - 1
			} else {
				w.html.WriteString("&amp;")
			}
		default:
			w.html.WriteByte(c)
		}
	}
}

func (w *htmlWriter) tag(t htmlTag) {
	if t.name == "img" && t.kind == 'o' {
		for _, a := range t.attrs {
			if a.name == "alt" {
				w.vis.WriteString(html.UnescapeString(a.value))
			}
		}
	}
	w.put(ghTagHTML(t))
}

// dropped is the index after the element that t opens, which is removed with
// its content: after its closing tag, or the end of src.
func dropped(src string, t htmlTag, memo htmlMemo) int {
	at, end := memo.closingTag(src, t.end, t.name)
	switch {
	case at < 0:
		return len(src)
	case end < 0:
		return at + len("</") + len(t.name)
	}
	return end
}

// sanitize writes an HTML block's allowed form, and its visible text (tags
// left out, entities decoded) for the secret check.
func (w *htmlWriter) sanitize(src string) {
	memo := htmlMemo{}
	i, last := 0, 0
	for i < len(src) {
		j := strings.IndexByte(src[i:], '<')
		if j < 0 {
			break
		}
		i += j
		t, ok := scanHTML(src, i, memo)
		if !ok {
			i++
			continue
		}
		w.text(src[last:i])
		if t.kind == 'o' && ghDropContent[t.name] && !t.self {
			i = dropped(src, t, memo)
		} else {
			w.tag(t)
			i = t.end
		}
		last = i
	}
	w.text(src[last:])
}
