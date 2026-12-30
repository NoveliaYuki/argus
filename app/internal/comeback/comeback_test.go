package comeback

import (
	"errors"
	"os"
	"slices"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/apptest"
)

func TestMain(m *testing.M) { os.Exit(apptest.Run(m)) }

// standIn is a window and an app that only remember what they were told.
type standIn struct {
	at                       mygo.Rectangle
	full, zoomed, mini, gone bool
	did                      []string
	close                    func(*mygo.CloseEvent)
	move, resize             func()
	activate                 func(bool)
	quit                     func()
}

func (s *standIn) Hide()                  { s.did = append(s.did, "hide window") }
func (s *standIn) Bounds() mygo.Rectangle { return s.at }
func (s *standIn) IsFullScreen() bool     { return s.full }
func (s *standIn) IsMaximized() bool      { return s.zoomed }
func (s *standIn) IsMinimized() bool      { return s.mini }
func (s *standIn) IsDestroyed() bool      { return s.gone }
func (s *standIn) Restore()               { s.did = append(s.did, "restore") }
func (s *standIn) Show()                  { s.did = append(s.did, "show") }
func (s *standIn) Focus()                 { s.did = append(s.did, "focus") }
func (s *standIn) OnClose(f func(*mygo.CloseEvent)) func() {
	s.close = f
	return func() {}
}
func (s *standIn) OnMove(f func()) func()   { s.move = f; return func() {} }
func (s *standIn) OnResize(f func()) func() { s.resize = f; return func() {} }

type application struct{ s *standIn }

func (a application) Hide() { a.s.did = append(a.s.did, "hide app") }
func (a application) OnActivate(f func(bool)) func() {
	a.s.activate = f
	return func() {}
}

func (a application) OnQuit(f func()) func() {
	a.s.quit = f
	return func() {}
}

// attached is a stand-in window wired up, with what was kept of it.
func attached(after time.Duration, fails error) (*standIn, chan mygo.Rectangle) {
	s := &standIn{at: mygo.Rectangle{X: 10, Y: 20, Width: 1200, Height: 800}}
	kept := make(chan mygo.Rectangle, 10)
	attach(application{s}, s, func() { s.did = append(s.did, "shown") }, func(b mygo.Rectangle) error {
		kept <- b
		return fails
	}, after)
	return s, kept
}

func TestClosingHidesAndKeepsThePlace(t *testing.T) {
	for _, full := range []bool{false, true} {
		s, kept := attached(time.Hour, errors.New("the disk is full"))
		s.full = full
		e := &mygo.CloseEvent{}
		s.close(e)
		want := "hide window"
		if full {
			want = "hide app"
		}
		if !slices.Equal(s.did, []string{want}) {
			t.Errorf("full screen %v: %q", full, s.did)
		}
		// Full screen is not a place to come back to.
		if got := len(kept); got != map[bool]int{false: 1, true: 0}[full] {
			t.Errorf("full screen %v: kept %d times", full, got)
		}
	}
}

func TestAQuitClosesTheWindow(t *testing.T) {
	s, kept := attached(time.Hour, nil)
	s.close(&mygo.CloseEvent{Quitting: true})
	if len(s.did) != 0 || len(kept) != 0 {
		t.Errorf("did %q, kept %d times", s.did, len(kept))
	}
}

func TestAClickOnTheDockIconShowsAWindowThatIsNotShown(t *testing.T) {
	s, _ := attached(time.Hour, nil)
	s.activate(true)
	if len(s.did) != 0 {
		t.Errorf("with a window shown: %q", s.did)
	}
	s.activate(false)
	if !slices.Equal(s.did, []string{"shown"}) {
		t.Errorf("did %q", s.did)
	}
}

func TestThePlaceIsKeptOnceTheWindowRests(t *testing.T) {
	const after = 200 * time.Millisecond
	s, kept := attached(after, nil)
	began := time.Now()
	for range 3 {
		s.move()
		s.resize()
		time.Sleep(after / 10)
	}
	select {
	case got := <-kept:
		if got != s.at || time.Since(began) < after {
			t.Errorf("kept %+v after %v", got, time.Since(began))
		}
	case <-time.After(10 * time.Second):
		t.Fatal("nothing was kept")
	}
	select {
	case got := <-kept:
		t.Errorf("kept twice for one rest: %+v", got)
	case <-time.After(3 * after):
	}
}

func TestNothingIsKeptOnceTheAppHasQuit(t *testing.T) {
	const after = 200 * time.Millisecond
	s, kept := attached(after, nil)
	s.quit() // with no timer yet
	s.move()
	s.quit()
	select {
	case got := <-kept:
		t.Errorf("kept %+v after the quit", got)
	case <-time.After(3 * after):
	}
}

func TestAWindowThatIsNotInAPlaceIsNotKept(t *testing.T) {
	for name, set := range map[string]func(*standIn){
		"full screen": func(s *standIn) { s.full = true },
		"zoomed":      func(s *standIn) { s.zoomed = true },
		"minimised":   func(s *standIn) { s.mini = true },
		"destroyed":   func(s *standIn) { s.gone = true },
	} {
		s, kept := attached(time.Millisecond, nil)
		set(s)
		s.move()
		select {
		case got := <-kept:
			t.Errorf("%s: kept %+v", name, got)
		case <-time.After(100 * time.Millisecond):
		}
	}
}

func TestAWindowComesBack(t *testing.T) {
	for _, mini := range []bool{false, true} {
		s := &standIn{mini: mini}
		BringBack(func() { s.did = append(s.did, "app") }, s)
		want := []string{"app", "show", "focus"}
		if mini {
			want = []string{"app", "restore", "show", "focus"}
		}
		if !slices.Equal(s.did, want) {
			t.Errorf("minimised %v: %q, want %q", mini, s.did, want)
		}
	}
}

func TestARealWindowIsHiddenByClosing(t *testing.T) {
	w := mygo.NewWindow(mygo.WindowOptions{})
	defer w.Destroy()
	kept := make(chan mygo.Rectangle, 1)
	mygo.RunOnMain(func() {
		Attach(mygo.App, w, func() {}, func(b mygo.Rectangle) error {
			select {
			case kept <- b:
			default:
			}
			return nil
		})
	})
	w.Close()
	if w.IsDestroyed() || w.IsVisible() {
		t.Errorf("destroyed %v, visible %v", w.IsDestroyed(), w.IsVisible())
	}
	select {
	case <-kept:
	case <-time.After(10 * time.Second):
		t.Error("the place was not kept")
	}
}
