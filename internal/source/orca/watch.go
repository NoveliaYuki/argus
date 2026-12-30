package orca

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"agentmonitor/internal/filewatch"
	"agentmonitor/internal/redact"
	"agentmonitor/internal/trace"
)

// Change detection. While a page watches, the operating system's
// file-change notifications (kqueue on macOS and the BSDs, inotify on
// Linux; see internal/filewatch) tell when anything this source reads may
// have changed, and the collector asks Due at once; the matching part is
// read as soon as the notification settled:
//
//   - a few of Orca's own data files: the session database (the status)
//     and the mail database (the inbox);
//   - the profile database of each of Orca's profiles, which Orca writes
//     when a scheduled job runs (the automations list, then the run's
//     history and the bot's chats);
//   - every configured bot's folder (its bot.json, work notes, task list,
//     bug list and instructions), or, for a folder that does not exist
//     yet, its parent (so that the folder's creation is noticed).
//
// One watch follows all of them. The files are never read for this, only
// their names. Where there are no notifications (or they failed, or a
// folder could not be followed), the files are looked at instead: the data
// and profile files' sizes and times every PollEvery, a bot's folder every
// LookEvery. docs/DATA-SOURCES.md lists which file stands for what and how
// this was found.

// Parts of a reading that a file change can make due.
const (
	partStatus   = "status"   // orca worktree ps: sessions, their states and helpers
	partInbox    = "inbox"    // orca orchestration inbox: mail between bots
	partFiles    = "files"    // the bots' own folders (work notes, task lists)
	partSchedule = "schedule" // orca automations list: scheduled jobs and their runs
)

// dataFiles are the files of Orca's data folder that are looked at, and
// the part of a reading each one stands for. SQLite keeps recent writes in
// the "-wal" file next to each database, so a write shows there first.
var dataFiles = map[string]string{
	"agent-session-domain.db":     partStatus,
	"agent-session-domain.db-wal": partStatus,
	"orchestration.db":            partInbox,
	"orchestration.db-wal":        partInbox,
}

// profileFiles are the files looked at in each of Orca's profile folders
// (<data folder>/profiles/<profile>/): the profile database, where the
// scheduled jobs and their runs are kept.
var profileFiles = map[string]string{
	"profile-state.db":     partSchedule,
	"profile-state.db-wal": partSchedule,
}

// profilesDir is the folder of Orca's profiles inside its data folder.
const profilesDir = "profiles"

// folderFiles are the names followed in a bot's folder.
var folderFiles = []string{fileBot, fileDigest, fileTasks, fileBugs, fileInstructions}

// sortedNames returns a map's keys in a fixed order.
func sortedNames(m map[string]string) []string {
	out := make([]string, 0, len(m))
	for name := range m {
		out = append(out, name)
	}
	sort.Strings(out)
	return out
}

// Bits of what the notifications named.
const (
	noteStatus uint32 = 1 << iota
	noteInbox
	noteSchedule
	noteFiles
	noteRewatch // a followed folder went away, or a missing one appeared
)

func partBit(part string) uint32 {
	switch part {
	case partStatus:
		return noteStatus
	case partInbox:
		return noteInbox
	case partSchedule:
		return noteSchedule
	case partFiles:
		return noteFiles
	}
	return 0
}

// openWatch starts the notifications; tests replace it.
var openWatch = filewatch.OpenFolders

// fallbackEvery is how often Due wants to be asked where there are no
// notifications (PollEvery; tests change it), and notifyRetry how long
// after notifications failed (or could not be set up on a system that has
// them, or could not follow a folder) they are tried again; meanwhile the
// files are looked at.
var (
	fallbackEvery = PollEvery
	notifyRetry   = 30 * time.Second
	lookEvery     = LookEvery
)

// What a followed folder stands for.
type folderKind int

const (
	kindData    folderKind = iota // Orca's data folder
	kindProfile                   // one of Orca's profile folders
	kindBot                       // a bot's folder
	kindParent                    // the parent of bot folders that do not exist yet
)

// watchPlan is what one watch follows: every folder with its names and
// what it stands for.
type watchPlan struct {
	folders []filewatch.Folder
	kinds   map[string]folderKind
}

// planWatch decides what to follow: the data folder, its profile folders
// and the bots' folders (s.mu held).
func (s *Source) planWatch() watchPlan {
	p := watchPlan{kinds: map[string]folderKind{}}
	add := func(dir string, kind folderKind, names []string) {
		if _, dup := p.kinds[dir]; dup || dir == "" {
			return
		}
		p.kinds[dir] = kind
		p.folders = append(p.folders, filewatch.Folder{Dir: dir, Names: names})
	}
	if s.data.dir != "" {
		add(s.data.dir, kindData, sortedNames(dataFiles))
		for _, dir := range s.data.profileDirs {
			add(dir, kindProfile, sortedNames(profileFiles))
		}
	}
	missing := map[string][]string{} // parent -> folder names
	ids := make([]string, 0, len(s.folders))
	for id := range s.folders {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		dir := s.folders[id].dir
		if isFolder(dir) {
			add(dir, kindBot, folderFiles)
			continue
		}
		parent := filepath.Dir(dir)
		missing[parent] = append(missing[parent], filepath.Base(dir))
	}
	parents := make([]string, 0, len(missing))
	for parent := range missing {
		parents = append(parents, parent)
	}
	sort.Strings(parents)
	for _, parent := range parents {
		if _, taken := p.kinds[parent]; !taken {
			add(parent, kindParent, missing[parent])
		}
	}
	return p
}

// isFolder: dir is a folder (also through a link, as a configured bot
// folder may be one).
func isFolder(dir string) bool {
	fi, err := os.Stat(dir)
	return err == nil && fi.IsDir()
}

// Watch implements source.Trigger. From now until stop, Orca's data files,
// its profile databases and the bots' folders are followed with the
// operating system's file-change notifications, and changed is called for
// every change they tell; where they are not available or fail, Due looks
// at the files instead (and tries the notifications again every
// notifyRetry where they failed). Nothing is followed outside Watch and
// stop.
func (s *Source) Watch(changed func()) (stop func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.watching, s.nudge = true, changed
	s.startNotify()
	return s.stopWatch
}

// startNotify sets the notifications up (s.mu held).
func (s *Source) startNotify() {
	s.notifyFailed, s.retryNotify, s.rewatch = false, time.Time{}, false
	s.followed = map[string]bool{}
	s.unsupported = false
	s.data.findProfiles()
	plan := s.planWatch()
	s.watchedFolders = folderSet(s.folders)
	if len(plan.folders) == 0 {
		return
	}
	nudge := s.nudge
	kinds := plan.kinds
	w, err := openWatch(plan.folders, func(dir, name string) {
		var bits uint32
		switch kinds[dir] {
		case kindData:
			bits = partBit(dataFiles[name])
		case kindProfile:
			bits = noteSchedule
		case kindBot:
			bits = noteFiles
		case kindParent:
			bits = noteFiles | noteRewatch
		}
		if name == "" {
			// The folder itself went away: follow what is there now.
			bits |= noteRewatch
		}
		trace.Mark("1 file event")
		s.noteMu.Lock()
		s.noted |= bits
		s.noteMu.Unlock()
		nudge()
	}, func(err error) {
		s.noteMu.Lock()
		s.noteLost = err
		s.noteMu.Unlock()
		nudge()
	})
	if err != nil {
		// Where the system has notifications they are tried again later;
		// meanwhile Due looks at the files.
		s.unsupported = errors.Is(err, filewatch.ErrUnsupported)
		s.notifyFailed = !s.unsupported
		// The files as they are now, from the start of the watch: a change
		// before the first look is a change, not that look's baseline.
		for part := range s.data.poll() {
			s.pend[part] = true
		}
		return
	}
	s.notify = w
	skipped := w.Skipped()
	for _, f := range plan.folders {
		if _, bad := skipped[f.Dir]; !bad {
			s.followed[f.Dir] = true
		}
	}
	if len(skipped) > 0 {
		// A folder that could not be followed (for example the parent of
		// a missing bot folder is missing too): looked at meanwhile, and
		// tried again later.
		s.notifyFailed = true
	}
	// The files as they are now; what the notifications tell comes on top.
	s.data.poll()
}

// folderSet is the set of bot folders the watch was planned for.
func folderSet(folders map[string]*folderWatch) map[string]bool {
	out := make(map[string]bool, len(folders))
	for _, w := range folders {
		out[w.dir] = true
	}
	return out
}

// closeNotify ends the notifications (s.mu held).
func (s *Source) closeNotify() {
	if s.notify != nil {
		_ = s.notify.Close() // nothing is followed any more
		s.notify = nil
	}
	s.followed = nil
}

// stopWatch ends the notifications; nothing is followed afterwards.
func (s *Source) stopWatch() {
	s.mu.Lock()
	w := s.notify
	s.notify, s.watching, s.nudge, s.followed = nil, false, nil, nil
	s.notifyFailed, s.retryNotify, s.rewatch, s.unsupported = false, time.Time{}, false, false
	s.mu.Unlock()
	if w != nil {
		_ = w.Close() // nothing is followed any more
	}
	s.noteMu.Lock()
	s.noted, s.noteLost = 0, nil
	s.noteMu.Unlock()
}

// dataNotified: the data folder's files are followed by notifications.
func (s *Source) dataNotified() bool {
	return s.notify != nil && s.followed[s.data.dir]
}

// folderNotified: a bot's folder (or, while it does not exist, its parent)
// is followed by notifications.
func (s *Source) folderNotified(dir string) bool {
	if s.notify == nil {
		return false
	}
	return s.followed[dir] || (!isFolder(dir) && s.followed[filepath.Dir(dir)])
}

// takeNotes takes in what the notifications told since the last time: the
// parts whose files changed become pending, to be read once the change
// settled. When the notifications failed, the files are looked at instead
// from now on, and everything counts as changed (something may have been
// missed).
func (s *Source) takeNotes(now time.Time) {
	s.noteMu.Lock()
	bits, lost := s.noted, s.noteLost
	s.noted, s.noteLost = 0, nil
	s.noteMu.Unlock()
	if lost != nil && s.notify != nil {
		s.closeNotify()
		s.notifyFailed, s.retryNotify = true, time.Time{}
		bits = noteStatus | noteInbox | noteSchedule | noteFiles
	}
	if bits&noteRewatch != 0 {
		s.rewatch = true
	}
	if bits&(noteStatus|noteInbox|noteSchedule) != 0 {
		s.data.poll() // keeps found (and the sizes and times for a fallback) current
	}
	for _, l := range []lane{laneStatus, laneInbox} {
		if bits&partBit(lanePart[l]) == 0 {
			continue
		}
		if !s.pend[lanePart[l]] {
			s.lane[l].settle = now.Add(Settle)
		}
		s.pend[lanePart[l]] = true
	}
	if bits&noteSchedule != 0 {
		if !s.pend[partSchedule] {
			s.scheduleSettle = now.Add(Settle)
		}
		s.pend[partSchedule] = true
	}
	if bits&noteFiles != 0 {
		if !s.pend[partFiles] {
			s.filesSettle = now.Add(Settle)
		}
		s.pend[partFiles] = true
	}
}

// lookAtFiles takes in the changes of the followed files (from the
// notifications, or by looking at them where there are none) and, every
// LookEvery, of the bots' folders that no notification follows.
func (s *Source) lookAtFiles(now time.Time) {
	s.takeNotes(now)
	if s.watching && (s.rewatch || !sameSet(s.watchedFolders, folderSet(s.folders))) {
		// A followed folder went away, a missing one appeared, or the
		// configured bots changed: follow what is there now.
		s.closeNotify()
		s.startNotify()
		s.pend[partFiles] = true
	}
	if s.pollNeeded() {
		for part := range s.data.poll() {
			s.pend[part] = true
		}
	}
	s.retryNotifications(now)
	s.lookAtFolders(now)
}

// retryNotifications tries the notifications again, notifyRetry after they
// failed.
func (s *Source) retryNotifications(now time.Time) {
	if !s.watching || !s.notifyFailed || s.unsupported {
		return
	}
	switch {
	case s.retryNotify.IsZero():
		s.retryNotify = now.Add(notifyRetry)
	case !now.Before(s.retryNotify):
		s.closeNotify()
		s.startNotify()
		if s.notifyFailed {
			s.retryNotify = now.Add(notifyRetry)
		}
	}
}

// lookAtFolders looks, every lookEvery, at the bots' folders that no
// notification follows.
func (s *Source) lookAtFolders(now time.Time) {
	if now.Before(s.nextLook) {
		return
	}
	s.nextLook = now.Add(lookEvery)
	for _, w := range s.folders {
		if !s.folderNotified(w.dir) && w.pending() {
			s.pend[partFiles] = true
			return
		}
	}
}

// pollNeeded: the data files or a profile's files are followed by no
// notification, so their sizes and times are looked at every
// fallbackEvery.
func (s *Source) pollNeeded() bool {
	if !s.dataNotified() {
		return true
	}
	for _, dir := range s.data.profileDirs {
		if !s.followed[dir] {
			return true
		}
	}
	return false
}

// lookNeeded: some bot folder is followed by no notification, so it is
// looked at every LookEvery.
func (s *Source) lookNeeded() bool {
	for _, w := range s.folders {
		if !s.folderNotified(w.dir) {
			return true
		}
	}
	return false
}

func sameSet(a, b map[string]bool) bool {
	if len(a) != len(b) {
		return false
	}
	for k := range a {
		if !b[k] {
			return false
		}
	}
	return true
}

// WatchHealth implements source.WatchReporter: whether everything this
// source reads is followed with change notifications right now, and, in
// plain words, what is looked at on a timer instead.
func (s *Source) WatchHealth() (notified bool, polled []string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.watching {
		return false, nil
	}
	switch {
	case !s.data.found:
		return false, []string{"Orca's data files were not found, so everything is read every " + seconds(ReadEvery)}
	case s.unsupported:
		return false, []string{"everything: this system has no file-change notifications (looked at every " + seconds(fallbackEvery) + ")"}
	}
	if !s.dataNotified() {
		polled = append(polled, "Orca's sessions and mail (looked at every "+seconds(fallbackEvery)+")")
	}
	profiles := s.data.profileDirs
	followedProfiles := 0
	for _, dir := range profiles {
		if s.notify != nil && s.followed[dir] {
			followedProfiles++
		}
	}
	switch {
	case len(profiles) == 0:
		polled = append(polled, "Orca's scheduled jobs (no profile data found; read every "+seconds(s.slowEvery(automationsEvery))+")")
	case followedProfiles < len(profiles):
		polled = append(polled, "Orca's scheduled jobs (looked at every "+seconds(fallbackEvery)+")")
	}
	var bots []string
	for id, w := range s.folders {
		if !s.folderNotified(w.dir) {
			name := s.botNames[id]
			if name == "" {
				name = id
			}
			bots = append(bots, name)
		}
	}
	if len(bots) > 0 {
		sort.Strings(bots)
		what := "the folder of " + bots[0]
		if len(bots) > 1 {
			what = "the folders of " + strings.Join(bots[:len(bots)-1], ", ") + " and " + bots[len(bots)-1]
		}
		polled = append(polled, what+" (looked at every "+seconds(lookEvery)+")")
	}
	return len(polled) == 0, polled
}

func seconds(d time.Duration) string {
	if d < time.Second {
		return fmt.Sprintf("%.2g s", d.Seconds())
	}
	if d >= time.Minute && d%time.Minute == 0 {
		return fmt.Sprintf("%d min", int(d/time.Minute))
	}
	return fmt.Sprintf("%g s", d.Seconds())
}

// dataWatch follows the sizes and times of the data files and of the
// profile files.
type dataWatch struct {
	dir         string
	profileDirs []string         // Orca's profile folders (see findProfiles)
	seen        map[string]stamp // by path
	found       bool             // at least one of the data files existed at the last poll
	init        bool
}

func newDataWatch(dir string) *dataWatch {
	return &dataWatch{dir: dir, seen: map[string]stamp{}}
}

// findProfiles looks up Orca's profile folders (only their names); it is
// done when the watch starts.
func (w *dataWatch) findProfiles() {
	w.profileDirs = nil
	if w.dir == "" {
		return
	}
	base := filepath.Join(w.dir, profilesDir)
	ents, err := os.ReadDir(base)
	if err != nil {
		return
	}
	for _, e := range ents {
		if e.IsDir() && !strings.HasPrefix(e.Name(), ".") {
			w.profileDirs = append(w.profileDirs, filepath.Join(base, e.Name()))
		}
	}
}

// statWatched looks at one of the followed files: size and time only. It
// refuses any other name and anything that is not a regular file.
func statWatched(dir, name string, allowed map[string]string) (stamp, error) {
	if _, ok := allowed[name]; !ok || redact.IsSecretFile(name) || dir == "" {
		return stamp{}, fmt.Errorf("refused to look at %q", name)
	}
	fi, err := os.Lstat(filepath.Join(dir, name))
	if err != nil {
		return stamp{}, err
	}
	if !fi.Mode().IsRegular() {
		return stamp{}, fmt.Errorf("%s is not a regular file", name)
	}
	return stamp{exists: true, size: fi.Size(), mod: fi.ModTime()}, nil
}

// poll returns the parts whose files changed since the previous poll (by
// size and time). The first poll only takes a baseline; so does the first
// look at a profile folder that appeared later.
func (w *dataWatch) poll() map[string]bool {
	changed := map[string]bool{}
	found := false
	look := func(dir, name, part string, allowed map[string]string) {
		cur, err := statWatched(dir, name, allowed)
		if err != nil {
			cur = stamp{}
		}
		path := filepath.Join(dir, name)
		prev, known := w.seen[path]
		if w.init && known && !cur.same(prev) {
			changed[part] = true
		}
		w.seen[path] = cur
	}
	for name, part := range dataFiles {
		look(w.dir, name, part, dataFiles)
		if w.seen[filepath.Join(w.dir, name)].exists {
			found = true
		}
	}
	for _, dir := range w.profileDirs {
		for name, part := range profileFiles {
			look(dir, name, part, profileFiles)
		}
	}
	w.found = found
	w.init = true
	return changed
}
