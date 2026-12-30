// Package menu is the app's menus and what their items tell the page.
package menu

import (
	"log"
	"slices"

	"github.com/egoist/mygo"
)

// Event is what a menu item tells the page.
type Event = mygo.Event[struct{}]

// The menus' events. The page hears each on window under the same name
// (page/shell/menu.js, README.md).
var (
	Preferences = mygo.NewEvent[struct{}]("argus:preferences")
	Refresh     = mygo.NewEvent[struct{}]("argus:refresh")
	Back        = mygo.NewEvent[struct{}]("argus:back")
)

// CheckUpdates is the label of the item that looks for a newer version.
const CheckUpdates = "Check for Updates…"

// Page is what the items that act on the page need of it.
type Page interface {
	Tell(*Event) error
	ZoomFactor() float64
	SetZoomFactor(factor float64)
}

// zoomSteps are the factors MyGo's zoom items go through (mygo/menu.go), so a
// window that was not in front zooms as one that was.
var zoomSteps = []float64{0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5}

// near is how close two zoom factors are to count as the same step.
const near = 0.001

func zoomIn(now float64) float64 {
	i := slices.IndexFunc(zoomSteps, func(s float64) bool { return s > now+near })
	if i < 0 {
		return zoomSteps[len(zoomSteps)-1]
	}
	return zoomSteps[i]
}

func zoomOut(now float64) float64 {
	for _, s := range slices.Backward(zoomSteps) {
		if s < now-near {
			return s
		}
	}
	return zoomSteps[0]
}

func actualSize(float64) float64 { return 1 }

type click = func(*mygo.MenuItem, *mygo.Window)

// New is the standard Mac menus with the app's own items. front shows the
// window, so that what an item does is seen, and returns its page: nil while
// there is no window.
// check is what "Check for Updates…" does, once the window is shown.
func New(front func() Page, check func()) *mygo.Menu {
	send := func(event *Event) click {
		return func(*mygo.MenuItem, *mygo.Window) {
			page := front()
			if page == nil {
				return
			}
			if err := page.Tell(event); err != nil {
				log.Printf("the page was not told of %s: %v", event.Name(), err)
			}
		}
	}
	// A zoom item's role zooms the window that has the keyboard, which MyGo
	// gives to Click; a closed or minimised window has not, so it is zoomed here.
	zoom := func(to func(float64) float64) click {
		return func(_ *mygo.MenuItem, zoomed *mygo.Window) {
			if page := front(); page != nil && zoomed == nil {
				page.SetZoomFactor(to(page.ZoomFactor()))
			}
		}
	}
	// The app and View menus are listed whole: MyGo's own have no Settings…,
	// and its View menu reloads the page.
	return mygo.NewMenu([]*mygo.MenuItem{
		{Role: mygo.RoleAppMenu, Submenu: []*mygo.MenuItem{
			{Role: mygo.RoleAbout},
			{Label: CheckUpdates, Click: func(*mygo.MenuItem, *mygo.Window) {
				front() // the answer is shown in the window
				check()
			}},
			mygo.Separator(),
			{Label: "Settings…", Accelerator: "CmdOrCtrl+,", Click: send(Preferences)},
			mygo.Separator(),
			{Role: mygo.RoleServices},
			mygo.Separator(),
			{Role: mygo.RoleHide},
			{Role: mygo.RoleHideOthers},
			{Role: mygo.RoleUnhide},
			mygo.Separator(),
			{Role: mygo.RoleQuit},
		}},
		{Role: mygo.RoleFileMenu},
		{Role: mygo.RoleEditMenu},
		{Role: mygo.RoleViewMenu, Submenu: []*mygo.MenuItem{
			{Label: "Back", Accelerator: "CmdOrCtrl+[", Click: send(Back)},
			{Label: "Refresh", Accelerator: "CmdOrCtrl+R", Click: send(Refresh)},
			mygo.Separator(),
			{Role: mygo.RoleResetZoom, Click: zoom(actualSize)},
			{Role: mygo.RoleZoomIn, Click: zoom(zoomIn)},
			{Role: mygo.RoleZoomOut, Click: zoom(zoomOut)},
			mygo.Separator(),
			{Role: mygo.RoleToggleFullScreen},
		}},
		{Role: mygo.RoleWindowMenu},
	})
}
