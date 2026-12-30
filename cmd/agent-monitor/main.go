// Command agent-monitor shows, live and locally, what a team of AI bots is
// doing. See README.md and docs/ARCHITECTURE.md.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"maps"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/config"
	"agentmonitor/internal/containers"
	"agentmonitor/internal/redact"
	"agentmonitor/internal/server"
	"agentmonitor/internal/theme"
	"agentmonitor/internal/weather"
	"agentmonitor/web"

	_ "agentmonitor/internal/source/demo" // registers the demo source
	"agentmonitor/internal/source/orca"   // the live orca source (registers itself)
)

// version is set at build time with -ldflags "-X main.version=...".
var version = "dev"

// webFS returns the embedded web folder with index.html at its root.
func webFS() fs.FS { return web.FS() }

// diskWeb opens a folder as the web interface (the -web-dir development
// mode): it must exist and hold an index.html.
func diskWeb(dir string) (fs.FS, error) {
	st, err := os.Stat(dir)
	if err != nil {
		return nil, fmt.Errorf("-web-dir: %v", redact.String(err.Error()))
	}
	if !st.IsDir() {
		return nil, fmt.Errorf("-web-dir: %s is not a folder", dir)
	}
	if f, err := os.Stat(filepath.Join(dir, "index.html")); err != nil || !f.Mode().IsRegular() {
		return nil, fmt.Errorf("-web-dir: %s has no index.html (give the repository's web folder)", dir)
	}
	return os.DirFS(dir), nil
}

// onReady is called with the page address once the server listens (tests).
var onReady = func(url string) {}

// onServer is called with the server once every route is registered, just
// before it serves (tests: the served paths, TestServedPathsAreTheProduct).
var onServer = func(*server.Server) {}

// now is the clock the readings use (tests move it to a chosen moment).
var now = time.Now

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	code := run(ctx, os.Args[1:], os.Stdout, os.Stderr)
	stop()
	os.Exit(code)
}

const usage = `agent-monitor shows, live, what a team of AI bots is doing.

Usage:
  agent-monitor [serve] [flags]   start the monitor (the default)
  agent-monitor check [flags]     validate the configuration file
  agent-monitor print [flags]     print the effective settings (secrets scrubbed)
  agent-monitor schema            print the JSON Schema of the configuration format
  agent-monitor version           print the version
  agent-monitor init              write a first configuration file
  agent-monitor doctor            check Orca, the configuration, the port and the service
  agent-monitor service <action>  install, uninstall, restart or show the login service (macOS)

Flags:
  -config <file>    configuration file (or "example:<name>"); also AGENT_MONITOR_CONFIG
  -example <name>   use a built-in invented team: solo (one bot) or studio
                    (a coordinator and three projects)
  -port <n>         port on 127.0.0.1 (0: any free port); also AGENT_MONITOR_PORT
  -no-containers    switch the containers section off
  -no-web           serve no browser page: the page, its scripts, styles, fonts
                    and images answer 404 (the API, the streams and the theme
                    pack files stay); -web-dir is ignored;
                    also AGENT_MONITOR_NO_WEB=1
  -web-dir <path>   development: serve the web interface from this folder on
                    disk (the repository's web folder) instead of the copy
                    inside the program, with Cache-Control: no-store, so an
                    edit shows on reload without a rebuild

Without a configuration file the monitor starts in demo mode with the
invented studio team. The default file is config.json in the agent-monitor
folder of your user configuration folder. Every design comes from a theme
pack the configuration chooses (see docs/THEMES.md); check validates it too.
`

func run(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	if code, ok := setupCommand(args, stdout, stderr); ok {
		return code
	}
	cmd := "serve"
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		cmd, args = args[0], args[1:]
	}
	switch cmd {
	case "serve":
		return serve(ctx, args, stdout, stderr)
	case "check":
		return check(args, stdout, stderr)
	case "print":
		return printConfig(args, stdout, stderr)
	case "schema":
		_, _ = stdout.Write(config.SchemaJSON()) // a failed write has nowhere to be told
		return 0
	case "version":
		fmt.Fprintf(stdout, "agent-monitor %s\n", version)
		return 0
	case "help", "-h", "--help":
		fmt.Fprint(stdout, usage)
		return 0
	}
	fmt.Fprintf(stderr, "agent-monitor: unknown command %q\n\n%s", cmd, usage)
	return 2
}

type common struct {
	config, example string
	noWeb           bool
}

func newFlags(name string, stderr io.Writer, c *common) *flag.FlagSet {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.Usage = func() { fmt.Fprint(stderr, usage) }
	fs.StringVar(&c.config, "config", "", "configuration file")
	fs.StringVar(&c.example, "example", "", "built-in example team")
	fs.BoolVar(&c.noWeb, "no-web", false, "serve no browser page (the API stays); also AGENT_MONITOR_NO_WEB=1")
	return fs
}

func parse(fs *flag.FlagSet, args []string) int {
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	if fs.NArg() > 0 {
		fmt.Fprintf(fs.Output(), "agent-monitor: unexpected argument %q\n", fs.Arg(0))
		return 2
	}
	return -1
}

// describeProblems prints configuration problems in plain words.
func describeProblems(w io.Writer, origin config.Origin, err error) {
	var ps config.Problems
	if !errors.As(err, &ps) {
		fmt.Fprintf(w, "agent-monitor: %s\n", redact.String(err.Error()))
		return
	}
	where := "The configuration"
	if origin.Path != "" {
		where = "The configuration file " + origin.Path
	}
	if len(ps) == 1 {
		fmt.Fprintf(w, "%s has a problem:\n", where)
	} else {
		fmt.Fprintf(w, "%s has %d problems:\n", where, len(ps))
	}
	for _, p := range ps {
		fmt.Fprintf(w, "  - %s\n", redact.String(p.String()))
	}
}

// loadTheme loads the theme pack a configuration chooses.
func loadTheme(cfg *config.Config) (*theme.Pack, error) {
	src := cfg.ThemeSource()
	if src.Dir != "" {
		p, _, err := theme.LoadDir(src.Dir)
		return p, err
	}
	return theme.LoadBuiltin(src.Builtin)
}

// describeTheme names the pack in use: `"Example" (built-in)` or
// `"Mine" from ~/my-theme`.
func describeTheme(cfg *config.Config, p *theme.Pack) string {
	if p.Builtin != "" {
		return fmt.Sprintf("%q (built-in)", p.Theme.Name)
	}
	return fmt.Sprintf("%q from %s", p.Theme.Name, cfg.Theme.Dir)
}

// describeThemeProblems prints a theme pack's problems in plain words.
func describeThemeProblems(w io.Writer, cfg *config.Config, err error) {
	var ps theme.Problems
	if !errors.As(err, &ps) {
		ps = theme.Problems{{Message: err.Error()}}
	}
	what := cfg.ThemeSource().Describe()
	what = strings.ToUpper(what[:1]) + what[1:]
	if len(ps) == 1 {
		fmt.Fprintf(w, "%s has a problem:\n", what)
	} else {
		fmt.Fprintf(w, "%s has %d problems:\n", what, len(ps))
	}
	for _, p := range ps {
		fmt.Fprintf(w, "  - %s\n", redact.String(p.String()))
	}
}

// checkSetup is the part of the check that goes beyond the file's own
// validation: the theme pack loads and every design the configuration names
// exists in it. It prints the problems and reports false when there are any.
func checkSetup(stderr io.Writer, cfg *config.Config, origin config.Origin) (*theme.Pack, bool) {
	pack, err := loadTheme(cfg)
	if err != nil {
		describeThemeProblems(stderr, cfg, err)
		return nil, false
	}
	if ps := config.CheckDesigns(cfg, pack.Theme); len(ps) > 0 {
		describeProblems(stderr, origin, ps)
		return nil, false
	}
	return pack, true
}

func check(args []string, stdout, stderr io.Writer) int {
	var c common
	fs := newFlags("check", stderr, &c)
	if code := parse(fs, args); code >= 0 {
		return code
	}
	cfg, origin, err := config.Resolve(config.ResolveOptions{ConfigFlag: c.config, ExampleFlag: c.example})
	if err != nil {
		describeProblems(stderr, origin, err)
		return 1
	}
	if origin.Demo {
		def, _ := config.DefaultPath()
		fmt.Fprintf(stderr, "There is no configuration file at %s, so there is nothing to check. Without one the monitor starts in demo mode.\n", def)
		return 1
	}
	what := origin.Path
	if what == "" {
		what = fmt.Sprintf("The built-in %q example", origin.Example)
	}
	// The theme pack is part of the setup: check it too, and every design
	// the configuration names (the projects' emblems, the bots' own items)
	// against it.
	pack, ok := checkSetup(stderr, cfg, origin)
	if !ok {
		return 1
	}
	// A bad picture file disables only its item: say so.
	for _, w := range pack.Warnings {
		fmt.Fprintf(stderr, "warning: theme: %s\n", redact.String(w.String()))
	}
	teams := 0
	for _, t := range cfg.EffectiveTeams() {
		if !t.Project {
			teams++
		}
	}
	projects := ""
	if n := len(cfg.Projects); n > 0 {
		projects = ", " + counted(n, "project")
	}
	fmt.Fprintf(stdout, "%s is valid: %s, %s%s, data source %q, theme %s.\n", what, counted(len(cfg.Bots), "bot"), counted(teams, "team"), projects, cfg.SourceKind(), describeTheme(cfg, pack))
	if n := origin.Roster.Added; n > 0 {
		fmt.Fprintf(stdout, "%s of them from the roster file %s (read, never written).\n", counted(n, "bot"), origin.Roster.Path)
	}
	if n := origin.Roster.Note; n != "" {
		fmt.Fprintf(stderr, "warning: %s\n", redact.Line(n, 300))
	}
	if noWebOn(c.noWeb) {
		fmt.Fprintln(stdout, noWebNote)
	}
	if cfg.SourceKind() == config.SourceOrca {
		reportOrcaNames(cfg, stdout, stderr)
	}
	return 0
}

// counted is n of a thing whose plural adds an s: "1 team", "0 teams".
func counted(n int, thing string) string {
	if n == 1 {
		return "1 " + thing
	}
	return fmt.Sprintf("%d %ss", n, thing)
}

// reportOrcaNames tells, for information, the names Orca gives the
// configured bots, and warns about configured names that differ (they are
// ignored: the page shows Orca's names). When Orca cannot be
// asked it says so and goes on; that never fails the check.
func reportOrcaNames(cfg *config.Config, stdout, stderr io.Writer) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	names, err := orca.CurrentNames(ctx, cfg)
	if err != nil {
		fmt.Fprintf(stdout, "Orca could not be asked for its bot names (%s), so the page will show the configured names (or the ids) until it can.\n", redact.Line(err.Error(), 200))
		return
	}
	fmt.Fprintf(stdout, "Names Orca gives the bots (the page shows these):\n")
	for _, b := range cfg.Bots {
		if n := names[b.ID]; n != "" {
			fmt.Fprintf(stdout, "  %s: %s\n", b.ID, redact.Line(n, 64))
		} else {
			fmt.Fprintf(stdout, "  %s: Orca does not list it (the page shows %q)\n", b.ID, shownWithout(b))
		}
	}
	for _, b := range cfg.Bots {
		if n := names[b.ID]; n != "" && strings.TrimSpace(b.Name) != "" && strings.TrimSpace(b.Name) != n {
			fmt.Fprintf(stderr, "warning: bot %q: the configured name %q differs from Orca's name %q and is ignored; remove it from the configuration or rename the bot in Orca.\n",
				b.ID, redact.Line(b.Name, 64), redact.Line(n, 64))
		}
	}
}

// shownWithout is what the page shows for a bot Orca does not list.
func shownWithout(b config.Bot) string {
	if n := strings.TrimSpace(b.Name); n != "" {
		return redact.Line(n, 64)
	}
	return b.ID
}

func printConfig(args []string, stdout, stderr io.Writer) int {
	var c common
	fs := newFlags("print", stderr, &c)
	if code := parse(fs, args); code >= 0 {
		return code
	}
	cfg, origin, err := config.Resolve(config.ResolveOptions{ConfigFlag: c.config, ExampleFlag: c.example})
	if err != nil {
		describeProblems(stderr, origin, err)
		return 1
	}
	if origin.Note != "" {
		fmt.Fprintln(stderr, origin.Note)
	}
	// The settings below are JSON on stdout; the command-line setting that
	// is not part of the configuration is named beside them.
	if noWebOn(c.noWeb) {
		fmt.Fprintln(stderr, noWebNote)
	}
	// Every bot's item is printed as the look the theme gives it.
	pack, err := loadTheme(cfg)
	if err != nil {
		fmt.Fprintf(stderr, "%s has a problem, so the looks below come from the built-in default theme; 'agent-monitor check' says why.\n",
			strings.ToUpper(cfg.ThemeSource().Describe()[:1])+cfg.ThemeSource().Describe()[1:])
		if pack, err = theme.LoadBuiltin(theme.BuiltinDefault); err != nil {
			fmt.Fprintf(stderr, "agent-monitor: %v\n", err)
			return 1
		}
	}
	out, err := config.Scrubbed(cfg, pack.Theme)
	if err != nil {
		fmt.Fprintf(stderr, "agent-monitor: %v\n", err)
		return 1
	}
	_, _ = stdout.Write(append(out, '\n')) // a failed write has nowhere to be told
	return 0
}

// containersEnv is where the containers section looks for runtimes: this
// computer (nil), or, for tests of the whole program only, an invented
// computer inside the folder AGENT_MONITOR_CONTAINERS_ROOT names (an
// absolute path): its home folder is <root>/home, its temporary folder
// <root>/tmp, and nothing outside it exists, so no real runtime is ever
// asked. A configured containers.socket (socket) still wins, wherever it is.
func containersEnv(logger *log.Logger, socket string) *containers.Env {
	root := os.Getenv("AGENT_MONITOR_CONTAINERS_ROOT")
	if root == "" {
		return nil
	}
	if !filepath.IsAbs(root) {
		logger.Printf("containers: ignoring AGENT_MONITOR_CONTAINERS_ROOT (it must be an absolute path)")
		return nil
	}
	e := containers.ConfinedEnv(root, socket)
	logger.Printf("containers: looking for runtimes only inside %s (AGENT_MONITOR_CONTAINERS_ROOT)", root)
	return &e
}

// olderHandler answers GET /api/activity/older?before=<RFC 3339 time>:
// the page of the history file before that time, a
// week that holds lines, newest first, and the next page.
func olderHandler(coll *collector.Collector) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		before, err := time.Parse(time.RFC3339Nano, r.URL.Query().Get("before"))
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		if err != nil {
			w.WriteHeader(http.StatusBadRequest)
			w.Write([]byte(`{"error":"before must be a time like 2026-03-03T09:40:00Z"}`))
			return
		}
		_ = json.NewEncoder(w).Encode(coll.Older(before)) // the reader is gone: nothing to tell
	})
}

// weatherMood returns the optional weather mood, or nil while it is off
// (the default): then the program never connects anywhere.
//
// For tests only, AGENT_MONITOR_WEATHER_ENDPOINT may point the mood at a
// stand-in weather service on this computer (an http://127.0.0.1 or
// http://localhost address); anything else is ignored.
func weatherMood(cfg *config.Config, origin config.Origin, logger *log.Logger) collector.WeatherSource {
	endpoint := ""
	if v := os.Getenv("AGENT_MONITOR_WEATHER_ENDPOINT"); v != "" && cfg.Weather.Enabled {
		if e, ok := weather.LoopbackEndpoint(v); ok {
			endpoint = e
			logger.Printf("weather: using the stand-in weather service %s", e)
		} else {
			logger.Printf("weather: ignoring AGENT_MONITOR_WEATHER_ENDPOINT (only a stand-in on 127.0.0.1 or localhost is allowed)")
		}
	}
	if w := weather.New(weather.Options{Config: cfg.Weather, Endpoint: endpoint, Log: logger, StatePath: weatherStatePath(origin.Path)}); w != nil {
		return w
	}
	return nil
}

// weatherStatePath is where the last good weather reading is kept: beside
// the configuration file ("" without one).
func weatherStatePath(configPath string) string {
	if configPath == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(configPath), "weather-state.json")
}

// viewError is why a usage or system view could not be read in full.
func viewError(whole string, sections map[string]string) error {
	if whole != "" {
		return errors.New(whole)
	}
	for _, name := range slices.Sorted(maps.Keys(sections)) {
		return fmt.Errorf("%s: %s", name, sections[name])
	}
	return nil
}
