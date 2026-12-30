package window

// A double-click on an empty part of the bar fills the screen the window is
// on, and the next one puts the window back (page/shell/fill.js asks for it).

import (
	"maps"
	"slices"
	"sync"

	"github.com/egoist/mygo"
)

// screenOf returns the usable area the window overlaps most; the first, the
// main screen's, when it is on none. areas must not be empty.
func screenOf(w mygo.Rectangle, areas []mygo.Rectangle) mygo.Rectangle {
	best, most := areas[0], 0
	for _, a := range areas {
		x, y := overlap(w, a)
		if x*y > most {
			best, most = a, x*y
		}
	}
	return best
}

// overlap is the width and height two areas share.
func overlap(a, b mygo.Rectangle) (w, h int) {
	w = min(a.X+a.Width, b.X+b.Width) - max(a.X, b.X)
	h = min(a.Y+a.Height, b.Y+b.Height) - max(a.Y, b.Y)
	return max(w, 0), max(h, 0)
}

// Areas is the usable area of each screen, the main one first. Main thread
// only.
func Areas() []mygo.Rectangle { return areasOf(mygo.Screen.Displays()) }

// areasOf is the usable area of each display, the primary one's first.
func areasOf(displays []mygo.Display) []mygo.Rectangle {
	var areas []mygo.Rectangle
	for _, d := range displays {
		if d.Primary {
			areas = slices.Insert(areas, 0, d.WorkArea)
		} else {
			areas = append(areas, d.WorkArea)
		}
	}
	return areas
}

// Frame is what filling needs of the window.
type Frame interface {
	Bounds() mygo.Rectangle
	SetBounds(mygo.Rectangle)
	IsFullScreen() bool
}

// Filler remembers the window as it was before it filled a screen. It is used
// on the main thread, where its window is asked and MyGo saves its place.
type Filler struct {
	mu     sync.Mutex
	window Frame
	// before is the window before filling, filled what it became.
	before, filled mygo.Rectangle
}

// Toggle fills the screen the window is on, or puts a window that still
// fills it back. A filled window that was moved or resized since is filled
// again, and that place is the one to come back to. A full screen window is
// left alone.
func (f *Filler) Toggle(w Frame, areas []mygo.Rectangle) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.window = w
	if w.IsFullScreen() {
		return
	}
	now := w.Bounds()
	if f.filled.Width != 0 && now == f.filled {
		w.SetBounds(f.before)
		f.filled = mygo.Rectangle{}
		return
	}
	if len(areas) == 0 || now.Width == 0 {
		return
	}
	to := screenOf(now, areas)
	if now == to {
		return // already filling it, and nothing to go back to
	}
	w.SetBounds(to)
	f.before, f.filled = now, w.Bounds() // what the system made of it
}

// Remembered is the window to keep for the next start: a filled one is kept
// as it was before.
func (f *Filler) Remembered(now mygo.Rectangle) mygo.Rectangle {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.filled.Width != 0 && now == f.filled {
		return f.before
	}
	return now
}

// Keeping is the store, given a window that fills a screen as it was before.
// MyGo hands on the bounds it last saw, which for a window the system counts
// as zoomed are older ones: the window itself is asked while it is there. A
// full screen window's own bounds are the display's, so then MyGo's are taken,
// those from before; a minimised one keeps its frame.
func (f *Filler) Keeping(store mygo.WindowStateStore) mygo.WindowStateStore {
	return keeping{store, f}
}

type keeping struct {
	mygo.WindowStateStore
	filler *Filler
}

func (k keeping) SaveWindowStates(states map[string]mygo.WindowState) error {
	if st, ok := states[stateKey]; ok {
		now := mygo.Rectangle{X: st.X, Y: st.Y, Width: st.Width, Height: st.Height}
		k.filler.mu.Lock()
		w := k.filler.window
		k.filler.mu.Unlock()
		if w != nil && !w.IsFullScreen() {
			if b := w.Bounds(); b.Width != 0 {
				now = b
			}
		}
		if kept := k.filler.Remembered(now); kept != now {
			st.X, st.Y, st.Width, st.Height = kept.X, kept.Y, kept.Width, kept.Height
			states = maps.Clone(states)
			states[stateKey] = st
		}
	}
	return k.WindowStateStore.SaveWindowStates(states)
}
