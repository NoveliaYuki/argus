package window

import (
	"testing"

	"github.com/egoist/mygo"
)

// at is an area: its corner and its size.
func at(x, y, width, height int) mygo.Rectangle {
	return mygo.Rectangle{X: x, Y: y, Width: width, Height: height}
}

type fake struct {
	r    mygo.Rectangle
	full bool
}

func (f *fake) Bounds() mygo.Rectangle     { return f.r }
func (f *fake) SetBounds(r mygo.Rectangle) { f.r = r }
func (f *fake) IsFullScreen() bool         { return f.full }

func TestADoubleClickFillsAndThePutsBack(t *testing.T) {
	main := at(0, 25, 1920, 1055)
	side := at(-1440, 0, 1440, 900)
	for name, c := range map[string]struct {
		window, filled mygo.Rectangle
		areas          []mygo.Rectangle
	}{
		"one screen":           {at(100, 100, 1440, 900), main, []mygo.Rectangle{main}},
		"the second screen":    {at(-1300, 40, 1100, 720), side, []mygo.Rectangle{main, side}},
		"mostly on the second": {at(-900, 40, 1100, 720), side, []mygo.Rectangle{main, side}},
		"mostly on the first":  {at(-200, 40, 1100, 720), main, []mygo.Rectangle{main, side}},
		"half outside":         {at(1300, 500, 1200, 800), main, []mygo.Rectangle{main, side}},
		"wholly outside":       {at(5000, 5000, 1200, 800), main, []mygo.Rectangle{main, side}},
	} {
		w, f := &fake{r: c.window}, &Filler{}
		f.Toggle(w, c.areas)
		if w.r != c.filled {
			t.Errorf("%s: filled to %+v, want %+v", name, w.r, c.filled)
		}
		if got := f.Remembered(w.r); got != c.window {
			t.Errorf("%s: a filled window is remembered as %+v", name, got)
		}
		f.Toggle(w, c.areas)
		if w.r != c.window {
			t.Errorf("%s: put back to %+v, want %+v", name, w.r, c.window)
		}
		if got := f.Remembered(w.r); got != c.window {
			t.Errorf("%s: remembered as %+v", name, got)
		}
	}
}

func TestAFilledWindowThatWasMovedIsFilledAgain(t *testing.T) {
	areas := []mygo.Rectangle{at(0, 25, 1920, 1055)}
	w, f := &fake{r: at(100, 100, 1440, 900)}, &Filler{}
	f.Toggle(w, areas)
	moved := at(300, 200, 1200, 800)
	w.r = moved
	if got := f.Remembered(w.r); got != moved {
		t.Errorf("remembered as %+v", got)
	}
	f.Toggle(w, areas)
	if w.r != areas[0] {
		t.Fatalf("not filled: %+v", w.r)
	}
	f.Toggle(w, areas)
	if w.r != moved {
		t.Errorf("put back to %+v, want %+v", w.r, moved)
	}
}

func TestNothingToGoBackTo(t *testing.T) {
	areas := []mygo.Rectangle{at(0, 25, 1920, 1055)}
	w, f := &fake{r: areas[0]}, &Filler{}
	f.Toggle(w, areas)
	f.Toggle(w, areas)
	if w.r != areas[0] {
		t.Errorf("moved to %+v", w.r)
	}
}

func TestAFullScreenWindowIsLeftAlone(t *testing.T) {
	start := at(100, 100, 1440, 900)
	w, f := &fake{r: start, full: true}, &Filler{}
	f.Toggle(w, []mygo.Rectangle{at(0, 25, 1920, 1055)})
	if w.r != start {
		t.Errorf("moved to %+v", w.r)
	}
}

// lastSaved is a store that keeps the last states it was given.
type lastSaved struct {
	mygo.WindowStateStore
	states map[string]mygo.WindowState
}

func (s *lastSaved) SaveWindowStates(states map[string]mygo.WindowState) error {
	s.states = states
	return nil
}

func TestAFilledWindowIsStoredAsItWasBefore(t *testing.T) {
	areas := []mygo.Rectangle{at(0, 25, 1920, 1055)}
	was := at(100, 100, 1440, 900)
	w, f, under := &fake{r: was}, &Filler{}, &lastSaved{}
	store := f.Keeping(under)
	save := func(st mygo.WindowState) mygo.Rectangle {
		t.Helper()
		given := map[string]mygo.WindowState{stateKey: st}
		if err := store.SaveWindowStates(given); err != nil {
			t.Fatal(err)
		}
		if given[stateKey] != st {
			t.Errorf("MyGo's own states were changed to %+v", given[stateKey])
		}
		got := under.states[stateKey]
		return at(got.X, got.Y, got.Width, got.Height)
	}
	old := mygo.WindowState{X: 1, Y: 2, Width: 1200, Height: 800}
	if got := save(old); got != at(1, 2, 1200, 800) {
		t.Errorf("before any filling: %+v", got)
	}
	f.Toggle(w, areas)
	// MyGo may hand on the filled bounds, or older ones for a zoomed window.
	for _, st := range []mygo.WindowState{{X: 0, Y: 25, Width: 1920, Height: 1055}, old} {
		if got := save(st); got != was {
			t.Errorf("filled, given %+v: stored %+v", st, got)
		}
	}
	w.r = mygo.Rectangle{} // the window is gone
	if got := save(mygo.WindowState{X: 0, Y: 25, Width: 1920, Height: 1055}); got != was {
		t.Errorf("gone: stored %+v", got)
	}
	w.r = at(5, 40, 1300, 800) // moved since filling
	if got := save(old); got != at(1, 2, 1200, 800) {
		t.Errorf("moved: stored %+v", got)
	}
}

// The app may close or quit while the filled window is in full screen. MyGo
// then hands on the bounds from before that: the filled ones, or older ones for
// a window the system counts as zoomed. The window's own bounds are the
// display's.
func TestAFilledWindowInFullScreenIsStoredAsItWasBefore(t *testing.T) {
	screen := at(0, 0, 1920, 1080)
	filled := at(0, 25, 1920, 1055)
	was := at(100, 100, 1440, 900)
	moved := at(300, 200, 1200, 800)
	for _, c := range []struct{ handed, want mygo.Rectangle }{
		{filled, was},
		{was, was},
	} {
		w, f, under := &fake{r: was}, &Filler{}, &lastSaved{}
		f.Toggle(w, []mygo.Rectangle{filled})
		w.full, w.r = true, screen
		if got := storedBy(t, f.Keeping(under), under, c.handed); got != c.want {
			t.Errorf("given %+v: stored %+v", c.handed, got)
		}
	}
	// Moved since filling: the place it was moved to, which MyGo hands on, is
	// the one kept.
	w, f, under := &fake{r: was}, &Filler{}, &lastSaved{}
	f.Toggle(w, []mygo.Rectangle{filled})
	w.full, w.r = true, screen
	if got := storedBy(t, f.Keeping(under), under, moved); got != moved {
		t.Errorf("after a move: stored %+v", got)
	}
}

// storedBy is what under holds once store was given a window at b.
func storedBy(t *testing.T, store mygo.WindowStateStore, under *lastSaved, b mygo.Rectangle) mygo.Rectangle {
	t.Helper()
	err := store.SaveWindowStates(map[string]mygo.WindowState{stateKey: {X: b.X, Y: b.Y, Width: b.Width, Height: b.Height}})
	if err != nil {
		t.Fatal(err)
	}
	got := under.states[stateKey]
	return at(got.X, got.Y, got.Width, got.Height)
}
