// Package updating decides when the app looks for a newer version and what
// its one popup says about it. MyGo's updater finds, checks and installs
// the versions; the popup is drawn by the page (page/shell/update.js).
package updating

import (
	"context"
	"errors"
	"log"
	"sync"
	"time"

	"github.com/egoist/mygo"
)

const (
	// every is the time between two checks while the app runs.
	every = time.Hour
	// again is how long Later keeps a version's popup away.
	again = 24 * time.Hour
	// checking and installing bound a feed that does not answer.
	checking   = 30 * time.Second
	installing = 10 * time.Minute
)

// Name is what the popup and the lines call the app.
const Name = "Argus"

// The sentences about what did not work.
const (
	NotChecked   = Name + " could not check for updates"
	NotInstalled = "The update could not be installed, and " + Name + " is as it was."
	CannotUpdate = "This copy of " + Name + " cannot update itself"
)

// ErrUnreleased is Check's answer while there is no manifest to read, as
// before the first release: there is nothing newer, and no version offered
// is taken back.
var ErrUnreleased = errors.New("nothing was released")

// Release is a version newer than the running one.
type Release struct {
	Version string
	// Notes is what changed since the running version, in Markdown.
	Notes   string
	Install func(context.Context) error
}

// State is what the popup shows: nothing while Title is empty.
type State struct {
	Title string `json:"title"`
	// Note says that a version was put back, or did not come about.
	Note string `json:"note"`
	// Notes is the list of what changed.
	Notes string `json:"notes"`
	// Offer is set when there is a version to install.
	Offer bool `json:"offer"`
	// Busy is set while it is installed.
	Busy bool `json:"busy"`
	// Problem is the sentence about an install that failed.
	Problem string `json:"problem"`
}

// App is what the updater needs of the app around it.
type App struct {
	// Current is the running version.
	Current string
	// Check returns the newest version when it is newer than the running
	// one, else nil.
	Check func(context.Context) (*Release, error)
	// RolledBack returns the version that was put back, once.
	RolledBack func() string
	// Begin keeps the version about to be installed for the next start, and
	// Begun returns it, once: "" when there is none.
	Begin func(version string)
	Begun func() string
	// Relaunch starts the app again, as the version just installed.
	Relaunch func()
	// Say shows one short line.
	Say func(string)
	// Show tells the pages what the popup says now.
	Show func(State)
	// Now is the clock.
	Now func() time.Time
}

// Updater keeps the newest version offered, and one popup about it.
type Updater struct {
	app App

	// check is held while the feed is asked, so that answers are taken in
	// the order they were asked for.
	check sync.Mutex
	// show is held while the pages are told, so that the last they hear is
	// the newest.
	show sync.Mutex

	mu    sync.Mutex
	offer *Release
	// later is the version Later was pressed for, and laterAt when.
	later   string
	laterAt time.Time
	// back is the version that was put back, and failed the one an earlier
	// run began to install and did not: each still to be told of.
	back, failed string
	installing   bool
	problem      string
}

// New returns an updater that has looked at nothing yet.
func New(app App) *Updater { return &Updater{app: app} }

// Run looks at the start, then every hour, until ctx ends. A Mac that
// sleeps runs no such timer.
func (u *Updater) Run(ctx context.Context) {
	u.remember()
	u.Check(ctx, false)
	hourly := time.NewTicker(every)
	defer hourly.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-hourly.C:
			u.Check(ctx, false)
		}
	}
}

// remember takes what an earlier run left to be told: a version that was put
// back, or one it began to install that did not come about.
func (u *Updater) remember() {
	back, begun := u.app.RolledBack(), u.app.Begun()
	failed := ""
	if back == "" && begun != "" && mygo.CompareUpdateVersions(begun, u.app.Current) > 0 {
		failed = begun
	}
	if back == "" && failed == "" {
		return
	}
	u.mu.Lock()
	u.back, u.failed = back, failed
	u.mu.Unlock()
	u.tell()
}

// Check looks for a newer version. asked is the menu's "Check for
// Updates…": it shows a popup that Later had put away, and says so when
// there is nothing or the feed does not answer.
func (u *Updater) Check(ctx context.Context, asked bool) {
	u.check.Lock()
	defer u.check.Unlock()
	if u.busy() {
		return
	}
	release, err := u.ask(ctx)
	if errors.Is(err, ErrUnreleased) {
		release, err = u.offered(), nil
	}
	if err != nil {
		// An install pressed meanwhile has its own answer to give.
		if asked && !u.busy() {
			u.app.Say(sentence(err))
		}
		if !errors.Is(err, mygo.ErrUpdatesDisabled) {
			log.Printf("updates were not checked: %v", err)
		}
		return
	}
	if !u.take(release, asked) {
		return
	}
	if asked && release == nil {
		u.sayUpToDate()
	}
	u.tell()
}

func (u *Updater) busy() bool {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.installing
}

// offered is the version on offer.
func (u *Updater) offered() *Release {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.offer
}

// take puts a check's answer in the offer's place, unless Update was pressed
// while it was asked for: that one asks for itself, and what it installs
// stays in the popup.
func (u *Updater) take(release *Release, asked bool) bool {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.installing {
		return false
	}
	u.keep(release)
	if asked {
		u.later = ""
	}
	return true
}

func (u *Updater) sayUpToDate() { u.app.Say(Name + " " + u.app.Current + " is up to date") }

func sentence(err error) string {
	if errors.Is(err, mygo.ErrUpdatesDisabled) {
		return CannotUpdate
	}
	return NotChecked
}

func (u *Updater) ask(ctx context.Context) (*Release, error) {
	ctx, cancel := context.WithTimeout(ctx, checking)
	defer cancel()
	return u.app.Check(ctx)
}

// keep puts what the feed says now in the offer's place. u.mu is held.
func (u *Updater) keep(release *Release) {
	if release == nil || u.offer == nil || release.Version != u.offer.Version {
		u.problem = ""
	}
	u.offer = release
}

// Later puts the popup away: the version is offered again after a day, a
// newer one at once.
func (u *Updater) Later() {
	u.mu.Lock()
	if u.offer != nil && !u.installing {
		u.later, u.laterAt = u.offer.Version, u.now()
	}
	u.back, u.failed, u.problem = "", "", ""
	u.mu.Unlock()
	u.tell()
}

// Update installs the newest version there is now and starts the app again.
// It returns when that is done or has failed; a second press meanwhile does
// nothing.
func (u *Updater) Update(ctx context.Context) {
	release := u.press(ctx)
	if release == nil {
		return
	}
	install, cancel := context.WithTimeout(ctx, installing)
	defer cancel()
	// Kept until the next start, to tell of a version that did not come about.
	u.app.Begin(release.Version)
	if err := release.Install(install); err != nil {
		log.Printf("version %s was not installed: %v", release.Version, err)
		u.app.Begun()
		u.mu.Lock()
		u.installing, u.problem = false, NotInstalled
		// What failed is said, whatever Later had put away.
		u.later = ""
		u.mu.Unlock()
		u.tell()
		return
	}
	// It stays busy: the app is quitting.
	u.app.Relaunch()
}

// press marks the install as under way and returns what to install: nil when
// there is nothing, as when the version offered was taken back.
func (u *Updater) press(ctx context.Context) *Release {
	u.mu.Lock()
	offered := u.offer
	if u.installing || offered == nil {
		u.mu.Unlock()
		return nil
	}
	u.installing, u.failed, u.problem = true, "", ""
	u.mu.Unlock()
	u.tell()

	// A newer one may have come out while the popup was open. A feed that
	// does not answer leaves the one offered. A check under way ends first
	// (take).
	u.check.Lock()
	release, err := u.ask(ctx)
	u.mu.Lock()
	if err != nil {
		release = offered
	}
	u.offer = release
	u.installing = release != nil
	u.mu.Unlock()
	u.check.Unlock()
	if release == nil {
		u.sayUpToDate()
	}
	u.tell()
	return release
}

// State is what the popup shows now.
func (u *Updater) State() State {
	u.mu.Lock()
	defer u.mu.Unlock()
	var s State
	if u.back != "" {
		s.Note = Name + " " + u.back + " did not start, so " + Name + " " + u.app.Current + " was put back."
		s.Title = Name + " " + u.app.Current + " is back"
	}
	if u.failed != "" {
		s.Note = NotInstalled
		s.Title = Name + " " + u.failed + " was not installed"
	}
	if u.offer != nil && (u.installing || u.due()) {
		s.Title = Name + " " + u.offer.Version + " is ready"
		s.Notes, s.Offer, s.Busy, s.Problem = u.offer.Notes, true, u.installing, u.problem
	}
	return s
}

// due reports whether the offer is to be shown. u.mu is held.
func (u *Updater) due() bool {
	return u.later == "" || mygo.CompareUpdateVersions(u.offer.Version, u.later) > 0 || u.now().Sub(u.laterAt) >= again
}

// now is the clock's time without its monotonic reading, which stands still
// while the Mac sleeps: a day of Later is a day.
func (u *Updater) now() time.Time { return u.app.Now().Round(0) }

func (u *Updater) tell() {
	u.show.Lock()
	defer u.show.Unlock()
	u.app.Show(u.State())
}
