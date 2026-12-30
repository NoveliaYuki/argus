package theme

import "strings"

// Item resolves a name of the pack, an item or an alias of one, to the
// item's name.
func (t *Theme) Item(name string) (string, bool) {
	if t == nil {
		return "", false
	}
	if _, ok := t.Items[name]; ok {
		return name, true
	}
	if target, ok := t.Aliases[name]; ok {
		if _, ok := t.Items[target]; ok {
			return target, true
		}
	}
	return "", false
}

// EmblemNames lists the items a project may use as its emblem.
func (t *Theme) EmblemNames() []string {
	if t == nil || t.Looks == nil {
		return nil
	}
	return append([]string(nil), t.Looks.Emblems...)
}

// Emblem resolves a project's emblem, one of looks.emblems or an alias of
// one, to the item's name.
func (t *Theme) Emblem(name string) (string, bool) {
	item, ok := t.Item(name)
	if !ok || t.Looks == nil {
		return "", false
	}
	for _, e := range t.Looks.Emblems {
		if e == item {
			return item, true
		}
	}
	return "", false
}

// RoleItem is the item looks.roles gives a role: the first entry with a
// word that appears anywhere in the role, ignoring case; "" for none.
func (t *Theme) RoleItem(role string) string {
	if t == nil || t.Looks == nil {
		return ""
	}
	return pick(t.Looks.Roles, role)
}

// Marker is the role marker looks.markers gives a bot of a project.
func (t *Theme) Marker(role string) string {
	if t == nil || t.Looks == nil {
		return ""
	}
	return pick(t.Looks.Markers, role)
}

// Top is the look of the top bot of a setup with projects ("" for none).
func (t *Theme) Top() string {
	if t == nil || t.Looks == nil {
		return ""
	}
	return t.Looks.Top
}

func pick(rules []*Rule, role string) string {
	role = strings.ToLower(role)
	if role == "" {
		return ""
	}
	for _, r := range rules {
		for _, w := range r.Words {
			if strings.Contains(role, w) {
				return r.Item
			}
		}
	}
	return ""
}
