// Package filewatch tells, from the operating system's file-change
// notifications, when one of a few named entries in a few folders is
// written, replaced, created or deleted: kqueue on macOS and the BSDs,
// inotify on Linux, through the standard library's syscall package. Where
// neither is available, Open and OpenFolders report ErrUnsupported and the
// caller looks at the files itself (polling).
//
// It never reads the files. With kqueue each file is opened for event
// notifications only (O_EVTONLY on macOS), never through a link and only
// while it is a regular file, and every folder itself is watched so that a
// file that is replaced, deleted or created later is followed by name.
// With inotify only the folders are watched; the files are not opened at
// all. One watch serves all its folders with one goroutine.
package filewatch

import (
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
)

// ErrUnsupported is returned by Open where this package has no file-change
// notifications to use.
var ErrUnsupported = errors.New("file-change notifications are not available on this system")

// errFolderGone is what Open's lost reports when its folder goes away.
var errFolderGone = errors.New("the watched folder was moved or removed")

// Watch follows a few names in a few folders. Create it with Open or
// OpenFolders and end it with Close.
type Watch struct {
	impl    closer
	skipped map[string]error
	close   sync.Once
	err     error
}

// Folder is one folder to follow and the names in it that count.
type Folder struct {
	Dir   string
	Names []string
	// All: every name that is added, removed or renamed counts, also one that
	// is not in Names. It is reported with an empty name or with its own.
	All bool
}

// closer is the platform part of a Watch: it stops the watch's goroutine,
// waits for it and releases everything.
type closer interface {
	close() error
}

// spec is a folder as the platform parts get it.
type spec struct {
	dir   string
	names map[string]bool
	all   bool
}

// options of a watch for the platform parts.
type options struct {
	// strict: a folder that cannot be followed is an error, and a folder
	// that goes away ends the whole watch (lost). Otherwise such a folder
	// is skipped, or reported once with an empty name and left alone.
	strict  bool
	changed func(dir, name string)
	lost    func(error)
}

// active counts the watches whose notifications are set up (see Active).
var active atomic.Int64

// Active returns how many watches are open right now, on all platforms:
// set up and not yet closed or lost. Tests use it to prove that nothing is
// watched while nobody asks for it.
func Active() int { return int(active.Load()) }

// Open starts following names (plain file names) in dir.
//
// changed is called with a file's name when the file was written to, its
// size or times changed, or it was created, deleted or replaced (another
// file renamed over it). One write can be reported several times. lost is
// called once if the notifications stop working (for example because the
// folder was removed or renamed); after that nothing more is reported and
// the caller should fall back to looking at the files itself. Both are
// called from the watch's own goroutine: they must return quickly and must
// never wait for anything that waits for Close.
func Open(dir string, names []string, changed func(name string), lost func(error)) (*Watch, error) {
	if changed == nil {
		changed = func(string) {}
	}
	return open([]Folder{{Dir: dir, Names: names}}, options{strict: true, changed: func(_, name string) { changed(name) }, lost: lost})
}

// OpenFolders follows the names of several folders with one watch. A name
// may also stand for a folder: its creation, removal or replacement is
// reported (it is not followed inside).
//
// changed is called with the folder (as given) and the name, as for Open.
// A folder that cannot be followed (it does not exist, or is no folder)
// is left out and listed by Skipped; a folder that goes away later is
// reported once with an empty name and not followed any more. lost is
// called once if the notifications stop working as a whole. Callbacks run
// on the watch's own goroutine, as for Open.
func OpenFolders(folders []Folder, changed func(dir, name string), lost func(error)) (*Watch, error) {
	if changed == nil {
		changed = func(string, string) {}
	}
	return open(folders, options{changed: changed, lost: lost})
}

func open(folders []Folder, o options) (*Watch, error) {
	if len(folders) == 0 {
		return nil, errors.New("no folder to watch")
	}
	var specs []spec
	seen := map[string]bool{}
	for _, f := range folders {
		if f.Dir == "" {
			return nil, errors.New("no folder to watch")
		}
		if seen[filepath.Clean(f.Dir)] {
			return nil, fmt.Errorf("folder %q given twice", f.Dir)
		}
		seen[filepath.Clean(f.Dir)] = true
		set := map[string]bool{}
		for _, n := range f.Names {
			if n == "" || n == "." || n == ".." || strings.ContainsAny(n, `/\`) {
				return nil, fmt.Errorf("not a plain file name: %q", n)
			}
			set[n] = true
		}
		specs = append(specs, spec{dir: f.Dir, names: set, all: f.All})
	}
	if o.lost == nil {
		o.lost = func(error) {}
	}
	impl, skipped, err := openImpl(specs, o)
	if err != nil {
		return nil, err
	}
	return &Watch{impl: impl, skipped: skipped}, nil
}

// Skipped lists the folders that could not be followed when the watch was
// opened, with the reason.
func (w *Watch) Skipped() map[string]error {
	if w == nil {
		return nil
	}
	out := make(map[string]error, len(w.skipped))
	for k, v := range w.skipped {
		out[k] = v
	}
	return out
}

// Close stops the watch, waits until its goroutine has ended and releases
// its descriptors. Nothing is reported after Close returns. It may be
// called more than once (and after lost), but never from changed or lost.
func (w *Watch) Close() error {
	if w == nil {
		return nil
	}
	w.close.Do(func() { w.err = w.impl.close() })
	return w.err
}
