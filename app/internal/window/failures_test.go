package window

import (
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/egoist/mygo"
)

// A window on no screen fills the first area, so the primary display's comes
// first whatever the system lists first.
func TestThePrimaryScreenComesFirst(t *testing.T) {
	side, main, third := at(-1440, 0, 1440, 900), at(0, 25, 1920, 1055), at(1920, 0, 1280, 720)
	got := areasOf([]mygo.Display{{WorkArea: side}, {WorkArea: main, Primary: true}, {WorkArea: third}})
	if want := []mygo.Rectangle{main, side, third}; !slices.Equal(got, want) {
		t.Errorf("%+v", got)
	}
	if got := areasOf(nil); len(got) != 0 {
		t.Errorf("with no display: %+v", got)
	}
}

func TestTheUsableAreasAreTheScreens(t *testing.T) {
	var got []mygo.Rectangle
	mygo.RunOnMain(func() { got = Areas() })
	if !slices.Equal(got, []mygo.Rectangle{screen}) {
		t.Errorf("%+v", got)
	}
}

// With no screen to fill, or a window that is gone, a double-click moves
// nothing and nothing is remembered.
func TestNothingToFill(t *testing.T) {
	start := at(100, 100, 1440, 900)
	for name, c := range map[string]struct {
		window mygo.Rectangle
		areas  []mygo.Rectangle
	}{
		"no screen":   {start, nil},
		"window gone": {mygo.Rectangle{}, []mygo.Rectangle{at(0, 25, 1920, 1055)}},
	} {
		w, f := &fake{r: c.window}, &Filler{}
		f.Toggle(w, c.areas)
		if w.r != c.window {
			t.Errorf("%s: moved to %+v", name, w.r)
		}
		if got := f.Remembered(start); got != start {
			t.Errorf("%s: remembered %+v", name, got)
		}
	}
}

// Without a home there is no folder to keep the window in, and that is said.
func TestNoPlaceFileWithoutAHome(t *testing.T) {
	t.Setenv("HOME", "")
	t.Setenv("XDG_CONFIG_HOME", "")
	if got, err := PlaceFile(); err == nil || got != "" {
		t.Errorf("%q %v", got, err)
	}
}

// The theme the file already has is not written again.
func TestAKeptThemeIsNotWrittenAgain(t *testing.T) {
	s := &Store{Path: filepath.Join(t.TempDir(), "window.json")}
	s.SetTheme("")
	if _, err := os.Stat(s.Path); err == nil {
		t.Error("a file was made for no theme")
	}
	const kept = `{ "theme": "light" }`
	if err := os.WriteFile(s.Path, []byte(kept), 0o600); err != nil {
		t.Fatal(err)
	}
	s.SetTheme("light")
	if data, _ := os.ReadFile(s.Path); string(data) != kept {
		t.Errorf("rewritten: %s", data)
	}
}

// A place that cannot be written leaves what was kept before, and the app goes
// on.
func TestAFailedWriteKeepsTheOldPlace(t *testing.T) {
	dir := t.TempDir()
	was := at(30, 40, 1300, 800)
	s := &Store{Path: filepath.Join(dir, "window.json")}
	if err := Keep(s, was); err != nil {
		t.Fatal(err)
	}
	// A folder where the file beside it is written.
	if err := os.Mkdir(s.Path+".new", 0o700); err != nil {
		t.Fatal(err)
	}
	if err := Keep(s, at(1, 2, 1200, 750)); err != nil {
		t.Errorf("MyGo was told: %v", err)
	}
	saved(t, s, was)
	// A file where the folder should be.
	blocked := &Store{Path: filepath.Join(s.Path, "window.json")}
	if err := Keep(blocked, was); err != nil {
		t.Errorf("MyGo was told: %v", err)
	}
	saved(t, s, was)
}
