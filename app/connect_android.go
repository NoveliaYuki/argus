package main

import (
	"log"
	"path/filepath"

	"agentmonitor/app/internal/page"

	"github.com/egoist/mygo"
)

// defaultAddress is where the monitor is looked for without a setting: this
// device's own port, which a cable or an emulator can bring the computer's to
// (adb reverse). A build may set another one with
// MYGO_LDFLAGS="-X main.defaultAddress=http://127.0.0.1:<port>".
var defaultAddress = "http://127.0.0.1:7850"

func settingsPath() string {
	dir, err := mygo.App.Path(mygo.PathUserData)
	if err != nil {
		log.Printf("the monitor server URL is not remembered: %v", err)
		return ""
	}
	return filepath.Join(dir, "settings.json")
}

func newHandler() *page.Handler {
	h := page.NewPhone(0, false)
	h.SetURL(page.UpstreamURL(settingsPath(), defaultAddress))
	return h
}

// services are what the page may call (mygo.Bind).
func services(a *app) []any {
	return []any{
		&page.Downloads{Handler: a.handler},
		&page.Streams{Handler: a.handler},
		&page.Bars{Handler: a.handler},
		&page.Server{Handler: a.handler, Path: settingsPath(), Default: defaultAddress},
	}
}
