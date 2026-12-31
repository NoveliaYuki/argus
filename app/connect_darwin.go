package main

import (
	"log"

	"agentmonitor/app/internal/page"
	"agentmonitor/app/internal/updating"
	"agentmonitor/app/internal/window"

	"github.com/egoist/mygo"
)

// defaultPort is the server's usual port. A build with the updates key sets
// 7850 (or the port of updates.url) with MYGO_LDFLAGS="-X main.defaultPort=<port>"
// (scripts/bundle.sh, scripts/release.sh).
var defaultPort = "7842"

func newHandler() *page.Handler { return page.New(page.UpstreamPort(defaultPort), false) }

// services are what the page may call (mygo.Bind).
func services(a *app) []any {
	return []any{&page.Downloads{Handler: a.handler}, &page.Filling{Handler: a.handler}, &updating.Updating{Updater: a.updater}}
}

// connect gives the page what it asks of its window, and the window what the
// server's answers say of it, before the page is loaded.
func (a *app) connect(w *mygo.Window) {
	a.handler.Say = func(text string) {
		if err := page.Notices.Emit(w, text); err != nil {
			log.Printf("the window did not get its line: %v", err)
		}
	}
	a.handler.Themed = func(answered string) {
		theme := window.Theme(answered)
		// Kept on the request's own goroutine: a file is not written on the
		// main thread.
		a.build.themes.SetTheme(theme)
		mygo.RunOnMain(func() {
			if err := window.Paint(w, theme); err != nil {
				log.Printf("the window keeps its colour: %v", err)
			}
		})
	}
	// On the main thread, as all of the filler's work is.
	a.handler.Fill = func() { mygo.RunOnMain(func() { a.filler.Toggle(w, a.build.areas(w)) }) }
}
