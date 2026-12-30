package theme

import "fmt"

// maxItemLabel is the most characters an item's label may have.
const maxItemLabel = 60

// LabelProblem says what the reader of packs finds wrong with an item's
// label, or "" for a label it takes.
func LabelProblem(label string) string {
	var found string
	c := checker{add: func(_, msg string) { found = msg }}
	c.text("label", label, maxItemLabel, false)
	return found
}

// item checks one item, section by section.
func (c *checker) item(where string, it *Item) {
	c.text(where+".label", it.Label, maxItemLabel, false)
	switch it.Kind {
	case KindWorn, KindHeld, KindGround, KindCompanion, KindIndependent:
	default:
		c.add(where+".kind", fmt.Sprintf("is %q; it must be \"worn\", \"held\", \"ground\", \"companion\" or \"independent\"", short(it.Kind)))
	}
	hasOrbit := c.parts(where, it)
	c.place(where+".place", it.Place)
	switch it.Body {
	case "", "flat", "round":
	default:
		c.add(where+".body", fmt.Sprintf("is %q; it must be \"flat\" or \"round\"", short(it.Body)))
	}
	c.spring(where+".spring", it)
	c.float(where+".float", it)
	c.spin(where+".spin", it.Spin)
	if j := it.Jump; j != nil {
		c.jump(where+".jump", j)
	}
	c.roaming(where, it)
	if f := it.Follow; f != nil {
		c.num(where+".follow.range", f.Range, 0, 20)
		c.optNum(where+".follow.reach", f.Reach, 0.1, 20)
	}
	c.flashes(where+".flash", it.Flash)
	if it.Brighten != nil {
		if !hasOrbit {
			c.add(where+".brighten", "brightens an orbit dot; the item has no part with an orbit")
		}
		c.flash(where+".brighten", it.Brighten)
	}
	c.states(where+".states", it.States)
}

// parts checks an item's parts and reports whether one is an orbit.
func (c *checker) parts(where string, it *Item) bool {
	if len(it.Parts) == 0 || len(it.Parts) > MaxParts {
		c.add(where+".parts", fmt.Sprintf("needs 1 to %d parts", MaxParts))
	}
	hasOrbit := false
	for i, p := range it.Parts {
		hasOrbit = c.part(fmt.Sprintf("%s.parts[%d]", where, i), p, it.Kind) || hasOrbit
	}
	for i, p := range it.Parts {
		if p != nil && p.Pictures != nil {
			c.pictures(fmt.Sprintf("%s.parts[%d].pictures", where, i), p.Pictures, it.Roam != nil && p.Roams)
		}
	}
	return hasOrbit
}

// part checks one part and reports whether it is an orbit.
func (c *checker) part(where string, p *Part, kind string) bool {
	switch {
	case p.Drawing != "" && p.Orbit != nil:
		c.add(where, "has both a drawing and an orbit; give one of them")
	case p.Pictures != nil && (p.Drawing != "" || p.Orbit != nil):
		c.add(where, "has pictures and also a drawing or an orbit; give one of them")
	case p.Drawing == "" && p.Orbit == nil && p.Pictures == nil:
		c.add(where, "needs a drawing (or an orbit, or pictures)")
	case p.Drawing != "":
		c.drawing(where+".drawing", p.Drawing)
	}
	switch p.Layer {
	case "", "front", "back":
	default:
		c.add(where+".layer", fmt.Sprintf("is %q; it must be \"front\" or \"back\"", short(p.Layer)))
	}
	if p.Bob && kind != KindWorn && kind != KindHeld {
		c.add(where+".bob", "is only for worn and held items")
	}
	c.optNum(where+".rise", p.Rise, 0, 100)
	c.stateDrawings(where+".states", p, p.States)
	c.stateDrawings(where+".still", p, p.Still)
	if p.Orbit == nil {
		return false
	}
	c.orbit(where+".orbit", p.Orbit)
	return true
}

// stateDrawings checks the drawings a part swaps in by state.
func (c *checker) stateDrawings(where string, p *Part, drawings map[string]string) {
	if len(drawings) > 0 && (p.Orbit != nil || p.Pictures != nil) {
		c.add(where, "is only for a part with a drawing")
	}
	for _, st := range sortedNames(drawings) {
		if !oneOf(st, itemStates) {
			c.add(where, fmt.Sprintf("%q is not a state (working, waiting, sleeping, calm, happy, click, hover)", short(st)))
			continue
		}
		c.drawing(where+"."+st, drawings[st])
	}
}

func (c *checker) orbit(w string, o *Orbit) {
	c.num(w+".cx", o.CX, -coordLimit, coordLimit)
	c.num(w+".cy", o.CY, -coordLimit, coordLimit)
	c.num(w+".r", o.R, 1, 200)
	c.optNum(w+".squash", o.Squash, 0.05, 1)
	c.optNum(w+".turn", o.Turn, 0, 600)
	if o.Max != nil && (*o.Max < 1 || *o.Max > 12) {
		c.add(w+".max", fmt.Sprintf("is %d; it must be from 1 to 12", *o.Max))
	}
	c.drawing(w+".dot", o.Dot)
	if len(o.Trail) > 8 {
		c.add(w+".trail", "has more than 8 drawings")
	}
	for i, tr := range o.Trail {
		tw := fmt.Sprintf("%s.trail[%d]", w, i)
		c.num(tw+".behind", tr.Behind, 0, 360)
		c.drawing(tw+".drawing", tr.Drawing)
	}
	if len(o.Sample) > 12 {
		c.add(w+".sample", "has more than 12 colours")
	}
	for i, col := range o.Sample {
		if !colorRe.MatchString(col) {
			c.add(fmt.Sprintf("%s.sample[%d]", w, i), fmt.Sprintf("%q must be a colour like \"#4fd1c5\"", short(col)))
		}
	}
}

func (c *checker) place(where string, p *Place) {
	if p == nil {
		return
	}
	if p.Anchor != nil {
		c.point(where+".anchor", p.Anchor, 2)
	}
	if p.At != nil {
		c.point(where+".at", p.At, 2)
	}
	c.optNum(where+".scale", p.Scale, 0.1, 4)
}

// spring checks a companion's spring: a companion has one, nothing else.
func (c *checker) spring(where string, it *Item) {
	s := it.Spring
	if s == nil {
		if it.Kind == KindCompanion {
			c.add(where, "is missing; a companion follows the body on a spring of its own")
		}
		return
	}
	if it.Kind != KindCompanion {
		c.add(where, "is only for companions (\"kind\": \"companion\")")
	}
	c.point(where+".anchor", s.Anchor, 2)
	c.num(where+".frequency", s.Frequency, 0.2, 10)
	c.num(where+".damping", s.Damping, 0.05, 2)
	if k := s.KeepAbove; k != nil {
		c.num(where+".keepAbove.lowest", k.Lowest, -coordLimit, coordLimit)
		c.num(where+".keepAbove.gap", k.Gap, 0, 60)
	}
}

func (c *checker) float(where string, it *Item) {
	f := it.Float
	if f == nil {
		return
	}
	if it.Kind != KindCompanion && it.Kind != KindIndependent {
		c.add(where, "is only for companions and independent items")
	}
	c.num(where+".period", f.Period, 0.5, 60)
	c.optNum(where+".delay", f.Delay, -60, 60)
	c.easing(where+".easing", f.Easing)
	if len(f.Path) == 0 || len(f.Path) > 32 {
		c.add(where+".path", "needs 1 to 32 points")
	}
	last := -1.0
	for i, pt := range f.Path {
		w := fmt.Sprintf("%s.path[%d]", where, i)
		c.num(w+".at", pt.At, 0, 1)
		if pt.At < last {
			c.add(w+".at", "must not be before the point above it")
		}
		last = pt.At
		c.num(w+".x", pt.X, -60, 60)
		c.num(w+".y", pt.Y, -60, 60)
	}
}

func (c *checker) spin(where string, s *Spin) {
	if s == nil {
		return
	}
	c.point(where+".origin", s.Origin, 2)
	c.num(where+".period", s.Period, 0.2, 120)
	for _, st := range sortedNames(s.Speeds) {
		if !oneOf(st, spinStates) {
			c.add(where+".speeds", fmt.Sprintf("%q is not a state with a speed (working, waiting, sleeping, calm, happy)", short(st)))
			continue
		}
		c.num(where+".speeds."+st, s.Speeds[st], 0, 20)
	}
	c.optNum(where+".hover", s.Hover, 0, 20)
	c.optNum(where+".ramp", s.Ramp, 0, 10)
}

func (c *checker) flashes(where string, f *Flashes) {
	if f == nil {
		return
	}
	if f.Approve == nil && f.SendBack == nil {
		c.add(where, "needs approve, sendBack or both")
	}
	if f.Approve != nil {
		c.flash(where+".approve", f.Approve)
	}
	if f.SendBack != nil {
		c.flash(where+".sendBack", f.SendBack)
	}
}

func (c *checker) flash(where string, f *Flash) {
	c.num(where+".ms", f.MS, 100, 5000)
	if len(f.Animate) > 16 {
		c.add(where+".animate", "has more than 16 animations")
	}
	for i, a := range f.Animate {
		w := fmt.Sprintf("%s.animate[%d]", where, i)
		c.class(w+".target", a.Target)
		c.num(w+".ms", a.MS, 1, 10000)
		c.easing(w+".easing", a.Easing)
		c.optNum(w+".delay", a.Delay, 0, 10000)
		c.keyframes(w+".keyframes", a.Keyframes)
	}
}

// states checks the custom properties an item's drawings get by state.
func (c *checker) states(where string, states map[string]*ItemState) {
	for _, st := range sortedNames(states) {
		w := where + "." + st
		if !oneOf(st, itemStates) {
			c.add(where, fmt.Sprintf("%q is not a state (working, waiting, sleeping, calm, happy, click, hover)", short(st)))
			continue
		}
		vars := states[st].Vars
		if len(vars) == 0 || len(vars) > 32 {
			c.add(w+".vars", "needs 1 to 32 custom properties")
		}
		for _, v := range sortedNames(vars) {
			if !varNameRe.MatchString(v) {
				c.add(w+".vars", fmt.Sprintf("%q must be a custom property of the pack, starting with \"--t-\"", short(v)))
				continue
			}
			c.num(w+".vars."+v, vars[v], -10000, 10000)
		}
	}
}

// jump checks an item's jump assist: the lift, the airtime and the beats,
// which come in order, leave the crouch alone and keep some air for the
// glide down.
func (c *checker) jump(where string, j *Jump) {
	c.num(where+".lift", j.Lift, 1.05, 3)
	c.num(where+".ms", j.Ms, 1300, 4000)
	if len(j.Climb) == 0 || len(j.Climb) > 5 {
		c.add(where+".climb", "needs 1 to 5 moments (fractions of ms) for the beats on the way up")
	}
	if len(j.Hover) > 6 {
		c.add(where+".hover", "has at most 6 moments")
	}
	last := 0.0
	for _, g := range []struct {
		name string
		at   []float64
	}{{"climb", j.Climb}, {"hover", j.Hover}} {
		for i, at := range g.at {
			w := fmt.Sprintf("%s.%s[%d]", where, g.name, i)
			c.num(w, at, 0.1, 0.75)
			if i == 0 && g.name == "climb" && at*j.Ms < 200 {
				c.add(w, "comes before the crouch is over (the first beat is at least 200 ms in)")
			}
			if last > 0 && (at-last)*j.Ms < 150 {
				c.add(w, "is less than 150 ms after the beat before it (beats are listed in order, climb then hover)")
			}
			last = at
		}
	}
	if last*j.Ms > j.Ms-1600 && last > 0 {
		c.add(where+".ms", "leaves less than 1600 ms after the last beat for the glide down and the landing")
	}
}

// roamStates are the states an item may roam in.
var roamStates = []string{"working", "click"}

// roaming checks roam, and that only an item with it has parts that fly.
func (c *checker) roaming(where string, it *Item) {
	if r := it.Roam; r != nil {
		c.roam(where+".roam", it, r)
		return
	}
	for i, p := range it.Parts {
		if p != nil && p.Roams {
			c.add(fmt.Sprintf("%s.parts[%d].roams", where, i), "is only for the parts of an item that declares roam")
		}
	}
}

// roam checks an item's free roaming: only an independent item roams, the
// zone, the distance and the pace are in range, and there is a drawing
// that flies.
func (c *checker) roam(where string, it *Item, r *Roam) {
	if it.Kind != KindIndependent {
		c.add(where, "is only for independent items (\"kind\": \"independent\")")
	}
	if !hasFlier(it) {
		c.add(where, "needs a part with \"roams\": true: the parts marked so fly, the others stay where they are")
	}
	c.point(where+".center", r.Center, 2)
	c.num(where+".radius", r.Radius, 2, 300)
	c.zone(where+".zone", r.Zone)
	c.optNum(where+".away", r.Away, 0.1, 1.5)
	c.optNum(where+".linger", r.Linger, 0, 20)
	c.optNum(where+".shrink", r.Shrink, 0.1, 1)
	c.optNum(where+".launch", r.Launch, 0, 3)
	c.optNum(where+".land", r.Land, 0, 3)
	c.roamLayer(where+".layer", it, r.Layer)
	if r.Face != "" && r.Face != "left" && r.Face != "right" {
		c.add(where+".face", "must be \"left\" or \"right\"")
	}
	c.span(where+".speed", r.Speed, 0.05, 2)
	c.span(where+".pause", r.Pause, 0, 10)
	for _, s := range r.When {
		if !oneOf(s, roamStates) {
			c.add(where+".when", fmt.Sprintf("%q is not a state it can roam in (working, click)", short(s)))
		}
	}
}

func hasFlier(it *Item) bool {
	for _, p := range it.Parts {
		if p != nil && p.Orbit == nil && p.Roams {
			return true
		}
	}
	return false
}

func (c *checker) zone(where string, z *RoamZone) {
	if z == nil {
		return
	}
	c.num(where+".left", z.Left, 0, 3)
	c.num(where+".right", z.Right, 0, 6)
	c.num(where+".above", z.Above, 0, 3)
	c.num(where+".below", z.Below, 0, 3)
}

func (c *checker) roamLayer(where string, it *Item, layer string) {
	if layer == "" {
		return
	}
	if layer != "tree" {
		c.add(where, "must be \"tree\"")
	}
	for _, p := range it.Parts {
		if p != nil && p.Roams && p.Pictures == nil {
			c.add(where, "needs the roaming part to be made of pictures (it is drawn outside its slime, where a stylesheet cannot reach it)")
		}
	}
}

// span checks an optional [least, most] pair.
func (c *checker) span(where string, v []float64, lo, hi float64) {
	if v == nil {
		return
	}
	if len(v) != 2 {
		c.add(where, "must be [least, most] (2 numbers)")
		return
	}
	c.num(where+"[0]", v[0], lo, hi)
	c.num(where+"[1]", v[1], lo, hi)
	if v[0] > v[1] {
		c.add(where, "has its least above its most")
	}
}
