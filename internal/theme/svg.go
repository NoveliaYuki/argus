package theme

import (
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"strings"
	"unicode/utf8"
)

// The namespaces a drawing may use.
const (
	svgNS   = "http://www.w3.org/2000/svg"
	xlinkNS = "http://www.w3.org/1999/xlink"
	xmlNS   = "http://www.w3.org/XML/1998/namespace"
)

// drawing is a checked drawing: the markup inside its root <svg>,
// re-serialized from what was checked, and what the rest of the pack may
// refer to (its classes and the engine's markers).
type drawing struct {
	Markup  string
	Classes map[string]bool
	Spin    bool // an element is marked data-spin
	Follow  bool // an element is marked data-follow
}

// sanitizeSVG checks one drawing and returns it re-serialized: the markup
// inside its root <svg>, attributes in source order with their values
// unchanged, empty elements closed as <path .../>, comments and
// whitespace between elements left out. Anything not on the allowlist
// refuses the drawing with the line it is on.
func sanitizeSVG(name string, data []byte) (*drawing, Problems) {
	return sanitizeSVGFor(name, data, false)
}

func sanitizeSVGFor(name string, data []byte, allowMascot bool) (*drawing, Problems) {
	data = bytes.TrimPrefix(data, bom)
	r := &svgReader{ids: map[string]int{}, idHasUse: map[string]bool{}, d: &drawing{Classes: map[string]bool{}}, mascot: allowMascot}
	line, msg := refusedText(data)
	if msg == "" {
		line, msg = r.read(data)
	}
	if msg == "" {
		line, msg = r.checkWhole()
	}
	if msg != "" {
		return nil, Problems{{File: name, Line: line, Message: msg}}
	}
	r.d.Markup = r.out.String()
	return r.d, nil
}

// refusedText says what is refused before the XML is read, and on which line.
func refusedText(data []byte) (int, string) {
	if !utf8.Valid(data) {
		return 0, "is not UTF-8 text"
	}
	if i := bytes.IndexByte(data, '&'); i >= 0 {
		return lineAt(data, i), "uses a character reference or an entity (&...;); write the characters themselves"
	}
	if i := bytes.Index(data, []byte("<![CDATA[")); i >= 0 {
		return lineAt(data, i), "CDATA sections are not allowed in a drawing"
	}
	return 0, ""
}

// svgFrame is an open element.
type svgFrame struct {
	name     string
	id       string
	children bool
	hasUse   bool
}

// svgRef is a reference to an id, on its line.
type svgRef struct {
	id   string
	line int
	use  bool
}

// svgReader reads one drawing token by token and writes what it accepts.
type svgReader struct {
	out      strings.Builder
	stack    []svgFrame
	refs     []svgRef
	seenRoot bool
	rootDone bool
	seenTok  bool
	elements int
	ids      map[string]int // the line of each id
	idHasUse map[string]bool
	d        *drawing
	mascot   bool
}

func (r *svgReader) read(data []byte) (int, string) {
	dec := xml.NewDecoder(bytes.NewReader(data))
	dec.Strict = true
	for {
		tok, err := dec.Token()
		line, _ := dec.InputPos()
		if errors.Is(err, io.EOF) {
			return 0, ""
		}
		if err != nil {
			return line, fmt.Sprintf("is not well-formed XML (%s)", xmlError(err))
		}
		if msg := r.token(tok, line); msg != "" {
			return line, msg
		}
	}
}

func (r *svgReader) token(tok xml.Token, line int) string {
	first := !r.seenTok
	r.seenTok = true
	switch t := tok.(type) {
	case xml.ProcInst:
		if t.Target != "xml" || !first { // only the XML declaration may stand
			return fmt.Sprintf("processing instructions (<?%s ...?>) are not allowed in a drawing", t.Target)
		}
	case xml.Directive:
		return "declarations like <!DOCTYPE> and <!ENTITY> are not allowed in a drawing"
	case xml.CharData:
		if len(bytes.TrimSpace(t)) > 0 {
			return "text is not allowed in a drawing; it may only hold shapes"
		}
	case xml.StartElement:
		return r.startElement(t, line)
	case xml.EndElement:
		r.endElement()
	}
	return ""
}

func (r *svgReader) startElement(t xml.StartElement, line int) string {
	if r.rootDone {
		return "has more than one root element; everything belongs inside the one <svg>"
	}
	if !r.seenRoot {
		r.seenRoot = true
		r.stack = append(r.stack, svgFrame{name: "svg"})
		return checkRoot(t)
	}
	if msg := r.refusedElement(t.Name); msg != "" {
		return msg
	}
	local := t.Name.Local
	parent := &r.stack[len(r.stack)-1]
	if len(r.stack) > 1 && !parent.children {
		r.out.WriteByte('>')
	}
	parent.children = true
	r.out.WriteString("<" + local)
	fr := svgFrame{name: local, hasUse: local == "use"}
	if len(t.Attr) > 64 {
		return fmt.Sprintf("<%s> has more than 64 attributes", local)
	}
	seen := map[xml.Name]bool{}
	for _, a := range t.Attr {
		if seen[a.Name] {
			// The XML reader allows it; a browser keeps only the first.
			return fmt.Sprintf("<%s> gives the attribute %s twice", local, qualified(a.Name))
		}
		seen[a.Name] = true
		if msg := r.attribute(&fr, a, line); msg != "" {
			return msg
		}
	}
	r.stack = append(r.stack, fr)
	return ""
}

// refusedElement counts an element inside the root and says why it may not
// stand there.
func (r *svgReader) refusedElement(n xml.Name) string {
	if n.Space != svgNS {
		return fmt.Sprintf("<%s> is not an SVG element; other namespaces are not allowed in a drawing", qualified(n))
	}
	if _, ok := svgElements[n.Local]; !ok {
		return fmt.Sprintf("<%s> is not allowed in a drawing (allowed: g, defs, path, circle, ellipse, rect, line, polyline, polygon, linearGradient, radialGradient, stop, clipPath, mask, use)", n.Local)
	}
	r.elements++
	if r.elements > MaxElements {
		return fmt.Sprintf("has more than %d elements", MaxElements)
	}
	if len(r.stack) > MaxDepth {
		return fmt.Sprintf("nests elements more than %d deep", MaxDepth)
	}
	return ""
}

// attribute checks one attribute of the element fr and writes it.
func (r *svgReader) attribute(fr *svgFrame, a xml.Attr, line int) string {
	name, kind, msg := attrName(fr.name, a.Name)
	if msg != "" || name == "" {
		return msg // no name: a namespace declaration the root already made
	}
	if msg := checkAttrValue(name, kind, a.Value, r.mascot); msg != "" {
		return msg
	}
	if kind == aID {
		if first, dup := r.ids[a.Value]; dup {
			return fmt.Sprintf("the id %q is already used on line %d", a.Value, first)
		}
		r.ids[a.Value] = line
		fr.id = a.Value
	}
	r.note(fr.name, name, kind, a.Value, line)
	r.out.WriteString(" " + name + `="` + escapeAttr(a.Value) + `"`)
	return ""
}

// note keeps what the rest of the pack and checkWhole need of an attribute.
func (r *svgReader) note(elem, name string, kind attrKind, v string, line int) {
	switch kind {
	case aClass:
		for _, c := range strings.Fields(v) {
			r.d.Classes[c] = true
		}
	case aHref:
		r.refs = append(r.refs, svgRef{id: v[1:], line: line, use: elem == "use"})
	case aPaint, aRef:
		if m := urlRefRe.FindStringSubmatch(v); m != nil {
			r.refs = append(r.refs, svgRef{id: m[1], line: line})
		}
	case aFlagMark:
		if name == "data-spin" {
			r.d.Spin = true
		} else {
			r.d.Follow = true
		}
	}
}

func (r *svgReader) endElement() {
	fr := r.stack[len(r.stack)-1]
	r.stack = r.stack[:len(r.stack)-1]
	if len(r.stack) == 0 {
		r.rootDone = true
		return
	}
	if fr.children {
		r.out.WriteString("</" + fr.name + ">")
	} else {
		r.out.WriteString("/>")
	}
	if fr.id != "" {
		r.idHasUse[fr.id] = fr.hasUse
	}
	if fr.hasUse {
		r.stack[len(r.stack)-1].hasUse = true
	}
}

// checkWhole checks what only the whole drawing shows: that it has a root
// and that its references stay inside it and do not repeat a <use>.
func (r *svgReader) checkWhole() (int, string) {
	if !r.seenRoot {
		return 0, "has no <svg> element"
	}
	for _, ref := range r.refs {
		if _, ok := r.ids[ref.id]; !ok {
			return ref.line, fmt.Sprintf("refers to #%s, which is not an id of this drawing; a drawing may only refer to its own elements", ref.id)
		}
		if ref.use && r.idHasUse[ref.id] {
			return ref.line, fmt.Sprintf("<use> refers to #%s, which holds a <use> itself (or is the <use>'s own ancestor); a <use> may only repeat plain shapes", ref.id)
		}
	}
	return 0, ""
}

// checkRoot checks the root element: <svg> in the SVG namespace with
// viewBox="0 0 120 120" and nothing that would be lost when its insides
// are drawn into the slime's own box.
func checkRoot(t xml.StartElement) string {
	if t.Name.Local != "svg" || t.Name.Space != svgNS {
		return fmt.Sprintf(`the root element is <%s>; it must be <svg xmlns="%s" viewBox="0 0 120 120">`, qualified(t.Name), svgNS)
	}
	viewBox := false
	for _, a := range t.Attr {
		if msg := rootAttr(a); msg != "" {
			return msg
		}
		viewBox = viewBox || a.Name.Space == "" && a.Name.Local == "viewBox"
	}
	if !viewBox {
		return `the root <svg> needs viewBox="0 0 120 120"`
	}
	return ""
}

// rootAttr says why the root <svg> may not carry an attribute as it is.
func rootAttr(a xml.Attr) string {
	switch {
	case a.Name.Space == "" && a.Name.Local == "xmlns":
		if a.Value != svgNS {
			return fmt.Sprintf("the root <svg> declares the namespace %q; only %q is allowed", a.Value, svgNS)
		}
	case a.Name.Space == "xmlns":
		if a.Name.Local != "xlink" || a.Value != xlinkNS {
			return fmt.Sprintf("the root <svg> declares the namespace xmlns:%s; other namespaces are not allowed in a drawing", a.Name.Local)
		}
	case a.Name.Space == "" && a.Name.Local == "viewBox":
		if strings.Join(strings.FieldsFunc(a.Value, isListSpace), " ") != "0 0 120 120" {
			return fmt.Sprintf(`the root <svg> has viewBox=%q; every drawing is made in the slime's own box, viewBox="0 0 120 120"`, a.Value)
		}
	case a.Name.Space == "" && (a.Name.Local == "width" || a.Name.Local == "height" || a.Name.Local == "version"):
		if !plainValueRe.MatchString(a.Value) {
			return fmt.Sprintf("the root <svg>'s %s %q must be a plain number", a.Name.Local, a.Value)
		}
	default:
		return fmt.Sprintf("the root <svg> may only carry xmlns, viewBox, width, height and version, not %s; put it on a <g> inside", qualified(a.Name))
	}
	return ""
}

// isListSpace reports whether r separates the numbers of a viewBox.
func isListSpace(r rune) bool { return r == ' ' || r == ',' || r == '\t' || r == '\n' }

// escapeAttr escapes the four characters an attribute value in double
// quotes may not hold as they are; everything else stays byte for byte.
func escapeAttr(v string) string {
	if !strings.ContainsAny(v, `&<>"`) {
		return v
	}
	r := strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;")
	return r.Replace(v)
}

func qualified(n xml.Name) string {
	switch n.Space {
	case "", svgNS:
		return n.Local
	case xlinkNS:
		return "xlink:" + n.Local
	case xmlNS:
		return "xml:" + n.Local
	}
	if strings.Contains(n.Space, "/") {
		return n.Local
	}
	return n.Space + ":" + n.Local
}

func short(s string) string {
	if len(s) > 60 {
		return s[:57] + "..."
	}
	return s
}

// lineAt is the line of a byte offset.
func lineAt(data []byte, off int) int {
	return bytes.Count(data[:off], []byte("\n")) + 1
}

// xmlError words a decoder error without its own "line N" prefix.
func xmlError(err error) string {
	var se *xml.SyntaxError
	if errors.As(err, &se) {
		return se.Msg
	}
	return err.Error()
}
