package navigation

import "testing"

func TestTheWindowStaysOnItsPage(t *testing.T) {
	const app = "mygo://localhost"
	for address, want := range map[string]bool{
		app:                                true,
		app + "/":                          true,
		app + "/#/agents":                  true,
		app + "/index.html?x=1":            true,
		app + "/app/tokens.css":            false,
		app + "/api/snapshot":              false,
		"https://example.invalid/":         false,
		"http://127.0.0.1:7842/":           false,
		"file:///tmp/a.html":               false,
		"data:text/html,x":                 false,
		"about:blank":                      false,
		"mygo://example.invalid/":          false,
		"mygo://a@localhost/":              false,
		"://":                              false,
		"":                                 false,
		"other://localhost/":               false,
		"mygo://localhost.example.invalid": false,
	} {
		if got := Own("mygo", "localhost", address); got != want {
			t.Errorf("%q: %v, want %v", address, got, want)
		}
	}
}
