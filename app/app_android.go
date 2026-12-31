package main

// The phone's window: no menus, no place and no title bar. What the app does
// with it is in phone.go. Back is MyGo's: the page goes back, which closes what
// lies over it first (web/app/back.js), and on its first page the app goes to
// the background.

import "github.com/egoist/mygo"

// The page's top bar in its two themes (web/app/tokens.css), for the window
// before the page says which it shows. mygo.json names the same for the splash.
const (
	lightBar = "#f6f8fa"
	darkBar  = "#22272e"
)

type local struct{ phone *phone }

// start readies the app before it runs.
func (a *app) start() {
	a.phone = newPhone(a.handler, a.build.themes, func() { a.openWindow(nil) })
	a.serve()
}

// options is the window before its page arrives, in the colour of the theme it
// showed last, or the system's before it showed one.
func (a *app) options(theme string) mygo.WindowOptions {
	colour := "light-dark(" + lightBar + ", " + darkBar + ")"
	switch theme {
	case "light":
		colour = lightBar
	case "dark":
		colour = darkBar
	}
	// Never the web inspector, in any build.
	return mygo.WindowOptions{Title: "Argus", BackgroundColor: colour, Page: mygo.PageOptions{DevTools: mygo.DevToolsDisabled}}
}

// attach puts the app's wiring on the window (phone.go).
func (a *app) attach(w *mygo.Window) { a.phone.attach(mygoWindow{w}) }
