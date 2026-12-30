package v3

import (
	"os"
	"path/filepath"
	"slices"
	"time"
)

// A 304 hands over nothing, so it needs no new question to the agent system
// while nothing its answer came from has changed. What the last full check of
// an address was answered from is held here: the files of the reports and the
// agent system's own. A request whose If-None-Match names that answer's stamp
// is a 304 at once while all of them are as they were and the check is less
// than a minute old. Every other request is checked in full, and a body is
// never made from what is held.

const (
	heldMost  = 16          // addresses held, the oldest check out first
	heldFor   = time.Minute // how long a full check is believed
	heldFiles = 512         // places looked at for one address; with more it is not held
)

// address is what one full check is held under: the path, and of a report the
// name asked for.
type address struct{ path, name string }

// held is one full check: the answer's stamp, when it was made, and the files
// as they were.
type held struct {
	tag   string
	at    time.Time
	files []fileState
}

// fileState tells whether a file was changed, made or taken away.
type fileState struct {
	path        string
	size, mtime int64 // size -1: there was no file
}

func stateOf(path string) fileState {
	info, err := os.Stat(path)
	if err != nil {
		return fileState{path: path, size: -1}
	}
	return fileState{path, info.Size(), info.ModTime().UnixNano()}
}

// look is a full check on its way. Its methods do nothing on a nil look, which
// is one that is not to be held.
type look struct {
	home  string
	began time.Time // by the machine's clock, to compare with a run's start
	at    time.Time // by the service's clock
	files []fileState
	noted map[string]bool
	stale bool // not to be held after all
}

// newLook begins a full check: the agent system's files are noted before it is
// asked, so that a change meanwhile shows at the next request. nil in the demo
// and without a home, where no file says when an answer changes.
func (s *Service) newLook() *look {
	if s.o.Demo || s.o.Home == "" {
		return nil
	}
	l := &look{home: s.o.Home, began: time.Now(), at: s.o.Now(), noted: map[string]bool{}}
	// The job database with its log, who may see what, and the settings.
	for _, name := range []string{"state/agentsys.db", "state/agentsys.db-wal", "org.json", "config.json"} {
		l.watch(filepath.Join(l.home, filepath.FromSlash(name)))
	}
	return l
}

// watch notes a file as it is now, before what is in it is read.
func (l *look) watch(path string) {
	if l == nil || l.noted[path] {
		return
	}
	if len(l.files) >= heldFiles {
		l.stale = true
		return
	}
	l.noted[path] = true
	l.files = append(l.files, stateOf(path))
}

// watchTask notes the file of a task, before the task is asked for.
func (l *look) watchTask(id string) {
	if l != nil && taskIDRe.MatchString(id) {
		l.watch(filepath.Join(l.home, "tasks", id+".md"))
	}
}

// used notes the start of the run whose answer the check took. One from before
// the check may not know what the files said when they were noted.
func (l *look) used(began time.Time) {
	if l != nil && began.Before(l.began) {
		l.stale = true
	}
}

// still reports whether tag, an If-None-Match, names the answer of the address's
// last full check and that check holds yet.
func (s *Service) still(of address, tag string) bool {
	if tag == "" {
		return false
	}
	s.mu.Lock()
	h, ok := s.held[of]
	s.mu.Unlock()
	age := s.o.Now().Sub(h.at)
	return ok && h.tag == tag && age >= 0 && age < heldFor &&
		!slices.ContainsFunc(h.files, func(f fileState) bool { return stateOf(f.path) != f })
}

// remember holds the full check seen, which answered with stamp.
func (s *Service) remember(of address, stamp string, seen *look) {
	if seen == nil || seen.stale || stamp == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	had, ok := s.held[of]
	if ok && had.at.After(seen.at) {
		return // a later check has ended meanwhile
	}
	if !ok && len(s.held) >= heldMost {
		var oldest address
		var at time.Time
		for k, h := range s.held {
			if at.IsZero() || h.at.Before(at) {
				oldest, at = k, h.at
			}
		}
		delete(s.held, oldest)
	}
	s.held[of] = held{tag: `"` + stamp + `"`, at: seen.at, files: seen.files}
}

// forget drops what is held of an address: its full check did not end well.
func (s *Service) forget(of address) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.held, of)
}
