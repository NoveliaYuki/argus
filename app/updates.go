package main

// The app's versions: MyGo's updater, told when to look and what to show
// by internal/updating.

import (
	"context"
	"errors"
	"log"
	"path/filepath"
	"time"

	"agentmonitor/app/internal/page"
	"agentmonitor/app/internal/updating"

	"github.com/egoist/mygo"
)

// newUpdater returns the app's updater. It looks once run is called.
func (a *app) newUpdater() *updating.Updater {
	if a.build.releases != nil {
		mygo.Updater.SetSource(a.build.releases)
	}
	mark := updateMark()
	return updating.New(updating.App{
		Current:    mygo.App.Version(),
		Check:      a.newest,
		RolledBack: mygo.Updater.RolledBack,
		Begin:      mark.Keep,
		Begun:      mark.Take,
		Relaunch:   func() { a.build.relaunch() },
		Say:        func(line string) { a.handler.Notice(line) },
		Show: func(s updating.State) {
			if err := updating.Changed.Broadcast(s); err != nil {
				log.Printf("the window did not get its popup: %v", err)
			}
		},
		Now: time.Now,
	})
}

// updateMark is the file, with the app's own data, that says which version
// an install was begun for.
func updateMark() updating.Mark {
	dir, err := mygo.App.Path(mygo.PathUserData)
	if err != nil {
		log.Printf("an update that does not come about will not be told of: %v", err)
		return ""
	}
	return updating.Mark(filepath.Join(dir, "update-begun"))
}

// newest asks MyGo for a version newer than this one. A build with nowhere
// to read releases from has none to install.
func (a *app) newest(ctx context.Context) (*updating.Release, error) {
	if a.build.releases == nil {
		return nil, mygo.ErrUpdatesDisabled
	}
	up, err := a.build.check(ctx)
	if errors.Is(err, page.ErrUnreleased) {
		return nil, updating.ErrUnreleased
	}
	if err != nil || up == nil {
		return nil, err
	}
	return &updating.Release{
		Version: up.Version,
		Notes:   up.Notes,
		Install: func(ctx context.Context) error { return up.Install(ctx, nil) },
	}, nil
}

// watchVersions looks now, every hour and whenever the pages have the
// monitor again, until the app quits.
func (a *app) watchVersions() {
	if a.updater == nil {
		return
	}
	alive, end := context.WithCancel(context.Background())
	mygo.App.OnQuit(end)
	a.handler.Back = func() { a.updater.Check(alive, false) }
	go a.updater.Run(alive)
}

// askForUpdates is the menu's "Check for Updates…". It returns at once.
func (a *app) askForUpdates() {
	if a.updater != nil {
		go a.updater.Check(context.Background(), true)
	}
}
