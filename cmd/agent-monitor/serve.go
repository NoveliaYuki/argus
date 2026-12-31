package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"slices"
	"sync/atomic"
	"time"

	"agentmonitor/internal/activity"
	"agentmonitor/internal/board"
	"agentmonitor/internal/collector"
	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
	"agentmonitor/internal/prdrafts"
	"agentmonitor/internal/push"
	"agentmonitor/internal/redact"
	"agentmonitor/internal/server"
	"agentmonitor/internal/source"
	"agentmonitor/internal/suites"
	"agentmonitor/internal/theme"
	"agentmonitor/internal/v3"
	"agentmonitor/internal/v3/expenses"
	"agentmonitor/internal/v3/memory"
	"agentmonitor/internal/v3/usagesys"
	"agentmonitor/internal/work"
)

type serveFlags struct {
	common
	port, tailnetPort     int
	portSet, noContainers bool
	webDir                string
}

// parseServe reads the command line of serve; a code of 0 or more ends the
// command with it.
func parseServe(args []string, stderr io.Writer) (serveFlags, int) {
	var f serveFlags
	flags := newFlags("serve", stderr, &f.common)
	port := flags.Int("port", 0, "port on 127.0.0.1")
	tailnetPort := flags.Int("tailnet-port", 0, "port on 127.0.0.1 of the remote listener that `tailscale serve` points at (needs access.tailnet; overrides access.tailnet_port)")
	noContainers := flags.Bool("no-containers", false, "switch the containers section off")
	webDir := flags.String("web-dir", "", "development: serve the web interface from this folder instead of the embedded copy")
	if code := parse(flags, args); code >= 0 {
		return f, code
	}
	flags.Visit(func(g *flag.Flag) { f.portSet = f.portSet || g.Name == "port" })
	f.port, f.tailnetPort, f.noContainers, f.webDir = *port, *tailnetPort, *noContainers, *webDir
	return f, -1
}

// monitor is the running program: what serve puts together, runs and stops.
type monitor struct {
	flags  serveFlags
	logger *log.Logger
	// stops run when serve ends, the last one added first.
	stops []func()

	site             fs.FS
	noWeb, devWeb    bool
	cfg              *config.Config
	origin           config.Origin
	port, remotePort int

	themes   *theme.Manager
	record   *activity.Record
	restored int // lines of the history file read back
	boards   *board.Service
	queue    *suites.Service
	coll     *collector.Collector
	remote   *server.Remote
	srv      *server.Server

	drafts    *prdrafts.Service
	feed      *work.Service
	workFiles atomic.Pointer[push.Files] // the watch of what the work command reads
	feedKnown atomic.Bool                // every file the work command reads is in that watch
	v3        *v3.Service
	jobs      *push.Jobs // the open job documents; set before serving
	home      string     // the work system's home, "" when none is followed
	memory    *memory.Service
	usage     *usagesys.Service
	expenses  *expenses.Service
}

func (m *monitor) onStop(f func()) { m.stops = append(m.stops, f) }

func (m *monitor) stop() {
	for _, f := range slices.Backward(m.stops) {
		f()
	}
}

// serve starts the monitor and runs it until ctx ends or the server fails.
func serve(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	flags, code := parseServe(args, stderr)
	if code >= 0 {
		return code
	}
	m := &monitor{flags: flags, logger: log.New(redact.NewWriter(stderr), "", log.LstdFlags)}
	defer m.stop()
	if !m.configure(stderr) || !m.collect(stderr) || !m.listen(stderr) {
		return 1
	}
	m.addSections()
	m.announce(stdout)
	return m.run(ctx, stdout)
}

// configure reads what the program runs with: the web folder, the
// configuration and the ports. False: stderr says why not.
func (m *monitor) configure(stderr io.Writer) bool {
	f := m.flags
	m.site = webFS()
	m.noWeb = noWebOn(f.noWeb)
	m.devWeb = f.webDir != "" && !m.noWeb
	if m.devWeb {
		d, err := diskWeb(f.webDir)
		if err != nil {
			fmt.Fprintf(stderr, "agent-monitor: %v\n", err)
			return false
		}
		m.site = d
	}
	cfg, origin, err := config.Resolve(config.ResolveOptions{ConfigFlag: f.config, ExampleFlag: f.example})
	if err != nil {
		describeProblems(stderr, origin, err)
		return false
	}
	m.cfg, m.origin = cfg, origin
	if n := origin.Roster.Note; n != "" {
		fmt.Fprintf(stderr, "agent-monitor: %s\n", redact.Line(n, 300))
	}
	if n := origin.Roster.Added; n > 0 {
		fmt.Fprintf(m.logger.Writer(), "%s added from the roster file %s\n", counted(n, "bot"), origin.Roster.Path)
	}
	if m.port, err = config.ResolvePort(f.portSet, f.port, nil, cfg); err != nil {
		fmt.Fprintf(stderr, "agent-monitor: %v\n", err)
		return false
	}
	// The remote listener's port; a -tailnet-port the mode would ignore is
	// refused here, before anything starts.
	if m.remotePort, err = cfg.ResolveRemote(f.tailnetPort, m.port); err != nil {
		fmt.Fprintf(stderr, "agent-monitor: %v\n", err)
		return false
	}
	return true
}

// collect opens the data source and what the collector reads beside it, and
// makes the collector.
func (m *monitor) collect(stderr io.Writer) bool {
	cfg, origin, logger := m.cfg, m.origin, m.logger
	src, err := source.Open(cfg)
	if err != nil {
		fmt.Fprintf(stderr, "agent-monitor: %v\n", redact.String(err.Error()))
		return false
	}
	if cl, ok := src.(source.Closer); ok {
		m.onStop(func() { _ = cl.Close() }) // the program ends: nothing is left to do
	}
	var watcher *config.Watcher
	if origin.Path != "" {
		watcher = config.NewWatcher(origin.Path)
	}
	// The theme pack: loaded now (a pack with a problem leaves the built-in
	// default in use, and the page says why); looked at again only while a
	// page is open.
	m.themes = theme.NewManager(cfg.ThemeSource(), theme.ManagerOptions{Log: logger})
	restored := m.openRecord()
	// The task board: its folder and tool come from the
	// configuration (also on a reload); it reads nothing while no page is
	// open.
	m.boards = board.New(logger, now, nil)
	m.onStop(func() { m.boards.Close() })
	// The test queue, the same way.
	m.queue = suites.New(logger, now, nil)
	m.onStop(func() { m.queue.Close() })
	m.coll = collector.New(collector.Options{
		Source:        src,
		Config:        cfg,
		Origin:        origin,
		Watcher:       watcher,
		Theme:         m.themes,
		Version:       version,
		Build:         buildID(m.site),
		ContainersOff: m.flags.noContainers,
		Log:           logger,
		Weather:       weatherMood(cfg, origin, logger),
		Now:           now,
		Record:        m.record,
		Restored:      restored,
		Board:         m.boards,
		Suites:        m.queue,
	})
	m.pulsePanels()
	return true
}

// openRecord opens the history file, beside the
// configuration file and for the live source only, and returns its lines.
func (m *monitor) openRecord() []model.Event {
	cfg, path := m.cfg, m.origin.Path
	if path == "" || cfg.SourceKind() != config.SourceOrca || !cfg.ActivityLogRecord() {
		return nil
	}
	record, restored := activity.OpenRecord(activity.RecordOptions{
		Path:     config.ActivityLogPath(path),
		Days:     cfg.ActivityLogDays(),
		MaxBytes: int64(cfg.ActivityLogMaxMB()) << 20,
		Now:      now,
		Log:      m.logger,
	})
	m.record, m.restored = record, len(restored)
	m.onStop(func() { record.Close() })
	return restored
}

// pulsePanels has the board and the test queue report their checks to the
// freshness table.
func (m *monitor) pulsePanels() {
	boards, queue := m.boards, m.queue
	boards.SetOnCheck(m.coll.Pulse("board", "Task board", 5*time.Second, func() bool {
		return boards.View().Kind != ""
	}).Seen)
	queue.SetOnCheck(m.coll.Pulse("suites", "Test queue", 5*time.Second, func() bool {
		return queue.Kind() != ""
	}).Seen)
}

func (m *monitor) listen(stderr io.Writer) bool {
	cfg := m.cfg
	// Reaching the page from the owner's other devices (docs/v2/MOBILE.md):
	// off unless access.tailnet is on; the listener stays on 127.0.0.1.
	if m.remotePort != 0 {
		m.remote = &server.Remote{Port: m.remotePort, Tailnet: &server.Tailnet{Logins: cfg.Access.TailnetLogins, Host: cfg.Access.TailnetHost}}
	}
	srv, err := server.New(server.Options{Port: m.port, Web: m.site, Collector: m.coll, Theme: m.themes, Log: m.logger, NoCache: m.devWeb, LiveReload: m.devWeb, NoWeb: m.noWeb, Version: version, Remote: m.remote})
	if err != nil {
		fmt.Fprintf(stderr, "agent-monitor: %v\n", err)
		return false
	}
	m.srv = srv
	return true
}

// announce says where the monitor runs and with what.
func (m *monitor) announce(stdout io.Writer) {
	cfg, origin, srv := m.cfg, m.origin, m.srv
	fmt.Fprintf(stdout, "agent-monitor %s is running at %s\n", version, srv.URL())
	if remote := m.remote; remote != nil {
		fmt.Fprintf(stdout, "Remote access is on: `tailscale serve` should point at http://%s:%d (requests for %s from %d login(s); they may only read and answer task questions; the main address accepts nothing forwarded).\n", server.ListenHost, srv.RemotePort(), remote.Tailnet.Host, len(remote.Tailnet.Logins))
	}
	if m.noWeb {
		fmt.Fprintln(stdout, noWebNote)
	}
	if m.devWeb {
		fmt.Fprintf(stdout, "Development: the web interface is read from %s on every request (no cache); open pages reload when a file changes.\n", m.flags.webDir)
	}
	if origin.Note != "" {
		fmt.Fprintln(stdout, origin.Note)
	}
	if origin.Path != "" {
		fmt.Fprintf(stdout, "Settings: %s (bots, teams, the theme and source.refreshSeconds reload by themselves; the rest of the data source and the port need a restart).\n", origin.Path)
	}
	fmt.Fprintf(stdout, "Theme: %s.\n", describeTheme(cfg, m.themes.Current()))
	if n := m.themes.Notice(); n != "" {
		fmt.Fprintln(stdout, redact.String(n))
	}
	m.announceRecord(stdout)
	fmt.Fprintln(stdout, "Press Ctrl+C to stop.")
}

// announceRecord says where the history file is, if there is one.
func (m *monitor) announceRecord(stdout io.Writer) {
	record, cfg := m.record, m.cfg
	if record == nil {
		return
	}
	keep := fmt.Sprintf("%d days", cfg.ActivityLogDays())
	if cfg.ActivityLogDays() == 0 {
		keep = "by size only"
	}
	fmt.Fprintf(stdout, "History file: kept in %s (%s, at most %d MB; lines restored: %d).\n",
		record.Path(), keep, cfg.ActivityLogMaxMB(), m.restored)
	if _, n := record.Notice(); n != "" {
		fmt.Fprintln(stdout, n)
	}
}

// run reads and serves until ctx ends or the server fails, then stops the
// server before the sections are closed.
func (m *monitor) run(ctx context.Context, stdout io.Writer) int {
	srv := m.srv
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	collDone := make(chan struct{})
	go func() {
		_ = m.coll.Run(ctx) // it ends with ctx
		close(collDone)
	}()
	go m.drafts.Run(ctx)
	go m.feed.Run(ctx)
	serveErr := make(chan error, 1)
	onServer(srv)
	go func() { serveErr <- srv.Serve() }()
	onReady(srv.URL())
	// The first reading of the System and Usage pages' data: their commands are
	// slow, and the first page is not to wait for them.
	go m.usage.Warm()

	code := 0
	select {
	case <-ctx.Done():
	case err := <-serveErr:
		if err != nil {
			m.logger.Printf("server stopped: %v", err)
			code = 1
		}
	}
	cancel()
	shutCtx, shutCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer shutCancel()
	// Before the server, whose answers may be waiting for a command.
	if err := m.usage.Close(shutCtx); err != nil {
		m.logger.Printf("shutdown: a command of the System or Usage page is still going: %v", err)
	}
	if err := srv.Shutdown(shutCtx); err != nil {
		m.logger.Printf("shutdown: %v", err)
	}
	<-collDone
	fmt.Fprintln(stdout, "agent-monitor stopped.")
	return code
}
