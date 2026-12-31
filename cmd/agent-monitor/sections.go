package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync/atomic"
	"time"

	"agentmonitor/internal/avatar"
	"agentmonitor/internal/collector"
	"agentmonitor/internal/config"
	"agentmonitor/internal/containers"
	"agentmonitor/internal/prdrafts"
	"agentmonitor/internal/push"
	"agentmonitor/internal/server"
	"agentmonitor/internal/stacks"
	"agentmonitor/internal/updates"
	"agentmonitor/internal/v3"
	"agentmonitor/internal/v3/expenses"
	"agentmonitor/internal/v3/memory"
	"agentmonitor/internal/v3/usagesys"
	"agentmonitor/internal/weather"
	"agentmonitor/internal/work"
)

// addSections registers every section of the page with the server and the
// collector. The order of its calls is the order of the routes, of the
// refreshed sources and of the watchers.
func (m *monitor) addSections() {
	m.addDrafts()
	m.boards.Register(m.srv)
	m.queue.Register(m.srv)
	m.addWork()
	m.addPipeline()
	m.addMemory()
	m.addUsage()
	m.addExpenses()
	m.addConfigReload()
	m.addRefreshes()
	m.addPushes()
	// The releases the app updates itself from.
	m.srv.Handle("GET "+updates.RoutePath, updates.Handler(config.ExpandHome(m.cfg.Updates.Dir)))
	if m.record != nil {
		// Older lines of the history file, a week that holds lines at a
		// time.
		m.srv.Handle("GET /api/activity/older", olderHandler(m.coll))
	}
	if m.cfg.ContainersEnabled() && !m.flags.noContainers {
		m.addContainers()
	}
}

// addDrafts registers the PR previews and the owner's picture, which they show.
func (m *monitor) addDrafts() {
	cfg, coll := m.cfg, m.coll
	clones := map[string]string{}
	for repo, dir := range cfg.PRDrafts.Repos {
		clones[repo] = config.ExpandHome(dir)
	}
	var draftsSvc atomic.Pointer[prdrafts.Service]
	// Listed always, so the table says when each was last read even while
	// the section is closed (then it is idle, never "stalled").
	draftPulse := coll.Pulse("drafts", "PR drafts", 2*time.Second, func() bool {
		return draftsSvc.Load() != nil
	}).WhenIdle(func() bool {
		d := draftsSvc.Load()
		return d == nil || d.Watchers() == 0
	}).Paced(func() time.Duration {
		if d := draftsSvc.Load(); d != nil {
			return d.Every()
		}
		return 2 * time.Second
	})
	// The clones are only read when a draft page asks, never on a timer.
	clonePulse := coll.Pulse("clones", "PR clones", time.Minute, func() bool {
		return len(cfg.PRDrafts.Repos) > 0
	}).WhenIdle(func() bool { return true })
	avatars := m.addAvatar()
	drafts := prdrafts.New(prdrafts.Options{Dir: config.ExpandHome(cfg.PRDrafts.Dir), Repos: clones, Author: cfg.PRDrafts.Author, AuthorAvatar: avatars != nil, Demo: cfg.SourceKind() == config.SourceDemo, Log: m.logger, OnCheck: draftPulse.Seen, OnClone: clonePulse.Seen, StaleFetchHours: cfg.StaleFetchHours(), Now: now})
	draftsSvc.Store(drafts)
	drafts.Register(m.srv)
	m.drafts = drafts
}

// addAvatar serves the owner's GitHub picture, fetched by the program itself
// (the page may load images from its own address only); nil when there is none.
func (m *monitor) addAvatar() *avatar.Service {
	author := m.cfg.PRDrafts.Author
	o := avatar.Options{Login: author, File: config.ExpandHome(m.cfg.PRDrafts.AuthorAvatar), Log: m.logger}
	if m.origin.Path != "" {
		o.Dir = filepath.Dir(m.origin.Path)
	}
	// For tests only: a stand-in on this computer instead of github.com.
	if v := os.Getenv("AGENT_MONITOR_AVATAR_ENDPOINT"); v != "" {
		if e, ok := weather.LoopbackEndpoint(v); ok {
			o.Base = e
		}
	}
	avatars := avatar.New(o)
	if avatars != nil {
		m.srv.Handle("GET "+avatar.Path, avatars)
	}
	return avatars
}

// addWork registers the work feed and the owner's answers.
func (m *monitor) addWork() {
	cfg, coll, logger := m.cfg, m.coll, m.logger
	// The work feed of the agent system: its state snapshot and
	// the owner's answers (docs/v2/ARCH-NOTES.md).
	// When the feed was last read goes out with the freshness table (heartbeat
	// and state), so a page knows the age of a feed that did not change.
	var feed *work.Service
	feedPulse := coll.Pulse("work", "Work feed", time.Duration(cfg.WorkInterval())*time.Second, func() bool {
		return feed != nil && feed.Kind() != work.SourceOff
	}).Prompt() // the age shown is that of this reading, not of one before it
	feed = work.New(work.Options{
		Covered: func() bool {
			f := m.workFiles.Load()
			return m.feedKnown.Load() && f != nil && f.Covered()
		},
		OnCheck: feedPulse.Seen,
		// The System page's card of the feed: it asks before the feed has read.
		OnCard:        func() { coll.Publish(collector.EventSystem, nil) },
		Command:       cfg.Work.Command,
		File:          config.ExpandHome(cfg.Work.File),
		Demo:          cfg.SourceKind() == config.SourceDemo,
		Interval:      time.Duration(cfg.WorkInterval()) * time.Second,
		Timeout:       time.Duration(cfg.WorkTimeout()) * time.Second,
		AnswerCommand: cfg.Work.AnswerCommand,
		Log:           logger,
		Now:           now,
	})
	feedPulse.Paced(feed.Every)
	feed.Register(m.srv)
	m.feed = feed
}

// addPipeline registers the data of the v3 pages.
func (m *monitor) addPipeline() {
	cfg, logger := m.cfg, m.logger
	// The Agents page and the pages other parts add, from agent-sys (work.asys) or, in
	// demo mode, from invented fixtures.
	if cfg.SourceKind() != config.SourceDemo && cfg.AsysConfigured() {
		m.home = push.FindHome(cfg.AsysEnv(), os.Getenv, config.ExpandHome)
	}
	v3svc := v3.New(v3.Options{
		JobRead: func(id string) {
			if m.jobs != nil {
				m.jobs.Read(id)
			}
		},
		JobTask: func(id, task string) {
			if m.jobs != nil {
				m.jobs.Of(id, task)
			}
		},
		Asys:     config.Asys{Bin: config.ExpandHome(cfg.Work.Asys.Bin), Env: cfg.AsysEnv(), Timeout: cfg.AsysTimeout()},
		Home:     m.home,
		Demo:     cfg.SourceKind() == config.SourceDemo,
		Log:      logger,
		Now:      now,
		Answered: m.feed.Answered,
		Lanes:    m.feed.Asked,
	})
	v3svc.Register(m.srv)
	m.v3 = v3svc
}

// addMemory registers the Memory page.
func (m *monitor) addMemory() {
	cfg := m.cfg
	// The v3 Memory page: the knowledge map, notes and search, read through
	// work.asys (demo mode serves invented notes; a live setup without
	// work.asys answers 503 and shows an empty state).
	m.feedKnown.Store(feedFilesKnown(cfg.Work.Command, cfg.Work.Asys.Bin, m.home))
	if c := cfg.Work.Command; m.feedKnown.Load() && len(c) == 3 && c[2] == "--json" {
		// The System page asks the same: one run answers both.
		m.feed.ShareKey([]string{cfg.Work.Asys.Bin, c[1], c[2]})
	}
	store := ""
	if m.home != "" {
		store = filepath.Join(m.home, "memory", "store")
	}
	memorySvc := memory.New(memory.Options{
		Bin:           cfg.Work.Asys.Bin,
		Env:           cfg.Work.Asys.Env,
		Store:         store,
		Demo:          cfg.SourceKind() == config.SourceDemo,
		Timeout:       time.Duration(cfg.WorkTimeout()) * time.Second,
		AuthorAliases: cfg.NormalizedAuthorAliases(),
		AuthorMarks:   memoryAuthorMarks(cfg),
		Log:           m.logger,
		Now:           now,
	})
	memorySvc.Register(m.srv)
	m.memory = memorySvc
}

// addExpenses registers the read-only Expenses page and its file watcher.
func (m *monitor) addExpenses() {
	cfg := m.cfg
	svc := expenses.New(expenses.Options{
		File:           cfg.ExpensesFile(),
		FallbackFXRate: cfg.ExpensesFallbackFXRate(),
		Demo:           cfg.SourceKind() == config.SourceDemo,
		Now:            now,
	})
	svc.Register(m.srv)
	m.expenses = svc
	m.coll.AddWatcher(svc)
}

// addConfigReload updates hot-reloaded v3 services when config.json changes.
func (m *monitor) addConfigReload() {
	m.coll.SetOnConfigReload(func(reloaded *config.Config) {
		if m.memory != nil && m.memory.UpdateConfig(reloaded.NormalizedAuthorAliases(), memoryAuthorMarks(reloaded)) {
			m.coll.Publish(collector.EventMemory, nil)
		}
		if m.expenses != nil && m.expenses.UpdateConfig(reloaded.ExpensesFile(), reloaded.ExpensesFallbackFXRate()) {
			m.coll.Publish(collector.EventExpenses, nil)
		}
	})
}

func memoryAuthorMarks(cfg *config.Config) map[string]memory.AuthorMark {
	norm := cfg.NormalizedAuthorMarks()
	if len(norm) == 0 {
		return nil
	}
	out := make(map[string]memory.AuthorMark, len(norm))
	for k, v := range norm {
		out[k] = memory.AuthorMark{Shape: v.Shape, Tone: v.Tone}
	}
	return out
}

// addUsage registers the Usage and System pages, read from agent-sys's usage
// ledger and status.
func (m *monitor) addUsage() {
	cfg, coll := m.cfg, m.coll
	usageSvc := usagesys.New(usagesys.Options{
		Bin:     cfg.Work.Asys.Bin,
		Env:     cfg.Work.Asys.Env,
		Demo:    cfg.SourceKind() == config.SourceDemo,
		Timeout: time.Duration(cfg.WorkTimeout()) * time.Second,
		Now:     now,
		Home:    m.home,
		Feed:    func(ctx context.Context) map[string]json.RawMessage { return m.feed.View(ctx) },
		// The System page's counts came after its answer.
		Changed: func() { coll.Publish(collector.EventSystem, nil) },
		// The Usage page's jobs came after its answer.
		UsageChanged: func() { coll.Publish(collector.EventUsage, nil) },
		Known: func() (known []usagesys.Known) {
			coll.BotHomes(func(id, name, folder string) {
				known = append(known, usagesys.Known{ID: id, Name: name, Folder: folder})
			})
			return known
		},
	})
	usageSvc.Register(m.srv)
	m.usage = usageSvc
}

// addRefreshes tells POST /api/refresh what each source's reading is.
func (m *monitor) addRefreshes() {
	cfg, coll, srv := m.cfg, m.coll, m.srv
	boards, queue, feed, drafts, memorySvc := m.boards, m.queue, m.feed, m.drafts, m.memory
	// POST /api/refresh, the Refresh button: every source is read again at
	// once, and each pushed event follows its own source.
	srv.AddRefresh("bots", coll.Refresh)
	// Board and queue are asked at each call: a reload can set them up.
	srv.AddRefresh("board", func(context.Context) error {
		if boards.View().Kind == "" {
			return server.ErrNotSetUp
		}
		boards.Rescan()
		return nil
	})
	srv.AddRefresh("suites", func(context.Context) error {
		if queue.Kind() == "" {
			return server.ErrNotSetUp
		}
		queue.Rescan()
		return nil
	})
	if feed.Kind() != work.SourceOff {
		srv.AddRefresh("work", feed.RefreshNow)
	}
	srv.AddRefresh("drafts", func(context.Context) error { return drafts.Reread() })
	if memorySvc.Source() != "off" {
		srv.AddRefresh("memory", func(ctx context.Context) error {
			memorySvc.Invalidate()
			_, err := memorySvc.Graph(ctx)
			coll.Publish(collector.EventMemory, nil)
			return err
		})
	}
	if cfg.AsysConfigured() || cfg.SourceKind() == config.SourceDemo {
		m.addUsageRefreshes()
	}
}

// addUsageRefreshes adds the sources of the Usage and System pages.
func (m *monitor) addUsageRefreshes() {
	coll, srv, usageSvc := m.coll, m.srv, m.usage
	srv.AddRefresh("usage", func(ctx context.Context) error {
		usageSvc.InvalidateUsage()
		usageSvc.ForgetReports()
		v := usageSvc.Usage(ctx)
		coll.Publish(collector.EventUsage, nil)
		return viewError(v.Error, v.Errors)
	})
	srv.AddRefresh("system", func(ctx context.Context) error {
		usageSvc.InvalidateSystem()
		usageSvc.ForgetReports()
		// Without the reports: an open page asks for those itself.
		v := usageSvc.SystemSources(ctx)
		coll.Publish(collector.EventSystem, nil)
		return viewError(v.Error, v.Errors)
	})
}

// addPushes watches the files each pushed event's endpoint reads, so the pages
// need not poll (see push.HomePaths); the paths named in work.asys.watch
// replace the derived ones of that event.
func (m *monitor) addPushes() {
	cfg, coll := m.cfg, m.coll
	filesFor := m.homeFiles()
	if m.home != "" {
		m.jobs = push.NewJobs(m.home)
		filesFor["job"] = m.jobs.Files()
		filesFor["job"].Before = m.v3.Invalidate
	}
	if cfg.AsysConfigured() || cfg.SourceKind() == config.SourceDemo {
		m.addEntities(filesFor["pipeline"])
	}
	m.tellPushes(filesFor)
	// A fixed order: the watches share one budget of descriptors, and memory,
	// with a folder for every part of its store, comes last.
	for _, ev := range []string{"work", "usage", "system", "job", "memory"} {
		if f := filesFor[ev]; f != nil {
			coll.AddWatcher(f)
		}
	}
	coll.AddWatcher(m.feed) // after the watch of its files: it reads when it starts
}

// homeFiles is the watch of each event that follows files.
func (m *monitor) homeFiles() map[string]*push.Files {
	cfg, home := m.cfg, m.home
	// A limit of the file watches (descriptors, files per folder) is logged
	// once and the rest is polled: never silent.
	logger := m.logger
	push.SetLog(func(msg string) { logger.Print(msg) })
	before := map[string]func(){
		"memory": m.memory.Invalidate, "pipeline": m.v3.Invalidate,
	}
	filesFor := map[string]*push.Files{}
	for _, ev := range push.HomeEvents {
		ev := ev
		f := &push.Files{Event: ev, Before: before[ev]}
		switch paths := cfg.Work.Asys.Watch[ev]; {
		case len(paths) > 0:
			expanded := make([]string, len(paths))
			for i, p := range paths {
				expanded[i] = config.ExpandHome(p)
			}
			f.Paths = expanded
		case home != "":
			f.Source = func() []string { return push.HomePaths(home, ev) }
			f.Replaced = []string{filepath.Join(home, "tasks")} // the work system writes them by rename
		default:
			continue
		}
		if ev == "work" {
			f.Event = "" // the feed sends its own event with its reading
			m.workFiles.Store(f)
		}
		switch ev {
		case "work":
			f.Before = func() { m.feed.Changed(f.Noticed()) }
		case "usage":
			f.Before = func() { m.usage.UsageFileChanged(f.Noticed()) }
		case "system":
			f.Before = func() { m.usage.SystemFileChanged(f.Noticed()) }
		}
		filesFor[ev] = f
	}
	return filesFor
}

// addEntities has the pipeline's entities read and published; files is the
// watch of its files (nil: none).
func (m *monitor) addEntities(files *push.Files) {
	coll, v3svc := m.coll, m.v3
	pw := v3svc.Pipeline().OnEntities(coll.PublishEntities).Wanted(coll.WantsEntities)
	coll.SetEntityReader(pw.Read)
	m.srv.AddRefresh("pipeline", func(ctx context.Context) error {
		v3svc.Invalidate()
		v3svc.ForgetEmptyReports()
		_, err := v3svc.PipelineSum(ctx)
		if coll.WantsEntities() {
			pw.Read(ctx)
		}
		coll.Publish(collector.EventPipeline, nil)
		return err
	})
	if files != nil {
		pw.Files(files)
	}
	coll.AddWatcher(pw)
}

// tellPushes is what the pages need not poll: the event "pushes".
func (m *monitor) tellPushes(filesFor map[string]*push.Files) {
	cfg, coll := m.cfg, m.coll
	coll.SetPushes(func() []string {
		covered := func(ev string) bool { f := filesFor[ev]; return f != nil && f.Covered() }
		var names []string
		// The feed follows a file, or has nothing that changes (demo). A command
		// beside a watched home is read by the server while a stream is held, on
		// the changes and on its interval, so a page's own asking adds nothing.
		if k := m.feed.Kind(); k == work.SourceFile || k == work.SourceDemo || k == work.SourceCommand && covered("work") {
			names = append(names, "work")
		}
		// Without files the page asks on its own timer, which keeps the question
		// open for the watcher.
		if cfg.SourceKind() == config.SourceDemo || cfg.AsysConfigured() && covered("pipeline") {
			names = append(names, "pipeline")
		}
		for _, ev := range []string{"memory", "usage", "system"} {
			if covered(ev) {
				names = append(names, ev)
			}
		}
		if m.jobs != nil { // followed once a job's document is read
			names = append(names, "job")
		}
		if m.expenses != nil && (cfg.SourceKind() == config.SourceDemo || m.expenses.File() != "") {
			names = append(names, "expenses")
		}
		return names
	})
}

// addContainers registers the containers section and, on it, adding from a
// repository.
func (m *monitor) addContainers() {
	cfg, coll, logger := m.cfg, m.coll, m.logger
	histStep := containersHistoryStep()
	var ctrSvc atomic.Pointer[containers.Service]
	ctrPulse := coll.Pulse("containers", "Containers", 3*time.Second, func() bool {
		return ctrSvc.Load() != nil
	}).WhenIdle(func() bool {
		c := ctrSvc.Load()
		return c == nil || c.Watchers() == 0
	})
	socket := config.ExpandHome(cfg.Containers.Socket)
	// Add from repository: off unless the configuration says so. The
	// containers take its keys for project names that are not told as they are.
	stk := stacks.New(stacks.Options{Enabled: cfg.Containers.Stacks.Enabled, Dir: cfg.StacksDir(), Hosts: cfg.Containers.Stacks.Hosts, Log: logger})
	ctr := containers.New(containers.Options{OnCheck: ctrPulse.Seen, Socket: socket, Env: containersEnv(logger, socket), Log: logger, HistoryStep: histStep, ProjectKey: stk.ProjectKey})
	ctrSvc.Store(ctr)
	ctr.Register(m.srv)
	m.srv.AddRefresh("containers", func(ctx context.Context) error {
		// A runtime that does not answer must not hold the other results.
		ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		if err := ctr.Reread(ctx); err != nil {
			return errors.New("the containers were not read in time")
		}
		return nil
	})
	m.onStop(func() { ctr.Close() })
	stk.Register(m.srv)
	m.onStop(func() { stk.Close() })
}

// containersHistoryStep is AGENT_MONITOR_CONTAINERS_HISTORY_STEP, a Go
// duration for the checks only: it makes the sparkline history take points
// faster. 0, the section's own step, when it is unset or no duration.
func containersHistoryStep() time.Duration {
	d, err := time.ParseDuration(os.Getenv("AGENT_MONITOR_CONTAINERS_HISTORY_STEP"))
	if err != nil || d < 0 {
		return 0
	}
	return d
}
