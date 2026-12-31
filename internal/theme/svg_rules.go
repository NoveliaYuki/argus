package theme

import (
	"encoding/xml"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// elementRule is what one kind of element may do beyond carrying the
// attributes every element may.
type elementRule struct {
	href bool // may refer to another element of the drawing
}

// svgElements are the elements a drawing may use.
var svgElements = map[string]elementRule{
	"g": {}, "defs": {}, "path": {}, "circle": {}, "ellipse": {}, "rect": {},
	"line": {}, "polyline": {}, "polygon": {}, "linearGradient": {href: true},
	"radialGradient": {href: true}, "stop": {}, "clipPath": {}, "mask": {}, "use": {href: true},
}

// How an attribute's value is checked.
type attrKind int

const (
	aPlain     attrKind = iota // numbers, lengths, keywords and lists of them
	aPaint                     // fill, stroke: a colour, none, url(#id) or var(--project)
	aStopColor                 // stop-color: a colour or var(--project)
	aColor                     // color: a colour
	aRef                       // clip-path, mask: none or url(#id)
	aTransform                 // transform, gradientTransform
	aID
	aClass
	aHref     // href, xlink:href: #id (use and gradients only)
	aHit      // data-hit: "no"
	aRadius   // data-radius: a number
	aFlagMark // data-spin, data-follow, data-flies
)

// svgAttrs are the attributes a drawing's elements may carry.
var svgAttrs = map[string]attrKind{
	"x": aPlain, "y": aPlain, "x1": aPlain, "y1": aPlain, "x2": aPlain, "y2": aPlain,
	"cx": aPlain, "cy": aPlain, "r": aPlain, "rx": aPlain, "ry": aPlain,
	"fx": aPlain, "fy": aPlain, "fr": aPlain, "width": aPlain, "height": aPlain,
	"d": aPlain, "points": aPlain, "pathLength": aPlain, "offset": aPlain,
	"gradientUnits": aPlain, "spreadMethod": aPlain, "clipPathUnits": aPlain,
	"maskUnits": aPlain, "maskContentUnits": aPlain,
	"fill-opacity": aPlain, "fill-rule": aPlain, "stroke-width": aPlain,
	"stroke-opacity": aPlain, "stroke-linecap": aPlain, "stroke-linejoin": aPlain,
	"stroke-miterlimit": aPlain, "stroke-dasharray": aPlain, "stroke-dashoffset": aPlain,
	"opacity": aPlain, "stop-opacity": aPlain, "clip-rule": aPlain,
	"transform-origin": aPlain, "visibility": aPlain, "display": aPlain,
	"paint-order": aPlain, "vector-effect": aPlain, "shape-rendering": aPlain,
	"fill": aPaint, "stroke": aPaint, "stop-color": aStopColor, "color": aColor,
	"clip-path": aRef, "mask": aRef,
	"transform": aTransform, "gradientTransform": aTransform,
	"id": aID, "class": aClass, "href": aHref,
	"data-hit": aHit, "data-radius": aRadius, "data-spin": aFlagMark, "data-follow": aFlagMark, "data-flies": aFlagMark,
}

var (
	plainValueRe = regexp.MustCompile(`^[A-Za-z0-9 .,+%\t\n-]*$`)
	transformVal = regexp.MustCompile(`^\s*(?:(?:matrix|translate|scale|rotate|skewX|skewY)\s*\(\s*[-+0-9.eE,\s]*\)\s*,?\s*)*$`)
	idRe         = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.-]{0,63}$`)
	hexColorRe   = regexp.MustCompile(`^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$`)
	colorFuncRe  = regexp.MustCompile(`^(?:rgb|rgba|hsl|hsla)\(\s*[-+0-9.eE%,\s/]*\)$`)
	namedColorRe = regexp.MustCompile(`^[A-Za-z]{3,24}$`)
	urlRefRe     = regexp.MustCompile(`^url\(\s*#([A-Za-z_][A-Za-z0-9_.-]{0,63})\s*\)$`)
	markValueRe  = regexp.MustCompile(`^[A-Za-z0-9_-]{0,40}$`)
	radiusRe     = regexp.MustCompile(`^(?:\d+(?:\.\d+)?|\.\d+)$`)
)

// projectVar is the colour variable a fill, stroke or stop-color may be.
const projectVar = "var(--project)"

var bom = []byte("\xef\xbb\xbf")

// attrName gives the name an attribute is written with, and how its value
// is checked, or why it is not allowed. An empty name with no message is a
// namespace declaration the root already made (left out).
func attrName(elem string, n xml.Name) (string, attrKind, string) {
	switch {
	case n.Space == "" && n.Local == "xmlns":
		return "", 0, ""
	case n.Space == "xmlns":
		if n.Local == "xlink" {
			return "", 0, ""
		}
		return "", 0, fmt.Sprintf("<%s> declares the namespace xmlns:%s; other namespaces are not allowed in a drawing", elem, n.Local)
	case n.Space == xlinkNS && n.Local == "href":
		return hrefName(elem, "xlink:href")
	case n.Space != "":
		return "", 0, fmt.Sprintf("the attribute %s on <%s> is from another namespace; it is not allowed in a drawing", qualified(n), elem)
	}
	local := n.Local
	if local == "href" {
		return hrefName(elem, "href")
	}
	if kind, ok := svgAttrs[local]; ok {
		return local, kind, ""
	}
	low := strings.ToLower(local)
	switch {
	case strings.HasPrefix(low, "on"):
		return "", 0, fmt.Sprintf("event attributes like %s are not allowed in a drawing", local)
	case low == "style":
		return "", 0, `style attributes are not allowed in a drawing; use attributes like fill="..." or the pack's stylesheet`
	case strings.HasPrefix(low, "data-"):
		return "", 0, fmt.Sprintf("%s is not one of the engine's markers (data-hit, data-radius, data-spin, data-follow, data-flies)", local)
	}
	return "", 0, fmt.Sprintf("the attribute %s is not allowed in a drawing", local)
}

func hrefName(elem, name string) (string, attrKind, string) {
	if svgElements[elem].href {
		return name, aHref, ""
	}
	return "", 0, fmt.Sprintf("%s is only allowed on <use> and gradients, not on <%s>", name, elem)
}

// valueRule is how the values of one kind of attribute are checked: whether
// one is allowed, and what to say when it is not.
type valueRule struct {
	allows func(string) bool
	want   string
}

// valueRules holds the rule of each kind but aClass, whose refusal names
// the class (classFault).
var valueRules = map[attrKind]valueRule{
	aPlain:     {plainValueRe.MatchString, "it may only hold numbers, units, keywords, spaces and commas"},
	aTransform: {transformVal.MatchString, "a transform may only use matrix, translate, scale, rotate, skewX and skewY with numbers"},
	aPaint:     {isPaint, "give a colour, none, url(#id) of this drawing or var(--project)"},
	aStopColor: {isStopColor, "give a colour or var(--project)"},
	aColor:     {isColor, "give a colour"},
	aRef:       {isRef, "give none or url(#id) of an element of this drawing"},
	aID:        {idRe.MatchString, "an id starts with a letter or '_' and holds letters, digits, '_', '.' and '-' (at most 64)"},
	aHref:      {isLocalHref, "it may only refer to an element of this drawing, as \"#id\""},
	aHit:       {func(v string) bool { return v == "no" }, `data-hit can only be "no"`},
	aRadius:    {isRadius, "data-radius is a number above 0, at most 500"},
	aFlagMark:  {markValueRe.MatchString, "a marker's value may be empty or a short word"},
}

// mascotClasses are the structural classes allowed in theme.mascot SVG drawings.
var mascotClasses = map[string]bool{
	"m-outline": true,
	"m-look":    true,
	"m-blush":   true,
	"m-tear":    true,
}

// checkAttrValue checks an attribute's value by its kind; "" when fine.
func checkAttrValue(name string, kind attrKind, v string, allowMascot bool) string {
	if kind == aClass {
		return classFault(name, v, allowMascot)
	}
	rule := valueRules[kind]
	if rule.allows(v) {
		return ""
	}
	return badValue(name, v, rule.want)
}

func badValue(name, v, want string) string {
	return fmt.Sprintf("%s=%q is not allowed: %s", name, short(v), want)
}

func classFault(name, v string, allowMascot bool) string {
	cs := strings.Fields(v)
	if len(cs) == 0 || len(cs) > 16 {
		return badValue(name, v, "give one to 16 classes of the pack")
	}
	for _, c := range cs {
		if allowMascot && mascotClasses[c] {
			continue
		}
		if !classRe.MatchString(c) {
			if allowMascot {
				return fmt.Sprintf("the class %q is not allowed: the pack's classes start with \"t-\" (letters, digits, '_' and '-'), or m-outline, m-look, m-blush, m-tear in mascot drawings", short(c))
			}
			return fmt.Sprintf("the class %q is not allowed: the pack's classes start with \"t-\" (letters, digits, '_' and '-')", short(c))
		}
	}
	return ""
}

func isPaint(v string) bool { return urlRefRe.MatchString(v) || isStopColor(v) }

func isStopColor(v string) bool { return v == projectVar || isColor(v) }

func isRef(v string) bool { return v == "none" || urlRefRe.MatchString(v) }

func isLocalHref(v string) bool { return strings.HasPrefix(v, "#") && idRe.MatchString(v[1:]) }

func isRadius(v string) bool {
	f, err := strconv.ParseFloat(v, 64)
	return radiusRe.MatchString(v) && err == nil && f > 0 && f <= 500
}

func isColor(v string) bool {
	switch v {
	case "none", "currentColor", "transparent", "inherit":
		return true
	}
	return hexColorRe.MatchString(v) || colorFuncRe.MatchString(v) || namedColorRe.MatchString(v)
}
