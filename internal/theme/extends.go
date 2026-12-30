package theme

import (
	"encoding/json"
	"strings"
)

// A pack may extend a built-in pack ("extends": "default"): it inherits
// everything it does not set itself. The built-in pack's drawings keep
// their own names under "@<pack>/" ("@default/logo/dish.svg"), so they
// never collide with the pack's own files, and every inherited reference
// points there. The pack's references are checked after the merge, so its
// looks and logo may name inherited items.

// inheritPrefix is the folder name inherited drawings appear under.
func inheritPrefix(base string) string { return "@" + base + "/" }

// present reports whether the theme file sets a field of an object.
func present(raw map[string]any, path ...string) bool {
	cur := raw
	for i, k := range path {
		v, ok := cur[k]
		if !ok {
			return false
		}
		if i == len(path)-1 {
			return true
		}
		cur, ok = v.(map[string]any)
		if !ok {
			return false
		}
	}
	return false
}

// mergeBase merges the built-in pack base into t: items (the pack's item
// wins on the same name), aliases, each field of looks the pack leaves
// out, projectColor, and in the logo its item, each outfit the pack leaves
// out, and effects, props, transitions and act. It returns the inherited
// drawings by the name the merged theme uses.
func mergeBase(t *Theme, raw map[string]any, base *Pack) map[string]*drawing {
	prefix := inheritPrefix(base.Builtin)
	b := cloneTheme(base.Theme)
	renameDrawings(b, prefix)
	inherited := make(map[string]*drawing, len(base.checked))
	for name, d := range base.checked {
		inherited[prefix+name] = d
	}
	mergeItems(t, b)
	mergeLooks(t, raw, b)
	if !present(raw, "projectColor") {
		t.ProjectColor = b.ProjectColor
	}
	if b.Logo != nil {
		mergeLogo(t, raw, b.Logo)
	}
	if !present(raw, "mascot") && b.Mascot != nil {
		t.Mascot = b.Mascot
	}
	return inherited
}

// mergeItems adds the base's items, and its aliases that no item hides.
func mergeItems(t, base *Theme) {
	if t.Items == nil {
		t.Items = map[string]*Item{}
	}
	for name, it := range base.Items {
		if _, own := t.Items[name]; !own {
			t.Items[name] = it
		}
	}
	aliases := map[string]string{}
	for k, v := range base.Aliases {
		if _, isItem := t.Items[k]; !isItem {
			aliases[k] = v
		}
	}
	for k, v := range t.Aliases {
		aliases[k] = v
	}
	t.Aliases = aliases
}

func mergeLooks(t *Theme, raw map[string]any, base *Theme) {
	if t.Looks == nil {
		t.Looks = &Looks{}
	}
	b := base.Looks
	if b == nil {
		return
	}
	if !present(raw, "looks", "roles") {
		t.Looks.Roles = b.Roles
	}
	if !present(raw, "looks", "markers") {
		t.Looks.Markers = b.Markers
	}
	if !present(raw, "looks", "top") {
		t.Looks.Top = b.Top
	}
	if !present(raw, "looks", "emblems") {
		t.Looks.Emblems = b.Emblems
	}
	if !present(raw, "looks", "designs") {
		t.Looks.Designs = b.Designs
	}
}

func mergeLogo(t *Theme, raw map[string]any, base *Logo) {
	if t.Logo == nil {
		t.Logo = &Logo{}
	}
	l := t.Logo
	if !present(raw, "logo", "item") {
		l.Item = base.Item
	}
	mergeOutfits(l, base.Outfits)
	if !present(raw, "logo", "effects") {
		l.Effects = base.Effects
	}
	if !present(raw, "logo", "props") {
		l.Props = base.Props
	}
	if !present(raw, "logo", "transitions") {
		l.Transitions = base.Transitions
	}
	if !present(raw, "logo", "act") {
		l.Act = base.Act
	}
}

// mergeOutfits adds each outfit of the base the logo leaves out.
func mergeOutfits(l *Logo, base map[string]*Outfit) {
	if len(base) == 0 {
		return
	}
	if l.Outfits == nil {
		l.Outfits = map[string]*Outfit{}
	}
	for k, o := range base {
		if _, own := l.Outfits[k]; !own {
			l.Outfits[k] = o
		}
	}
}

// cloneTheme copies a theme deeply, so a merge never changes the built-in
// pack it came from.
func cloneTheme(t *Theme) *Theme {
	data, err := json.Marshal(t)
	if err != nil {
		panic(err) // a checked theme always encodes
	}
	var c Theme
	if err := json.Unmarshal(data, &c); err != nil {
		panic(err)
	}
	return &c
}

// renameDrawings puts prefix before every drawing a theme names.
func renameDrawings(t *Theme, prefix string) {
	r := func(s *string) {
		if *s != "" && !strings.HasPrefix(*s, "@") {
			*s = prefix + *s
		}
	}
	rm := func(m map[string]string) {
		for k, v := range m {
			r(&v)
			m[k] = v
		}
	}
	for _, it := range t.Items {
		for _, p := range it.Parts {
			r(&p.Drawing)
			rm(p.States)
			rm(p.Still)
			if p.Pictures != nil {
				for _, cl := range p.Pictures.Clips {
					r(&cl.Sheet)
				}
			}
			if o := p.Orbit; o != nil {
				r(&o.Dot)
				for _, tr := range o.Trail {
					r(&tr.Drawing)
				}
			}
		}
	}
	if t.Logo != nil {
		renameLogoDrawings(t.Logo, r)
	}
	if t.Mascot != nil {
		r(&t.Mascot.Body)
		r(&t.Mascot.FlatBody)
		rm(t.Mascot.Faces)
	}
}

func renameLogoDrawings(l *Logo, r func(*string)) {
	for _, o := range l.Outfits {
		for _, p := range o.Worn {
			r(&p.Drawing)
		}
		for _, p := range o.Props {
			r(&p.Drawing)
		}
	}
	for _, e := range l.Effects {
		r(&e.Drawing)
	}
}
