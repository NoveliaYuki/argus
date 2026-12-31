//go:build darwin && !drive

package main

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"agentmonitor/app/internal/page"
	"agentmonitor/app/internal/window"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/apptest"
)

// opened waits for the app's window.
func opened(t *testing.T, a *app) *mygo.Window {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); a.window.Load() == nil && time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
	}
	w := a.window.Load()
	if w == nil {
		t.Fatal("no window")
	}
	return w
}

// A second start of an app that is one makes no window. The run's own name is
// set before the lock is asked, which is taken by name: a test build never
// finds the installed app.
func TestASecondStartMakesNoWindow(t *testing.T) {
	name := mygo.App.Name()
	t.Cleanup(func() { mygo.App.SetName(name) })
	for what, c := range map[string]struct {
		alone, free, runs bool
		asked             int
	}{
		"the first":            {alone: true, free: true, runs: true, asked: 1},
		"a second":             {alone: true, free: false, runs: false, asked: 1},
		"a build of many runs": {alone: false, free: false, runs: true, asked: 0},
	} {
		apptest.Reset()
		var (
			shown   []*mygo.Window
			refused int
			asked   int
		)
		b := recorded(&shown, &refused)
		of := "Argus test " + what
		a := &app{build: b, handler: served(t, "light")}
		runs := a.launch(of, c.alone, a.start, func() bool {
			asked++
			if got := mygo.App.Name(); got != of {
				t.Errorf("%s: the lock is asked for %q", what, got)
			}
			return c.free
		})
		t.Cleanup(a.unhear)
		if runs != c.runs || asked != c.asked {
			t.Errorf("%s: runs %v, the lock asked %d times", what, runs, asked)
		}
		if runs {
			opened(t, a).Destroy()
			continue
		}
		// A window would be made on the main loop: let it run what was posted.
		mygo.RunOnMain(func() {})
		if len(apptest.Windows()) != 0 {
			t.Errorf("%s: %d windows", what, len(apptest.Windows()))
		}
	}
}

// startEnv marks a run of the tests that is one start of the app, the first or
// the second, and nameEnv gives it the name their lock is taken by. The lock
// is held until its process ends, so each start has a process of its own.
const (
	startEnv = "APP_TEST_START"
	nameEnv  = "APP_TEST_NAME"
)

// removeLock removes what MyGo leaves of the single instance lock of the app
// name: files named by a hash of it, in the run's or the temporary folder.
// Finding none fails: MyGo then names them otherwise and they would stay.
func removeLock(t *testing.T, name string) {
	t.Helper()
	sum := sha256.Sum256([]byte(name))
	removed := 0
	for _, dir := range []string{os.Getenv("XDG_RUNTIME_DIR"), os.TempDir(), "/tmp"} {
		if dir == "" {
			continue
		}
		for _, pattern := range []string{"mygo*/%x.*", "mygo-*-%x.*"} {
			left, err := filepath.Glob(filepath.Join(dir, fmt.Sprintf(pattern, sum[:6])))
			if err != nil {
				t.Fatal(err)
			}
			for _, path := range left {
				if err := os.Remove(path); err != nil {
					t.Error(err)
				} else {
					removed++
				}
			}
		}
	}
	if removed == 0 {
		t.Errorf("no lock of %q was found to remove", name)
	}
}

// A real second start of the running app, which takes the lock as the shipped
// app does, shows the running window and makes none of its own.
func TestASecondStartShowsTheRunningWindow(t *testing.T) {
	start := os.Getenv(startEnv)
	if start == "" {
		name := "Argus test " + strconv.Itoa(os.Getpid())
		t.Cleanup(func() { removeLock(t, name) })
		again(t, startEnv+"=first", nameEnv+"="+name)
		return
	}
	apptest.Reset()
	var refused int
	shown := make(chan *mygo.Window, 4)
	b := recorded(new([]*mygo.Window), &refused)
	b.show = func(w *mygo.Window) { shown <- w }
	a := &app{build: b, handler: served(t, "light")}
	runs := a.launch(os.Getenv(nameEnv), true, a.start, mygo.App.RequestSingleInstanceLock)
	t.Cleanup(a.unhear)
	if start == "second" {
		mygo.RunOnMain(func() {}) // a window would be made on the main loop
		if runs || len(apptest.Windows()) != 0 {
			t.Errorf("the second start runs %v, with %d windows", runs, len(apptest.Windows()))
		}
		return
	}
	if !runs {
		t.Fatal("the first start does not run")
	}
	w := opened(t, a)
	defer w.Destroy()
	// apptest loads no page, so the window is never ready to show: nothing but
	// a second start shows it.
	if len(shown) != 0 {
		t.Fatal("shown before there is a second start")
	}
	again(t, startEnv+"=second")
	select {
	case got := <-shown:
		if got != w {
			t.Errorf("shown %v, want the running window", got)
		}
	case <-time.After(10 * time.Second):
		t.Error("the second start showed nothing")
	}
}

// A line for a window that is gone is logged, and a theme answered then is
// still kept for the next start.
func TestAWindowThatIsGoneIsToldNothing(t *testing.T) {
	apptest.Reset()
	var (
		shown   []*mygo.Window
		refused int
		themes  = &window.Store{Path: filepath.Join(t.TempDir(), "window.json")}
	)
	b := recorded(&shown, &refused)
	b.themes = themes
	a := &app{build: b, handler: served(t, "light")}
	a.start()
	w := opened(t, a)
	w.Destroy()
	var logged bytes.Buffer
	log.SetOutput(&logged)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })
	a.handler.Notice(page.NotSaved)
	a.handler.Theme(t.Context())
	var kept string
	mygo.RunOnMain(func() { kept = themes.Theme() })
	if kept != "light" {
		t.Errorf("kept %q", kept)
	}
	if !strings.Contains(logged.String(), "the window did not get its line") {
		t.Errorf("not logged: %s", logged.String())
	}
}

// The shipped app (hook_darwin.go) starts without a home, remembering nothing; its
// way to the front shows a hidden window, and without the navigation rule it
// says why and asks to quit.
func TestTheShippedAppShowsAndRefuses(t *testing.T) {
	apptest.Reset()
	t.Setenv("HOME", "")
	t.Setenv("XDG_CONFIG_HOME", "")
	var logged bytes.Buffer
	log.SetOutput(&logged)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })
	b := prepare(page.New(0, false))
	if s, ok := b.places.(*window.Store); !ok || s.Path != "" || !strings.Contains(logged.String(), "the window is not remembered") {
		t.Errorf("places %+v, logged %q", b.places, logged.String())
	}
	w := mygo.NewWindow(mygo.WindowOptions{Hidden: true})
	defer w.Destroy()
	mygo.RunOnMain(func() { b.show(w) })
	if !w.IsVisible() {
		t.Error("the window was not shown")
	}
	// The quit is held back here: the tests go on.
	quits := make(chan struct{}, 1)
	off := mygo.App.OnBeforeQuit(func(e *mygo.QuitEvent) {
		e.PreventDefault()
		select {
		case quits <- struct{}{}:
		default:
		}
	})
	defer off()
	apptest.AnswerMessage(mygo.MessageResult{})
	mygo.RunOnMain(b.refuse)
	select {
	case <-quits:
	case <-time.After(10 * time.Second):
		t.Error("the app did not ask to quit")
	}
	if d := apptest.Dialogs(); len(d) != 1 || d[0].Message == nil || d[0].Message.Message != noRule {
		t.Errorf("said %+v", d)
	}
}
