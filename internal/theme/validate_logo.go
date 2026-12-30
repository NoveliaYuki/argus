package theme

import (
	"fmt"
	"math"
	"strings"
)

// outfitParts are the parts of each outfit by name; true marks a prop.
type outfitParts map[string]map[string]bool

// logo checks the logo, section by section.
func (c *checker) logo(t *Theme) {
	l := t.Logo
	if l.Item == "" {
		if !c.builtin {
			c.add("logo.item", "is empty; name the logo's item")
		}
	} else {
		c.itemRef("logo.item", l.Item, t)
	}
	if l.Act != nil {
		c.point("logo.act", l.Act, 2)
	}
	parts := c.outfits(l)
	effects := c.effects(l.Effects)
	for _, name := range sortedNames(l.Props) {
		c.prop(name, l.Props[name], parts)
	}
	for _, key := range sortedNames(l.Transitions) {
		c.transition(key, l, parts, effects)
	}
}

// outfits checks logo.outfits and returns their parts.
func (c *checker) outfits(l *Logo) outfitParts {
	parts := outfitParts{}
	for _, o := range sortedNames(l.Outfits) {
		if !oneOf(o, outfitNames) {
			c.add("logo.outfits", fmt.Sprintf("%q is not an outfit (night, rain, cloudy, sunny)", short(o)))
			continue
		}
		w := "logo.outfits." + o
		of := l.Outfits[o]
		c.text(w+".label", of.Label, 60, true)
		parts[o] = map[string]bool{}
		c.outfitList(w+".worn", of.Worn, false, parts[o], l.Props)
		c.outfitList(w+".props", of.Props, true, parts[o], l.Props)
	}
	return parts
}

// outfitList checks an outfit's worn or props list and notes its names.
func (c *checker) outfitList(where string, list []*OutfitPart, isProp bool, names map[string]bool, props map[string]*Prop) {
	if len(list) > 16 {
		c.add(where, "has more than 16 parts")
	}
	for i, p := range list {
		w := fmt.Sprintf("%s[%d]", where, i)
		c.name(w+".name", p.Name)
		if _, dup := names[p.Name]; dup {
			c.add(w+".name", fmt.Sprintf("%q is used twice in this outfit", short(p.Name)))
		}
		names[p.Name] = isProp
		c.drawing(w+".drawing", p.Drawing)
		c.point(w+".origin", p.Origin, 2)
		c.optNum(w+".plainDrop", p.PlainDrop, -100, 100)
		c.partSwitch(w, p, props)
	}
}

// partSwitch checks the switch a part follows, if it follows one.
func (c *checker) partSwitch(w string, p *OutfitPart, props map[string]*Prop) {
	if p.Switch == "" {
		if p.When != "" {
			c.add(w+".when", "needs switch, the prop whose switch it follows")
		}
		return
	}
	if pr, ok := props[p.Switch]; !ok || !pr.Switch {
		c.add(w+".switch", fmt.Sprintf("%q is not a prop with \"switch\": true", short(p.Switch)))
	}
	if p.When != "on" && p.When != "off" {
		c.add(w+".when", "must be \"on\" or \"off\"")
	}
}

// effects checks logo.effects and returns their names.
func (c *checker) effects(list []*Effect) map[string]bool {
	effects := map[string]bool{}
	if len(list) > 16 {
		c.add("logo.effects", "has more than 16 effects")
	}
	for i, e := range list {
		w := fmt.Sprintf("logo.effects[%d]", i)
		c.name(w+".name", e.Name)
		if effects[e.Name] {
			c.add(w+".name", fmt.Sprintf("%q is used twice", short(e.Name)))
		}
		effects[e.Name] = true
		if e.Layer != "worn" && e.Layer != "props" {
			c.add(w+".layer", "must be \"worn\" or \"props\"")
		}
		c.drawing(w+".drawing", e.Drawing)
		c.point(w+".origin", e.Origin, 2)
	}
	return effects
}

// prop checks one prop: what it is, where it is clicked and what the click
// does.
func (c *checker) prop(name string, p *Prop, parts outfitParts) {
	w := "logo.props." + name
	c.name("logo.props", name)
	if names, ok := parts[p.Outfit]; !ok {
		c.add(w+".outfit", fmt.Sprintf("%q is not an outfit of logo.outfits", short(p.Outfit)))
	} else if isProp, ok := names[p.Part]; !ok || !isProp {
		c.add(w+".part", fmt.Sprintf("%q is not one of the props of outfit %q", short(p.Part), p.Outfit))
	}
	c.text(w+".tip", p.Tip, 120, true)
	c.text(w+".tipOff", p.TipOff, 120, false)
	if p.TipOff != "" && !p.Switch {
		c.add(w+".tipOff", "is only for a prop with \"switch\": true")
	}
	c.propHits(w, p)
	if h := p.Hover; h != nil {
		if !validTransform(h.Transform) {
			c.add(w+".hover.transform", fmt.Sprintf("%q is not a transform this program accepts", short(h.Transform)))
		}
		if h.Origin != nil {
			c.point(w+".hover.origin", h.Origin, 2)
		}
	}
	c.propClick(w, p)
	if d := p.Drink; d != nil {
		c.drink(w, p, d)
	}
}

// propHits checks where a prop takes clicks, and how its switch starts.
func (c *checker) propHits(w string, p *Prop) {
	c.hitBox(w+".hit", p.Hit)
	switch {
	case p.Initial == "":
	case p.Initial != "on" && p.Initial != "off":
		c.add(w+".initial", "must be \"on\" or \"off\"")
	case !p.Switch:
		c.add(w+".initial", "is only for a prop with \"switch\": true")
	}
	if p.HitOff != nil {
		c.hitBox(w+".hitOff", p.HitOff)
		if !p.Switch {
			c.add(w+".hitOff", "is only for a prop with \"switch\": true")
		}
	}
	if p.HitShape == nil {
		return
	}
	if len(p.HitShape) < 3 || len(p.HitShape) > 64 {
		c.add(w+".hitShape", "needs 3 to 64 points [x, y]")
	}
	for i, q := range p.HitShape {
		c.point(fmt.Sprintf("%s.hitShape[%d]", w, i), q, 2)
	}
}

func (c *checker) hitBox(where string, box []float64) {
	c.point(where, box, 4)
	if len(box) == 4 && (box[2] <= 0 || box[3] <= 0) {
		c.add(where, "needs a width and a height above 0: [x, y, width, height]")
	}
}

// propClick checks the animation of a prop's click.
func (c *checker) propClick(w string, p *Prop) {
	c.optNum(w+".ms", p.MS, 50, 5000)
	if len(p.Steps) > 0 && p.MS == nil {
		c.add(w+".ms", "is missing; say how long the click takes")
	}
	for _, cl := range sortedNames(p.Origins) {
		c.class(w+".origins", cl)
		c.point(w+".origins."+cl, p.Origins[cl], 2)
	}
	if len(p.Steps) > 16 {
		c.add(w+".steps", "has more than 16 steps")
	}
	for i, s := range p.Steps {
		sw := fmt.Sprintf("%s.steps[%d]", w, i)
		c.class(sw+".target", s.Target)
		c.num(sw+".at", s.At, 0, 5000)
		c.num(sw+".ms", s.MS, 1, 5000)
		c.easing(sw+".easing", s.Easing)
		c.keyframes(sw+".keyframes", s.Keyframes)
	}
	if p.Still != "" {
		c.class(w+".still", p.Still)
	}
}

// transition checks the animation from one outfit to another.
func (c *checker) transition(key string, l *Logo, parts outfitParts, effects map[string]bool) {
	ends := append([]string{"none"}, outfitNames...)
	from, to, ok := strings.Cut(key, ">")
	if !ok || !oneOf(from, ends) || !oneOf(to, ends) || from == to {
		c.add("logo.transitions", fmt.Sprintf("%q must be \"<from>><to>\" with two different outfits of night, rain, cloudy, sunny and none, like \"sunny>rain\"", short(key)))
		return
	}
	w := "logo.transitions." + key
	tr := l.Transitions[key]
	c.text(w+".name", tr.Name, 60, false)
	c.num(w+".ms", tr.MS, 100, 5000)
	c.optNum(w+".face", tr.Face, 0, tr.MS)
	if len(tr.Steps) > 32 {
		c.add(w+".steps", "has more than 32 steps")
	}
	for i, s := range tr.Steps {
		sw := fmt.Sprintf("%s.steps[%d]", w, i)
		c.transitionPart(sw+".part", s.Part, from, to, parts, effects)
		c.num(sw+".at", s.At, 0, tr.MS)
		c.num(sw+".ms", s.MS, 1, 5000)
		c.easing(sw+".easing", s.Easing)
		c.keyframes(sw+".keyframes", s.Keyframes)
	}
	if tr.Drink != nil {
		c.sceneDrink(w, tr, from, to, l.Props)
	}
}

// drink checks a prop's drink: what it carries to the mouth,
// its times (all inside the click's ms), its lean and its swallows (while
// it touches the mouth).
func (c *checker) drink(w string, p *Prop, d *Drink) {
	dw := w + ".drink"
	c.class(dw+".carry", d.Carry)
	c.point(dw+".touch", d.Touch, 2)
	c.optNum(dw+".turn", d.Turn, -90, 90)
	c.optNum(dw+".at", d.At, 0, 5000)
	c.optNum(dw+".reach", d.Reach, 200, 3000)
	c.optNum(dw+".hold", d.Hold, 200, 5000)
	c.optNum(dw+".back", d.Back, 100, 3000)
	c.optNum(dw+".lift", d.Lift, 0, 40)
	c.optNum(dw+".lean", d.Lean, 0, 10)
	c.easing(dw+".easing", d.Easing)
	_, touch, leave, end := d.Times()
	if p.MS == nil {
		c.add(w+".ms", "is missing; say how long the click takes (at least until the drink is back at its place)")
	} else if *p.MS < end {
		c.add(w+".ms", fmt.Sprintf("is %s; the drink is back at its place only at %s ms (at + reach + hold + back), so the click must last at least that long", fmtNum(*p.MS), fmtNum(end)))
	}
	if len(d.Swallows) > 4 {
		c.add(dw+".swallows", "has more than 4 swallows")
	}
	for i, s := range d.Swallows {
		if math.IsNaN(s) || s < touch || s+swallowMS > leave {
			c.add(fmt.Sprintf("%s.swallows[%d]", dw, i), fmt.Sprintf("is %s; a swallow (%d ms) happens while the drink touches the mouth, from %s to %s ms", fmtNum(s), swallowMS, fmtNum(touch), fmtNum(leave-swallowMS)))
		} else if i > 0 && s < d.Swallows[i-1]+swallowMS {
			c.add(fmt.Sprintf("%s.swallows[%d]", dw, i), fmt.Sprintf("is %s; swallows come one after the other, at least %d ms apart and in order (the one before is at %s)", fmtNum(s), swallowMS, fmtNum(d.Swallows[i-1])))
		}
	}
}

// swallowMS is how long one swallow (a tiny pulse of the body) lasts.
const swallowMS = 240

// sceneDrink checks a transition's drink: a prop with a drink of the
// outfit the transition leaves or comes to, at the mouth and gone from it
// inside the scene, its part and the whole slime ("act") still from the
// moment it sets off until it has left the mouth, and a step of the scene
// for its part (that takes it away or brings it).
func (c *checker) sceneDrink(w string, tr *Transition, from, to string, props map[string]*Prop) {
	sd := tr.Drink
	dw := w + ".drink"
	p, ok := props[sd.Prop]
	switch {
	case !ok:
		c.add(dw+".prop", fmt.Sprintf("%q is not a prop of logo.props", short(sd.Prop)))
		return
	case p.Drink == nil:
		c.add(dw+".prop", fmt.Sprintf("the prop %q has no drink", short(sd.Prop)))
		return
	case p.Outfit != from && p.Outfit != to:
		c.add(dw+".prop", fmt.Sprintf("the prop %q belongs to outfit %q, not to the outfit this transition leaves (%s) or comes to (%s)", short(sd.Prop), p.Outfit, from, to))
		return
	}
	c.num(dw+".at", sd.At, 0, tr.MS)
	at, _, leave, _ := p.Drink.Times()
	start, stop := sd.At+at, sd.At+leave
	if stop > tr.MS {
		c.add(dw+".at", fmt.Sprintf("is %s; the drink of %q leaves the mouth only at %s ms, after the transition (%s ms) has ended", fmtNum(sd.At), sd.Prop, fmtNum(stop), fmtNum(tr.MS)))
	}
	part := p.Outfit + "." + p.Part
	moved := false
	for i, s := range tr.Steps {
		if s.Part != part && s.Part != "act" {
			continue
		}
		if s.At < stop && s.At+s.MS > start {
			c.add(fmt.Sprintf("%s.steps[%d]", w, i), fmt.Sprintf("moves %s from %s to %s ms, while the drink of %q is on its way to the mouth or at it (%s to %s ms); keep it still then", s.Part, fmtNum(s.At), fmtNum(s.At+s.MS), sd.Prop, fmtNum(start), fmtNum(stop)))
		}
		moved = moved || s.Part == part
	}
	if !moved {
		c.add(dw, fmt.Sprintf("the scene has no step for %s; give it one that takes it away once the drink has left the mouth (or brings it before)", part))
	}
}

// transitionPart checks what a transition's step moves: "act" (the whole
// slime), "fx.<effect>" or "<outfit>.<part>" of the outfit it leaves or
// the one it comes to.
func (c *checker) transitionPart(where, part, from, to string, parts outfitParts, effects map[string]bool) {
	if part == "act" {
		return
	}
	scope, name, ok := strings.Cut(part, ".")
	switch {
	case !ok:
		c.add(where, fmt.Sprintf("%q must be \"act\", \"fx.<effect>\" or \"<outfit>.<part>\"", short(part)))
	case scope == "fx":
		if !effects[name] {
			c.add(where, fmt.Sprintf("%q is not an effect of logo.effects", short(name)))
		}
	case scope != from && scope != to:
		c.add(where, fmt.Sprintf("%q is not part of the outfit this transition leaves (%s) or comes to (%s)", short(part), from, to))
	default:
		if _, ok := parts[scope][name]; !ok {
			c.add(where, fmt.Sprintf("%q is not a part of outfit %q", short(name), scope))
		}
	}
}
