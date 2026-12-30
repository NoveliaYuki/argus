package main

import (
	"context"
	"log"
	"sync/atomic"

	"agentmonitor/app/internal/menu"
	"agentmonitor/app/internal/navigation"
	"agentmonitor/app/internal/page"
	"agentmonitor/app/internal/updating"
	"agentmonitor/app/internal/window"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/protocol"
)

// build is what the app a person uses and the test build do differently.
type build struct {
	// places keeps the window's size and place.
	places mygo.WindowStateStore
	// themes keeps the theme the server named last.
	themes themes
	// options, when set, changes the window before it is made.
	options func(*mygo.WindowOptions)
	// open shows a web address in the default browser.
	open func(address string) error
	// show puts the window in front, at the start and at a second one.
	show func(*mygo.Window)
	// page, when set, stands for the window's page where the navigation rule
	// is put on it.
	page func(*mygo.Window) navigation.Page
	// made, when set, is told of the window once its page is loading.
	made func(*mygo.Window)
	// refuse is what happens instead of a window that cannot be kept on the
	// app's page.
	refuse func()
	// areas is the usable area of each screen a window can fill (connect.go).
	areas func(*mygo.Window) []mygo.Rectangle
	// releases, when set, is where newer versions are read from.
	releases mygo.UpdateSource
	// check asks MyGo for a newer version of them.
	check func(context.Context) (*mygo.Update, error)
	// relaunch starts the app again once a version is installed.
	relaunch func()
}

type themes interface {
	Theme() string
	SetTheme(theme string)
}

type app struct {
	build   *build
	handler *page.Handler
	window  atomic.Pointer[mygo.Window]
	filler  window.Filler
	// updater, when set, looks for newer versions (updates.go).
	updater *updating.Updater
	// unhear takes the listener for a second start, which launch puts on the
	// running app, off again.
	unhear func()
}

// launch names the app, hears second starts and, unless this is one, has
// ready called once the app runs. name, when set, is the running app's own:
// each run of the test build takes one, so that it never finds the installed
// app. alone turns a second start away, after telling the running one: lock
// takes the single instance lock, and false is a second start, which makes no
// window.
func (a *app) launch(name string, alone bool, ready func(), lock func() bool) bool {
	if name != "" {
		mygo.App.SetName(name)
	}
	// A second start tells the running app, which shows its window, and ends
	// before it makes one of its own.
	a.unhear = mygo.App.OnSecondInstance(a.secondStart)
	if alone && !lock() {
		return false
	}
	mygo.App.WhenReady(ready)
	return true
}

// start readies the window of the assembled app.
func (a *app) start() {
	mygo.App.SetWindowStateStore(a.filler.Keeping(a.build.places))
	mygo.App.SetMenu(menu.New(a.front, a.askForUpdates))
	mygo.App.OnQuit(a.handler.End)
	served := protocol.Handle(page.Scheme, a.handler)
	mygo.App.WhenReady(func() { a.openWindow(served) })
}

// openWindow makes the window and, once nothing can take it off the app's
// page, loads the page into it. served says whether the page can be served.
func (a *app) openWindow(served error) {
	if served != nil {
		openRuled(served, nil, a.build.refuse)
		return
	}
	// Before the page arrives the window shows its own colour: the theme last
	// known, so that nothing waits for the server (connect.go corrects it).
	options := window.Options(a.build.themes.Theme())
	if a.build.options != nil {
		a.build.options(&options)
	}
	w := mygo.NewWindow(options)
	var kept navigation.Page = w.Page()
	if a.build.page != nil {
		kept = a.build.page(w)
	}
	rule := navigation.Install(kept, page.Scheme, page.Host, a.openLink)
	openRuled(rule, func() {
		a.stay(w)
		a.connect(w)
		a.watchVersions()
		w.OnReadyToShow(func() { a.build.show(w) })
		if err := w.Page().LoadURL(page.Origin + "/"); err != nil {
			log.Printf("the page was not loaded: %v", err)
		}
		if a.build.made != nil {
			a.build.made(w)
		}
		// Last: who finds the window finds it set up, on any goroutine.
		a.window.Store(w)
	}, a.build.refuse)
}

// openLink hands a web address to the default browser. It returns at once: it
// is asked on the main thread.
func (a *app) openLink(address string) {
	go func() {
		if err := a.build.open(address); err != nil {
			log.Printf("the link was not opened: %v", err)
			a.handler.Notice(page.NotOpened)
		}
	}()
}

// secondStart shows the running app's window. Before there is one there is
// nothing to show: it comes as soon as its page can be seen.
func (a *app) secondStart([]string, string) {
	if w := a.window.Load(); w != nil {
		a.build.show(w)
	}
}
