//go:build !drive

package main

import (
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"agentmonitor/app/internal/menu"
	"agentmonitor/app/internal/navigation"
	"agentmonitor/app/internal/page"
	"agentmonitor/app/internal/window"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/apptest"
)

func TestMain(m *testing.M) { os.Exit(apptest.Run(m)) }

// served is a handler whose server has the theme.
func served(t *testing.T, theme string, asked ...*atomic.Int32) *page.Handler {
	t.Helper()
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		for _, n := range asked {
			n.Add(1)
		}
		fmt.Fprint(w, `{"app":{"name":"agent-monitor","ui":{"theme":"`+theme+`"}}}`)
	}))
	t.Cleanup(up.Close)
	u, err := url.Parse(up.URL)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(u.Port())
	if err != nil {
		t.Fatal(err)
	}
	return page.New(port, false)
}

// recorded is a build that only notes what it is asked to do.
func recorded(shown *[]*mygo.Window, refused *int) *build {
	return &build{
		places: &window.Store{},
		themes: &window.Store{},
		open:   func(string) error { return nil },
		show:   func(w *mygo.Window) { *shown = append(*shown, w) },
		refuse: func() { *refused++ },
	}
}

// What the shipped app connects (hook_darwin.go): the browser, the window's memory,
// one running app and the way to the front.
func TestTheShippedAppIsWired(t *testing.T) {
	apptest.Reset()
	home := t.TempDir()
	t.Setenv("HOME", home)
	b := prepare(page.New(1, false))
	if name, alone := identity(); name != "" || !alone {
		t.Errorf("the app is %q, alone %v", name, alone)
	}
	if b.options != nil || b.made != nil {
		t.Errorf("%+v", b)
	}
	if areas := b.areas(nil); len(areas) == 0 || areas[0].Width == 0 {
		t.Errorf("no screen to fill: %+v", areas)
	}
	config, err := os.UserConfigDir()
	if err != nil {
		t.Fatal(err)
	}
	want := filepath.Join(config, "Argus", "window.json")
	if s, ok := b.places.(*window.Store); !ok || s.Path != want {
		t.Errorf("the window is kept in %+v", b.places)
	}
	if err := b.open("https://example.invalid/"); err != nil {
		t.Fatal(err)
	}
	if got := apptest.OpenedURLs(); !slices.Equal(got, []string{"https://example.invalid/"}) {
		t.Errorf("the browser got %q", got)
	}
}

func TestTheWindowIsMadeAndShownAgainAtASecondStart(t *testing.T) {
	apptest.Reset()
	var (
		shown   []*mygo.Window
		refused int
		made    []*mygo.Window
	)
	b := recorded(&shown, &refused)
	b.options = func(o *mygo.WindowOptions) { o.Title = "changed" }
	b.made = func(w *mygo.Window) { made = append(made, w) }
	a := &app{build: b, handler: served(t, "light")}
	a.secondStart(nil, "") // before there is a window
	if len(shown) != 0 {
		t.Fatalf("shown %d times with no window", len(shown))
	}
	a.start()
	for end := time.Now().Add(10 * time.Second); a.window.Load() == nil && time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
	}
	w := a.window.Load()
	if w == nil || refused != 0 || !slices.Equal(apptest.Windows(), []*mygo.Window{w}) || !slices.Equal(made, []*mygo.Window{w}) {
		t.Fatalf("window %v, refused %d, made %v", w, refused, made)
	}
	defer w.Destroy()
	if got := w.Page().URL(); got != page.Origin+"/" {
		t.Errorf("loads %q", got)
	}
	if got := w.Title(); got != "changed" {
		t.Errorf("title %q", got)
	}
	before := len(shown)
	a.secondStart(nil, "")
	if len(shown) != before+1 || shown[before] != w {
		t.Errorf("a second start showed %v", shown[before:])
	}
}

// The bar's double-click reaches the window, and what is kept for the next
// start is the window as it was before. A download goes to the Downloads folder
// MyGo names, and the window can be given its line.
func TestTheWindowFillsAndIsKeptAsItWas(t *testing.T) {
	apptest.Reset()
	var (
		shown   []*mygo.Window
		refused int
		kept    = &window.Store{Path: filepath.Join(t.TempDir(), "window.json")}
		screen  = mygo.Rectangle{X: 0, Y: 25, Width: 1900, Height: 1000}
	)
	b := recorded(&shown, &refused)
	b.places = kept
	b.areas = func(*mygo.Window) []mygo.Rectangle { return []mygo.Rectangle{screen} }
	a := &app{build: b, handler: served(t, "light")}
	a.start()
	for end := time.Now().Add(10 * time.Second); a.window.Load() == nil && time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
	}
	w := a.window.Load()
	if w == nil {
		t.Fatal("no window")
	}
	downloads := t.TempDir()
	t.Cleanup(func() { mygo.App.SetPath(mygo.PathDownloads, "") })
	mygo.App.SetPath(mygo.PathDownloads, downloads)
	toWindow := a.handler.Say
	if toWindow == nil {
		t.Fatal("nothing is said in the window")
	}
	var said []string
	a.handler.Say = func(text string) {
		said = append(said, text)
		toWindow(text)
	}
	(&page.Downloads{Handler: a.handler}).Save(page.Origin + "/api/web.log")
	if data, err := os.ReadFile(filepath.Join(downloads, "web.log")); err != nil || len(data) == 0 {
		t.Errorf("saved %q: %v", data, err)
	}
	if want := []string{"Saved web.log to " + filepath.Base(downloads)}; !slices.Equal(said, want) {
		t.Errorf("said %q, want %q", said, want)
	}
	before := w.Bounds()
	(&page.Filling{Handler: a.handler}).Toggle()
	if got := w.Bounds(); got != screen {
		t.Errorf("filled to %+v", got)
	}
	w.Close()
	want := mygo.WindowState{X: before.X, Y: before.Y, Width: before.Width, Height: before.Height}
	var got mygo.WindowState
	for end := time.Now().Add(10 * time.Second); got != want && time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		states, err := kept.LoadWindowStates()
		if err != nil {
			t.Fatal(err)
		}
		for _, st := range states {
			got = st
		}
	}
	if got != want {
		t.Errorf("kept %+v, want %+v", got, want)
	}
}

// The window opens in the colour of the theme last known without asking the
// server; the server's answer, when the page gets it, is kept for the next
// start.
func TestTheWindowOpensWithoutAskingTheServer(t *testing.T) {
	for name, c := range map[string]struct{ kept, background, answer, then string }{
		"never heard":   {"", "light-dark(#f3f4f6, #0a0a0a)", "", "dark"},
		"light before":  {"light", "#f3f4f6", "system", "system"},
		"system before": {"system", "light-dark(#f3f4f6, #0a0a0a)", "light", "light"},
	} {
		apptest.Reset()
		var (
			shown   []*mygo.Window
			refused int
			asked   atomic.Int32
			got     string
		)
		handler := served(t, c.answer, &asked)
		themes := &window.Store{Path: filepath.Join(t.TempDir(), "window.json")}
		themes.SetTheme(c.kept)
		b := recorded(&shown, &refused)
		b.themes = themes
		b.options = func(o *mygo.WindowOptions) { got = o.BackgroundColor }
		a := &app{build: b, handler: handler}
		a.start()
		for end := time.Now().Add(10 * time.Second); a.window.Load() == nil && time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		}
		w := a.window.Load()
		if w == nil {
			t.Fatalf("%s: no window", name)
		}
		if got != c.background || asked.Load() != 0 {
			t.Errorf("%s: background %q, asked %d times", name, got, asked.Load())
		}
		a.handler.Theme(t.Context()) // as serving the page asks it
		var kept string
		mygo.RunOnMain(func() { kept = themes.Theme() })
		if kept != c.then {
			t.Errorf("%s: kept %q, want %q", name, kept, c.then)
		}
		w.Destroy()
	}
}

// toldThemes tells of each theme it is given to keep.
type toldThemes struct{ set chan string }

func (toldThemes) Theme() string           { return "" }
func (t toldThemes) SetTheme(theme string) { t.set <- theme }

// The theme's file is not written on the main thread: it is kept while that
// thread is busy.
func TestTheThemeIsKeptWhileTheMainThreadIsBusy(t *testing.T) {
	apptest.Reset()
	w := mygo.NewWindow(window.Options(""))
	defer w.Destroy()
	themes := toldThemes{make(chan string, 1)}
	a := &app{build: &build{themes: themes}, handler: page.New(0, false)}
	a.connect(w)
	held, release, told := make(chan struct{}), make(chan struct{}), make(chan struct{})
	go mygo.RunOnMain(func() {
		close(held)
		<-release
	})
	<-held
	go func() {
		a.handler.Themed("light")
		close(told)
	}()
	select {
	case got := <-themes.set:
		if got != "light" {
			t.Errorf("kept %q", got)
		}
	case <-time.After(10 * time.Second):
		t.Error("the theme waits for the main thread")
	}
	close(release)
	<-told
}

// watched is the window's page, noting what the navigation rule puts on it.
type watched struct {
	*mygo.Page
	navigate func(*mygo.NavigateEvent)
	window   func(mygo.WindowOpenRequest) *mygo.WindowOptions
	download func(*mygo.DownloadEvent)
}

func (p *watched) OnWillNavigate(fn func(*mygo.NavigateEvent)) func() {
	p.navigate = fn
	return p.Page.OnWillNavigate(fn)
}

func (p *watched) SetWindowOpenHandler(fn func(mygo.WindowOpenRequest) *mygo.WindowOptions) {
	p.window = fn
	p.Page.SetWindowOpenHandler(fn)
}

func (p *watched) OnWillDownload(fn func(*mygo.DownloadEvent)) func() {
	p.download = fn
	return p.Page.OnWillDownload(fn)
}

// The window's own page gets the rule that keeps it there, with the app's way
// to the browser.
func TestTheNavigationRuleIsOnTheWindow(t *testing.T) {
	apptest.Reset()
	var (
		shown   []*mygo.Window
		refused int
		guarded = &watched{}
		of      *mygo.Window
		opened  = make(chan string, 4)
	)
	b := recorded(&shown, &refused)
	b.open = func(address string) error { opened <- address; return nil }
	b.page = func(w *mygo.Window) navigation.Page {
		of, guarded.Page = w, w.Page()
		return guarded
	}
	a := &app{build: b, handler: served(t, "light")}
	a.start()
	for end := time.Now().Add(10 * time.Second); a.window.Load() == nil && time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
	}
	w := a.window.Load()
	if w == nil || of != w || guarded.navigate == nil || guarded.window == nil || guarded.download == nil {
		t.Fatalf("the rule is not on the window: %v %v", w, of)
	}
	defer w.Destroy()
	own := &mygo.NavigateEvent{URL: page.Origin + "/"}
	guarded.navigate(own)
	away := &mygo.NavigateEvent{URL: "https://example.invalid/", UserInitiated: true}
	guarded.navigate(away)
	if own.DefaultPrevented() || !away.DefaultPrevented() {
		t.Errorf("own prevented %v, away prevented %v", own.DefaultPrevented(), away.DefaultPrevented())
	}
	select {
	case got := <-opened:
		if got != away.URL {
			t.Errorf("the browser got %q", got)
		}
	case <-time.After(10 * time.Second):
		t.Error("the browser got nothing")
	}
}

func TestNoWindowWhenThePageCannotBeServed(t *testing.T) {
	apptest.Reset()
	var (
		shown   []*mygo.Window
		refused int
	)
	a := &app{build: recorded(&shown, &refused), handler: page.New(1, false)}
	a.openWindow(errors.New("not served"))
	if refused != 1 || len(apptest.Windows()) != 0 || a.window.Load() != nil {
		t.Errorf("refused %d, windows %d", refused, len(apptest.Windows()))
	}
}

func TestTheRefusalSaysWhyAndQuits(t *testing.T) {
	apptest.Reset()
	apptest.AnswerMessage(mygo.MessageResult{})
	quit := 0
	refuseToRun(func() { quit++ })
	dialogs := apptest.Dialogs()
	if quit != 1 || len(dialogs) != 1 {
		t.Fatalf("quit %d times, %d dialogs", quit, len(dialogs))
	}
}

func TestALinkThatCannotBeOpenedIsSaid(t *testing.T) {
	handler := page.New(1, false)
	said := make(chan string, 1)
	handler.Say = func(text string) { said <- text }
	a := &app{handler: handler, build: &build{open: func(string) error { return errors.New("no browser") }}}
	a.openLink("https://example.invalid/")
	select {
	case got := <-said:
		if got != page.NotOpened {
			t.Errorf("said %q", got)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("nothing was said")
	}
}

// The menus are the app's from its start, and an item that acts on the page
// shows the window first. Closing hides it (internal/menu, internal/comeback).
func TestTheMenusAndClosingAreWired(t *testing.T) {
	apptest.Reset()
	var (
		shown   []*mygo.Window
		refused int
	)
	places := &window.Store{Path: filepath.Join(t.TempDir(), "window.json")}
	b := recorded(&shown, &refused)
	b.places = places
	a := &app{build: b, handler: served(t, "light")}
	if page := a.front(); page != nil {
		t.Fatalf("a page with no window: %v", page)
	}
	a.start()
	for end := time.Now().Add(10 * time.Second); a.window.Load() == nil && time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
	}
	w := a.window.Load()
	if w == nil {
		t.Fatal("no window")
	}
	defer w.Destroy()
	var menus []string
	for _, item := range mygo.App.Menu().Items() {
		menus = append(menus, string(item.Role))
	}
	if want := []string{"appMenu", "fileMenu", "editMenu", "viewMenu", "windowMenu"}; !slices.Equal(menus, want) {
		t.Errorf("menus %q", menus)
	}
	before := len(shown)
	if page := a.front(); page != (menuPage{w.Page(), w}) || len(shown) != before+1 || shown[before] != w {
		t.Errorf("page %v, shown %v", page, shown[before:])
	}
	if err := a.front().Tell(menu.Back); err != nil {
		t.Errorf("the page was not told: %v", err)
	}
	w.Close()
	if w.IsDestroyed() || w.IsVisible() {
		t.Errorf("closing: destroyed %v, visible %v", w.IsDestroyed(), w.IsVisible())
	}
	if states, err := places.LoadWindowStates(); err != nil || len(states) != 1 {
		t.Errorf("the place was not kept: %v %v", states, err)
	}
}

// quitsEnv marks the run of the tests in which the app is quit: that ends the
// app for the tests after it, so it has a process of its own.
const quitsEnv = "APP_TEST_QUITS"

// again runs this test alone in a process of its own, with env added.
func again(t *testing.T, env ...string) {
	t.Helper()
	program, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	alone := exec.Command(program, "-test.run=^"+t.Name()+"$", "-test.v", "-test.timeout=1m")
	alone.Env = append(os.Environ(), env...)
	if out, err := alone.CombinedOutput(); err != nil || !strings.Contains(string(out), "--- PASS: "+t.Name()) {
		t.Fatalf("%v\n%s", err, out)
	}
}

// halfServed serves the start of a download and holds the rest back until the
// request or the test ends. It returns its port.
func halfServed(t *testing.T) int {
	t.Helper()
	stop := make(chan struct{})
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/web.log" {
			http.NotFound(w, r)
			return
		}
		fmt.Fprint(w, "the first half")
		w.(http.Flusher).Flush()
		select {
		case <-r.Context().Done():
		case <-stop:
		}
	}))
	t.Cleanup(up.Close)
	t.Cleanup(func() { close(stop) }) // before the server waits for its requests
	u, err := url.Parse(up.URL)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(u.Port())
	if err != nil {
		t.Fatal(err)
	}
	return port
}

// Quitting the app gives the downloads under way up, and what they wrote is
// gone by the time the process may end.
func TestQuittingTheAppEndsTheDownloads(t *testing.T) {
	if os.Getenv(quitsEnv) == "" {
		again(t, quitsEnv+"=1")
		return
	}
	port := halfServed(t)
	var (
		shown   []*mygo.Window
		refused int
	)
	a := &app{build: recorded(&shown, &refused), handler: page.New(port, false)}
	a.start()
	for end := time.Now().Add(10 * time.Second); a.window.Load() == nil && time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
	}
	if a.window.Load() == nil {
		t.Fatal("no window")
	}
	dir := t.TempDir()
	mygo.App.SetPath(mygo.PathDownloads, dir)
	written := func() (names []string) {
		entries, err := os.ReadDir(dir)
		if err != nil {
			t.Error(err)
		}
		for _, e := range entries {
			names = append(names, e.Name())
		}
		return names
	}
	// Asked after the app's own, so this is what it has left by then.
	left := make(chan []string, 1)
	mygo.App.OnQuit(func() { left <- written() })
	go (&page.Downloads{Handler: a.handler}).Save(page.Origin + "/api/web.log")
	for end := time.Now().Add(10 * time.Second); len(written()) == 0; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("nothing was written")
		}
	}
	mygo.App.Quit()
	select {
	case names := <-left:
		if len(names) != 0 {
			t.Errorf("the quit app left %q", names)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the app did not quit")
	}
}
