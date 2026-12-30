package board

import (
	"context"
	"io"
	"log"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"agentmonitor/internal/filewatch"
)

// Kinds of board (Settings.Kind).
const (
	KindFolder = "folder"
	KindDemo   = "demo"
)

// Settings say which board to show; the program passes them at start and
// on every reload of the configuration.
type Settings struct {
	Kind    string // KindFolder, KindDemo or "" (no board)
	Dir     string // the board folder (KindFolder)
	Command string // the board tool ("" means watch-only)
	Bots    []BotRef
	// ReviewerRoles are the role words that count as the reviewer (default
	// "reviewer").
	ReviewerRoles []string
}

// How often a watched board is looked at besides the change
// notifications (a safety net for edits that no notification followed),
// and without notifications.
const (
	safetyNet = 5 * time.Second
	pollEvery = time.Second
	demoEvery = time.Second
)

// Service keeps the board current while a page is open. It reads nothing
// while nobody watches.
type Service struct {
	log *log.Logger
	now func() time.Time

	mu       sync.Mutex
	set      Settings
	sc       *scanner
	demo     *demoBoard
	view     View
	scanned  time.Time
	primed   bool
	watched  bool
	cancel   context.CancelFunc
	done     chan struct{}
	onChange func(Change)
	onCheck  func(changed bool)
	// runMu allows one action at a time (see Run).
	runMu sync.Mutex
	wake  chan struct{}
	// scanMu keeps one scan (and the reading of one card) at a time.
	scanMu sync.Mutex
	// pending are moves a scan found while nobody was told (a page's first
	// snapshot reads the board); the next announced scan delivers them.
	pending      []Move
	pendingQuiet bool
	// pendingActs and pendingReads are the writes and reads the same way:
	// only those of the last moments are announced.
	pendingActs  []Act
	pendingReads []Read
	// notified is whether file-change notifications are in use right now.
	notified bool
	watchKey string
}

// New makes a service. onChange is called (from the service's own
// goroutine, with no lock held) whenever a scan finds the board changed.
func New(l *log.Logger, now func() time.Time, onChange func(Change)) *Service {
	if l == nil {
		l = log.New(io.Discard, "", 0)
	}
	if now == nil {
		now = time.Now
	}
	return &Service{log: l, now: now, onChange: onChange, wake: make(chan struct{}, 1)}
}

// SetOnChange sets the function called when the board changed.
func (s *Service) SetOnChange(fn func(Change)) {
	s.mu.Lock()
	s.onChange = fn
	s.mu.Unlock()
}

// SetOnCheck sets the function called after every scan that read the
// board, with whether it found something new (the freshness table).
func (s *Service) SetOnCheck(fn func(changed bool)) {
	s.mu.Lock()
	s.onCheck = fn
	s.mu.Unlock()
}

// Configure applies new settings (at start and on every reload). A
// changed folder starts a new board; the next scan is a first one.
func (s *Service) Configure(set Settings) {
	s.mu.Lock()
	old := s.set
	s.set = set
	changedBoard := old.Kind != set.Kind || old.Dir != set.Dir
	if changedBoard {
		s.sc, s.demo, s.primed = nil, nil, false
		switch set.Kind {
		case KindFolder:
			s.sc = newScanner(set.Dir)
		case KindDemo:
			s.demo = newDemo(s.now())
		}
		s.view = s.emptyViewLocked()
		s.scanned = time.Time{}
	} else {
		// The same board: its bots or its command changed; the page's
		// cards are decorated again at the next scan.
		s.view.WatchOnly = set.Command == "" || set.Kind != KindFolder
		s.scanned = time.Time{}
	}
	watched := s.watched
	s.mu.Unlock()
	if watched {
		// The running loop takes the new settings at its next look (never
		// stopped here: Configure runs under the collector's lock, which
		// the loop's own change report may be waiting for). A board that
		// was none before gets its loop now.
		s.start()
		s.poke()
	}
}

func (s *Service) emptyViewLocked() View {
	return View{Kind: s.set.Kind, Name: nameOf(s.set), WatchOnly: s.set.Command == "" || s.set.Kind != KindFolder,
		Cards: []Card{}, Malformed: []Malformed{}}
}

func nameOf(set Settings) string {
	if set.Kind == KindDemo {
		return "demo"
	}
	if set.Dir == "" {
		return ""
	}
	return filepath.Base(set.Dir)
}

// Kind returns the kind of board in use ("" for none).
func (s *Service) Kind() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.set.Kind
}

// View returns the board as last scanned.
func (s *Service) View() View {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.viewLocked()
}

func (s *Service) viewLocked() View {
	v := s.view
	v.Kind = s.set.Kind
	v.Name = nameOf(s.set)
	v.WatchOnly = s.set.Command == "" || s.set.Kind != KindFolder
	if v.Cards == nil {
		v.Cards = []Card{}
	}
	if v.Malformed == nil {
		v.Malformed = []Malformed{}
	}
	return v
}

// Fresh makes sure the view is no older than a second while nobody
// watches (a page's first snapshot), and returns it. While watched the
// watch keeps it current.
func (s *Service) Fresh() View {
	s.mu.Lock()
	need := s.set.Kind != "" && !s.watched && s.now().Sub(s.scanned) > time.Second
	s.mu.Unlock()
	if need {
		s.scanNow(false)
	}
	return s.View()
}

// SetWatched starts or stops the watching: while a page is open the board
// is followed with file-change notifications (and a slow safety net);
// with none, nothing runs.
func (s *Service) SetWatched(on bool) {
	s.mu.Lock()
	if s.watched == on {
		s.mu.Unlock()
		return
	}
	s.watched = on
	s.mu.Unlock()
	if on {
		s.start()
	} else {
		s.stop()
	}
}

func (s *Service) poke() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (s *Service) start() {
	s.mu.Lock()
	if s.cancel != nil || s.set.Kind == "" {
		s.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.cancel = cancel
	s.done = make(chan struct{})
	done := s.done
	s.mu.Unlock()
	go func() {
		defer close(done)
		s.loop(ctx)
	}()
}

func (s *Service) stop() {
	s.mu.Lock()
	cancel, done := s.cancel, s.done
	s.cancel, s.done = nil, nil
	s.mu.Unlock()
	if cancel != nil {
		cancel()
		<-done
	}
}

// loop scans at once, then whenever a notification comes, at the safety
// net's time, and (without notifications) every second.
func (s *Service) loop(ctx context.Context) {
	var w *filewatch.Watch
	defer func() {
		if w != nil {
			_ = w.Close() // a watch holds nothing that could be lost
		}
		s.mu.Lock()
		s.notified = false
		s.watchKey = "" // (a later loop opens its watch again)
		s.mu.Unlock()
	}()
	for {
		s.scanNow(true)
		w = s.rewatch(w)
		every := safetyNet
		s.mu.Lock()
		switch {
		case s.set.Kind == KindDemo:
			every = demoEvery
		case w == nil:
			every = pollEvery
		}
		s.mu.Unlock()
		t := time.NewTimer(every)
		select {
		case <-ctx.Done():
			t.Stop()
			return
		case <-s.wake:
			t.Stop()
		case <-t.C:
		}
	}
}

// rewatch (re)opens the notifications for the board's log and card files
// when the set of files changed. It returns the watch, or nil when there
// are no notifications (the loop then polls).
func (s *Service) rewatch(w *filewatch.Watch) *filewatch.Watch {
	s.mu.Lock()
	sc, kind := s.sc, s.set.Kind
	s.mu.Unlock()
	if kind != KindFolder || sc == nil {
		return nil
	}
	s.scanMu.Lock()
	folders, key := sc.watchSpec()
	s.scanMu.Unlock()
	s.mu.Lock()
	same := key == s.watchKey && (w != nil) == s.notified
	s.mu.Unlock()
	if same {
		return w
	}
	if w != nil {
		_ = w.Close() // a watch holds nothing that could be lost
	}
	nw, err := filewatch.OpenFolders(folders, func(string, string) { s.poke() }, func(error) {
		s.mu.Lock()
		s.notified = false
		s.watchKey = ""
		s.mu.Unlock()
		s.poke()
	})
	s.mu.Lock()
	s.watchKey = key
	s.notified = err == nil
	s.mu.Unlock()
	if err != nil {
		return nil
	}
	return nw
}

// watchSpec lists what to watch: the folder's log, and each project folder
// with the card files read (a card edited by hand is noticed too). It
// stays within a bounded number of files.
func (s *scanner) watchSpec() ([]filewatch.Folder, string) {
	byDir := map[string][]string{}
	n := 0
	for _, rel := range s.paths {
		dir, name := filepath.Split(rel)
		dir = strings.TrimSuffix(dir, "/")
		if n >= 400 {
			break
		}
		byDir[dir] = append(byDir[dir], name)
		n++
	}
	folders := []filewatch.Folder{{Dir: s.dir, Names: []string{EventsFile, ReadsFile}}}
	dirs := make([]string, 0, len(byDir))
	for d := range byDir {
		dirs = append(dirs, d)
	}
	sort.Strings(dirs)
	var key strings.Builder
	key.WriteString(s.dir)
	for _, d := range dirs {
		names := byDir[d]
		sort.Strings(names)
		folders = append(folders, filewatch.Folder{Dir: filepath.Join(s.dir, d), Names: names})
		key.WriteString("|" + d + ":" + strings.Join(names, ","))
	}
	return folders, key.String()
}

// looked is what one look at the board found.
type looked struct {
	view  View
	moves []Move
	acts  []Act
	reads []Read
}

// boardInUse is the board a look is taken of.
type boardInUse struct {
	set   Settings
	sc    *scanner
	demo  *demoBoard
	first bool // no look was taken of it yet
}

// scanNow looks at the board once and, when something changed, tells
// onChange (only when notify is set: a page's first snapshot reads the
// board without announcing it).
func (s *Service) scanNow(notify bool) {
	s.mu.Lock()
	b := boardInUse{set: s.set, sc: s.sc, demo: s.demo, first: !s.primed}
	s.mu.Unlock()
	if b.set.Kind == "" {
		return
	}
	found, ok := s.look(b)
	if !ok {
		return
	}
	// The first scan of a board turns the last days of moves into history
	// (quiet), the later ones are news.
	if b.first {
		found.moves = s.history(found.moves)
		found.acts, found.reads = nil, nil // (history: not announced)
	}
	s.publish(b, found, notify)
}

// look reads the board, one look at a time.
func (s *Service) look(b boardInUse) (found looked, ok bool) {
	s.scanMu.Lock()
	switch {
	case b.sc != nil:
		found = lookFolder(b.sc, b.set)
	case b.demo != nil:
		// The invented board's moves are not lines of the history: they would
		// be invented activity that keeps its "last change" always fresh.
		b.demo.roles = b.set.ReviewerRoles
		found.view, _ = b.demo.scan(s.now(), b.set.Bots)
		found.acts, found.reads = b.demo.takeActs()
	default:
		s.scanMu.Unlock()
		return found, false
	}
	s.scanMu.Unlock()
	found.view.Kind, found.view.Name = b.set.Kind, nameOf(b.set)
	found.view.WatchOnly = b.set.Command == "" || b.set.Kind != KindFolder
	return found, true
}

func lookFolder(sc *scanner, set Settings) looked {
	sc.roles = set.ReviewerRoles
	v, events := sc.scan(set.Bots)
	cards := map[string]Card{}
	for _, c := range v.Cards {
		cards[cardKey(c.ID)] = c
	}
	moves := sc.movesOf(events, cards, set.Bots)
	return looked{view: v, moves: moves, acts: actsOf(events, set.Bots), reads: sc.readReads(set.Bots)}
}

// history keeps the moves of the last days, the newest of them.
func (s *Service) history(moves []Move) []Move {
	cut := s.now().Add(-QuietDays * 24 * time.Hour)
	var keep []Move
	for _, m := range moves {
		if m.Time.After(cut) {
			keep = append(keep, m)
		}
	}
	if len(keep) > QuietMax {
		keep = keep[len(keep)-QuietMax:]
	}
	return keep
}

// publish keeps what a look found and tells of it: at once when notify is
// set, else with the next look that does.
func (s *Service) publish(b boardInUse, found looked, notify bool) {
	s.mu.Lock()
	if s.sc != b.sc || s.demo != b.demo {
		s.mu.Unlock() // another board was configured meanwhile
		return
	}
	news := Change{View: found.view, ViewChanged: b.first || found.view.Rev != s.view.Rev}
	changed := news.ViewChanged || len(found.moves) > 0 || len(found.acts) > 0 || len(found.reads) > 0
	s.keepLocked(b, found)
	cb, check := s.onChange, s.onCheck
	if notify {
		s.takeLocked(&news)
		changed = changed || len(news.Moves) > 0 || len(news.Acts) > 0 || len(news.Reads) > 0
	}
	s.mu.Unlock()
	if check != nil {
		check(changed)
	}
	if notify && changed && cb != nil {
		cb(s.asNews(news))
	}
}

// keepLocked makes a look the board as it is and queues what it found.
func (s *Service) keepLocked(b boardInUse, found looked) {
	s.view = found.view
	s.scanned = s.now()
	s.primed = true
	s.pending = append(s.pending, found.moves...)
	s.pendingQuiet = s.pendingQuiet || b.first
	s.pendingActs = append(s.pendingActs, found.acts...)
	s.pendingReads = append(s.pendingReads, found.reads...)
}

// takeLocked moves what is queued into a change.
func (s *Service) takeLocked(ch *Change) {
	ch.Moves, ch.Quiet = s.pending, s.pendingQuiet
	ch.Acts, ch.Reads = s.pendingActs, s.pendingReads
	s.pending, s.pendingQuiet, s.pendingActs, s.pendingReads = nil, false, nil, nil
}

// asNews is a change as it is told: only what happened a moment ago is
// announced.
func (s *Service) asNews(ch Change) Change {
	recent := s.now().Add(-StarWindow)
	ch.Acts = keepRecent(ch.Acts, recent, func(a Act) time.Time { return a.Time })
	ch.Reads = keepRecent(ch.Reads, recent, func(r Read) time.Time { return r.Time })
	ch.ViewChanged = ch.ViewChanged || len(ch.Moves) > 0
	return ch
}

// Notified says whether file-change notifications follow the board now.
func (s *Service) Notified() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.notified || s.set.Kind == KindDemo
}

// Command returns the board tool's path ("" when watch-only).
func (s *Service) Command() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.set.Kind != KindFolder {
		return ""
	}
	return s.set.Command
}

// Close stops the watching.
func (s *Service) Close() {
	s.mu.Lock()
	s.watched = false
	s.mu.Unlock()
	s.stop()
}

// StarWindow is how old a write or a read may be and still be announced
// (one that is older is history).
const StarWindow = 30 * time.Second

func keepRecent[T any](list []T, since time.Time, at func(T) time.Time) []T {
	var out []T
	for _, x := range list {
		if at(x).After(since) {
			out = append(out, x)
		}
	}
	return out
}

// Rescan reads the board now and tells of a change.
func (s *Service) Rescan() { s.scanNow(true) }
