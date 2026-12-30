package theme

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"unicode/utf8"

	"agentmonitor/internal/pics"
)

// checker validates a decoded theme file field by field. It collects the
// drawings the file names (with the first place that names each) so the
// loader reads exactly those.
type checker struct {
	add     func(where, msg string)
	builtin bool              // built-in packs may ship empty (no items or logo item)
	refs    []string          // drawing files in the order first named
	where   map[string]string // drawing file -> first place that names it
	// inherited are the drawings of the built-in pack this one extends, by
	// the name the theme uses ("@default/logo/dish.svg"); used lists the
	// ones the theme names.
	inherited map[string]*drawing
	used      []string
	// Picture sheets of the pack, in the order first named, with the first
	// place that names each; inheritedPics are the built-in pack's, by the
	// name the theme uses ("@example/pics/x.png").
	picRefs       []string
	picWhere      map[string]string
	inheritedPics map[string]*pics.File
}

// Coordinates may reach a little outside the slime's box, never far.
const coordLimit = 1000

func (c *checker) num(where string, v, lo, hi float64) {
	if math.IsNaN(v) || v < lo || v > hi {
		c.add(where, fmt.Sprintf("is %s; it must be from %s to %s", fmtNum(v), fmtNum(lo), fmtNum(hi)))
	}
}

func (c *checker) optNum(where string, v *float64, lo, hi float64) {
	if v != nil {
		c.num(where, *v, lo, hi)
	}
}

func fmtNum(v float64) string {
	return fmt.Sprintf("%g", v)
}

// point checks [x, y] (n numbers when n > 2, as for a hit box).
func (c *checker) point(where string, p []float64, n int) {
	if len(p) != n {
		if n == 2 {
			c.add(where, fmt.Sprintf("must be a point [x, y] (2 numbers), not %d numbers", len(p)))
		} else {
			c.add(where, fmt.Sprintf("must be %d numbers, not %d", n, len(p)))
		}
		return
	}
	for i, v := range p {
		c.num(fmt.Sprintf("%s[%d]", where, i), v, -coordLimit, coordLimit)
	}
}

func (c *checker) text(where, s string, max int, required bool) {
	switch {
	case strings.TrimSpace(s) == "":
		if required {
			c.add(where, "is empty")
		}
	case !utf8.ValidString(s):
		c.add(where, "contains invalid characters")
	case strings.ContainsAny(s, "\n\r\t"):
		c.add(where, "must be one line")
	case utf8.RuneCountInString(s) > max:
		c.add(where, fmt.Sprintf("is %d characters long; keep it to %d", utf8.RuneCountInString(s), max))
	}
}

func (c *checker) drawing(where, name string) {
	if strings.HasPrefix(name, "@") {
		if _, ok := c.inherited[name]; !ok {
			c.add(where, fmt.Sprintf("%q is not a drawing of the built-in pack this one extends", short(name)))
			return
		}
		if _, ok := c.where[name]; !ok {
			c.where[name] = where
			c.used = append(c.used, name)
		}
		return
	}
	if msg := checkFileName(name, ".svg"); msg != "" {
		c.add(where, fmt.Sprintf("%q %s", short(name), msg))
		return
	}
	if _, ok := c.where[name]; !ok {
		c.where[name] = where
		c.refs = append(c.refs, name)
	}
}

func (c *checker) easing(where, s string) {
	if s != "" && !validEasing(s) {
		c.add(where, fmt.Sprintf("%q is not an easing (use linear, ease, ease-in, ease-out, ease-in-out, cubic-bezier(...) or steps(...))", short(s)))
	}
}

func (c *checker) class(where, s string) {
	if !classRe.MatchString(s) {
		c.add(where, fmt.Sprintf("%q must be a class of the pack, starting with \"t-\"", short(s)))
	}
}

func (c *checker) keyframes(where string, ks []*Keyframe) {
	if len(ks) == 0 || len(ks) > 32 {
		c.add(where, "needs 1 to 32 keyframes")
	}
	for i, k := range ks {
		w := fmt.Sprintf("%s[%d]", where, i)
		c.optNum(w+".offset", k.Offset, 0, 1)
		c.optNum(w+".opacity", k.Opacity, 0, 1)
		if k.Transform != "" && !validTransform(k.Transform) {
			c.add(w+".transform", fmt.Sprintf("%q is not a transform this program accepts (a list of translate(Xpx, Ypx), translateX(Xpx), translateY(Ypx), rotate(Ndeg), scale(N), scale(N, N), scaleX(N), scaleY(N))", short(k.Transform)))
		}
	}
}

func (c *checker) name(where, s string) {
	if !nameRe.MatchString(s) {
		c.add(where, fmt.Sprintf("%q must start with a lower-case letter and hold only lower-case letters, digits and '-' (at most 40)", short(s)))
	} else if s == "none" {
		c.add(where, "\"none\" is reserved (it means no item)")
	}
}

func sortedNames[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// validate checks every field of a decoded theme file whose shape is
// already known to be right.
func (c *checker) validate(t *Theme) {
	c.header(t)
	c.items(t)
	c.aliases(t)
	if t.Looks != nil {
		c.looks(t)
	}
	if t.Logo != nil {
		c.logo(t)
	} else {
		c.add("logo", "is missing")
	}
	c.mascot(t)
}

func (c *checker) mascot(t *Theme) {
	m := t.Mascot
	if m == nil {
		return
	}
	if m.Body != "" {
		c.drawing("mascot.body", m.Body)
	}
	if m.FlatBody != "" {
		c.drawing("mascot.flatBody", m.FlatBody)
	}
	for _, face := range sortedNames(m.Faces) {
		if !oneOf(face, faceNames) {
			c.add("mascot.faces", fmt.Sprintf("%q is not a face name (%s)", short(face), strings.Join(faceNames, ", ")))
			continue
		}
		c.drawing("mascot.faces."+short(face), m.Faces[face])
	}
}

// header checks the fields that describe the pack.
func (c *checker) header(t *Theme) {
	if t.Format != Format {
		c.add("format", fmt.Sprintf("is %q; this program reads %q", short(t.Format), Format))
	}
	c.text("name", t.Name, 60, true)
	c.text("about", t.About, 300, false)
	if t.Stylesheet != "" {
		if msg := checkFileName(t.Stylesheet, ".css"); msg != "" {
			c.add("stylesheet", fmt.Sprintf("%q %s", short(t.Stylesheet), msg))
		}
	}
	if t.ProjectColor != "" && !colorRe.MatchString(t.ProjectColor) {
		c.add("projectColor", fmt.Sprintf("%q must be a colour like \"#8b949e\"", short(t.ProjectColor)))
	}
}

func (c *checker) items(t *Theme) {
	switch n := len(t.Items); {
	case n == 0 && !c.builtin:
		c.add("items", "is empty; a pack needs at least the logo's item")
	case n > MaxItems:
		c.add("items", fmt.Sprintf("has %d items; at most %d are allowed", n, MaxItems))
	}
	for _, name := range sortedNames(t.Items) {
		c.name("items", name)
		c.item("items."+name, t.Items[name])
	}
}

func (c *checker) aliases(t *Theme) {
	for _, a := range sortedNames(t.Aliases) {
		w := "aliases." + a
		c.name("aliases", a)
		if _, ok := t.Items[a]; ok {
			c.add(w, "is the name of an item; an alias must be another name")
		}
		if _, ok := t.Items[t.Aliases[a]]; !ok {
			c.add(w, fmt.Sprintf("%q is not an item of the pack", short(t.Aliases[a])))
		}
	}
}

func (c *checker) itemRef(where, name string, t *Theme) {
	if _, ok := t.Items[name]; !ok {
		c.add(where, fmt.Sprintf("%q is not an item of the pack", short(name)))
	}
}

// A look that combines items joins up to maxCombined names with "+"
// ("wings+constellation"), as a bot's own item does in the configuration.
const (
	comboSeparator = "+"
	maxCombined    = 3
)

// combo splits a combined look into its names and reports a combination
// of more than maxCombined, an empty name or a repeated one.
func (c *checker) combo(where, look string) []string {
	names := strings.Split(look, comboSeparator)
	if len(names) > maxCombined {
		c.add(where, fmt.Sprintf("%q combines %d items; at most %d are allowed", short(look), len(names), maxCombined))
		return nil
	}
	seen := map[string]bool{}
	for _, n := range names {
		if n == "" {
			c.add(where, fmt.Sprintf("%q has an empty name next to a \"+\"", short(look)))
			return nil
		}
		if seen[n] {
			c.add(where, fmt.Sprintf("%q names %q twice", short(look), short(n)))
			return nil
		}
		seen[n] = true
	}
	return names
}

func (c *checker) looks(t *Theme) {
	l := t.Looks
	c.roleRules("looks.roles", l.Roles, t)
	c.roleRules("looks.markers", l.Markers, t)
	if l.Top != "" {
		for _, n := range c.combo("looks.top", l.Top) {
			c.itemRef("looks.top", n, t)
		}
	}
	c.designs(l.Designs, c.emblems(l.Emblems, t))
}

// roleRules checks looks.roles or looks.markers.
func (c *checker) roleRules(where string, rs []*Rule, t *Theme) {
	if len(rs) > 50 {
		c.add(where, "has more than 50 entries")
	}
	for i, r := range rs {
		w := fmt.Sprintf("%s[%d]", where, i)
		if len(r.Words) == 0 || len(r.Words) > 20 {
			c.add(w+".words", "needs 1 to 20 role words")
		}
		for j, word := range r.Words {
			if !wordRe.MatchString(word) {
				c.add(fmt.Sprintf("%s.words[%d]", w, j), fmt.Sprintf("%q must be a lower-case word (letters, digits and '-')", short(word)))
			}
		}
		c.itemRef(w+".item", r.Item, t)
	}
}

// emblems checks looks.emblems and returns the names it lists.
func (c *checker) emblems(emblems []string, t *Theme) map[string]bool {
	seen := map[string]bool{}
	for i, e := range emblems {
		w := fmt.Sprintf("looks.emblems[%d]", i)
		c.itemRef(w, e, t)
		if seen[e] {
			c.add(w, fmt.Sprintf("%q is listed twice", short(e)))
		}
		seen[e] = true
	}
	return seen
}

func (c *checker) designs(designs map[string]string, emblems map[string]bool) {
	if len(designs) > 50 {
		c.add("looks.designs", "has more than 50 entries")
	}
	for _, k := range sortedNames(designs) {
		w := "looks.designs." + short(k)
		if !wordRe.MatchString(k) {
			c.add(w, "the design key must be a lower-case word (letters, digits and '-')")
		}
		for _, n := range c.combo(w, designs[k]) {
			if !emblems[n] {
				c.add(w, fmt.Sprintf("%q is not one of looks.emblems", short(n)))
			}
		}
	}
}
