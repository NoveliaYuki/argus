package push

import (
	"os"
	"slices"
	"sync"
	"time"

	"agentmonitor/internal/filewatch"
)

// watch is one running watch of a Files, from Start to its stop. Start sets it
// up; from then on its state is the loop's alone, and stop's once the loop has
// ended. Only said and the channels are touched by the system's notices.
type watch struct {
	f      *Files
	emit   func(event string, v any)
	settle time.Duration
	budget *Budget

	quit, ended   chan struct{}
	notices, lost chan struct{}
	saidMu        sync.Mutex
	said          map[notice]bool // what the notices named since the last look

	// A notice up to here tells of nothing that is still to be told (one of an
	// earlier start is left over).
	heard   int64
	folders []filewatch.Folder
	// What was last told: a notice that leaves it as it is raises nothing.
	told seen
	now  seen // what is there, as far as was looked
	sig  seen // what is there of the polled

	fw      *filewatch.Watch
	held    int                // descriptors taken from the budget for fw
	polled  []filewatch.Folder // what is looked at by polling
	missing []string           // folders that were not there to be watched

	ticker *time.Ticker
	tick   <-chan time.Time
	timer  *time.Timer
	first  time.Time // of the burst that is waiting
	sent   time.Time // of the last event
	all    bool      // the next look takes everything, not what was named
}

func (f *Files) newWatch(emit func(event string, v any)) *watch {
	w := &watch{
		f: f, emit: emit, settle: f.Settle, budget: f.Budget,
		quit: make(chan struct{}), ended: make(chan struct{}),
		notices: make(chan struct{}, 1), lost: make(chan struct{}, 1),
		said: map[notice]bool{},
	}
	if w.settle <= 0 {
		w.settle = Settle
	}
	if w.budget == nil {
		w.budget = shared
	}
	w.heard = f.noticed.Load()
	w.folders = f.folders()
	// Read before the watch opens, so a later change differs from it.
	w.told = lookAt(w.folders)
	w.now = w.told.clone()
	return w
}

// start opens the watch and runs its loop until stop.
func (w *watch) start() (stop func()) {
	w.open()
	// A write between the look and the watch raises no notice: look again.
	gap := !lookAt(w.folders).equal(w.told)
	// Read before the loop starts: a change made right after start returns
	// must differ from it.
	w.sig = lookAt(w.polled)
	go w.run(gap)
	var once sync.Once
	return func() { once.Do(w.stop) }
}

// note takes one notice of the system.
func (w *watch) note(dir, name string) {
	w.saidMu.Lock()
	w.said[notice{dir, name}] = true
	w.saidMu.Unlock()
	w.f.stamp(time.Now())
	select {
	case w.notices <- struct{}{}:
	default:
	}
}

// lose is told when the notices end: everything is polled from then on.
func (w *watch) lose(error) {
	w.f.live.Store(false)
	select {
	case w.lost <- struct{}{}:
	default:
	}
}

func (w *watch) release() {
	if w.fw != nil {
		_ = w.fw.Close() // it is given up: a failure leaves nothing to do
	}
	w.budget.give(w.held)
	w.fw, w.held = nil, 0
}

// openOnce asks for notices of the folders, as far as the budget goes, and
// says what is left to be polled.
func (w *watch) openOnce() {
	f := w.f
	w.fw, w.held, w.polled, w.missing = nil, 0, w.folders, nil
	defer func() { f.polling.Store(len(w.polled) > 0) }()
	f.live.Store(false)
	f.covered.Store(len(w.folders) > 0)
	if len(w.folders) == 0 {
		return
	}
	first, old := newest(w.folders)
	kept, over, taken := w.budget.split(first)
	if len(over) > 0 {
		warnOnce("descriptors", "file watches: the limit of %d descriptors is reached; %d folder(s) are polled every %v instead", MaxDescriptors, len(over), f.pollEvery())
	}
	if len(kept) == 0 {
		return
	}
	nw, err := filewatch.OpenFolders(kept, w.note, w.lose)
	if err != nil {
		w.budget.give(taken)
		return
	}
	w.fw, w.held = nw, taken
	f.live.Store(len(nw.Skipped()) == 0 && len(over) == 0)
	w.polled = unnoticed(kept, over, old, nw.Skipped(), f.Replaced)
	for dir := range nw.Skipped() {
		if _, err := os.Stat(dir); err != nil {
			w.missing = append(w.missing, dir)
		}
	}
}

// open opens the watch. A folder made between the listing and the watch raises
// no notice of its own: list again, and open again while the folders differ (a
// tree that never rests is left to its notices after a few tries).
func (w *watch) open() {
	for try := 1; ; try++ {
		w.openOnce()
		if w.f.Source == nil || try == openTries {
			return
		}
		nf := listFolders(w.f.paths())
		if slices.EqualFunc(nf, w.folders, func(a, b filewatch.Folder) bool { return a.Dir == b.Dir }) {
			return
		}
		w.release()
		w.folders = nf
	}
}

// reopen opens the watch of another list, after release.
func (w *watch) reopen() {
	w.open()
	w.sig = lookAt(w.polled)
	w.startTick()
}

// startTick keeps the timer of the polling running only while something is to
// be looked at.
func (w *watch) startTick() {
	if len(w.polled) == 0 && w.ticker != nil {
		w.ticker.Stop()
		w.ticker, w.tick = nil, nil
	}
	if w.tick == nil && len(w.polled) > 0 {
		w.ticker = time.NewTicker(w.f.pollEvery())
		w.tick = w.ticker.C
	}
}

// arm sets when the waiting burst is looked at: after the settle time, at the
// latest maxWait after its first notice, and not within the floor of the last
// event.
func (w *watch) arm() {
	if w.first.IsZero() {
		w.first = time.Now()
	}
	w.timer.Reset(max(min(w.settle, time.Until(w.first.Add(maxWait))), time.Until(w.sent.Add(Floor)), 0))
}

// armAll arms a look at everything.
func (w *watch) armAll() {
	w.all = true
	w.arm()
}

// run is the loop of the watch, until stop. gap says that something changed
// while the watch was opening.
func (w *watch) run(gap bool) {
	defer close(w.ended)
	defer func() {
		if w.ticker != nil {
			w.ticker.Stop()
		}
	}()
	w.startTick()
	w.timer = time.NewTimer(time.Hour)
	w.timer.Stop()
	defer w.timer.Stop()
	if gap {
		w.armAll()
	}
	for {
		select {
		case <-w.quit:
			return
		case <-w.lost:
			w.pollAll()
		case <-w.notices:
			w.arm()
		case <-w.f.Again:
			w.asked()
		case <-w.tick:
			w.poll()
		case <-w.timer.C:
			w.settled()
		}
	}
}

func (w *watch) pollAll() {
	w.polled = w.folders
	w.f.polling.Store(true)
	w.sig = lookAt(w.polled)
	w.startTick()
	// What changed after the last notice and before this look has no notice
	// and will differ from no later look.
	if !w.sig.equal(w.told) {
		w.armAll()
	}
}

func (w *watch) poll() {
	if s := lookAt(w.polled); !s.equal(w.sig) {
		w.sig = s
		w.f.stamp(time.Now())
		w.armAll()
	}
}

// asked follows a Source that may give another list now.
func (w *watch) asked() {
	if !w.first.IsZero() || !lookAt(w.folders).equal(w.told) {
		w.armAll()
		return
	}
	// The list may differ because somebody asked, not because a file changed:
	// follow it, and tell nobody.
	nf := listFolders(w.f.paths())
	if key(nf) == key(w.folders) {
		return
	}
	w.release()
	w.folders = nf
	w.told = lookAt(w.folders) // before the watch, as at start
	w.now = w.told.clone()
	w.reopen()
	if !lookAt(w.folders).equal(w.told) {
		w.armAll()
	}
}

// settled looks at what the ended burst changed and tells of it.
func (w *watch) settled() {
	w.first = time.Time{}
	w.saidMu.Lock()
	names := w.said
	w.said = map[notice]bool{}
	w.saidMu.Unlock()
	before := w.heard
	w.heard = w.f.noticed.Load()
	newer := w.heard != before // read before the looks below
	relist, full := w.all, w.all
	if !full {
		relist, full = w.now.update(w.folders, names)
	}
	w.all = false
	// The list is read again first: a file that came with this change is
	// followed before the event tells anybody.
	if relist && w.relist() {
		full = true
	}
	if full {
		w.now = lookAt(w.folders)
	}
	if !w.now.equal(w.told) {
		w.tell(newer)
	}
}

// relist reads the list again and, when it is another now or a missing folder
// is there, opens the watch of it.
func (w *watch) relist() bool {
	nf := listFolders(w.f.paths())
	if key(nf) == key(w.folders) && !appeared(w.missing) {
		return false
	}
	w.release()
	w.folders = nf
	w.reopen()
	return true
}

// tell sends the event of a change. newer says that a notice came since the
// last one; without it the change counts from now.
func (w *watch) tell(newer bool) {
	f := w.f
	w.told, w.sent = w.now.clone(), time.Now()
	if !newer {
		f.stamp(w.sent)
		w.heard = f.noticed.Load()
	}
	if f.Before != nil {
		f.Before()
	}
	if f.Event != "" {
		w.emit(f.Event, nil)
	}
}

// stop ends the loop and gives everything back.
func (w *watch) stop() {
	close(w.quit)
	<-w.ended
	w.release()
	w.f.live.Store(false)
	w.f.covered.Store(false)
	w.f.polling.Store(false)
}
