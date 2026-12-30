package page

// Filling is the service the page calls (mygo.Bind) at a double-click on the
// bar (shell/fill.js): Filling.Toggle.
type Filling struct{ Handler *Handler }

// Toggle fills the screen the window is on, or puts the window back.
func (f *Filling) Toggle() {
	if f.Handler.Fill != nil {
		f.Handler.Fill()
	}
}
