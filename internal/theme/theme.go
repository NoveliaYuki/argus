// Package theme loads theme packs: a folder (or an embedded tree) of SVG
// drawings, one optional stylesheet and one theme file, theme.json, that
// says as data what each drawing is and how it behaves (docs/THEMES.md).
//
// Everything a pack holds is checked strictly before it is used: the theme
// file against its format (unknown fields are errors), every drawing
// against an allowlist of SVG elements and attributes, and the stylesheet
// against an allowlist of selectors, rules, properties and values. What
// reaches the page is re-serialized from what was checked, never passed
// through. No program code is ever loaded from a pack.
//
// A folder pack is read through os.OpenRoot, so a link cannot lead out of
// it; the built-in packs (package themes) go through the same code path.
package theme

import (
	"fmt"
	"strings"

	"agentmonitor/internal/pics"
)

// Format is the value of the theme file's "format" field.
const Format = "agent-monitor-theme/1"

// FileName is the theme file at the root of every pack.
const FileName = "theme.json"

// Limits of a pack.
const (
	MaxThemeFile  = 256 << 10 // theme.json
	MaxDrawing    = 256 << 10 // one drawing
	MaxElements   = 4000      // elements of one drawing
	MaxDepth      = 32        // nesting of one drawing's elements
	MaxStylesheet = 128 << 10 // the stylesheet
	MaxFiles      = 300       // files read, theme.json included
	MaxTotal      = 8 << 20   // bytes read in all
	MaxItems      = 200       // items of one pack
	MaxParts      = 8         // parts of one item
)

// DefaultProjectColor is what var(--project) becomes for a bot without a
// project colour when the pack does not say.
const DefaultProjectColor = "#8b949e"

// Theme is the theme file, theme.json. Its field names are the file's; the
// page receives the same names in the bundle (see Pack.Bundle).
type Theme struct {
	Format       string            `json:"format" req:"1"`
	Name         string            `json:"name" req:"1"`
	Extends      string            `json:"extends,omitempty"`
	About        string            `json:"about,omitempty"`
	Stylesheet   string            `json:"stylesheet,omitempty"`
	ProjectColor string            `json:"projectColor,omitempty"`
	Items        map[string]*Item  `json:"items" req:"1"`
	Aliases      map[string]string `json:"aliases"`
	Looks        *Looks            `json:"looks"`
	Logo         *Logo             `json:"logo" req:"1"`
	Mascot       *Mascot           `json:"mascot,omitempty"`
}

// Mascot holds optional custom SVG drawings for the mascot body and faces.
// When omitted, the engine falls back to a plain geometric circle.
type Mascot struct {
	Body     string            `json:"body,omitempty"`
	FlatBody string            `json:"flatBody,omitempty"`
	Faces    map[string]string `json:"faces,omitempty"`
}

// Item is one thing a slime wears or has around it.
type Item struct {
	Label    string                `json:"label,omitempty"`
	Kind     string                `json:"kind" req:"1"`
	Parts    []*Part               `json:"parts" req:"1"`
	Place    *Place                `json:"place,omitempty"`
	Body     string                `json:"body,omitempty"`
	Spring   *Spring               `json:"spring,omitempty"`
	Float    *Float                `json:"float,omitempty"`
	Spin     *Spin                 `json:"spin,omitempty"`
	Jump     *Jump                 `json:"jump,omitempty"`
	Roam     *Roam                 `json:"roam,omitempty"`
	Follow   *Follow               `json:"follow,omitempty"`
	Flash    *Flashes              `json:"flash,omitempty"`
	Brighten *Flash                `json:"brighten,omitempty"`
	States   map[string]*ItemState `json:"states,omitempty"`
	// Disabled is the program's note, in plain words, that this item is
	// not drawn because a picture file of it is bad; the rest
	// of the pack is used. A pack's author does not write it.
	Disabled string `json:"disabled,omitempty"`
}

// Item kinds.
const (
	KindWorn        = "worn"
	KindHeld        = "held"
	KindGround      = "ground"
	KindCompanion   = "companion"
	KindIndependent = "independent"
)

// Part is one drawing of an item (or a ring of dots, Orbit).
type Part struct {
	Drawing string            `json:"drawing,omitempty"`
	Layer   string            `json:"layer,omitempty"`
	Bob     bool              `json:"bob,omitempty"`
	Roams   bool              `json:"roams,omitempty"`
	Rise    *float64          `json:"rise,omitempty"`
	States  map[string]string `json:"states,omitempty"`
	Still   map[string]string `json:"still,omitempty"`
	Orbit   *Orbit            `json:"orbit,omitempty"`
	// Pictures gives the part as pictures instead of a drawing.
	Pictures *pics.Set `json:"pictures,omitempty"`
}

// Place puts a drawing's anchor at the body's anchor, moved and scaled.
type Place struct {
	Anchor []float64 `json:"anchor,omitempty"`
	At     []float64 `json:"at,omitempty"`
	Scale  *float64  `json:"scale,omitempty"`
}

// Spring is how a companion follows the body.
type Spring struct {
	Anchor    []float64  `json:"anchor" req:"1"`
	Frequency float64    `json:"frequency" req:"1"`
	Damping   float64    `json:"damping" req:"1"`
	KeepAbove *KeepAbove `json:"keepAbove,omitempty"`
}

// KeepAbove keeps a companion's lowest point above the head.
type KeepAbove struct {
	Lowest float64 `json:"lowest" req:"1"`
	Gap    float64 `json:"gap" req:"1"`
}

// Float is a companion's or independent item's own gentle float.
type Float struct {
	Period float64       `json:"period" req:"1"`
	Delay  *float64      `json:"delay,omitempty"`
	Easing string        `json:"easing,omitempty"`
	Path   []*FloatPoint `json:"path" req:"1"`
}

// FloatPoint is one point of a float's path.
type FloatPoint struct {
	At float64 `json:"at" req:"1"`
	X  float64 `json:"x" req:"1"`
	Y  float64 `json:"y" req:"1"`
}

// Spin turns the elements marked data-spin with the bot's state.
type Spin struct {
	Origin []float64          `json:"origin" req:"1"`
	Period float64            `json:"period" req:"1"`
	Speeds map[string]float64 `json:"speeds,omitempty"`
	Hover  *float64           `json:"hover,omitempty"`
	Ramp   *float64           `json:"ramp,omitempty"`
}

// Jump makes an item assist the slime's click jump: a higher
// rise, a longer airtime and named beats the item's own animation uses.
// Climb and Hover are moments as fractions of Ms.
type Jump struct {
	Lift  float64   `json:"lift" req:"1"`
	Ms    float64   `json:"ms" req:"1"`
	Climb []float64 `json:"climb" req:"1"`
	Hover []float64 `json:"hover,omitempty"`
}

// Roam makes an independent item a roaming companion. No page
// starts a flight: the item is drawn at rest and the fields are only checked.
// Center and Radius are in the box's units (the middle and bounding circle of
// the part that roams, at rest); the zone is in card
// widths (left, right) and card heights (above, below) beyond the card;
// Away is the least distance from the slime in card widths; Speed is in
// card widths a second; Pause, Linger, Launch and Land are in seconds.
type Roam struct {
	Center []float64 `json:"center" req:"1"`
	Radius float64   `json:"radius" req:"1"`
	Zone   *RoamZone `json:"zone" req:"1"`
	Away   *float64  `json:"away,omitempty"`
	Speed  []float64 `json:"speed,omitempty"`
	Pause  []float64 `json:"pause,omitempty"`
	When   []string  `json:"when,omitempty"`
	Linger *float64  `json:"linger,omitempty"`
	Launch *float64  `json:"launch,omitempty"`
	Land   *float64  `json:"land,omitempty"`
	// Face is the side the flying drawing faces: "left" or "right" (the default).
	Face string `json:"face,omitempty"`
	// Shrink (0.1 to 1) is the smallest size the flier may be drawn at, as a fraction of its own.
	Shrink *float64 `json:"shrink,omitempty"`
	// Layer is "tree" or absent; with "tree" the roaming part must be made of pictures.
	Layer string `json:"layer,omitempty"`
}

// RoamZone is how far beyond its card an item may roam.
type RoamZone struct {
	Left  float64 `json:"left" req:"1"`
	Right float64 `json:"right" req:"1"`
	Above float64 `json:"above" req:"1"`
	Below float64 `json:"below" req:"1"`
}

// Follow makes an item look toward the pointer.
type Follow struct {
	Range float64  `json:"range" req:"1"`
	Reach *float64 `json:"reach,omitempty"`
}

// Flashes are an item's flashes for an approval and a send-back. No page
// plays them.
type Flashes struct {
	Approve  *Flash `json:"approve,omitempty"`
	SendBack *Flash `json:"sendBack,omitempty"`
}

// Flash is a short class plus element animations.
type Flash struct {
	MS      float64    `json:"ms" req:"1"`
	Animate []*Animate `json:"animate,omitempty"`
}

// Animate animates the elements with one class.
type Animate struct {
	Target    string      `json:"target" req:"1"`
	MS        float64     `json:"ms" req:"1"`
	Easing    string      `json:"easing,omitempty"`
	Delay     *float64    `json:"delay,omitempty"`
	Keyframes []*Keyframe `json:"keyframes" req:"1"`
}

// Keyframe is one keyframe of an animation.
type Keyframe struct {
	Offset    *float64 `json:"offset,omitempty"`
	Opacity   *float64 `json:"opacity,omitempty"`
	Transform string   `json:"transform,omitempty"`
}

// ItemState holds the custom properties an item's drawings get in a state.
type ItemState struct {
	Vars map[string]float64 `json:"vars" req:"1"`
}

// Orbit is a ring of dots, one per project in its colour.
type Orbit struct {
	CX     float64       `json:"cx" req:"1"`
	CY     float64       `json:"cy" req:"1"`
	R      float64       `json:"r" req:"1"`
	Squash *float64      `json:"squash,omitempty"`
	Turn   *float64      `json:"turn,omitempty"`
	Max    *int          `json:"max,omitempty"`
	Dot    string        `json:"dot" req:"1"`
	Trail  []*OrbitTrail `json:"trail,omitempty"`
	Sample []string      `json:"sample,omitempty"`
}

// OrbitTrail is a drawing that follows its dot some degrees later.
type OrbitTrail struct {
	Behind  float64 `json:"behind" req:"1"`
	Drawing string  `json:"drawing" req:"1"`
}

// Looks says which item a bot wears when its configuration names none.
//
// Designs is for the work canvas, whose agents are not configured bots: it
// maps a design key (a coordinator's name, lower case, runs of other
// characters made one "-") to the emblem that coordinator and its workers
// wear. A key the page does not find leaves the agent as it is drawn without
// a pack.
type Looks struct {
	Roles   []*Rule           `json:"roles"`
	Markers []*Rule           `json:"markers"`
	Top     string            `json:"top"`
	Emblems []string          `json:"emblems"`
	Designs map[string]string `json:"designs,omitempty"`
}

// Rule gives an item to the bots whose role holds one of its words.
type Rule struct {
	Words []string `json:"words" req:"1"`
	Item  string   `json:"item" req:"1"`
}

// Logo is the logo's item and its outfits.
type Logo struct {
	Item        string                 `json:"item" req:"1"`
	Outfits     map[string]*Outfit     `json:"outfits,omitempty"`
	Effects     []*Effect              `json:"effects,omitempty"`
	Act         []float64              `json:"act,omitempty"`
	Props       map[string]*Prop       `json:"props,omitempty"`
	Transitions map[string]*Transition `json:"transitions,omitempty"`
}

// Outfit is what the logo wears at night or in a kind of weather.
type Outfit struct {
	Label string        `json:"label" req:"1"`
	Worn  []*OutfitPart `json:"worn,omitempty"`
	Props []*OutfitPart `json:"props,omitempty"`
}

// OutfitPart is one drawing of an outfit.
type OutfitPart struct {
	Name      string    `json:"name" req:"1"`
	Drawing   string    `json:"drawing" req:"1"`
	Origin    []float64 `json:"origin" req:"1"`
	Switch    string    `json:"switch,omitempty"`
	When      string    `json:"when,omitempty"`
	PlainDrop *float64  `json:"plainDrop,omitempty"`
}

// Effect is a drawing that only appears during transitions.
type Effect struct {
	Name    string    `json:"name" req:"1"`
	Layer   string    `json:"layer" req:"1"`
	Drawing string    `json:"drawing" req:"1"`
	Origin  []float64 `json:"origin" req:"1"`
}

// Prop is a clickable prop part of an outfit.
type Prop struct {
	Outfit   string               `json:"outfit" req:"1"`
	Part     string               `json:"part" req:"1"`
	Tip      string               `json:"tip" req:"1"`
	TipOff   string               `json:"tipOff,omitempty"`
	Switch   bool                 `json:"switch,omitempty"`
	Initial  string               `json:"initial,omitempty"`
	Hit      []float64            `json:"hit" req:"1"`
	HitOff   []float64            `json:"hitOff,omitempty"`
	HitShape [][]float64          `json:"hitShape,omitempty"`
	Hover    *Hover               `json:"hover,omitempty"`
	MS       *float64             `json:"ms,omitempty"`
	Origins  map[string][]float64 `json:"origins,omitempty"`
	Steps    []*Step              `json:"steps,omitempty"`
	Still    string               `json:"still,omitempty"`
	Drink    *Drink               `json:"drink,omitempty"`
}

// Drink makes a prop's click a drink: the element Carry of
// the prop's drawing comes to the logo's mouth, its point Touch exactly on
// the mouth (Turn degrees turned about it), stays there for Hold ms and
// goes back; meanwhile the logo leans Lean degrees toward it, shows its
// drinking face and swallows at the times Swallows gives. Times are ms
// from the click.
type Drink struct {
	Carry    string    `json:"carry" req:"1"`
	Touch    []float64 `json:"touch" req:"1"`
	Turn     *float64  `json:"turn,omitempty"`
	At       *float64  `json:"at,omitempty"`
	Reach    *float64  `json:"reach,omitempty"`
	Hold     *float64  `json:"hold,omitempty"`
	Back     *float64  `json:"back,omitempty"`
	Lift     *float64  `json:"lift,omitempty"`
	Easing   string    `json:"easing,omitempty"`
	Lean     *float64  `json:"lean,omitempty"`
	Swallows []float64 `json:"swallows,omitempty"`
}

// The drink's times when the theme file leaves them out (ms).
const (
	DrinkReach = 400
	DrinkHold  = 900
	DrinkBack  = 400
)

// Times returns when the drink sets off, touches the mouth, leaves it and
// is back at its place (ms from the click), with the defaults filled in.
func (d *Drink) Times() (at, touch, leave, end float64) {
	val := func(p *float64, def float64) float64 {
		if p == nil {
			return def
		}
		return *p
	}
	at = val(d.At, 0)
	touch = at + val(d.Reach, DrinkReach)
	leave = touch + val(d.Hold, DrinkHold)
	end = leave + val(d.Back, DrinkBack)
	return
}

// Hover is how a prop shows it can be clicked.
type Hover struct {
	Transform string    `json:"transform" req:"1"`
	Origin    []float64 `json:"origin,omitempty"`
}

// Step is one animation of a prop's click.
type Step struct {
	Target    string      `json:"target" req:"1"`
	At        float64     `json:"at" req:"1"`
	MS        float64     `json:"ms" req:"1"`
	Easing    string      `json:"easing,omitempty"`
	Keyframes []*Keyframe `json:"keyframes" req:"1"`
}

// Transition is the animation between two outfits.
type Transition struct {
	Name  string            `json:"name,omitempty"`
	MS    float64           `json:"ms" req:"1"`
	Face  *float64          `json:"face,omitempty"`
	Drink *SceneDrink       `json:"drink,omitempty"`
	Steps []*TransitionStep `json:"steps,omitempty"`
}

// SceneDrink plays a prop's drink (its click with "drink") inside a
// transition, At ms after the transition starts: "a last sip".
type SceneDrink struct {
	Prop string  `json:"prop" req:"1"`
	At   float64 `json:"at" req:"1"`
}

// TransitionStep moves one part, an effect or the whole slime.
type TransitionStep struct {
	Part      string      `json:"part" req:"1"`
	At        float64     `json:"at" req:"1"`
	MS        float64     `json:"ms" req:"1"`
	Easing    string      `json:"easing,omitempty"`
	Keyframes []*Keyframe `json:"keyframes" req:"1"`
}

// Problem is one thing wrong with a pack, in plain words, with its place:
// the file, a line of it (drawings and the stylesheet) and the field (the
// theme file).
type Problem struct {
	File    string
	Line    int
	Where   string
	Message string
}

// String is the problem on one line, its place before the message.
func (p Problem) String() string {
	var b strings.Builder
	b.WriteString(p.File)
	if p.Line > 0 {
		fmt.Fprintf(&b, ": line %d", p.Line)
	}
	if p.Where != "" {
		if b.Len() > 0 {
			b.WriteString(": ")
		}
		b.WriteString(p.Where)
	}
	if b.Len() > 0 {
		b.WriteString(": ")
	}
	b.WriteString(p.Message)
	return b.String()
}

// Problems is the error a pack that cannot be used returns.
type Problems []Problem

// Error lists the problems, one to a line.
func (ps Problems) Error() string {
	lines := make([]string, len(ps))
	for i, p := range ps {
		lines[i] = p.String()
	}
	return strings.Join(lines, "\n")
}

// maxProblems bounds how many problems one load reports.
const maxProblems = 50
