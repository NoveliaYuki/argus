// Package comeback keeps the app running when its window closes, gets the
// window back, and keeps the window's place should the app be killed.
package comeback

import (
	"log"
	"time"

	"agentmonitor/app/internal/window"

	"github.com/egoist/mygo"
)

// rest is how long a window has to stay as it is before its place is kept.
const rest = 500 * time.Millisecond

// App is what coming back needs of the running app.
type App interface {
	Hide()
	OnActivate(func(hasVisibleWindows bool)) (off func())
	OnQuit(func()) (off func())
}

// Window is what closing and keeping the place need of the window.
type Window interface {
	Hide()
	Bounds() mygo.Rectangle
	IsFullScreen() bool
	IsMaximized() bool
	IsMinimized() bool
	IsDestroyed() bool
	OnClose(func(*mygo.CloseEvent)) (off func())
	OnMove(func()) (off func())
	OnResize(func()) (off func())
}

// Attach makes closing the window (the red button, Command-W) hide it, so that
// the app keeps running, as any Mac app with one window does: a click on the
// Dock icon shows it again with show, and Quit ends the app.
//
// keep is given the window's place when it is closed, and each time it has
// come to rest after a move or a resize: MyGo itself writes the place only at
// closing and quitting, which an app that is killed never reaches. A full
// screen, zoomed or minimised window is not in a place to come back to.
//
// It is called on the main thread.
func Attach(app App, w Window, show func(), keep func(mygo.Rectangle) error) {
	attach(app, w, show, keep, rest)
}

func attach(app App, w Window, show func(), keep func(mygo.Rectangle) error, after time.Duration) {
	save := func() {
		if w.IsDestroyed() || w.IsFullScreen() || w.IsMaximized() || w.IsMinimized() {
			return
		}
		if err := keep(w.Bounds()); err != nil {
			log.Printf("the window is not remembered: %v", err)
		}
	}
	// Moves, resizes and the quit are told on the main thread, so only it
	// uses timer.
	var timer *time.Timer
	moved := func() {
		if timer == nil {
			timer = time.AfterFunc(after, func() { mygo.RunOnMain(save) })
			return
		}
		timer.Reset(after)
	}
	w.OnMove(moved)
	w.OnResize(moved)
	// MyGo has saved the window's place by then.
	app.OnQuit(func() {
		if timer != nil {
			timer.Stop()
		}
	})
	w.OnClose(func(e *mygo.CloseEvent) {
		// A quit closes the window for good.
		if e.Quitting {
			return
		}
		e.PreventDefault()
		save()
		// A full screen window would leave an empty space behind, so then the
		// app is hidden.
		if w.IsFullScreen() {
			app.Hide()
			return
		}
		w.Hide()
	})
	app.OnActivate(func(hasVisibleWindows bool) {
		if !hasVisibleWindows {
			show()
		}
	})
}

// BringBack shows the window from a hidden app, the Dock's minimised windows
// or after closing, and puts it in front.
func BringBack(showApp func(), w window.Shown) {
	// The app first: a window of a hidden app is not seen.
	showApp()
	window.BringToFront(w)
}
