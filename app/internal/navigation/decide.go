// Package navigation keeps the window on the app's own page. MyGo asks before
// the page itself goes to another address, as a click, a script or a dropped
// file would take it. What is refused does nothing; a web address a person
// clicked is handed to the default browser. Frames and forms do not ask here:
// the page's content policy (internal/server) lets a frame show only the app's
// own documents and lets no form send anything.
package navigation

import "net/url"

// Own reports whether address is the app's page, named by its scheme and host:
// the only place the window may go.
func Own(scheme, host, address string) bool {
	u, err := url.Parse(address)
	return err == nil && u.Scheme == scheme && u.Host == host && u.User == nil &&
		(u.Path == "" || u.Path == "/" || u.Path == "/index.html")
}
