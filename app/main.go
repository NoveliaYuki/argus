// Command Argus is the monitor's web page in a Mac window made with MyGo.
// The page is embedded in the app; its data comes from a server that already
// runs on this computer (it may run with -no-web).
package main

import (
	"log"

	"agentmonitor/app/internal/page"
	"agentmonitor/app/internal/updating"

	"github.com/egoist/mygo"
)

// defaultPort is the server's usual port. A build with the updates key sets
// 7850 (or the port of updates.url) with MYGO_LDFLAGS="-X main.defaultPort=<port>"
// (scripts/bundle.sh, scripts/release.sh).
var defaultPort = "7842"

// MyGo judges the first start of an update inside App.Run: a version that
// fails after that is put back by the one before at its next start. So
// nothing is made before App.Run but what a second start needs, and the rest
// is assembled once the app is ready.
func main() {
	a := &app{}
	// identity is the app's own (hook.go) or the test build's (hook_drive.go).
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
	handler := page.New(page.UpstreamPort(defaultPort), false)
	// prepare is the app's own (hook.go) or the test build's (hook_drive.go).
	a.build, a.handler = prepare(handler), handler
	a.updater = a.newUpdater()
	mygo.Bind(&page.Downloads{Handler: handler}, &page.Filling{Handler: handler}, &updating.Updating{Updater: a.updater})
	a.start()
}
