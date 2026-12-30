// Package pics is the picture side of theme packs: the part of
// theme.json that gives an item as pictures (clips of frames laid out in
// sprite sheets), the checks of the picture files a pack names, and the
// pack tool's image work (key colour removal, one common crop, scaling and
// sprite sheets). It uses only the standard library and does not import the
// theme package; the theme package calls it.
//
// Sprite sheets are PNG or still WebP files. Whatever a pack names is
// checked from its container (signature, declared size, bounds, no
// animation) and stripped of metadata before it is served; nothing else of
// the file is trusted.
package pics

import (
	"fmt"
	"math"
	"slices"
	"sort"
)

// Bounds of a pack's pictures.
const (
	MaxFrameSide = 1024      // pixels, width and height of one frame
	MaxFrames    = 120       // frames of one clip
	MaxBytes     = 8 << 20   // bytes of all the pictures of a pack
	MaxSheetSide = 16384     // pixels, width or height of one sheet
	MaxSheetArea = 120 << 20 // pixels of one sheet (120 frames of 1024x1024)
	MaxClips     = 12        // clips of one set
)

// Set is the pictures of one part of an item: the clips it plays, and
// where and how big it is drawn. It is the "pictures" field of a part.
type Set struct {
	// Frame is the pixel size [width, height] of one frame in every sheet.
	Frame []int `json:"frame" req:"1"`
	// Size is the size [width, height] it is drawn at, in the slime's box
	// units (the box is 120 units wide); Frame is usually twice as many
	// pixels, for sharp displays.
	Size []float64 `json:"size" req:"1"`
	// At is the point of the box (x, y) where Anchor lands.
	At []float64 `json:"at" req:"1"`
	// Anchor is the frame's anchor point as fractions of its width and
	// height (default [0.5, 0.5], the middle); a mirrored picture turns
	// about its vertical line through At.
	Anchor []float64 `json:"anchor,omitempty"`
	// Fps is the frame rate of every clip that does not give its own.
	Fps   float64          `json:"fps" req:"1"`
	Clips map[string]*Clip `json:"clips" req:"1"`
}

// Clip is one run of frames in a sprite sheet. A loop clip repeats while
// the item is in its pose (Pose); a clip that is not a loop plays once and
// leads from one pose (From) to another (To). A clip may only start at its
// entry frame: a once-clip always at the first frame it plays, and the item
// leaves a loop clip only at one of its exit frames. The names sleep and
// fly (loops) and, for a roaming item, wake and land (once) are known to
// the page; idle (a loop in the flying pose, played while the pointer
// wakes the item at rest) is optional.
type Clip struct {
	// Sheet is the sprite sheet's file in the pack (.png or .webp); the
	// frames lie in it row by row, Cols to a row.
	Sheet  string `json:"sheet" req:"1"`
	Frames int    `json:"frames" req:"1"`
	// Cols is the number of frames to a row of the sheet (default: all in
	// one row).
	Cols int `json:"cols,omitempty"`
	// Fps overrides the set's frame rate for this clip.
	Fps  *float64 `json:"fps,omitempty"`
	Loop bool     `json:"loop,omitempty"`
	// Reverse plays the frames of the sheet backwards (a landing may be the
	// waking in reverse: the same sheet).
	Reverse bool `json:"reverse,omitempty"`
	// Breathe swells the clip's picture a hair (a slow, smooth transform of the whole frame) while it plays: a held still frame that is alive.
	Breathe bool `json:"breathe,omitempty"`
	// Pose is the pose a loop clip holds.
	Pose string `json:"pose,omitempty"`
	// From and To are the poses a once-clip leads from and to, as it is
	// played (after Reverse).
	From string `json:"from,omitempty"`
	To   string `json:"to,omitempty"`
	// Exit are the frames of a loop clip at which the item may leave it for
	// another clip (default: the first frame only).
	Exit []int `json:"exit,omitempty"`
}

// ColCount returns the frames to a row, the default filled in.
func (c *Clip) ColCount() int {
	if c.Cols <= 0 {
		return c.Frames
	}
	return c.Cols
}

// Rows returns the number of rows the clip's sheet has.
func (c *Clip) Rows() int {
	cols := c.ColCount()
	if cols <= 0 {
		return 0
	}
	return (c.Frames + cols - 1) / cols
}

// SheetSize returns the pixel size the clip's sheet must have in a set of
// frame size f.
func (c *Clip) SheetSize(f []int) (w, h int) {
	return c.ColCount() * f[0], c.Rows() * f[1]
}

// Names of the clips the page knows.
const (
	ClipSleep = "sleep"
	ClipWake  = "wake"
	ClipFly   = "fly"
	ClipLand  = "land"
	ClipIdle  = "idle"
)

// ClipNames returns the set's clip names in a fixed order.
func (s *Set) ClipNames() []string {
	names := make([]string, 0, len(s.Clips))
	for n := range s.Clips {
		names = append(names, n)
	}
	sort.Strings(names)
	return names
}

// Sheets lists the sheet files the set names, each once, in a fixed order.
func (s *Set) Sheets() []string {
	var out []string
	seen := map[string]bool{}
	for _, n := range s.ClipNames() {
		f := s.Clips[n].Sheet
		if f != "" && !seen[f] {
			seen[f] = true
			out = append(out, f)
		}
	}
	return out
}

// Check checks the set's fields (not its files), reporting each problem
// with its place under where. needFlight says the part belongs to a
// roaming item, which needs the sleep and fly loops and a way between
// their poses. fileName checks a sheet's name, returning what is wrong
// with it or "".
func (s *Set) Check(where string, needFlight bool, fileName func(name string) string, add func(where, msg string)) {
	c := &setCheck{set: s, where: where, fileName: fileName, add: add, poses: map[string]bool{}}
	c.placing()
	for _, name := range s.ClipNames() {
		c.clip(name)
	}
	c.ways()
	if needFlight {
		c.flight()
	}
}

// setCheck is one run of Check: the loop poses and the ways between poses
// found in the clips are checked against each other afterwards.
type setCheck struct {
	set      *Set
	where    string
	fileName func(name string) string
	add      func(where, msg string)
	poses    map[string]bool
	steps    []way
}

// way is a clip that plays once: from one pose to another.
type way struct{ from, to string }

func (c *setCheck) num(w string, v, lo, hi float64) {
	if math.IsNaN(v) || v < lo || v > hi {
		c.add(w, fmt.Sprintf("is %s; it must be from %s to %s", fmtNum(v), fmtNum(lo), fmtNum(hi)))
	}
}

// pair checks a field of two numbers, each from lo to hi.
func (c *setCheck) pair(field string, v []float64, shape string, lo, hi float64) {
	if len(v) != 2 {
		c.add(c.where+field, shape)
		return
	}
	c.num(c.where+field+"[0]", v[0], lo, hi)
	c.num(c.where+field+"[1]", v[1], lo, hi)
}

// placing checks the fields of the set itself: how big and where.
func (c *setCheck) placing() {
	s := c.set
	if len(s.Frame) != 2 || s.Frame[0] < 1 || s.Frame[1] < 1 || s.Frame[0] > MaxFrameSide || s.Frame[1] > MaxFrameSide {
		c.add(c.where+".frame", fmt.Sprintf("must be [width, height] in pixels, each from 1 to %d", MaxFrameSide))
	}
	c.pair(".size", s.Size, "must be [width, height] in the box's units (2 numbers)", 1, 400)
	c.pair(".at", s.At, "must be [x, y] in the box's units (2 numbers)", -1000, 1000)
	if s.Anchor != nil {
		c.pair(".anchor", s.Anchor, "must be [x, y] as fractions of the frame (2 numbers)", -2, 3)
	}
	c.num(c.where+".fps", s.Fps, 1, 60)
	if len(s.Clips) == 0 || len(s.Clips) > MaxClips {
		c.add(c.where+".clips", fmt.Sprintf("needs 1 to %d clips", MaxClips))
	}
}

func (c *setCheck) clip(name string) {
	cl := c.set.Clips[name]
	w := c.where + ".clips." + name
	if !nameOK(name) {
		c.add(c.where+".clips", fmt.Sprintf("%q is not a clip name; use lower-case letters, digits and '-' (sleep, wake, fly, land and idle are the ones the page plays)", short(name)))
		return
	}
	if !c.sheet(w, cl) {
		return
	}
	if cl.Fps != nil {
		c.num(w+".fps", *cl.Fps, 1, 60)
	}
	if cl.Loop {
		c.loop(w, cl)
	} else {
		c.onceClip(w, cl)
	}
}

// sheet checks the clip's sheet and its frames in it; false says that they
// are too wrong for the rest of the clip to be checked.
func (c *setCheck) sheet(w string, cl *Clip) bool {
	if msg := c.fileName(cl.Sheet); msg != "" {
		c.add(w+".sheet", fmt.Sprintf("%q %s", short(cl.Sheet), msg))
	}
	if cl.Frames < 1 || cl.Frames > MaxFrames {
		c.add(w+".frames", fmt.Sprintf("is %d; a clip has 1 to %d frames", cl.Frames, MaxFrames))
		return false
	}
	if cl.Cols < 0 || cl.Cols > cl.Frames {
		c.add(w+".cols", fmt.Sprintf("is %d; it must be from 1 to the number of frames (%d)", cl.Cols, cl.Frames))
		return false
	}
	if f := c.set.Frame; len(f) == 2 && f[0] > 0 && f[1] > 0 {
		sw, sh := cl.SheetSize(f)
		if sw > MaxSheetSide || sh > MaxSheetSide || sw*sh > MaxSheetArea {
			c.add(w, fmt.Sprintf("makes a sheet of %dx%d pixels; at most %d on a side and %d million pixels are allowed (use more cols)", sw, sh, MaxSheetSide, MaxSheetArea>>20))
		}
	}
	return true
}

func (c *setCheck) loop(w string, cl *Clip) {
	if !nameOK(cl.Pose) {
		c.add(w+".pose", "is missing or not a name; a loop holds a pose (a name like \"curled\")")
	} else {
		c.poses[cl.Pose] = true
	}
	if cl.From != "" || cl.To != "" {
		c.add(w, "is a loop; from and to are only for a clip that plays once")
	}
	for i, e := range cl.Exit {
		if e < 0 || e >= cl.Frames {
			c.add(fmt.Sprintf("%s.exit[%d]", w, i), fmt.Sprintf("is %d; it must be a frame of the clip (0 to %d)", e, cl.Frames-1))
		}
	}
}

func (c *setCheck) onceClip(w string, cl *Clip) {
	if !nameOK(cl.From) || !nameOK(cl.To) {
		c.add(w, "plays once, so it needs \"from\" and \"to\": the poses it leads from and to (names like \"curled\" and \"open\")")
	} else {
		c.steps = append(c.steps, way{cl.From, cl.To})
	}
	if cl.Pose != "" || len(cl.Exit) > 0 {
		c.add(w, "plays once; pose and exit are only for a loop")
	}
}

// reach is every pose the clips that play once lead to from a pose.
func (c *setCheck) reach(from string) map[string]bool {
	seen := map[string]bool{from: true}
	queue := []string{from}
	for len(queue) > 0 {
		p := queue[0]
		queue = queue[1:]
		for _, e := range c.steps {
			if e.from == p && !seen[e.to] {
				seen[e.to] = true
				queue = append(queue, e.to)
			}
		}
	}
	return seen
}

// ways checks that every pose a loop holds leads to every other one through
// clips that play once, or the item would have to jump between them.
func (c *setCheck) ways() {
	list := make([]string, 0, len(c.poses))
	for p := range c.poses {
		list = append(list, p)
	}
	slices.Sort(list)
	for _, a := range list {
		r := c.reach(a)
		for _, b := range list {
			if a != b && !r[b] {
				c.add(c.where+".clips", fmt.Sprintf("no clip that plays once leads from the pose %q to %q; add one (a landing may be the waking with \"reverse\": true), or the picture would jump between them", a, b))
			}
		}
	}
}

// flight checks the two loops a roaming item needs.
func (c *setCheck) flight() {
	for _, n := range []string{ClipSleep, ClipFly} {
		if cl := c.set.Clips[n]; cl == nil || !cl.Loop {
			c.add(c.where+".clips", fmt.Sprintf("a roaming item needs a loop clip called %q (resting, and flying)", n))
		}
	}
	if a, b := c.set.Clips[ClipSleep], c.set.Clips[ClipFly]; a != nil && b != nil && a.Loop && b.Loop && a.Pose == b.Pose {
		c.add(c.where+".clips", "sleep and fly hold the same pose; give them different poses (for example \"curled\" and \"open\")")
	}
}

func fmtNum(v float64) string {
	if v == math.Trunc(v) && math.Abs(v) < 1e9 {
		return fmt.Sprintf("%d", int64(v))
	}
	return fmt.Sprintf("%g", v)
}

func short(s string) string {
	if len(s) > 40 {
		return s[:40] + "..."
	}
	return s
}

func nameOK(s string) bool {
	if s == "" || len(s) > 24 {
		return false
	}
	for i, r := range s {
		switch {
		case r >= 'a' && r <= 'z':
		case (r >= '0' && r <= '9' || r == '-') && i > 0:
		default:
			return false
		}
	}
	return true
}
