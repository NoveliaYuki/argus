package navigation

import (
	"errors"
	"fmt"
	"net/url"

	"github.com/egoist/mygo"
)

// Page is what the rule needs of the window's page.
type Page interface {
	URL() string
	OnWillNavigate(func(*mygo.NavigateEvent)) (off func())
	SetWindowOpenHandler(func(mygo.WindowOpenRequest) *mygo.WindowOptions)
	OnWillDownload(func(*mygo.DownloadEvent)) (off func())
}

// Install puts the rule on a page that has loaded nothing yet: the page stays
// on the app's own page, named by its scheme and host, no other window opens
// and nothing is downloaded. open is given the address of a web page a person
// asked for; it is called on the main thread and must return at once.
func Install(page Page, scheme, host string, open func(address string)) error {
	if page == nil || open == nil {
		return errors.New("the navigation rule needs a page and a browser")
	}
	if at := page.URL(); at != "" {
		return fmt.Errorf("the page already shows %q: the navigation rule must come first", at)
	}
	person := func(address string, asked bool) {
		if link, ok := ExternalLink(address); ok && asked {
			open(link)
		}
	}
	page.OnWillNavigate(func(e *mygo.NavigateEvent) {
		// Only the page itself asks, never a frame of it.
		if Own(scheme, host, e.URL) {
			return
		}
		e.PreventDefault()
		person(e.URL, e.UserInitiated)
	})
	page.SetWindowOpenHandler(func(r mygo.WindowOpenRequest) *mygo.WindowOptions {
		person(r.URL, r.UserInitiated)
		return nil
	})
	// The page's downloads are saved by the app (page/download.go); left to
	// itself MyGo would save what else it can, a data: link for one.
	page.OnWillDownload(func(e *mygo.DownloadEvent) { e.PreventDefault() })
	return nil
}

// ExternalLink returns the address to hand to the default browser. Only web
// addresses with a host are handed on.
func ExternalLink(raw string) (string, bool) {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.Opaque != "" {
		return "", false
	}
	return u.String(), true
}
