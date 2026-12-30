package theme

import "fmt"

// crossChecker checks a theme against the drawings it names.
type crossChecker struct {
	drawings map[string]*drawing
	add      func(where, msg string)
}

// crossCheck checks what can only be known once the drawings are read: the
// classes animations name and the engine's markers spin and follow need.
func crossCheck(t *Theme, drawings map[string]*drawing, add func(where, msg string)) {
	x := crossChecker{drawings: drawings, add: add}
	for _, name := range sortedNames(t.Items) {
		x.item("items."+name, t.Items[name])
	}
	if t.Logo == nil {
		return
	}
	for _, name := range sortedNames(t.Logo.Props) {
		p := t.Logo.Props[name]
		if of := t.Logo.Outfits[p.Outfit]; of != nil {
			x.prop("logo.props."+name, p, of)
		}
	}
}

func (x crossChecker) classesOf(files []string) map[string]bool {
	out := map[string]bool{}
	for _, f := range files {
		if d := x.drawings[f]; d != nil {
			for c := range d.Classes {
				out[c] = true
			}
		}
	}
	return out
}

func (x crossChecker) item(w string, it *Item) {
	files := itemFiles(it)
	classes := x.classesOf(files)
	spin, follow := false, false
	for _, f := range files {
		if d := x.drawings[f]; d != nil {
			spin = spin || d.Spin
			follow = follow || d.Follow
		}
	}
	if it.Spin != nil && !spin {
		x.add(w+".spin", "turns the elements marked data-spin, but no drawing of this item marks one")
	}
	if it.Follow != nil && !follow {
		x.add(w+".follow", "measures from the element marked data-follow, but no drawing of this item marks one")
	}
	if it.Flash != nil {
		x.targets(w+".flash.approve", it.Flash.Approve, classes)
		x.targets(w+".flash.sendBack", it.Flash.SendBack, classes)
	}
	x.targets(w+".brighten", it.Brighten, classes)
}

// targets checks that the classes a flash animates are drawn.
func (x crossChecker) targets(where string, f *Flash, classes map[string]bool) {
	if f == nil {
		return
	}
	for i, a := range f.Animate {
		if classRe.MatchString(a.Target) && !classes[a.Target] {
			x.add(fmt.Sprintf("%s.animate[%d].target", where, i), fmt.Sprintf("no drawing of this item has the class %q", a.Target))
		}
	}
}

// prop checks the classes a prop's click names against its drawing.
func (x crossChecker) prop(w string, p *Prop, of *Outfit) {
	var files []string
	for _, op := range of.Props {
		if op.Name == p.Part {
			files = append(files, op.Drawing)
		}
	}
	classes := x.classesOf(files)
	missing := func(where, class string) {
		if classRe.MatchString(class) && !classes[class] {
			x.add(where, fmt.Sprintf("the drawing of part %q has no class %q", p.Part, class))
		}
	}
	for i, s := range p.Steps {
		missing(fmt.Sprintf("%s.steps[%d].target", w, i), s.Target)
	}
	for _, cl := range sortedNames(p.Origins) {
		missing(w+".origins", cl)
	}
	if d := p.Drink; d != nil {
		missing(w+".drink.carry", d.Carry)
	}
}

// itemFiles lists every drawing an item uses.
func itemFiles(it *Item) []string {
	var out []string
	for _, p := range it.Parts {
		if p.Drawing != "" {
			out = append(out, p.Drawing)
		}
		for _, st := range sortedNames(p.States) {
			out = append(out, p.States[st])
		}
		for _, st := range sortedNames(p.Still) {
			out = append(out, p.Still[st])
		}
		if o := p.Orbit; o != nil {
			out = append(out, o.Dot)
			for _, tr := range o.Trail {
				out = append(out, tr.Drawing)
			}
		}
	}
	return out
}
