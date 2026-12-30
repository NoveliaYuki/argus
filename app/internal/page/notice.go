package page

// One short line in the window about what the page cannot see: a download that
// was saved or was not, and a link that could not be opened.
// Not MyGo's Notification, which goes to Notification Center and first asks to
// be allowed: the line is about what was just done in this window.

import "github.com/egoist/mygo"

// The lines that say what went wrong.
const (
	NotSaved  = "The download was not saved"
	NotOpened = "The link could not be opened"
)

// Notices is the event that carries the line to shell/notice.js.
var Notices = mygo.NewEvent[string]("argus:notice")

// Notice shows the line, once there is a window to show it in.
func (h *Handler) Notice(text string) {
	if h.Say != nil {
		h.Say(text)
	}
}
