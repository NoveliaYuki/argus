package window

import (
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"sync"

	"github.com/egoist/mygo"
)

// Store keeps the window's size and place in one file of its own,
// {"x":,"y":,"width":,"height":}, the file the app has always written: a
// window remembered before stays where it was, which MyGo's own store, with
// its own file, would not give. MyGo restores from it, moving a window whose
// title bar is on no screen back onto one, and writes it when the window
// closes and when the app quits. Without a Path nothing is remembered.
//
// A file that cannot be read or written costs the memory, not the app: the
// first failure of each kind is logged, and none is returned to MyGo, which
// would drop it without a word.
//
// The file also keeps the theme the server named last ("theme":), for the
// window's colour at the next start. A Store is safe for use from any
// goroutine: MyGo saves the window on the main thread, and the theme is kept
// off it.
type Store struct {
	Path string

	// writing is held from reading the file to replacing it, so that neither
	// the place nor the theme loses the other.
	writing           sync.Mutex
	unread, unwritten sync.Once
}

var _ mygo.WindowStateStore = (*Store)(nil)

// PlaceFile is where the app a person uses keeps its window.
func PlaceFile() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "Argus", "window.json"), nil
}

type place struct {
	X      int    `json:"x"`
	Y      int    `json:"y"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
	Theme  string `json:"theme,omitempty"`
}

// LoadWindowStates reads the remembered window, never smaller than the
// window may be. A file that is not there or holds no window gives none.
func (s *Store) LoadWindowStates() (map[string]mygo.WindowState, error) {
	p := s.read()
	if p.Width <= 0 || p.Height <= 0 {
		return nil, nil
	}
	return map[string]mygo.WindowState{stateKey: {X: p.X, Y: p.Y, Width: max(p.Width, MinWidth), Height: max(p.Height, MinHeight)}}, nil
}

// Theme is the theme kept in the file, "" before the server ever named one.
func (s *Store) Theme() string { return s.read().Theme }

// SetTheme keeps the theme beside the window's place.
func (s *Store) SetTheme(theme string) {
	s.writing.Lock()
	defer s.writing.Unlock()
	p := s.read()
	if p.Theme == theme {
		return
	}
	p.Theme = theme
	s.write(p)
}

// read is what the file holds, nothing when there is none.
func (s *Store) read() place {
	if s.Path == "" {
		return place{}
	}
	data, err := os.ReadFile(s.Path)
	if errors.Is(err, fs.ErrNotExist) {
		return place{}
	}
	var p place
	if err == nil {
		err = json.Unmarshal(data, &p)
	}
	if err != nil {
		s.unread.Do(func() { log.Printf("the window is not remembered: %s: %v", s.Path, err) })
		return place{}
	}
	return p
}

// Keep remembers b as the window's place in store at once, not only when the
// window closes.
func Keep(store mygo.WindowStateStore, b mygo.Rectangle) error {
	return store.SaveWindowStates(map[string]mygo.WindowState{stateKey: {X: b.X, Y: b.Y, Width: b.Width, Height: b.Height}})
}

// SaveWindowStates replaces the file whole, so a cut write leaves the old one.
// A full screen or minimised window arrives with the bounds it had before.
func (s *Store) SaveWindowStates(states map[string]mygo.WindowState) error {
	st, ok := states[stateKey]
	if !ok || st.Width <= 0 || st.Height <= 0 {
		return nil
	}
	s.writing.Lock()
	defer s.writing.Unlock()
	s.write(place{st.X, st.Y, st.Width, st.Height, s.read().Theme})
	return nil
}

func (s *Store) write(p place) {
	if s.Path == "" {
		return
	}
	if err := replace(s.Path, p); err != nil {
		s.unwritten.Do(func() { log.Printf("the window is not remembered: %v", err) })
	}
}

// replace puts p in the file, through one beside it.
func replace(path string, p place) error {
	data, err := json.Marshal(p)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	beside := path + ".new"
	if err := os.WriteFile(beside, data, 0o600); err != nil {
		return err
	}
	if err := os.Rename(beside, path); err != nil {
		_ = os.Remove(beside) // the error told is the rename's
		return err
	}
	return nil
}
