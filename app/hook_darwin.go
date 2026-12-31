//go:build !drive

package main

import (
	"log"

	"agentmonitor/app/internal/comeback"
	"agentmonitor/app/internal/page"
	"agentmonitor/app/internal/window"

	"github.com/egoist/mygo"
)

// identity is the installed app's: its own name, and one at a time.
func identity() (name string, alone bool) { return "", true }

// prepare connects what only the app a person uses has: the default browser,
// the remembered window, one running app and a message when it cannot open.
func prepare(_ *page.Handler) *build {
	path, err := window.PlaceFile()
	if err != nil {
		log.Printf("the window is not remembered: %v", err)
	}
	store := &window.Store{Path: path}
	return &build{
		places: store,
		themes: store,
		open:   mygo.Shell.OpenExternal,
		show:   func(w *mygo.Window) { comeback.BringBack(mygo.App.Show, w) },
		refuse: func() { refuseToRun(mygo.App.Quit) },
		areas:  func(*mygo.Window) []mygo.Rectangle { return window.Areas() },
		// releases stays nil so MyGo uses the native GitHub Releases updater
		// configured in mygo.json and verifies signatures against publicKey.
		check:    mygo.Updater.Check,
		relaunch: func() { mygo.App.Relaunch() },
	}
}
