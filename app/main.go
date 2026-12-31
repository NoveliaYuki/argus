// Command Argus is the monitor's web page in a window made with MyGo, on a Mac
// and on Android. The page is embedded in the app; its data comes from a server
// that already runs (it may run with -no-web).
package main

import (
	"log"

	"github.com/egoist/mygo"
)

// MyGo judges the first start of an update inside App.Run: a version that
// fails after that is put back by the one before at its next start. So
// nothing is made before App.Run but what a second start needs, and the rest
// is assembled once the app is ready.
func main() {
	a := &app{}
	// identity is the app's own (hook_darwin.go, hook_android.go) or the test
	// build's (hook_drive.go).
	name, alone := identity()
	if !a.launch(name, alone, a.assemble, mygo.App.RequestSingleInstanceLock) {
		return
	}
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}

// assemble makes the app's parts, binds what the pages call and starts.
func (a *app) assemble() {
	handler := newHandler()
	// prepare is the app's own (hook_darwin.go, hook_android.go) or the test
	// build's (hook_drive.go).
	a.build, a.handler = prepare(handler), handler
	a.updater = a.newUpdater()
	mygo.Bind(services(a)...)
	a.start()
}
