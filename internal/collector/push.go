package collector

import (
	"agentmonitor/internal/filewatch"
	"context"
	"errors"
	"strings"
)

// Watcher is a source of pushed events (work, pipeline, memory, usage,
// system). It runs only while somebody is subscribed: Start is called when
// the first subscriber comes, and the function it returns when the last one
// has left, so an idle server watches nothing and costs nothing.
type Watcher interface {
	// Start begins watching. emit sends one event to every subscriber; a nil
	// value makes a stamp. It returns what stops the watching (and waits for
	// it).
	Start(emit func(event string, v any)) (stop func())
}

// AddWatcher registers a Watcher; call it before Run.
func (c *Collector) AddWatcher(w Watcher) {
	c.watchMu.Lock()
	c.watchers = append(c.watchers, w)
	c.watchMu.Unlock()
	c.syncWatchers()
}

// SetPushes gives the question which kinds of pushed events the server
// follows now; call it before Run. The answer goes to every new subscriber as
// the event "pushes", and to all of them when it changes. f is called with the
// lock of the collector held: it must not wait.
func (c *Collector) SetPushes(f func() []string) {
	c.mu.Lock()
	c.pushes = f
	c.mu.Unlock()
}

// pushesLocked sends "pushes" to everyone when the answer changed, else to
// newcomer alone (when there is one).
func (c *Collector) pushesLocked(newcomer *Subscription) {
	if c.pushes == nil || len(c.subs) == 0 {
		return
	}
	names := append([]string{}, c.pushes()...)
	key := strings.Join(names, ",")
	changed := key != c.pushesSent
	if !changed && newcomer == nil {
		return
	}
	c.pushesSent = key
	m := c.encode(EventPushes, struct {
		Names []string `json:"names"`
	}{names})
	if changed {
		c.broadcastLocked(m)
		return
	}
	select {
	case newcomer.ch <- m:
	default:
	}
}

// syncWatchers starts the watchers and the configuration file watch when the
// first subscriber has come and stops them when the last has gone.
func (c *Collector) syncWatchers() {
	c.watchMu.Lock()
	defer c.watchMu.Unlock()
	want := c.Subscribers() > 0
	if want && !c.watching {
		c.watching = true
		for _, w := range c.watchers {
			c.stops = append(c.stops, w.Start(c.Publish))
		}
		c.openConfigWatchLocked()
		// The first look at the files is taken by the next reading.
		c.cfgDirty.Store(true)
		c.poke()
		return
	}
	if !want && c.watching {
		c.watching = false
		for _, stop := range c.stops {
			stop()
		}
		c.stops = nil
		c.closeConfigWatchLocked()
	}
}

// openConfigWatchLocked follows the configuration file and the roster file by
// file-change notifications. When that is not possible the file is looked at
// by every reading loop (cfgWatch stays nil).
func (c *Collector) openConfigWatchLocked() {
	w := c.opts.Watcher
	c.closeConfigWatchLocked()
	if w == nil {
		return
	}
	folders := c.configFolders()
	if len(folders) == 0 {
		return
	}
	fw, err := filewatch.OpenFolders(folders, func(string, string) {
		c.cfgDirty.Store(true)
		c.poke()
	}, func(error) {
		c.cfgLost.Store(true)
		c.poke()
	})
	if err != nil || len(fw.Skipped()) > 0 {
		if fw != nil {
			_ = fw.Close() // a watch holds nothing that could be lost
		}
		return
	}
	c.cfgWatch, c.cfgFolders = fw, folderKey(folders)
	c.cfgLost.Store(false)
}

func (c *Collector) closeConfigWatchLocked() {
	if c.cfgWatch != nil {
		_ = c.cfgWatch.Close() // a watch holds nothing that could be lost
	}
	c.cfgWatch, c.cfgFolders = nil, ""
}

func folderKey(fs []filewatch.Folder) string {
	var k string
	for _, f := range fs {
		k += f.Dir + "\x00"
		for _, n := range f.Names {
			k += n + "\x01"
		}
	}
	return k
}

// configDue tells whether the configuration files must be looked at now: a
// file-change notice came, or no watch follows them (it could not be opened
// or was lost), in which case every reading loop looks.
func (c *Collector) configDue() bool {
	if c.cfgDirty.Swap(false) {
		c.refollowConfig() // a link may point elsewhere now
		return true
	}
	c.watchMu.Lock()
	defer c.watchMu.Unlock()
	return c.cfgWatch == nil || c.cfgLost.Load()
}

// refollowConfig opens the watch again when a reload moved the roster file.
func (c *Collector) refollowConfig() {
	w := c.opts.Watcher
	if w == nil {
		return
	}
	c.watchMu.Lock()
	defer c.watchMu.Unlock()
	if !c.watching || folderKey(c.configFolders()) == c.cfgFolders {
		return
	}
	c.openConfigWatchLocked()
}

// configFolders is Watcher.Folders, read under the collector's lock (a
// check changes what it reads). The caller holds watchMu, never mu.
func (c *Collector) configFolders() []filewatch.Folder {
	c.mu.Lock()
	defer c.mu.Unlock()
	return filewatch.Linked(c.opts.Watcher.Folders())
}

// Refresh looks at the settings and reads the source now; what changed goes
// to the open streams.
func (c *Collector) Refresh(ctx context.Context) error {
	c.cfgDirty.Store(true)
	if _, failed := c.reading(ctx, nil); failed {
		return errors.New("the data source could not be read")
	}
	return nil
}
