//go:build drive

package main

// The test build (scripts/bundle.sh --test): drive runs a scenario file
// against a window nobody sees. It opens no browser, never shows its window
// and keeps the window's place only in the file a run names.

import (
	"log"
	"os"
	"os/user"
	"path/filepath"
	"slices"

	"agentmonitor/app/drive"
	"agentmonitor/app/internal/ownhome"
	"agentmonitor/app/internal/page"
	"agentmonitor/app/internal/window"

	"github.com/egoist/mygo"
)

// windowFileEnv names the file of a run that tries the window's memory.
const windowFileEnv = "ARGUS_WINDOW_FILE"

// The test build starts only with a home of its own, so that what it keeps by
// default is not the person's (package ownhome). HOME is what Go reads,
// CFFIXED_USER_HOME what Cocoa and WebKit read.
func init() {
	// After an update MyGo opens the app again through Launch Services, which
	// gives it no environment and so no run: it only writes down, beside its
	// bundle, that it was opened and as which version.
	// So does the version it puts back, with the arguments of the start that
	// put it back.
	if slices.Contains(os.Args[1:], reopened) || panicsAtStart == "" && slices.Contains(os.Args[1:], restores) {
		os.Exit(noteReopened())
	}
	u, err := user.Current()
	if err == nil {
		err = ownhome.Check(os.Getenv("CFFIXED_USER_HOME"), os.Getenv("HOME"), u.HomeDir)
	}
	if err != nil {
		log.Fatalf("this is the test build: set HOME and CFFIXED_USER_HOME to a folder of its own (%v)", err)
	}
}

// reopened is the argument of an app that an update started again.
const reopened = "--argus-reopened"

// restores is the argument of the start that is to put a version back.
const restores = "--argus-restores"

// panicsAtStart is set in a test version that is to fail at its start, where
// the app is assembled (scripts/scenarios.sh).
var panicsAtStart string

func noteReopened() int {
	program, err := os.Executable()
	if err == nil {
		beside := filepath.Join(filepath.Dir(program), "..", "..", "..", "reopened")
		err = os.WriteFile(beside, []byte(mygo.App.Version()+"\n"), 0o600)
	}
	if err != nil {
		log.Print(err)
		return 1
	}
	return 0
}

// instanceEnv names a run that tries a second start. It is then the one app of
// that name, which is never the installed app's.
const instanceEnv = "ARGUS_INSTANCE"

// identity names a run that tries a second start.
func identity() (name string, alone bool) {
	if instance := os.Getenv(instanceEnv); instance != "" {
		return "Argus test " + instance, true
	}
	return "", false
}

func prepare(handler *page.Handler) *build {
	if panicsAtStart != "" {
		panic("a version that does not start")
	}
	run := drive.Prepare(handler)
	store := &window.Store{Path: os.Getenv(windowFileEnv)}
	b := &build{
		places:  run.Places(store),
		themes:  store,
		options: run.Options,
		open:    run.Open,
		show:    run.Show,
		made:    run.Made,
		areas:   run.Areas,
		// A run shows nothing on the screen, so also no message: it ends.
		refuse: func() {
			drive.Stop()
			log.Fatal(noRule)
		},
	}
	// Only a run with a server of its own has releases to see: never those of
	// the monitor in daily use.
	if run.Port() != 0 {
		b.releases = page.Releases{Handler: handler}
		b.check = mygo.Updater.Check
		b.relaunch = func() { mygo.App.Relaunch(reopened) }
	}
	return b
}
