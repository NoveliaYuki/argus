//go:build !drive

package main

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"time"

	"agentmonitor/app/internal/page"
	"agentmonitor/app/internal/window"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/apptest"
)

// seen is a window of the fake desktop that notes what the wiring asks of it,
// and lets a test end its page, as the fake desktop cannot.
type seen struct {
	mygoWindow
	gone func(string)

	mu      sync.Mutex
	lines   []string
	colours []string
	icons   []mygo.BarStyle
}

func (s *seen) say(text string) error {
	s.mu.Lock()
	s.lines = append(s.lines, text)
	s.mu.Unlock()
	return s.mygoWindow.say(text)
}

func (s *seen) SetBackgroundColor(colour string) error {
	s.mu.Lock()
	s.colours = append(s.colours, colour)
	s.mu.Unlock()
	return s.mygoWindow.SetBackgroundColor(colour)
}

func (s *seen) setBarStyle(style mygo.BarStyle) {
	s.mu.Lock()
	s.icons = append(s.icons, style)
	s.mu.Unlock()
	s.mygoWindow.setBarStyle(style)
}

func (s *seen) onPageGone(fn func(string)) {
	s.gone = fn
	s.mygoWindow.onPageGone(fn)
}

// phoneApp is a phone's wiring with a window attached, each opened window in
// windows.
type phoneApp struct {
	handler *page.Handler
	themes  *window.Store
	windows []*seen
}

func newPhoneApp(t *testing.T) *phoneApp {
	t.Helper()
	apptest.Reset()
	a := &phoneApp{handler: page.NewPhone(0, false), themes: &window.Store{Path: filepath.Join(t.TempDir(), "window.json")}}
	var p *phone
	open := func() {
		w := &seen{mygoWindow: mygoWindow{mygo.NewWindow(mygo.WindowOptions{})}}
		t.Cleanup(w.Destroy)
		a.windows = append(a.windows, w)
		p.attach(w)
	}
	p = newPhone(a.handler, a.themes, open)
	open()
	return a
}

func TestThePhonesBarsTakeThePagesColours(t *testing.T) {
	a := newPhoneApp(t)
	bars := &page.Bars{Handler: a.handler}
	for _, c := range []struct {
		theme, colour string
		icons         mygo.BarStyle
	}{{"dark", "#22272e", mygo.BarStyleLight}, {"light", "#f6f8fa", mygo.BarStyleDark}} {
		bars.Paint(c.theme, c.colour)
		w := a.windows[0]
		w.mu.Lock()
		if !slices.Equal(w.colours[len(w.colours)-1:], []string{c.colour}) || !slices.Equal(w.icons[len(w.icons)-1:], []mygo.BarStyle{c.icons}) {
			t.Errorf("%s: colours %v, icons %v", c.theme, w.colours, w.icons)
		}
		w.mu.Unlock()
		if got := a.themes.Theme(); got != c.theme {
			t.Errorf("the theme kept is %q, want %q", got, c.theme)
		}
	}
}

func TestAPhoneWithNoWindowYetDropsWhatItIsAsked(t *testing.T) {
	handler := page.New(0, false)
	kept := &window.Store{Path: filepath.Join(t.TempDir(), "window.json")}
	newPhone(handler, kept, nil)
	handler.Notice(page.NotOpened)
	(&page.Bars{Handler: handler}).Paint("dark", "#22272e")
	if got := kept.Theme(); got != "" {
		t.Errorf("the theme kept is %q", got)
	}
}

// The handler's words and colours are asked for on any goroutine while the
// window is opened again.
func TestAPhoneSaysAndPaintsWhileItsWindowIsReplaced(t *testing.T) {
	a := newPhoneApp(t)
	bars := &page.Bars{Handler: a.handler}
	done := make(chan struct{})
	var asking sync.WaitGroup
	for _, ask := range []func(){
		func() { a.handler.Notice(page.NotSaved) },
		func() { bars.Paint("light", "#f6f8fa") },
	} {
		asking.Go(func() {
			for {
				ask()
				select {
				case <-done:
					return
				case <-time.After(time.Millisecond):
				}
			}
		})
	}
	for i := range 20 {
		mygo.RunOnMain(func() { a.windows[i].gone("crashed") })
	}
	close(done)
	asking.Wait()
}

func TestAPhoneOpensTheWindowAgainWhenItsPageIsGone(t *testing.T) {
	a := newPhoneApp(t)
	first := a.windows[0]
	mygo.RunOnMain(func() { first.gone("crashed") })
	if len(a.windows) != 2 {
		t.Fatalf("%d windows", len(a.windows))
	}
	second := a.windows[1]
	if !first.IsDestroyed() || second.IsDestroyed() {
		t.Errorf("destroyed: the first %v, the second %v", first.IsDestroyed(), second.IsDestroyed())
	}
	// What the app says and paints now reaches the new window.
	a.handler.Notice(page.NotOpened)
	(&page.Bars{Handler: a.handler}).Paint("dark", "#22272e")
	second.mu.Lock()
	defer second.mu.Unlock()
	first.mu.Lock()
	defer first.mu.Unlock()
	if !slices.Equal(second.lines, []string{page.NotOpened}) || !slices.Equal(second.colours, []string{"#22272e"}) || len(first.lines)+len(first.colours) != 0 {
		t.Errorf("the new window got %v %v, the old one %v %v", second.lines, second.colours, first.lines, first.colours)
	}
}

// The loss of the page's process ends the streams the page had open, which the
// app would else go on reading.
func TestAPhoneEndsTheStreamsOfALostPage(t *testing.T) {
	arrived, ended := make(chan struct{}), make(chan struct{})
	monitor := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "data: first\n\n")
		w.(http.Flusher).Flush()
		close(arrived)
		<-r.Context().Done()
		close(ended)
	}))
	t.Cleanup(monitor.Close)
	a := newPhoneApp(t)
	a.handler.SetAddress(monitor.Listener.Addr().String())
	ctx, cancel := context.WithCancel(context.Background())
	asked := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/stream?argus-stream=100-1", nil)
	asked.Host = page.Host
	served := make(chan struct{})
	go func() {
		defer close(served)
		a.handler.ServeHTTP(httptest.NewRecorder(), asked)
	}()
	t.Cleanup(func() { cancel(); <-served }) // before the monitor closes
	wait := func(c <-chan struct{}, what string) {
		t.Helper()
		select {
		case <-c:
		case <-time.After(10 * time.Second):
			t.Fatal(what)
		}
	}
	wait(arrived, "the stream did not reach the monitor")
	select {
	case <-ended:
		t.Fatal("the stream ended with its page still there")
	case <-time.After(50 * time.Millisecond):
	}
	mygo.RunOnMain(func() { a.windows[0].gone("crashed") })
	wait(ended, "the monitor's side of the stream goes on")
	wait(served, "the page's side of the stream goes on")
}
