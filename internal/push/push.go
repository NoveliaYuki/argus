// Package push turns changes of files into stamps for the stream: when a file
// that an endpoint reads changes, the stream gets one small event (the
// endpoint's name; the envelope carries rev and server_time) and the client
// fetches the endpoint again. It is the collector's Watcher: it starts when
// the first subscriber comes and ends when the last has gone, so an idle
// server holds no watch and no timer.
package push

import (
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync/atomic"
	"time"

	"agentmonitor/internal/filewatch"
)

const (
	// Settle is how long a burst of writes is given to end before the stamp
	// is sent. The writes of one transaction come within a fraction of a
	// millisecond; all of this time is on the way to the screen.
	Settle = 5 * time.Millisecond
	// maxWait is the longest a burst that does not end holds the stamp back,
	// counted from its first notice. It leaves room under 100 ms for the way
	// to the stream.
	maxWait = 80 * time.Millisecond
	// Floor is the shortest time between two events of one watch: each makes
	// its readers run a program again. The first change is told at once, the
	// changes within the floor together when it ends.
	Floor = 250 * time.Millisecond
	// PollEvery is how often the files are looked at when file-change
	// notices are not available.
	PollEvery = time.Second
	// maxFiles bounds the files of one folder that have a notice of their own:
	// the newest ones. The others are followed by their folder's notice.
	maxFiles = 300
	// openTries bounds how often a watch is opened again because the list of
	// its folders changed while it was opening.
	openTries = 3
)

// inFolder tells whether an entry of a followed folder counts: a regular file
// whose name is not hidden. Locks and the temporary files of a write are read
// by nobody. A path that names a hidden file itself is followed all the same.
func inFolder(e os.DirEntry) bool {
	return e.Type().IsRegular() && !strings.HasPrefix(e.Name(), ".")
}

// Files sends emit(Event, nil) when one of Paths changes in content or name
// (a change of attributes alone does not count). A path is a file or a
// folder; a folder stands for the regular files it holds (not the hidden
// ones), also those that come later.
type Files struct {
	Event string
	Paths []string
	// Settle and Poll default to the constants above.
	Settle, Poll time.Duration
	// Source, when set, gives the paths again at start and after every event
	// (a folder tree whose files come and go); a change of the list opens the
	// watch again. Paths is then ignored.
	Source func() []string
	// Again, when set, says that Source may give another list now.
	Again <-chan struct{}
	// Replaced names the folders whose files are only ever written by a rename
	// into place: the folder's notice tells of every write, so a full one needs
	// no look on a timer.
	Replaced []string
	// Before runs just before an event is sent (to drop what the endpoint
	// keeps of its last answer, so that the fetch that follows is fresh).
	Before func()
	// Budget limits the descriptors the watch holds (default: the program's
	// shared budget, MaxDescriptors). What does not fit is polled.
	Budget *Budget

	live, covered, polling atomic.Bool
	noticed                atomic.Int64 // see Noticed (unix nanoseconds)
}

// Noticed is, when Before runs, the time to count the change of its event
// from: that of the last notice, or, when none came since the event before (a
// change seen by a look alone), that of the look that saw the difference.
func (f *Files) Noticed() time.Time {
	if n := f.noticed.Load(); n != 0 {
		return time.Unix(0, n)
	}
	return time.Time{}
}

// stamp moves the time of the last change forward, never back.
func (f *Files) stamp(at time.Time) {
	for n := at.UnixNano(); ; {
		old := f.noticed.Load()
		if n <= old || f.noticed.CompareAndSwap(old, n) {
			return
		}
	}
}

// Covered tells whether the watch is running and has something to follow, by
// notices or by polling.
func (f *Files) Covered() bool { return f.covered.Load() }

// Polling tells whether some files are looked at on a timer (after Start).
func (f *Files) Polling() bool { return f.polling.Load() }

// Live tells whether file-change notices follow every path (after Start). It
// is false when they cannot be set up, so that the caller keeps its own timer.
func (f *Files) Live() bool { return f.live.Load() }

func (f *Files) pollEvery() time.Duration {
	if f.Poll > 0 {
		return f.Poll
	}
	return PollEvery
}

func (f *Files) paths() []string {
	if f.Source != nil {
		return f.Source()
	}
	return f.Paths
}

// folders turns the paths into folders and file names, and the files listed.
func (f *Files) folders() []filewatch.Folder {
	return listFolders(f.paths())
}

func listFolders(paths []string) []filewatch.Folder {
	by := map[string]map[string]bool{}
	all := map[string]bool{}
	add := func(dir, name string) {
		if by[dir] == nil {
			by[dir] = map[string]bool{}
		}
		by[dir][name] = true
	}
	for _, p := range paths {
		p = filepath.Clean(p)
		st, err := os.Stat(p)
		if err == nil && st.IsDir() {
			all[p] = true
			if by[p] == nil {
				by[p] = map[string]bool{}
			}
			ents, _ := os.ReadDir(p)
			for _, e := range ents {
				if inFolder(e) {
					add(p, e.Name())
				}
			}
			continue
		}
		add(filepath.Dir(p), filepath.Base(p))
		if to, ok := filewatch.Target(p); ok {
			add(filepath.Dir(to), filepath.Base(to))
		}
	}
	var out []filewatch.Folder
	for dir, names := range by {
		var list []string
		for n := range names {
			list = append(list, n)
		}
		sort.Strings(list)
		if len(list) > maxFiles {
			newestFirst(dir, list)
		}
		out = append(out, filewatch.Folder{Dir: dir, Names: list, All: all[dir]})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Dir < out[j].Dir })
	return out
}

// newestFirst orders the names of dir by the time of their last change.
func newestFirst(dir string, names []string) {
	at := make(map[string]int64, len(names))
	for _, n := range names {
		if st, err := os.Stat(filepath.Join(dir, n)); err == nil {
			at[n] = st.ModTime().UnixNano()
		}
	}
	sort.SliceStable(names, func(i, j int) bool { return at[names[i]] > at[names[j]] })
}

// newest keeps in every folder the maxFiles names that are followed by
// notices of their own and returns the others.
func newest(folders []filewatch.Folder) (kept, rest []filewatch.Folder) {
	for _, f := range folders {
		if len(f.Names) > maxFiles {
			warnOnce("folder:"+f.Dir, "file watches: %s holds more than %d files; the older ones are followed by the folder", f.Dir, maxFiles)
			rest = append(rest, filewatch.Folder{Dir: f.Dir, Names: f.Names[maxFiles:]})
			f.Names = f.Names[:maxFiles]
		}
		kept = append(kept, f)
	}
	return kept, rest
}

// key names a folder list, to tell whether it changed.
func key(fs []filewatch.Folder) string {
	var b []byte
	for _, f := range fs {
		b = append(b, f.Dir...)
		// The order (newest first in a full folder) does not count.
		for _, n := range slices.Sorted(slices.Values(f.Names)) {
			b = append(b, 0, 1)
			b = append(b, n...)
		}
		b = append(b, 0)
	}
	return string(b)
}

// unnoticed is what of a watch has to be polled: the folders that could not be
// watched or are over the budget, and those past the bound of one folder. Of
// these a write by rename shows at the folder; a write in place only shows to
// a look, so only the folders written by rename alone are left to notices.
func unnoticed(kept, over, old []filewatch.Folder, skipped map[string]error, replaced []string) []filewatch.Folder {
	out := slices.Clone(over)
	for _, f := range kept {
		if skipped[f.Dir] != nil {
			out = append(out, f)
		}
	}
	for _, f := range old {
		if skipped[f.Dir] != nil || !slices.Contains(replaced, f.Dir) {
			out = append(out, f)
		}
	}
	return out
}

// appeared tells whether a folder that was missing is there now, so that it can
// have notices of its own.
func appeared(missing []string) bool {
	return slices.ContainsFunc(missing, func(dir string) bool {
		st, err := os.Stat(dir)
		return err == nil && st.IsDir()
	})
}

// Start implements collector.Watcher.
func (f *Files) Start(emit func(event string, v any)) (stop func()) {
	return f.newWatch(emit).start()
}
