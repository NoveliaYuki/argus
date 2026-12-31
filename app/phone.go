package main

// What a phone's app does with its window. It builds everywhere, so that it is
// tested on any computer; app_android.go puts it on the real window.

import (
	"log"
	"sync/atomic"

	"agentmonitor/app/internal/page"

	"github.com/egoist/mygo"
)

// phoneWindow is what the wiring asks of a phone's window and of the system's
// bars over it.
type phoneWindow interface {
	// say shows the app's short line in the window.
	say(text string) error
	// SetBackgroundColor colours what the system's bars lie on.
	SetBackgroundColor(colour string) error
	// setBarStyle colours the icons of the system's bars.
	setBarStyle(style mygo.BarStyle)
	// onPageGone is told when the system ended the page's process.
	onPageGone(fn func(reason string))
	Destroy()
}

// mygoWindow is a phoneWindow made with MyGo.
type mygoWindow struct{ *mygo.Window }

func (w mygoWindow) say(text string) error          { return page.Notices.Emit(w.Window, text) }
func (w mygoWindow) setBarStyle(s mygo.BarStyle)    { mygo.SystemBars.SetStyle(s) }
func (w mygoWindow) onPageGone(fn func(why string)) { w.Page().OnRenderProcessGone(fn) }

// phone is the app's side of a phone's window.
type phone struct {
	handler *page.Handler
	themes  themes
	// open makes another window, which is attached as the first one was.
	open func()
	// window is the one there is now: it is replaced while other goroutines
	// say and paint.
	window atomic.Pointer[phoneWindow]
}

// newPhone sets what the handler says and paints, once: each time, the window
// of that moment gets it.
func newPhone(handler *page.Handler, kept themes, open func()) *phone {
	p := &phone{handler: handler, themes: kept, open: open}
	handler.Say = p.say
	handler.Painted = p.paint
	return p
}

// say shows the line, once there is a window to show it in.
func (p *phone) say(text string) {
	if w := p.window.Load(); w != nil {
		if err := (*w).say(text); err != nil {
			log.Printf("the window did not get its line: %v", err)
		}
	}
}

// paint gives the system's bars the page's colour, and keeps its theme.
func (p *phone) paint(theme, colour string) {
	mygo.RunOnMain(func() {
		w := p.window.Load()
		if w == nil {
			return
		}
		if err := (*w).SetBackgroundColor(colour); err != nil {
			log.Printf("the window keeps its colour: %v", err)
		}
		// Dark icons on a light page, light ones on a dark page.
		icons := mygo.BarStyleDark
		if theme == "dark" {
			icons = mygo.BarStyleLight
		}
		(*w).setBarStyle(icons)
		p.themes.SetTheme(theme)
	})
}

// attach takes w as the window, and ends what a page the system ended leaves
// behind. A page that another replaced is ended by the other's name
// (page.Streams), not by a navigation's notice, which may come after the new
// page's streams.
func (p *phone) attach(w phoneWindow) {
	p.window.Store(&w)
	// Android may end the page's process while the app is away: the window
	// cannot be used again, so another takes its place.
	w.onPageGone(func(reason string) {
		log.Printf("the page is gone (%s): opening it again", reason)
		p.handler.CloseStreams()
		p.open()
		w.Destroy()
	})
}
