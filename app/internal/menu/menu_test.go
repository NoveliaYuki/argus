package menu

import (
	"errors"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/egoist/mygo"
)

// told is a page that notes what menu items did to it.
type told struct {
	zoom  float64
	heard []string
	fails bool
}

func (p *told) Tell(e *Event) error {
	p.heard = append(p.heard, e.Name())
	if p.fails {
		return errors.New("the window is gone")
	}
	return nil
}
func (p *told) ZoomFactor() float64     { return p.zoom }
func (p *told) SetZoomFactor(f float64) { p.zoom = f }

// items are all items of the menu, by label.
func items(list []*mygo.MenuItem, into map[string]*mygo.MenuItem) map[string]*mygo.MenuItem {
	for _, item := range list {
		into[item.Label] = item
		items(item.Submenu, into)
	}
	return into
}

func built(front func() Page) map[string]*mygo.MenuItem {
	return items(New(front, func() {}).Items(), map[string]*mygo.MenuItem{})
}

// Choosing an item and the event it sends are tried in the window itself
// (drive/scenarios).
func TestTheMenusHaveTheirItemsAndKeys(t *testing.T) {
	all := built(func() Page { return nil })
	for label, key := range map[string]string{
		"Settings…":    "CmdOrCtrl+,",
		"Back":         "CmdOrCtrl+[",
		"Refresh":      "CmdOrCtrl+R",
		"Actual Size":  "CmdOrCtrl+0",
		"Zoom In":      "CmdOrCtrl+Plus",
		"Zoom Out":     "CmdOrCtrl+-",
		"Close Window": "CmdOrCtrl+W",
	} {
		if item := all[label]; item == nil {
			t.Errorf("no item %s", label)
		} else if item.Accelerator != key {
			t.Errorf("%s: key %q, want %q", label, item.Accelerator, key)
		}
	}
	// The standard items are MyGo's, by role, enabled as it makes them.
	roles := map[mygo.MenuRole]bool{}
	for _, item := range all {
		roles[item.Role] = true
		if item.Disabled || item.Hidden {
			t.Errorf("%s is disabled or hidden", item.Label)
		}
	}
	for _, role := range []mygo.MenuRole{mygo.RoleAppMenu, mygo.RoleAbout, mygo.RoleServices,
		mygo.RoleHide, mygo.RoleHideOthers, mygo.RoleUnhide, mygo.RoleQuit, mygo.RoleClose,
		mygo.RoleEditMenu, mygo.RoleUndo, mygo.RoleCopy, mygo.RolePaste, mygo.RoleSelectAll,
		mygo.RoleViewMenu, mygo.RoleResetZoom, mygo.RoleZoomIn, mygo.RoleZoomOut,
		mygo.RoleToggleFullScreen, mygo.RoleWindowMenu, mygo.RoleMinimize, mygo.RoleZoom} {
		if !roles[role] {
			t.Errorf("no item of role %s", role)
		}
	}
	// No item of MyGo's reloads the page.
	if roles[mygo.RoleReload] || roles[mygo.RoleForceReload] {
		t.Error("an item reloads the page")
	}
}

func TestMenuItemsTellThePageWithTheWindowShownFirst(t *testing.T) {
	for label, event := range map[string]*Event{
		"Settings…": Preferences,
		"Refresh":   Refresh,
		"Back":      Back,
	} {
		page := &told{}
		shown := 0
		all := built(func() Page { shown++; return page })
		all[label].Click(all[label], nil)
		if !slices.Equal(page.heard, []string{event.Name()}) || shown != 1 {
			t.Errorf("%s told %q with the window shown %d times", label, page.heard, shown)
		}
	}
}

func TestAPageThatCannotBeToldDoesNotStopTheMenu(t *testing.T) {
	page := &told{fails: true}
	all := built(func() Page { return page })
	all["Back"].Click(all["Back"], nil)
	all["Back"].Click(all["Back"], nil)
	if len(page.heard) != 2 {
		t.Errorf("told %q", page.heard)
	}
}

func TestZoomItemsZoomAWindowThatWasNotInFront(t *testing.T) {
	for _, step := range []struct {
		label    string
		from, to float64
	}{
		{"Zoom In", 1, 1.1},
		{"Zoom In", 1.1, 1.25},
		{"Zoom In", 5, 5},
		{"Zoom Out", 1, 0.9},
		{"Zoom Out", 0.25, 0.25},
		{"Actual Size", 2, 1},
	} {
		page := &told{zoom: step.from}
		shown := 0
		all := built(func() Page { shown++; return page })
		all[step.label].Click(all[step.label], nil)
		if page.zoom != step.to || shown != 1 {
			t.Errorf("%s from %v: %v, shown %d times", step.label, step.from, page.zoom, shown)
		}
		// The window that has the keyboard is zoomed by the item's role.
		page.zoom = step.from
		all[step.label].Click(all[step.label], &mygo.Window{})
		if page.zoom != step.from || shown != 2 {
			t.Errorf("%s with a window in front: %v, shown %d times", step.label, page.zoom, shown)
		}
	}
}

func TestWithoutAWindowTheItemsDoNothing(t *testing.T) {
	all := built(func() Page { return nil })
	for _, label := range []string{"Settings…", "Refresh", "Back", "Actual Size", "Zoom In", "Zoom Out"} {
		all[label].Click(all[label], nil)
	}
}

func TestCheckForUpdatesShowsTheWindowAndLooks(t *testing.T) {
	shown, looked := 0, 0
	all := items(New(func() Page { shown++; return nil }, func() { looked++ }).Items(), map[string]*mygo.MenuItem{})
	all[CheckUpdates].Click(all[CheckUpdates], nil)
	if shown != 1 || looked != 1 {
		t.Errorf("window shown %d times, looked %d times", shown, looked)
	}
}

// The names are written again in the window's script and in README.md.
func TestTheScriptAndTheReadmeNameTheMenuEvents(t *testing.T) {
	for file, quote := range map[string]string{"../page/shell/menu.js": "'", "../../README.md": "`"} {
		text, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		for _, event := range []*Event{Preferences, Refresh, Back} {
			if !strings.Contains(string(text), quote+event.Name()+quote) {
				t.Errorf("%s does not list %s", file, event.Name())
			}
		}
	}
}
