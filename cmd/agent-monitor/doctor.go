package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"agentmonitor/internal/config"
)

// finding is the result of one check of `agent-monitor doctor`: what was
// seen when all is well, or the problem and the way to fix it.
type finding struct {
	Name    string
	OK      string // what was seen, when there is no problem
	Problem string
	Fix     string
}

func (f finding) failed() bool { return f.Problem != "" }

func (f finding) line() string {
	if f.failed() {
		return fmt.Sprintf("problem  %s: %s Fix: %s", f.Name, f.Problem, f.Fix)
	}
	return fmt.Sprintf("ok       %s: %s", f.Name, f.OK)
}

const doctorUsage = `Usage: agent-monitor doctor [-config <file>]

Checks Orca, the configuration, the port and the login service, and prints
one line for each: ok, or the problem followed by its fix. The exit status
is 0 when everything is fine and 1 otherwise. With the login service
installed, the port is the one the service starts with.
`

func doctorCommand(h *host, args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("doctor", flag.ContinueOnError)
	flags.SetOutput(stderr)
	flags.Usage = func() { fmt.Fprint(stderr, doctorUsage) }
	file := flags.String("config", "", "configuration file")
	if code := parse(flags, args); code >= 0 {
		return code
	}

	cfg, configFinding := checkConfigFile(*file)
	findings := []finding{
		checkOrca(h, cfg),
		configFinding,
		checkPort(h, cfg),
		checkService(h),
	}
	bad := 0
	for _, f := range findings {
		fmt.Fprintln(stdout, f.line())
		if f.failed() {
			bad++
		}
	}
	if bad > 0 {
		fmt.Fprintf(stdout, "%d of %d checks found a problem.\n", bad, len(findings))
		return 1
	}
	return 0
}

// checkOrca looks at the Orca command and its bots folder, unless the
// configuration uses the demo source, which needs neither.
func checkOrca(h *host, cfg *config.Config) finding {
	f := finding{Name: "Orca"}
	if cfg != nil && cfg.SourceKind() == config.SourceDemo {
		f.OK = "not used, the configuration shows the demo source"
		return f
	}
	in := findOrca(h, cfg)
	switch {
	case in.Path == "":
		f.Problem = fmt.Sprintf("the command %q was not found.", in.Command)
		f.Fix = "install Orca and its command line tool so that 'orca' works in a terminal, or set source.orcaCommand in the configuration to its full path."
	case errors.Is(in.BotsErr, fs.ErrNotExist):
		f.Problem = fmt.Sprintf("Orca's bots folder %s does not exist.", in.BotsDir)
		f.Fix = "start Orca once so that it makes the folder, or set source.botsDir in the configuration to the folder your bots live in."
	case in.BotsErr != nil:
		f.Problem = fmt.Sprintf("Orca's bots folder %s cannot be read (%s).", in.BotsDir, reasonOf(in.BotsErr))
		f.Fix = fmt.Sprintf("give your user read access to it (look at 'ls -ld %s').", in.BotsDir)
	default:
		f.OK = fmt.Sprintf("found at %s, bots folder %s is readable", in.Path, in.BotsDir)
	}
	return f
}

// checkConfigFile finds the configuration file the monitor would use
// (-config, AGENT_MONITOR_CONFIG, else the standard place), loads it with
// the program's own validation and looks for anything that belongs to this
// computer only. The configuration is nil when there is none to use.
func checkConfigFile(flagFile string) (*config.Config, finding) {
	f := finding{Name: "Configuration"}
	path := flagFile
	if path == "" {
		path = os.Getenv(config.EnvConfig)
	}
	if name, ok := strings.CutPrefix(path, config.ExamplePrefix); ok {
		cfg, ok := config.Example(name)
		if !ok {
			f.Problem = fmt.Sprintf("there is no built-in example called %q.", name)
			f.Fix = "choose one of: " + strings.Join(config.ExampleNames(), ", ") + "."
			return nil, f
		}
		f.OK = fmt.Sprintf("the built-in %q example", name)
		return cfg, f
	}
	if path == "" {
		def, err := config.DefaultPath()
		if err != nil {
			f.Problem = err.Error() + "."
			f.Fix = "set the HOME environment variable, or name a file with -config."
			return nil, f
		}
		path = def
	}
	path = config.ExpandHome(path)
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		f.Problem = fmt.Sprintf("there is no configuration file at %s, so the monitor shows its demo team.", path)
		f.Fix = "run 'agent-monitor init' to write one."
		return nil, f
	}
	if err != nil {
		f.Problem = fmt.Sprintf("%s cannot be read (%s).", path, reasonOf(err))
		f.Fix = "give your user read access to the file."
		return nil, f
	}
	cfg, err := config.Parse(data)
	if err != nil {
		f.Problem = fmt.Sprintf("%s is not valid: %s.", path, firstProblem(err))
		f.Fix = "run 'agent-monitor check' for the whole list and edit the file, or run 'agent-monitor init --force' to start over (the old file is kept)."
		return nil, f
	}
	if home, err := os.UserHomeDir(); err == nil && len(home) > 1 && strings.Contains(string(data), home) {
		f.Problem = fmt.Sprintf("%s holds the path of your home folder (%s), which only fits this computer.", path, home)
		f.Fix = "write such paths as ~/... so the file stays generic."
		return cfg, f
	}
	f.OK = fmt.Sprintf("%s is valid (source: %s)", path, cfg.SourceKind())
	return cfg, f
}

// firstProblem is the first problem of a configuration, and how many more
// there are.
func firstProblem(err error) string {
	var ps config.Problems
	if !errors.As(err, &ps) || len(ps) == 0 {
		return strings.TrimSuffix(err.Error(), ".")
	}
	s := strings.TrimSuffix(ps[0].String(), ".")
	if len(ps) > 1 {
		s += fmt.Sprintf(" (and %d more)", len(ps)-1)
	}
	return s
}

// probeLoopbackPort looks at one port on 127.0.0.1 only: it tries to listen
// there, and when that fails it asks for the front page to tell this
// program's own page from another program.
func probeLoopbackPort(port int) portState {
	addr := net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
	if ln, err := net.Listen("tcp", addr); err == nil {
		_ = ln.Close() // it was opened only to see whether it opens
		return portFree
	}
	client := &http.Client{Timeout: 2 * time.Second}
	resp, err := client.Get("http://" + addr + "/")
	if err != nil {
		return portBusy
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	// A server built before the page was renamed may be the one running.
	page := string(body)
	if strings.Contains(page, "<title>Argus</title>") || strings.Contains(page, "<title>agent-monitor</title>") {
		return portOurs
	}
	return portBusy
}

// checkPort tells whether the monitor's port, on 127.0.0.1 only, is free or
// already served by this program. With the login service installed that is
// the port the service starts with; otherwise it is the one of doctor's own
// configuration and environment.
func checkPort(h *host, cfg *config.Config) finding {
	f := finding{Name: "Port"}
	if o, ok := installedService(h); ok {
		return checkServicePort(h, o)
	}
	if cfg == nil {
		cfg = &config.Config{}
	}
	port, err := config.ResolvePort(false, 0, nil, cfg)
	if err != nil {
		f.Problem = err.Error() + "."
		f.Fix = fmt.Sprintf("set %s to a number from 1 to 65535, or unset it.", config.EnvPort)
		return f
	}
	if port == 0 {
		f.OK = "any free port is used"
		return f
	}
	return probedPort(h, port, fmt.Sprintf("stop that program, or set \"port\" in the configuration (or %s) to a free port.", config.EnvPort))
}

// installedService reads the options the installed login service starts the
// monitor with; ok is false when there is no service file to read.
func installedService(h *host) (o serviceOptions, ok bool) {
	if h.goos != "darwin" {
		return o, false
	}
	plist, err := servicePlistPath()
	if err != nil {
		return o, false
	}
	_, o, err = readServicePlist(plist)
	return o, err == nil
}

// checkServicePort looks at the port the installed service starts with.
func checkServicePort(h *host, o serviceOptions) finding {
	port, err := o.mainPort()
	if err != nil {
		return finding{
			Name:    "Port",
			Problem: fmt.Sprintf("the port of the installed service is unknown, its settings are not usable: %s.", firstProblem(err)),
			Fix:     "correct the settings file, or run 'agent-monitor service install' again with -config naming a usable one.",
		}
	}
	return probedPort(h, port, "stop that program, or run 'agent-monitor service install' again with -port set to a free port (and the other options you want to keep).")
}

// probedPort is what a probe of the port says; fix is the way out when another
// program holds it.
func probedPort(h *host, port int, fix string) finding {
	f := finding{Name: "Port"}
	switch h.probe(port) {
	case portFree:
		f.OK = fmt.Sprintf("%d on 127.0.0.1 is free", port)
	case portOurs:
		f.OK = fmt.Sprintf("%d on 127.0.0.1 is already served by the monitor", port)
	default:
		f.Problem = fmt.Sprintf("%d on 127.0.0.1 is used by another program.", port)
		f.Fix = fix
	}
	return f
}

// checkService tells whether the login service is installed and loaded.
func checkService(h *host) finding {
	f := finding{Name: "Service"}
	if h.goos != "darwin" {
		f.OK = "not checked, the login service is for macOS only"
		return f
	}
	plist, err := servicePlistPath()
	if err != nil {
		f.Problem = err.Error() + "."
		f.Fix = "set the HOME environment variable."
		return f
	}
	if _, err := os.Stat(plist); err != nil {
		f.Problem = "the login service is not installed."
		f.Fix = "run 'agent-monitor service install'."
		return f
	}
	if _, err := h.ctl.Run("print", serviceTarget()); err != nil {
		f.Problem = fmt.Sprintf("the login service is installed (%s) but not loaded.", plist)
		f.Fix = "run 'agent-monitor service install' to load it."
		return f
	}
	f.OK = fmt.Sprintf("installed and loaded (%s)", serviceLabel)
	return f
}
