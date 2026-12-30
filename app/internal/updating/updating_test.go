package updating

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/egoist/mygo"
)

// world is a feed, a clock and what the app was told.
type world struct {
	newest     string
	err        error
	installErr error
	back       string
	begun      string
	now        time.Time
	checks     atomic.Int32
	installed  []string
	relaunched int
	said       []string
	shown      []State
}

func (w *world) app() App {
	return App{
		Current: "0.1.0",
		Check: func(context.Context) (*Release, error) {
			w.checks.Add(1)
			if w.err != nil || w.newest == "" {
				return nil, w.err
			}
			version := w.newest
			return &Release{Version: version, Notes: "notes of " + version, Install: func(context.Context) error {
				w.installed = append(w.installed, version)
				return w.installErr
			}}, nil
		},
		RolledBack: func() string { back := w.back; w.back = ""; return back },
		Begin:      func(version string) { w.begun = version },
		Begun:      func() string { begun := w.begun; w.begun = ""; return begun },
		Relaunch:   func() { w.relaunched++ },
		Say:        func(s string) { w.said = append(w.said, s) },
		Show:       func(s State) { w.shown = append(w.shown, s) },
		Now:        func() time.Time { return w.now },
	}
}

func start() (*world, *Updater) {
	w := &world{now: time.Date(2030, 1, 1, 12, 0, 0, 0, time.UTC)}
	return w, New(w.app())
}

func title(t *testing.T, u *Updater, want string) {
	t.Helper()
	if got := u.State().Title; got != want {
		t.Errorf("the popup says %q, want %q", got, want)
	}
}

func TestANewerVersionTakesThePlaceOfTheOneOffered(t *testing.T) {
	w, u := start()
	u.Check(t.Context(), false)
	title(t, u, "")
	w.newest = "0.2.0"
	u.Check(t.Context(), false)
	title(t, u, "Argus 0.2.0 is ready")
	w.newest = "0.2.1"
	u.Check(t.Context(), false)
	title(t, u, "Argus 0.2.1 is ready")
	if s := w.shown[len(w.shown)-1]; s.Notes != "notes of 0.2.1" || !s.Offer {
		t.Errorf("the pages were told %+v", s)
	}
	// A release that was taken back is offered no more.
	w.newest = ""
	u.Check(t.Context(), false)
	title(t, u, "")
	if len(w.said) != 0 {
		t.Errorf("a check nobody asked for said %q", w.said)
	}
}

func TestLaterAsksAgainAfterADayOrAtOnceForANewerOne(t *testing.T) {
	w, u := start()
	w.newest = "0.2.0"
	u.Check(t.Context(), false)
	u.Later()
	title(t, u, "")
	w.now = w.now.Add(23 * time.Hour)
	u.Check(t.Context(), false)
	title(t, u, "")
	w.now = w.now.Add(time.Hour)
	u.Check(t.Context(), false)
	title(t, u, "Argus 0.2.0 is ready")
	u.Later()
	w.newest = "0.3.0"
	u.Check(t.Context(), false)
	title(t, u, "Argus 0.3.0 is ready")
	// At the next start nothing was put away.
	title(t, New(w.app()), "")
}

func TestTheMenuSaysWhatItFound(t *testing.T) {
	w, u := start()
	u.Check(t.Context(), true)
	w.err = errors.New("no answer")
	u.Check(t.Context(), true)
	u.Check(t.Context(), false)
	w.err = mygo.ErrUpdatesDisabled
	u.Check(t.Context(), true)
	want := []string{"Argus 0.1.0 is up to date", NotChecked, CannotUpdate}
	if !slices.Equal(w.said, want) {
		t.Errorf("said %q, want %q", w.said, want)
	}
	w.err, w.newest = nil, "0.2.0"
	u.Check(t.Context(), false)
	u.Later()
	u.Check(t.Context(), true)
	title(t, u, "Argus 0.2.0 is ready")
	// A feed that stops answering leaves the offer.
	w.err = errors.New("no answer")
	u.Check(t.Context(), false)
	title(t, u, "Argus 0.2.0 is ready")
}

func TestUpdateInstallsTheNewestThereIsAtThePress(t *testing.T) {
	w, u := start()
	u.Update(t.Context()) // nothing is offered
	w.newest = "0.2.0"
	u.Check(t.Context(), false)
	w.newest = "0.2.1"
	u.Update(t.Context())
	u.Update(t.Context()) // the app is quitting
	u.Check(t.Context(), true)
	u.Later()
	if !slices.Equal(w.installed, []string{"0.2.1"}) || w.relaunched != 1 {
		t.Errorf("installed %q, started again %d times", w.installed, w.relaunched)
	}
	if s := u.State(); !s.Busy || s.Title != "Argus 0.2.1 is ready" {
		t.Errorf("while it quits: %+v", s)
	}
}

func TestAnInstallThatFailsSaysSoAndLeavesTheApp(t *testing.T) {
	w, u := start()
	w.newest, w.installErr = "0.2.0", errors.New("not signed with the key")
	u.Check(t.Context(), false)
	u.Later()
	u.Check(t.Context(), true)
	u.Update(t.Context())
	if s := u.State(); s.Problem != NotInstalled || s.Busy || !s.Offer {
		t.Errorf("after the failure: %+v", s)
	}
	if w.relaunched != 0 {
		t.Error("the app was started again")
	}
	// The same version keeps the sentence, a newer one drops it.
	u.Check(t.Context(), false)
	if u.State().Problem == "" {
		t.Error("the sentence went away")
	}
	w.newest = "0.2.1"
	u.Check(t.Context(), false)
	if s := u.State(); s.Problem != "" {
		t.Errorf("for the newer one: %+v", s)
	}
}

// An answer without a manifest is nothing newer. It takes no offer back, and
// Update then installs the version offered; neither does a feed that does not
// answer.
func TestAnAnswerWithoutAManifestKeepsTheOffer(t *testing.T) {
	for name, answer := range map[string]error{
		"nothing released": fmt.Errorf("checking: %w", ErrUnreleased),
		"not checked":      errors.New("the monitor answers 404 Not Found"),
	} {
		w, u := start()
		w.newest = "0.2.0"
		u.Check(t.Context(), false)
		w.err = answer
		u.Check(t.Context(), false)
		title(t, u, "Argus 0.2.0 is ready")
		// The menu brings back what Later had put away, when the answer is
		// that there is nothing newer.
		u.Later()
		u.Check(t.Context(), true)
		if errors.Is(answer, ErrUnreleased) {
			title(t, u, "Argus 0.2.0 is ready")
			if len(w.said) != 0 {
				t.Errorf("%s: said %q beside the offer", name, w.said)
			}
		} else if !slices.Equal(w.said, []string{NotChecked}) {
			t.Errorf("%s: said %q", name, w.said)
		}
		w.now = w.now.Add(again)
		u.Update(t.Context())
		if !slices.Equal(w.installed, []string{"0.2.0"}) || w.relaunched != 1 {
			t.Errorf("%s: installed %q, started again %d times", name, w.installed, w.relaunched)
		}
	}
}

// With nothing offered, the menu says that the app is up to date.
func TestWithNothingReleasedTheAppIsUpToDate(t *testing.T) {
	w, u := start()
	w.err = ErrUnreleased
	u.Check(t.Context(), false)
	title(t, u, "")
	u.Check(t.Context(), true)
	title(t, u, "")
	if want := []string{"Argus 0.1.0 is up to date"}; !slices.Equal(w.said, want) {
		t.Errorf("said %q, want %q", w.said, want)
	}
}

func TestAVersionPutBackIsToldOnce(t *testing.T) {
	w, u := start()
	w.back = "0.3.0"
	ctx, stop := context.WithCancel(t.Context())
	stop()
	u.Run(ctx)
	s := u.State()
	if s.Note != "Argus 0.3.0 did not start, so Argus 0.1.0 was put back." || s.Title != "Argus 0.1.0 is back" || s.Offer {
		t.Errorf("after a version was put back: %+v", s)
	}
	u.Later()
	title(t, u, "")
}

func TestItLooksAtTheStartAndEveryHour(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		w, u := start()
		ctx, stop := context.WithCancel(t.Context())
		defer stop()
		go u.Run(ctx)
		synctest.Wait()
		if n := w.checks.Load(); n != 1 {
			t.Errorf("%d checks at the start", n)
		}
		time.Sleep(3*time.Hour + time.Minute)
		synctest.Wait()
		if n := w.checks.Load(); n != 4 {
			t.Errorf("%d checks after three hours", n)
		}
		stop()
		synctest.Wait()
	})
}

// held is a feed whose every answer the test gives, when it likes.
type held struct {
	asked   chan struct{}
	answers chan answer
}

type answer struct {
	version string
	err     error
}

// heldWorld is a world whose feed is held, with 0.2.0 offered.
func heldWorld(t *testing.T) (*world, *Updater, held) {
	t.Helper()
	w, _ := start()
	w.newest = "0.2.0"
	app := w.app()
	feed := app.Check
	h := held{asked: make(chan struct{}), answers: make(chan answer)}
	holding := false
	app.Check = func(ctx context.Context) (*Release, error) {
		if !holding {
			return feed(ctx)
		}
		h.asked <- struct{}{}
		a := <-h.answers
		w.newest, w.err = a.version, a.err
		return feed(ctx)
	}
	u := New(app)
	u.Check(t.Context(), false)
	holding = true
	return w, u, h
}

// Update is pressed while a check is under way: the check's answer is not the
// press's, and nothing crashes, whatever either says.
func TestUpdatePressedDuringACheck(t *testing.T) {
	none, down := answer{}, answer{err: errors.New("no answer")}
	for _, c := range []struct {
		name           string
		check, press   answer
		asked          bool
		installed, say []string
	}{
		{name: "the check finds nothing", check: none, press: answer{version: "0.2.0"}, installed: []string{"0.2.0"}},
		{name: "the check finds nothing, asked by the menu", check: none, asked: true, press: down, installed: []string{"0.2.0"}},
		{name: "the check finds a newer one", check: answer{version: "0.3.0"}, press: down, installed: []string{"0.2.0"}},
		{name: "the check fails, asked by the menu", check: down, asked: true, press: answer{version: "0.2.1"}, installed: []string{"0.2.1"}},
		{name: "the version was taken back", check: none, press: none, say: []string{"Argus 0.1.0 is up to date"}},
		{name: "an older one is left", check: none, press: answer{version: "0.1.5"}, installed: []string{"0.1.5"}},
	} {
		t.Run(c.name, func(t *testing.T) {
			w, u, feed := heldWorld(t)
			var checked, pressed sync.WaitGroup
			checked.Go(func() { u.Check(t.Context(), c.asked) })
			<-feed.asked
			pressed.Go(func() { u.Update(t.Context()) })
			// The press waits for the check: nothing but its flag shows it.
			for end := time.Now().Add(10 * time.Second); !u.State().Busy; time.Sleep(time.Millisecond) {
				if time.Now().After(end) {
					t.Fatal("the press was not taken")
				}
			}
			feed.answers <- c.check
			<-feed.asked
			checked.Wait()
			if s := u.State(); !s.Busy || s.Title != "Argus 0.2.0 is ready" {
				t.Errorf("after the check's answer: %+v", s)
			}
			feed.answers <- c.press
			pressed.Wait()
			if !slices.Equal(w.installed, c.installed) || !slices.Equal(w.said, c.say) {
				t.Errorf("installed %q, said %q", w.installed, w.said)
			}
			if c.installed == nil {
				title(t, u, "")
			}
		})
	}
}

// Many of both at once, for the race detector.
func TestChecksAndPressesTogether(t *testing.T) {
	var mu sync.Mutex
	n := 0
	u := New(App{
		Current: "0.1.0",
		Check: func(context.Context) (*Release, error) {
			mu.Lock()
			defer mu.Unlock()
			n++
			if n%3 == 0 {
				return nil, nil
			}
			return &Release{Version: "0.2.0", Install: func(context.Context) error { return errors.New("no") }}, nil
		},
		Begin: func(string) {}, Begun: func() string { return "" },
		Say: func(string) {}, Show: func(State) {}, Now: time.Now,
	})
	var all sync.WaitGroup
	for range 50 {
		all.Go(func() { u.Check(t.Context(), true) })
		all.Go(func() { u.Update(t.Context()) })
		all.Go(u.Later)
	}
	all.Wait()
}

func TestAnUpdateThatDidNotComeAboutIsSaidOnce(t *testing.T) {
	w, u := start()
	w.newest = "0.2.0"
	u.Check(t.Context(), false)
	u.Update(t.Context())
	if w.begun != "0.2.0" {
		t.Fatalf("noted %q before the app quits", w.begun)
	}
	// The next start is still 0.1.0: the swap did not happen.
	ctx, stop := context.WithCancel(t.Context())
	stop()
	next := New(w.app())
	next.Run(ctx)
	s := next.State()
	if s.Note != NotInstalled || s.Title != "Argus 0.2.0 is ready" || !s.Offer {
		t.Errorf("at the next start: %+v", s)
	}
	next.Later()
	title(t, next, "")
	third := New(w.app())
	third.Run(ctx)
	if s := third.State(); s.Note != "" {
		t.Errorf("said again: %+v", s)
	}
	// With nothing offered the sentence stands by itself.
	w.newest, w.begun = "", "0.3.0"
	alone := New(w.app())
	alone.Run(ctx)
	if s := alone.State(); s.Title != "Argus 0.3.0 was not installed" || s.Note != NotInstalled || s.Offer {
		t.Errorf("with nothing offered: %+v", s)
	}
}

func TestAnUpdateThatCameAboutOrWasToldIsNotSaid(t *testing.T) {
	ctx, stop := context.WithCancel(t.Context())
	stop()
	for name, c := range map[string]struct{ begun, back, note string }{
		"the version that runs":  {begun: "0.1.0"},
		"an older one":           {begun: "0.0.9"},
		"one that was put back":  {begun: "0.3.0", back: "0.3.0", note: "Argus 0.3.0 did not start, so Argus 0.1.0 was put back."},
		"nothing was ever begun": {},
	} {
		w, u := start()
		w.begun, w.back = c.begun, c.back
		u.Run(ctx)
		if s := u.State(); s.Note != c.note {
			t.Errorf("%s: %q", name, s.Note)
		}
	}
	// A failure that was said at once is not said again.
	w, u := start()
	w.newest, w.installErr = "0.2.0", errors.New("no")
	u.Check(t.Context(), false)
	u.Update(t.Context())
	if w.begun != "" {
		t.Errorf("still noted: %q", w.begun)
	}
}

func TestTheMarkIsKeptOnce(t *testing.T) {
	m := Mark(filepath.Join(t.TempDir(), "data", "update-begun"))
	if got := m.Take(); got != "" {
		t.Errorf("took %q from nothing", got)
	}
	m.Keep("0.2.0")
	if got, again := m.Take(), m.Take(); got != "0.2.0" || again != "" {
		t.Errorf("took %q, then %q", got, again)
	}
	// Without a place, or one that cannot be written or read, nothing is kept.
	Mark("").Keep("0.2.0")
	folder := Mark(t.TempDir())
	folder.Keep("0.2.0")
	if got := Mark("").Take() + folder.Take(); got != "" {
		t.Errorf("took %q", got)
	}
}
