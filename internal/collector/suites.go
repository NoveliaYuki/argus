package collector

import (
	"strings"

	"agentmonitor/internal/config"
	"agentmonitor/internal/suites"
)

// The test queue: the collector tells the suites service
// which queue folder and tool the configuration names, starts and stops
// its watching with the pages, hands the page the queue in its snapshot
// and its changes as "suites" stream messages.

// configureSuites passes the configuration's suites settings on.
func (c *Collector) configureSuites(cfg *config.Config) {
	if c.opts.Suites == nil {
		return
	}
	// The project's clone, where a project names a repository that has one
	// (prDrafts.repos): the subject lines of its commits come from it.
	repos := map[string]string{}
	for _, p := range cfg.Projects {
		for _, r := range p.Repos {
			if dir, ok := cfg.PRDrafts.Repos[r]; ok && dir != "" {
				repos[strings.ToLower(p.Key)] = config.ExpandHome(dir)
				break
			}
		}
	}
	c.opts.Suites.Configure(suites.Settings{Dir: cfg.SuitesDir(), Command: cfg.SuitesCommand(), Repos: repos})
}

// freshSuites lets the queue read itself when nobody watches (a page's
// first snapshot); it takes no lock of the collector.
func (c *Collector) freshSuites() {
	if c.opts.Suites != nil {
		c.opts.Suites.Fresh()
	}
}

// syncSuites starts the queue's watching with the first page and stops it
// with the last.
func (c *Collector) syncSuites() {
	if c.opts.Suites == nil {
		return
	}
	c.boardMu.Lock()
	defer c.boardMu.Unlock()
	c.opts.Suites.SetWatched(c.Subscribers() > 0)
}

// suitesViewLocked is the queue for a snapshot, nil when none is set up.
func (c *Collector) suitesViewLocked() *suites.View {
	if c.opts.Suites == nil || c.opts.Suites.Kind() == "" {
		return nil
	}
	v := c.opts.Suites.View()
	return &v
}

// suitesChanged is called by the suites service when a scan found the
// queue changed: every page gets the whole queue.
func (c *Collector) suitesChanged(v suites.View) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.broadcastLocked(c.encode(EventSuites, &v))
}
