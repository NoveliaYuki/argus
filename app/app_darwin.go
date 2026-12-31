package main

// The Mac's window: its menus, its place, its title bar and closing.

import (
	"agentmonitor/app/internal/comeback"
	"agentmonitor/app/internal/menu"
	"agentmonitor/app/internal/window"

	"github.com/egoist/mygo"
)

type local struct{ filler window.Filler }

// start readies the app before it runs.
func (a *app) start() {
	mygo.App.SetWindowStateStore(a.filler.Keeping(a.build.places))
	mygo.App.SetMenu(menu.New(a.front, a.askForUpdates))
	a.serve()
}

// options is the window before its page arrives, in the colour of the theme.
func (a *app) options(theme string) mygo.WindowOptions { return window.Options(theme) }

// attach gives the new window what it does beyond showing its page.
func (a *app) attach(w *mygo.Window) {
	a.stay(w)
	a.connect(w)
	a.watchVersions()
}

// menuPage is the window's page, as the menus tell it things and zoom it.
type menuPage struct {
	*mygo.Page
	window *mygo.Window
}

// Tell sends the event. A new page that is still loading gets it once its
// document is ready; before MyGo hears of that page, it goes to the old one.
func (p menuPage) Tell(e *menu.Event) error { return e.Emit(p.window, struct{}{}) }

// front shows the window and gives the menus its page: none before there is a
// window.
func (a *app) front() menu.Page {
	w := a.window.Load()
	if w == nil {
		return nil
	}
	a.build.show(w)
	return menuPage{w.Page(), w}
}

// stay makes closing the window hide it, brings it back and keeps its
// place, for a window that fills a screen the one before.
func (a *app) stay(w *mygo.Window) {
	comeback.Attach(mygo.App, w, func() { a.build.show(w) }, func(b mygo.Rectangle) error {
		return window.Keep(a.filler.Keeping(a.build.places), b)
	})
}
