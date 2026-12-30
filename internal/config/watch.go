package config

import (
	"crypto/sha256"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"time"

	"agentmonitor/internal/filewatch"
)

// Watcher notices changes to the configuration file cheaply: it compares
// size and modification time, and only reads the file when they change
// (plus a content hash so that a save without changes is not a reload).
//
// It also follows the roster file (see RosterPath) the same cheap way, and
// returns the configuration with the roster's bots merged in whenever
// either file changes.
//
// Watcher does not run on its own; the owner calls Check, which lets the
// application check only while someone is watching the page.
type Watcher struct {
	path    string
	size    int64
	mod     time.Time
	missing bool
	sum     [32]byte
	stat    func(string) (fs.FileInfo, error)
	read    func(string) ([]byte, error)

	cfg *Config     // the last good configuration, as its file holds it
	bad bool        // the configuration file has a problem now
	ro  rosterWatch // the roster file
	inf RosterInfo  // what the roster did to the last result
}

// NewWatcher starts watching path. The current state of the file is taken as
// the baseline, so the first Check reports no change unless the file changes.
func NewWatcher(path string) *Watcher {
	w := &Watcher{path: path, stat: os.Stat, read: readFile}
	w.baseline()
	return w
}

func (w *Watcher) baseline() {
	st, err := w.stat(w.path)
	if err != nil {
		w.missing = true
		return
	}
	w.size, w.mod = st.Size(), st.ModTime()
	if data, err := w.read(w.path); err == nil {
		w.sum = sha256.Sum256(data)
		if c, err := Parse(data); err == nil {
			w.cfg = c
			w.ro.point(RosterPath(c, w.path))
			_, w.inf = w.ro.apply(c)
		}
	}
}

// RosterNote is the sentence about a problem with the roster file as of the
// last Check ("" for none).
func (w *Watcher) RosterNote() string { return w.inf.Note }

// Path returns the watched path.
func (w *Watcher) Path() string { return w.path }

// Folders lists the folders of the configuration file and of the roster file
// with the file names in them, for a file-change watch (internal/filewatch).
// A caller that is told of a change then calls Check.
func (w *Watcher) Folders() []filewatch.Folder {
	var out []filewatch.Folder
	add := func(path string) {
		if path == "" {
			return
		}
		dir, name := filepath.Dir(path), filepath.Base(path)
		for i := range out {
			if out[i].Dir == dir {
				out[i].Names = append(out[i].Names, name)
				return
			}
		}
		out = append(out, filewatch.Folder{Dir: dir, Names: []string{name}})
	}
	add(w.path)
	add(w.ro.path)
	return out
}

// Check looks at the files. It returns changed=false when nothing changed.
// When the configuration file or the roster changed and the configuration
// is valid, it returns the configuration with the roster's bots. When the
// configuration file changed and is not valid (or was removed), it returns
// the error; the caller keeps its last good configuration. A roster with a
// problem never fails a Check: its last good bots stay, and RosterNote says
// what is wrong.
func (w *Watcher) Check() (*Config, bool, error) {
	c, changed, err := w.checkConfig()
	switch {
	case changed && err != nil:
		w.bad = true
		w.ro.check()
		return nil, true, err
	case changed:
		w.bad, w.cfg = false, c
		w.ro.point(RosterPath(c, w.path))
		w.ro.check()
	case w.bad || w.cfg == nil:
		w.ro.check()
		return nil, false, nil
	case !w.ro.check():
		return nil, false, nil
	}
	m, inf := w.ro.apply(w.cfg)
	w.inf = inf
	return m, true, nil
}

func (w *Watcher) checkConfig() (c *Config, changed bool, err error) {
	st, serr := w.stat(w.path)
	if serr != nil {
		if errors.Is(serr, fs.ErrNotExist) {
			if w.missing {
				return nil, false, nil
			}
			w.missing = true
			w.size, w.mod, w.sum = 0, time.Time{}, [32]byte{}
			return nil, true, Problems{{Message: "the configuration file was removed; the last good settings stay in use"}}
		}
		return nil, false, nil // transient; try again next time
	}
	if !w.missing && st.Size() == w.size && st.ModTime().Equal(w.mod) {
		return nil, false, nil
	}
	w.missing = false
	w.size, w.mod = st.Size(), st.ModTime()
	data, rerr := w.read(w.path)
	if rerr != nil {
		return nil, true, rerr
	}
	sum := sha256.Sum256(data)
	if sum == w.sum {
		return nil, false, nil
	}
	w.sum = sum
	c, err = Parse(data)
	if err != nil {
		return nil, true, err
	}
	return c, true, nil
}

// Merge applies a reloaded configuration to the running one. Bots, teams,
// projects, mail phrases, the theme, the source's refreshSeconds, the
// logo's outfits, the page's default appearance (ui), the board and the history
// file's limits (days, maxMB) change
// at once; everything else needs a restart.
// It returns the configuration to use and the names of changed settings that
// only take effect after a restart.
func Merge(running, reloaded *Config) (*Config, []string) {
	out := *running
	out.Bots = append([]Bot(nil), reloaded.Bots...)
	out.Teams = append([]Team(nil), reloaded.Teams...)
	out.Projects = nil
	for _, p := range reloaded.Projects {
		p.Parts = append([]Part(nil), p.Parts...)
		out.Projects = append(out.Projects, p)
	}
	out.MailPhrases = nil
	if reloaded.MailPhrases != nil {
		out.MailPhrases = make(map[string]string, len(reloaded.MailPhrases))
		for k, v := range reloaded.MailPhrases {
			out.MailPhrases[k] = v
		}
	}
	// The safety net's interval and the logo's outfits apply at once; the
	// rest of the source needs a restart.
	out.Source.RefreshSeconds = reloaded.Source.RefreshSeconds
	out.Logo = reloaded.Logo
	out.Theme = reloaded.Theme
	out.Roster = reloaded.Roster
	out.UI = reloaded.UI
	// The board's folder and tool apply at once.
	out.Board = reloaded.Board
	out.Suites = reloaded.Suites
	// The record's limits apply at once; switching it on or off needs a
	// restart.
	out.ActivityLog.Days = reloaded.ActivityLog.Days
	out.ActivityLog.MaxMB = reloaded.ActivityLog.MaxMB
	return &out, restartNeeded(running, reloaded)
}

func restartNeeded(running, reloaded *Config) []string {
	var restart []string
	rs, ns := running.Source, reloaded.Source
	rs.RefreshSeconds, ns.RefreshSeconds = 0, 0
	if !reflect.DeepEqual(rs, ns) {
		restart = append(restart, "source")
	}
	if running.EffectivePort() != reloaded.EffectivePort() {
		restart = append(restart, "port")
	}
	if running.ContainersEnabled() != reloaded.ContainersEnabled() || running.Containers.Socket != reloaded.Containers.Socket || !reflect.DeepEqual(running.Containers.Stacks, reloaded.Containers.Stacks) {
		restart = append(restart, "containers")
	}
	if !reflect.DeepEqual(running.PRDrafts, reloaded.PRDrafts) {
		restart = append(restart, "prDrafts")
	}
	if running.Weather != reloaded.Weather {
		restart = append(restart, "weather")
	}
	if !reflect.DeepEqual(running.Work, reloaded.Work) {
		restart = append(restart, "work")
	}
	if !reflect.DeepEqual(running.Access, reloaded.Access) {
		restart = append(restart, "access")
	}
	if running.Updates != reloaded.Updates {
		restart = append(restart, "updates")
	}
	if running.ActivityLogRecord() != reloaded.ActivityLogRecord() {
		restart = append(restart, "activityLog.record")
	}
	if !reflect.DeepEqual(running.NormalizedAuthorAliases(), reloaded.NormalizedAuthorAliases()) {
		restart = append(restart, "authorAliases")
	}
	if !reflect.DeepEqual(running.NormalizedAuthorMarks(), reloaded.NormalizedAuthorMarks()) {
		restart = append(restart, "authorMarks")
	}
	return restart
}
