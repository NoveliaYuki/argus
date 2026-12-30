package window

import (
	"bytes"
	"log"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/apptest"
)

// screen is the fake desktop's usable area (apptest).
var screen = mygo.Rectangle{X: 0, Y: 25, Width: 1440, Height: 875}

// remembered are windows of an earlier run, and where each is to open.
var remembered = map[string]struct {
	saved mygo.Rectangle
	// size is the size it opens with, at is where, nil when its place is on
	// no screen and MyGo is to centre it: the fake desktop centres nothing,
	// so the window is then left without a place.
	size mygo.Point
	at   *mygo.Point
}{
	"on the screen":           {mygo.Rectangle{X: 100, Y: 100, Width: 1200, Height: 750}, mygo.Point{X: 1200, Y: 750}, &mygo.Point{X: 100, Y: 100}},
	"partly off, bar in view": {mygo.Rectangle{X: 900, Y: 300, Width: 1200, Height: 800}, mygo.Point{X: 1200, Y: 800}, &mygo.Point{X: 900, Y: 300}},
	"its screen is gone":      {mygo.Rectangle{X: -1400, Y: 40, Width: 1200, Height: 800}, mygo.Point{X: 1200, Y: 800}, nil},
	"bar above the screen":    {mygo.Rectangle{X: 100, Y: -300, Width: 1200, Height: 800}, mygo.Point{X: 1200, Y: 800}, &mygo.Point{X: 100, Y: 25}},
	"bar below the screen":    {mygo.Rectangle{X: 100, Y: 1070, Width: 1200, Height: 800}, mygo.Point{X: 1200, Y: 800}, nil},
	"a sliver at the side":    {mygo.Rectangle{X: 1430, Y: 100, Width: 1200, Height: 800}, mygo.Point{X: 1200, Y: 800}, nil},
	"too small":               {mygo.Rectangle{X: 100, Y: 100, Width: 300, Height: 200}, mygo.Point{X: MinWidth, Y: MinHeight}, &mygo.Point{X: 100, Y: 100}},
	"larger than the screen":  {mygo.Rectangle{X: 4000, Y: 4000, Width: 3000, Height: 2000}, mygo.Point{X: 1440, Y: 875}, nil},
}

// files is a Store for each of several windows, since MyGo reads its store
// once: every key has its own file, written and read by Store.
type files map[string]*Store

func (f files) LoadWindowStates() (map[string]mygo.WindowState, error) {
	all := map[string]mygo.WindowState{}
	for key, s := range f {
		states, err := s.LoadWindowStates()
		if err != nil {
			return nil, err
		}
		if st, ok := states[stateKey]; ok {
			all[key] = st
		}
	}
	return all, nil
}

func (f files) SaveWindowStates(states map[string]mygo.WindowState) error {
	for key := range maps.Keys(states) {
		if err := f[key].SaveWindowStates(map[string]mygo.WindowState{stateKey: states[key]}); err != nil {
			return err
		}
	}
	return nil
}

var stores = files{}

func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "places")
	if err != nil {
		panic(err)
	}
	for name, c := range remembered {
		stores[name] = &Store{Path: filepath.Join(dir, name+".json")}
		state := mygo.WindowState{X: c.saved.X, Y: c.saved.Y, Width: c.saved.Width, Height: c.saved.Height}
		if err := stores[name].SaveWindowStates(map[string]mygo.WindowState{stateKey: state}); err != nil {
			panic(err)
		}
	}
	apptest.Install()
	mygo.App.SetWindowStateStore(stores)
	code := apptest.Run(m)
	if err := os.RemoveAll(dir); err != nil {
		panic(err)
	}
	os.Exit(code)
}

func opened(key string) *mygo.Window {
	options := Options("")
	options.StateKey = key
	return mygo.NewWindow(options)
}

// A remembered window comes back where it was, and one whose title bar is on
// no screen comes back onto one.
func TestARememberedWindowComesBackOntoAScreen(t *testing.T) {
	for name, c := range remembered {
		w := opened(name)
		b := w.Bounds()
		if b.Width != c.size.X || b.Height != c.size.Y {
			t.Errorf("%s: %dx%d, want %dx%d", name, b.Width, b.Height, c.size.X, c.size.Y)
		}
		want := mygo.Point{}
		if c.at != nil {
			want = *c.at
			if across, _ := overlap(b, screen); across < 100 || b.Y < screen.Y || b.Y+48 > screen.Y+screen.Height {
				t.Errorf("%s: the title bar is out of reach: %+v", name, b)
			}
		}
		if b.X != want.X || b.Y != want.Y {
			t.Errorf("%s: at %d,%d, want %d,%d", name, b.X, b.Y, want.X, want.Y)
		}
		w.Destroy()
	}
}

func saved(t *testing.T, s *Store, want mygo.Rectangle) {
	t.Helper()
	states, err := s.LoadWindowStates()
	st := states[stateKey]
	if got := (mygo.Rectangle{X: st.X, Y: st.Y, Width: st.Width, Height: st.Height}); err != nil || got != want {
		t.Errorf("saved %+v %v, want %+v", got, err, want)
	}
}

// Closing writes the window as it was last; full screen is not a place to
// come back to.
func TestTheWindowIsSaved(t *testing.T) {
	name := "on the screen"
	w := opened(name)
	moved := mygo.Rectangle{X: 30, Y: 40, Width: 1300, Height: 800}
	w.SetBounds(moved)
	w.Close()
	saved(t, stores[name], moved)

	name = "too small"
	w = opened(name)
	w.SetBounds(moved)
	time.Sleep(time.Second) // MyGo takes a place once it has stopped changing
	w.SetFullScreen(true)
	w.Close()
	saved(t, stores[name], moved)
	if _, err := os.Stat(stores[name].Path + ".new"); err == nil {
		t.Error("a half-written file stayed")
	}
}

func TestTheStoreKeepsTheFileTheAppAlwaysWrote(t *testing.T) {
	path := filepath.Join(t.TempDir(), "Argus", "window.json")
	s := &Store{Path: path}
	if states, err := s.LoadWindowStates(); err != nil || len(states) != 0 {
		t.Fatalf("a window without a file: %v %v", states, err)
	}
	if err := s.SaveWindowStates(map[string]mygo.WindowState{stateKey: {X: -20, Y: 40, Width: 1200, Height: 800}}); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(path); string(data) != `{"x":-20,"y":40,"width":1200,"height":800}` {
		t.Errorf("wrote %s", data)
	}
	saved(t, s, mygo.Rectangle{X: -20, Y: 40, Width: 1200, Height: 800})
	// Nothing to keep leaves the file as it is.
	if err := s.SaveWindowStates(map[string]mygo.WindowState{}); err != nil {
		t.Fatal(err)
	}
	saved(t, s, mygo.Rectangle{X: -20, Y: 40, Width: 1200, Height: 800})
	for _, bad := range []string{"", "{", `{"width":0,"height":5}`} {
		must(t, os.WriteFile(path, []byte(bad), 0o600))
		if states, _ := s.LoadWindowStates(); len(states) != 0 {
			t.Errorf("%q was read as a window: %v", bad, states)
		}
	}
}

// A file that cannot be read or written is said once and costs only the
// window's memory.
func TestAFileThatCannotBeUsedIsLoggedOnce(t *testing.T) {
	var logged bytes.Buffer
	log.SetOutput(&logged)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })
	corrupt := filepath.Join(t.TempDir(), "window.json")
	if err := os.WriteFile(corrupt, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	// A folder where the file should be can be neither read nor replaced.
	folder := t.TempDir()
	for name, c := range map[string]struct {
		path  string
		lines int
	}{
		"not a window": {corrupt, 1},
		"a folder":     {folder, 2},
	} {
		logged.Reset()
		s := &Store{Path: c.path}
		for range 3 {
			states, err := s.LoadWindowStates()
			if len(states) != 0 || err != nil {
				t.Errorf("%s: read %v %v", name, states, err)
			}
		}
		for range 3 {
			if err := Keep(s, mygo.Rectangle{Width: 1200, Height: 800}); err != nil {
				t.Errorf("%s: %v", name, err)
			}
		}
		if got := strings.Count(logged.String(), "the window is not remembered"); got != c.lines {
			t.Errorf("%s: %d lines, want %d: %s", name, got, c.lines, logged.String())
		}
	}
	// The corrupt file was replaced by a good one.
	saved(t, &Store{Path: corrupt}, mygo.Rectangle{Width: 1200, Height: 800})
	if _, err := os.Stat(folder + ".new"); err == nil {
		t.Error("a half-written file stayed")
	}
}

func TestAPlaceIsKeptAtOnce(t *testing.T) {
	s := &Store{Path: filepath.Join(t.TempDir(), "window.json")}
	at := mygo.Rectangle{X: 30, Y: 40, Width: 1300, Height: 800}
	if err := Keep(s, at); err != nil {
		t.Fatal(err)
	}
	saved(t, s, at)
}

func TestWithoutAFileNothingIsRemembered(t *testing.T) {
	var s Store
	if err := s.SaveWindowStates(map[string]mygo.WindowState{stateKey: {Width: 1200, Height: 800}}); err != nil {
		t.Error(err)
	}
	if states, err := s.LoadWindowStates(); err != nil || states != nil {
		t.Errorf("%v %v", states, err)
	}
}

func TestThePlaceFile(t *testing.T) {
	dir, err := os.UserConfigDir()
	if err != nil {
		t.Skip(err)
	}
	if got, err := PlaceFile(); err != nil || got != filepath.Join(dir, "Argus", "window.json") {
		t.Errorf("%q %v", got, err)
	}
}

func TestTheWindowHasTheThemesColour(t *testing.T) {
	for theme, want := range map[string]string{
		"light":  "#f3f4f6",
		"system": "light-dark(#f3f4f6, #0a0a0a)",
		"dark":   "#0a0a0a",
		"":       "light-dark(#f3f4f6, #0a0a0a)",
	} {
		o := Options(theme)
		if o.BackgroundColor != want {
			t.Errorf("%q: %s", theme, o.BackgroundColor)
		}
		if !o.Hidden || o.StateKey == "" || o.MinWidth != 1100 || o.MinHeight != 720 || o.Width != 1440 || o.Height != 900 || o.TitleBarStyle != mygo.TitleBarHiddenInset {
			t.Errorf("%q: %+v", theme, o)
		}
		// MyGo takes the colour: a wrong one would stop the app.
		w := mygo.NewWindow(mygo.WindowOptions{BackgroundColor: o.BackgroundColor, Hidden: true})
		if err := Paint(w, theme); err != nil {
			t.Errorf("%q: %v", theme, err)
		}
		w.Destroy()
	}
}

// The server's answer is one of three themes, and Paint gives its colour.
func TestTheAnsweredThemeIsPainted(t *testing.T) {
	for answered, want := range map[string]struct{ theme, colour string }{
		"light":  {"light", "#f3f4f6"},
		"system": {"system", "light-dark(#f3f4f6, #0a0a0a)"},
		"dark":   {"dark", "#0a0a0a"},
		"":       {"dark", "#0a0a0a"},
		"sepia":  {"dark", "#0a0a0a"},
	} {
		var w painted
		theme := Theme(answered)
		if err := Paint(&w, theme); err != nil || theme != want.theme || string(w) != want.colour {
			t.Errorf("%q: %s painted %s, %v", answered, theme, w, err)
		}
	}
}

type painted string

func (p *painted) SetBackgroundColor(c string) error { *p = painted(c); return nil }

// The theme is kept beside the window's place, and neither loses the other.
func TestTheThemeIsKeptWithThePlace(t *testing.T) {
	s := &Store{Path: filepath.Join(t.TempDir(), "window.json")}
	if got := s.Theme(); got != "" {
		t.Errorf("a theme from nowhere: %q", got)
	}
	s.SetTheme("light")
	if states, _ := s.LoadWindowStates(); len(states) != 0 || s.Theme() != "light" {
		t.Errorf("%v %q", states, s.Theme())
	}
	at := mygo.Rectangle{X: 30, Y: 40, Width: 1300, Height: 800}
	if err := Keep(s, at); err != nil {
		t.Fatal(err)
	}
	s.SetTheme("system")
	saved(t, s, at)
	if got := s.Theme(); got != "system" {
		t.Errorf("%q", got)
	}
}

// The theme is kept from a request's goroutine while the window's place is
// saved from the main thread.
func TestPlaceAndThemeKeptAtOnceLoseNothing(t *testing.T) {
	s := &Store{Path: filepath.Join(t.TempDir(), "window.json")}
	at := mygo.Rectangle{X: 30, Y: 40, Width: 1300, Height: 800}
	var both sync.WaitGroup
	for range 50 {
		s.SetTheme("dark")
		both.Go(func() {
			if err := Keep(s, at); err != nil {
				t.Error(err)
			}
		})
		both.Go(func() { s.SetTheme("light") })
		both.Wait()
		saved(t, s, at)
		if got := s.Theme(); got != "light" {
			t.Fatalf("the theme is %q", got)
		}
	}
}

type hidden struct {
	mini bool
	did  []string
}

func (h *hidden) IsMinimized() bool { return h.mini }
func (h *hidden) Restore()          { h.did = append(h.did, "restore") }
func (h *hidden) Show()             { h.did = append(h.did, "show") }
func (h *hidden) Focus()            { h.did = append(h.did, "focus") }

// The Dock's and a second start's way back are tried in the test build.
func TestTheWindowComesToTheFront(t *testing.T) {
	for mini, want := range map[bool][]string{false: {"show", "focus"}, true: {"restore", "show", "focus"}} {
		h := &hidden{mini: mini}
		BringToFront(h)
		if !slices.Equal(h.did, want) {
			t.Errorf("minimised %v: did %q, want %q", mini, h.did, want)
		}
	}
}
