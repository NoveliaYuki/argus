//go:build !drive

package main

import (
	"log"

	"agentmonitor/app/internal/page"
	"agentmonitor/app/internal/window"

	"github.com/egoist/mygo"
)

// identity is the installed phone app's: Android itself keeps one app running.
func identity() (name string, alone bool) { return "", false }

// prepare connects the default browser, the theme shown last and a message when
// the app cannot open. Android itself keeps one app running.
func prepare(*page.Handler) *build {
	path, err := window.PlaceFile()
	if err != nil {
		log.Printf("the theme is not remembered: %v", err)
	}
	return &build{
		themes: &window.Store{Path: path},
		open:   mygo.Shell.OpenExternal,
		show:   func(w *mygo.Window) { w.Show() },
		refuse: func() { refuseToRun(mygo.App.Quit) },
	}
}
