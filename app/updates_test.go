//go:build darwin && !drive

package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"testing"
	"time"

	"agentmonitor/app/internal/menu"
	"agentmonitor/app/internal/page"
	"agentmonitor/app/internal/updating"
	"agentmonitor/internal/updates"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/apptest"
)

// choose clicks the menu item of that label, as the menu bar would.
func choose(t *testing.T, label string, w *mygo.Window) {
	t.Helper()
	var find func([]*mygo.MenuItem) *mygo.MenuItem
	find = func(items []*mygo.MenuItem) *mygo.MenuItem {
		for _, item := range items {
			if item.Label == label {
				return item
			}
			if found := find(item.Submenu); found != nil {
				return found
			}
		}
		return nil
	}
	item := find(mygo.App.Menu().Items())
	if item == nil || item.Click == nil {
		t.Fatalf("no menu item %q that does something", label)
	}
	mygo.RunOnMain(func() { item.Click(item, w) })
}

func within[T any](t *testing.T, what string, c <-chan T) (got T) {
	t.Helper()
	select {
	case got = <-c:
	case <-time.After(10 * time.Second):
		t.Fatalf("%s: nothing", what)
	}
	return got
}

// The app looks at the start and whenever the pages have the monitor again,
// and the menu's item asks.
func TestTheAppLooksForVersions(t *testing.T) {
	apptest.Reset()
	var (
		shown   []*mygo.Window
		refused int
		checks  = make(chan struct{}, 8)
		said    = make(chan string, 8)
	)
	a := &app{build: recorded(&shown, &refused), handler: served(t, "light")}
	a.updater = updating.New(updating.App{
		Current: "0.1.0",
		Check: func(context.Context) (*updating.Release, error) {
			checks <- struct{}{}
			return nil, nil
		},
		RolledBack: func() string { return "" },
		Begin:      func(string) {},
		Begun:      func() string { return "" },
		Say:        func(line string) { said <- line },
		Show:       func(updating.State) {},
		Now:        time.Now,
	})
	a.start()
	w := opened(t, a)
	defer w.Destroy()
	within(t, "the check at the start", checks)
	if a.handler.Back == nil {
		t.Fatal("nothing hears that the monitor is back")
	}
	a.handler.Back()
	within(t, "the check when the monitor is back", checks)
	choose(t, menu.CheckUpdates, w)
	within(t, "the check the menu asked for", checks)
	if got := within(t, "the menu's answer", said); got != "Argus 0.1.0 is up to date" {
		t.Errorf("said %q", got)
	}
}

// monitorAt is a source of the releases of the monitor at address.
func monitorAt(t *testing.T, address string) page.Releases {
	t.Helper()
	u, err := url.Parse(address)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(u.Port())
	if err != nil {
		t.Fatal(err)
	}
	return page.Releases{Handler: page.New(port, true)}
}

// What "Check for Updates…" says before the first release, and when the
// monitor cannot serve releases: asked through newest, of the monitor's own
// route.
func TestWhatAMonitorWithoutAReleaseMeans(t *testing.T) {
	routed := func(dir string) http.Handler {
		mux := http.NewServeMux()
		mux.Handle("GET "+updates.RoutePath, updates.Handler(dir))
		return mux
	}
	upToDate := "Argus 0.1.0 is up to date"
	for name, c := range map[string]struct {
		monitor http.Handler
		want    string
	}{
		"nothing released":   {routed(t.TempDir()), upToDate},
		"no updates.dir":     {routed(""), updating.NotChecked},
		"a folder not there": {routed(filepath.Join(t.TempDir(), "gone")), updating.NotChecked},
		"no route":           {http.NewServeMux(), updating.NotChecked},
		"no monitor":         {nil, updating.NotChecked},
	} {
		up := httptest.NewServer(c.monitor)
		if c.monitor == nil {
			up.Close()
		}
		source := monitorAt(t, up.URL)
		a := &app{build: &build{releases: source, check: func(ctx context.Context) (*mygo.Update, error) {
			body, err := source.Manifest(ctx, false)
			if err == nil {
				body.Close()
				t.Errorf("%s: a manifest was opened", name)
				return nil, nil
			}
			// As MyGo hands on what its source says.
			return nil, fmt.Errorf("mygo: checking for updates: %w", err)
		}}}
		var said []string
		updating.New(updating.App{
			Current: "0.1.0",
			Check:   a.newest,
			Say:     func(line string) { said = append(said, line) },
			Show:    func(updating.State) {},
			Now:     time.Now,
		}).Check(t.Context(), true)
		if !slices.Equal(said, []string{c.want}) {
			t.Errorf("%s: said %q, want %q", name, said, c.want)
		}
		up.Close()
	}
}

// What main assembles once the app runs: the updater, what the popup calls,
// the window. Binding is for good, so this has a process of its own.
func TestTheAssembledAppCanUpdate(t *testing.T) {
	if os.Getenv(quitsEnv) == "" {
		again(t, quitsEnv+"=1", "HOME="+t.TempDir())
		return
	}
	apptest.Reset()
	was := defaultPort
	defaultPort = "1" // no monitor, and never the one in daily use
	t.Cleanup(func() { defaultPort = was })
	a := &app{}
	mygo.RunOnMain(a.assemble)
	w := opened(t, a)
	defer w.Destroy()
	if a.updater == nil || a.build.releases != nil || a.build.check == nil || a.build.relaunch == nil {
		t.Fatalf("the app cannot update: %+v", a.build)
	}
	if a.handler.Back == nil {
		t.Error("nothing looks when the monitor is back")
	}
	said := make(chan string, 4)
	a.handler.Say = func(line string) { said <- line }
	// A test build of Go cannot update itself: MyGo says so, through newest.
	choose(t, menu.CheckUpdates, w)
	if got := within(t, "the menu's answer", said); got != updating.CannotUpdate {
		t.Errorf("said %q", got)
	}
	defer func() {
		if recover() == nil {
			t.Error("the popup's service was not bound")
		}
	}()
	mygo.Bind(&updating.Updating{Updater: a.updater})
}

// Production builds leave releases nil so MyGo uses its native GitHub
// Releases updater: newest must still call check, and only return
// ErrUpdatesDisabled when check itself is nil. Background errors stay silent;
// manual checks report NotChecked.
func TestNativeUpdaterWithNilReleases(t *testing.T) {
	called := 0
	var gotErr error
	a := &app{build: &build{check: func(context.Context) (*mygo.Update, error) {
		called++
		if gotErr != nil {
			return nil, gotErr
		}
		return &mygo.Update{Version: "0.2.0", Notes: "Signed GitHub release"}, nil
	}}}
	rel, err := a.newest(t.Context())
	if err != nil || rel == nil || rel.Version != "0.2.0" || called != 1 {
		t.Fatalf("newest with nil releases: rel=%+v err=%v called=%d", rel, err, called)
	}
	// Missing check disables updates.
	disabled := &app{build: &build{}}
	if _, err := disabled.newest(t.Context()); err != mygo.ErrUpdatesDisabled {
		t.Errorf("newest with nil check: got %v, want ErrUpdatesDisabled", err)
	}
	// A 404 (no GitHub release yet) is quiet on background checks and clear on manual checks.
	gotErr = fmt.Errorf("mygo: checking for updates: GET update-darwin-arm64.json: 404 Not Found")
	var said []string
	u := updating.New(updating.App{
		Current: "0.1.0",
		Check:   a.newest,
		Say:     func(line string) { said = append(said, line) },
		Show:    func(updating.State) {},
		Now:     time.Now,
	})
	u.Check(t.Context(), false)
	if len(said) != 0 {
		t.Errorf("background 404 said %q", said)
	}
	u.Check(t.Context(), true)
	if !slices.Equal(said, []string{updating.NotChecked}) {
		t.Errorf("manual 404 said %q, want %q", said, []string{updating.NotChecked})
	}
}
