package navigation

import (
	"slices"
	"testing"

	"github.com/egoist/mygo"
)

// fake is a page that only keeps what was put on it.
type fake struct {
	at       string
	navigate func(*mygo.NavigateEvent)
	window   func(mygo.WindowOpenRequest) *mygo.WindowOptions
	download func(*mygo.DownloadEvent)
}

func (f *fake) URL() string { return f.at }
func (f *fake) OnWillNavigate(fn func(*mygo.NavigateEvent)) func() {
	f.navigate = fn
	return func() {}
}
func (f *fake) SetWindowOpenHandler(fn func(mygo.WindowOpenRequest) *mygo.WindowOptions) {
	f.window = fn
}
func (f *fake) OnWillDownload(fn func(*mygo.DownloadEvent)) func() {
	f.download = fn
	return func() {}
}

func ruled(t *testing.T) (*fake, *[]string) {
	t.Helper()
	page, opened := &fake{}, &[]string{}
	if err := Install(page, "mygo", "localhost", func(a string) { *opened = append(*opened, a) }); err != nil {
		t.Fatal(err)
	}
	return page, opened
}

const web = "https://git.example.invalid/pull/1?a=1&b=2#c"

// A person's click on a web link goes to the browser and the page stays; the
// same from a script goes nowhere. Nothing else is ever handed on.
func TestOnlyAPersonsWebLinkIsOpened(t *testing.T) {
	for name, c := range map[string]struct {
		address         string
		clicked, leaves bool
		opened          []string
	}{
		"a web link":          {web, true, false, []string{web}},
		"plain http":          {"http://example.invalid/", true, false, []string{"http://example.invalid/"}},
		"a script's":          {web, false, false, nil},
		"a file":              {"file:///etc/hosts", true, false, nil},
		"a script address":    {"javascript:alert(1)", true, false, nil},
		"mail":                {"mailto:a@example.invalid", true, false, nil},
		"another program's":   {"x-scheme://open", true, false, nil},
		"the app's data":      {"mygo://localhost/api/health", true, false, nil},
		"the app's own page":  {"mygo://localhost/", true, true, nil},
		"a place in the page": {"mygo://localhost/#/agents", false, true, nil},
		"the same by a click": {"mygo://localhost/index.html#/agents", true, true, nil},
	} {
		page, opened := ruled(t)
		e := &mygo.NavigateEvent{URL: c.address, UserInitiated: c.clicked}
		page.navigate(e)
		if e.DefaultPrevented() == c.leaves {
			t.Errorf("%s: prevented %v", name, e.DefaultPrevented())
		}
		if !slices.Equal(*opened, c.opened) {
			t.Errorf("%s: opened %q, want %q", name, *opened, c.opened)
		}
	}
}

// A link with a target and window.open never make a window.
func TestNoOtherWindowOpens(t *testing.T) {
	for name, c := range map[string]struct {
		address string
		clicked bool
		opened  []string
	}{
		"a click":             {web, true, []string{web}},
		"a script":            {web, false, nil},
		"a click on the page": {"mygo://localhost/", true, nil},
		"a click on a file":   {"file:///etc/hosts", true, nil},
	} {
		page, opened := ruled(t)
		if options := page.window(mygo.WindowOpenRequest{URL: c.address, UserInitiated: c.clicked}); options != nil {
			t.Errorf("%s: a window opens: %+v", name, options)
		}
		if !slices.Equal(*opened, c.opened) {
			t.Errorf("%s: opened %q, want %q", name, *opened, c.opened)
		}
	}
}

func TestNothingIsDownloaded(t *testing.T) {
	page, _ := ruled(t)
	e := &mygo.DownloadEvent{}
	page.download(e)
	if !e.DefaultPrevented() {
		t.Error("the download goes on")
	}
}

func TestTheRuleComesBeforeThePage(t *testing.T) {
	open := func(string) {}
	for name, err := range map[string]error{
		"no page":       Install(nil, "mygo", "localhost", open),
		"no browser":    Install(&fake{}, "mygo", "localhost", nil),
		"a loaded page": Install(&fake{at: "mygo://localhost/"}, "mygo", "localhost", open),
	} {
		if err == nil {
			t.Errorf("%s: no error", name)
		}
	}
}

func TestOnlyWebAddressesAreOpened(t *testing.T) {
	for address, want := range map[string]bool{
		"http://example.invalid/a?b=1#c": true,
		"HTTPS://example.invalid/":       true,
		"http://localhost:8080/":         true,
		"file:///etc/hosts":              false,
		"javascript:alert(1)":            false,
		"mailto:a@example.invalid":       false,
		"x-scheme://example.invalid/":    false,
		"http:example.invalid":           false,
		"http://":                        false,
		"//example.invalid/":             false,
		"/api/x":                         false,
		"":                               false,
	} {
		if _, ok := ExternalLink(address); ok != want {
			t.Errorf("%q: %v", address, ok)
		}
	}
}
