// Package window is the app's one window: how it is made, where its size and
// place are kept, how it is brought to the front and how it fills a screen.
package window

import "github.com/egoist/mygo"

// The window's first size and the smallest it can be made.
const (
	Width     = 1440
	Height    = 900
	MinWidth  = 1100
	MinHeight = 720
)

// stateKey names the window's size and place in the store.
const stateKey = "main"

// The page's background in its two themes (web/app/tokens.css).
const (
	lightBackground = "#f3f4f6"
	darkBackground  = "#0a0a0a"
)

// Theme is the theme the window takes from the server's answer: "light",
// "system", or else "dark", as the page itself decides.
func Theme(answered string) string {
	switch answered {
	case "light", "system":
		return answered
	}
	return "dark"
}

// background is the window's colour under a theme of Theme's. Before the
// server ever named one it follows the system.
func background(theme string) string {
	switch theme {
	case "light":
		return lightBackground
	case "dark":
		return darkBackground
	}
	return "light-dark(" + lightBackground + ", " + darkBackground + ")"
}

// Painted is what shows the window's colour before its page.
type Painted interface{ SetBackgroundColor(string) error }

// Paint gives the window the colour of a theme of Theme's.
func Paint(w Painted, theme string) error { return w.SetBackgroundColor(background(theme)) }

// Options is the app's window, before its page arrives in the colour of the
// theme last known ("" for none). It is made hidden, to be shown once the page
// can be seen.
func Options(theme string) mygo.WindowOptions {
	return mygo.WindowOptions{
		Title:  "Argus",
		Width:  Width,
		Height: Height,

		MinWidth:  MinWidth,
		MinHeight: MinHeight,
		StateKey:  stateKey,
		// The page runs under the window buttons; its top bar drags the
		// window (page/shell/window.css).
		TitleBarStyle:   mygo.TitleBarHiddenInset,
		BackgroundColor: background(theme),
		Hidden:          true,
	}
}

// Shown is what bringing the window to the front needs of it.
type Shown interface {
	IsMinimized() bool
	Restore()
	Show()
	Focus()
}

// BringToFront shows the window and gives it the keyboard, from the Dock's
// minimised windows too.
func BringToFront(w Shown) {
	if w.IsMinimized() {
		w.Restore()
	}
	w.Show()
	w.Focus()
}
