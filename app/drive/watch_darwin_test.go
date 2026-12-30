//go:build drive

package drive

import (
	"os"
	"runtime"
	"slices"
	"testing"
	"unsafe"
)

// No window is made or shown here: an object stands in for it, its notices are
// posted as AppKit posts them, and what is on a screen is the test's to say.
func TestAWindowComingToAScreenEndsTheRun(t *testing.T) {
	seen, ended := false, 0
	on, end, run := onAScreen, endSeen, watched
	defer func() { onAScreen, endSeen, watched = on, end, run }()
	onAScreen = func(*Run) bool { return seen }
	endSeen = func() { ended++ }
	watched = &Run{}
	window := standIn()
	observe(window)

	for _, name := range []string{
		"NSWindowDidMoveNotification",
		"NSWindowDidResizeNotification",
		"NSWindowDidChangeScreenNotification",
		"NSWindowDidChangeOcclusionStateNotification",
		"NSApplicationDidChangeScreenParametersNotification",
	} {
		seen, ended = false, 0
		tell(window, name)
		if ended != 0 {
			t.Errorf("%s: the run ended with the window on no screen", name)
		}
		seen = true
		tell(window, name)
		if ended != 1 {
			t.Errorf("%s: the window came to a screen and the run ended %d times, not once", name, ended)
		}
	}

	// A window that is going away is left alone.
	ended = 0
	watched.quitting.Store(true)
	tell(window, "NSWindowDidMoveNotification")
	if ended != 0 {
		t.Error("the run ended again while it was quitting")
	}
}

// A run asks to be told of its own window, and looks at it there and then: it
// may be on a screen already.
func TestARunIsToldOfItsOwnWindow(t *testing.T) {
	of, on, end, run := tellOf, onAScreen, endSeen, watched
	defer func() { tellOf, onAScreen, endSeen, watched = of, on, end, run }()
	var asked []unsafe.Pointer
	ended := 0
	tellOf = func(win unsafe.Pointer) { asked = append(asked, win) }
	onAScreen = func(*Run) bool { return true }
	endSeen = func() { ended++ }

	r := &Run{handle: standIn()}
	r.beWatched()
	if len(asked) != 1 || asked[0] != r.handle {
		t.Errorf("told of %v, not of the run's own window %v", asked, r.handle)
	}
	if watched != r {
		t.Error("the notices are not this run's")
	}
	if ended != 1 {
		t.Errorf("a window on a screen from the start ended the run %d times, not once", ended)
	}
}

// A display that comes or goes makes AppKit bring the windows that are on no
// screen back to one: the run's is ordered out before, and in again once the
// last notice of it is past.
func TestTheWindowIsOutWhileTheDisplaysChange(t *testing.T) {
	out, in, wait, end, run := leave, comeBack, later, endSeen, watched
	defer func() { leave, comeBack, later, endSeen, watched = out, in, wait, end, run }()
	var did []string
	var waiting []func()
	shown, back := true, true
	leave = func(*Run) bool {
		if shown {
			did = append(did, "out")
		}
		return shown
	}
	comeBack = func(*Run) bool { did = append(did, "in"); return back }
	later = func(f func()) { waiting = append(waiting, f) }
	endSeen = func() { did = append(did, "end") }
	past := func() {
		for _, f := range waiting {
			f()
		}
		waiting = nil
	}
	expect := func(what string, want ...string) {
		t.Helper()
		if !slices.Equal(did, want) {
			t.Errorf("%s: %v, not %v", what, did, want)
		}
		did = nil
	}

	r := &Run{}
	watched = r
	driveDisplays()
	past()
	expect("not placed yet")

	r.placed.Store(true)
	driveDisplays()
	expect("the first notice", "out")
	driveDisplays()
	past()
	expect("both notices past", "in")
	if r.away {
		t.Error("still away")
	}

	shown = false
	driveDisplays()
	past()
	expect("a window the scenario closed")

	shown, back = true, false
	driveDisplays()
	past()
	expect("no place outside every screen", "out", "in", "end")
}

// The watch besides the notices is seldom: each look wakes the main thread,
// and fifty a second were measured as the app's own CPU.
func TestTheWatchLooksSeldom(t *testing.T) {
	if watchEvery.Milliseconds() < 500 {
		t.Errorf("the window is looked at every %v", watchEvery)
	}
}

// WebKit's objects are made and asked on the main thread only: TestMain runs on
// it, so it does the calls and the test reads what they said.
var fullScreen struct{ atFirst, refused, afterwards, nothingThere bool }

func init() { runtime.LockOSThread() }

func TestMain(m *testing.M) {
	prefs := standInPreferences()
	fullScreen.atFirst = fullScreenAllowed(prefs)
	fullScreen.refused = refuseFullScreen(prefs)
	fullScreen.afterwards = fullScreenAllowed(prefs)
	fullScreen.nothingThere = refuseFullScreen(nil)
	os.Exit(m.Run())
}

// Element full screen is a window of its own on a real screen: the run's web
// view is told to refuse it, and a view that cannot be told ends the run.
func TestElementFullScreenIsRefused(t *testing.T) {
	if !fullScreen.atFirst {
		t.Fatal("the stand-in does not allow full screen: the test proves nothing")
	}
	if !fullScreen.refused || fullScreen.afterwards {
		t.Error("element full screen is still allowed")
	}
	if fullScreen.nothingThere {
		t.Error("preferences that are not there count as refusing")
	}
}

// A word that a command does not know fails the run, and is not taken for
// another. Nothing of a window is asked for on the way.
func TestAnUnknownWordIsAnError(t *testing.T) {
	for _, line := range []string{"key onn", "key", "type tabb", "zoomguard of"} {
		if err := (&Run{}).step(line); err == nil {
			t.Errorf("%q: no error", line)
		}
	}
}
