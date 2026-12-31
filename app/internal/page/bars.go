package page

// A phone draws the window's colour under its status and navigation bars. The
// page says which it has (shell/bars.js), as the person may have chosen another
// theme than the server's.

import "regexp"

var hexColour = regexp.MustCompile(`^#[0-9a-f]{6}$`)

// Bars is the service the page calls (mygo.Bind): Bars.Paint.
type Bars struct{ Handler *Handler }

// Paint gives the system's bars the colour of the page's top bar ("#rrggbb")
// in its theme, "light" or "dark". Anything else is not the page's.
func (b *Bars) Paint(theme, colour string) {
	if theme != "light" && theme != "dark" || !hexColour.MatchString(colour) {
		return
	}
	if b.Handler.Painted != nil {
		b.Handler.Painted(theme, colour)
	}
}
