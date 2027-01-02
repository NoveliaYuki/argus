package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"math"
	"mime"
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
installed, the port is the one the service starts with. A service file that
"service install" did not write does not tell the port; then only the port of a
configuration you name (-config, AGENT_MONITOR_CONFIG or AGENT_MONITOR_PORT)
is checked.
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
		checkPort(h, *file, cfg),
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
// there, and when that fails it asks what is served, to tell this program from
// another one. One GET of the front page knows the page. A monitor without
// pages (-no-web) answers it with a bare 404, and only then a second GET asks
// /api/health. No redirect is followed, so no other address is ever asked.
func probeLoopbackPort(port int) portState {
	addr := net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
	if ln, err := net.Listen("tcp", addr); err == nil {
		_ = ln.Close() // it was opened only to see whether it opens
		return portFree
	}
	client := &http.Client{
		Timeout:       2 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	front, err := client.Get("http://" + addr + "/")
	if err != nil {
		return portBusy
	}
	defer func() { _ = front.Body.Close() }() // only read
	body, _ := io.ReadAll(io.LimitReader(front.Body, 64<<10))
	// A server built before the page was renamed may be the one running.
	page := string(body)
	if strings.Contains(page, "<title>Argus</title>") || strings.Contains(page, "<title>agent-monitor</title>") {
		return portOurs
	}
	if front.StatusCode == http.StatusNotFound && page == "" && servesMonitorHealth(client, "http://"+addr+"/api/health") {
		return portOurs
	}
	return portBusy
}

// servesMonitorHealth tells whether url answers as the monitor's GET
// /api/health does: JSON with exactly ok (true), version and
// dropped_subscribers. Anything less or more is another program's.
func servesMonitorHealth(client *http.Client, url string) bool {
	resp, err := client.Get(url)
	if err != nil {
		return false
	}
	defer func() { _ = resp.Body.Close() }() // only read
	kind, _, err := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	if err != nil || kind != "application/json" || resp.StatusCode != http.StatusOK {
		return false
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if err != nil {
		return false
	}
	var health map[string]any
	if err := json.Unmarshal(body, &health); err != nil || len(health) != 3 {
		return false
	}
	_, hasVersion := health["version"].(string)
	dropped, hasDropped := health["dropped_subscribers"].(float64)
	return health["ok"] == true && hasVersion && hasDropped && dropped >= 0 && dropped == math.Trunc(dropped)
}

// checkPort tells whether the monitor's port, on 127.0.0.1 only, is free or
// already served by this program. With the login service installed that is
// the port the service starts with; otherwise it is the one of doctor's own
// configuration (the -config file, if any) and environment.
func checkPort(h *host, file string, cfg *config.Config) finding {
	if h.goos == "darwin" {
		o, installed, err := installedService()
		if err != nil {
			return checkUnknownServicePort(h, file, cfg, err)
		}
		if installed {
			return checkServicePort(h, o)
		}
	}
	return checkOwnPort(h, cfg, "")
}

// checkUnknownServicePort is for an installed service whose file "service
// install" did not write, which is no fault of the setup. Nothing is claimed
// about that port; the one of a configuration the user named is checked, when
// there is one.
func checkUnknownServicePort(h *host, file string, cfg *config.Config, why error) finding {
	notChecked := finding{Name: "Port", OK: "not checked: " + why.Error()}
	source := "the port of the configuration you named"
	switch {
	case strings.TrimSpace(os.Getenv(config.EnvPort)) != "":
		source = "the port " + config.EnvPort + " names"
	case file == "" && os.Getenv(config.EnvConfig) == "":
		notChecked.OK += " (-config <file> checks the port of that configuration)"
		return notChecked
	case cfg == nil: // the Configuration check tells what is wrong with it
		return notChecked
	}
	return checkOwnPort(h, cfg, " ("+source+"; the service's own port is not known)")
}

// checkOwnPort looks at the port of doctor's own configuration and
// environment; note says in the line whose port that is.
func checkOwnPort(h *host, cfg *config.Config, note string) finding {
	f := finding{Name: "Port"}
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
		f.OK = "any free port is used" + note
		return f
	}
	return probedPort(h, port, note, fmt.Sprintf("stop that program, or set \"port\" in the configuration (or %s) to a free port.", config.EnvPort))
}

// checkServicePort looks at the port the installed service starts with.
func checkServicePort(h *host, o serviceOptions) finding {
	port, err := o.mainPort()
	if err != nil {
		why := firstProblem(err)
		// A missing file is told as the service's: doctor has a -config of its own.
		if _, statErr := os.Stat(o.Config); o.Config != "" && errors.Is(statErr, fs.ErrNotExist) {
			why = "there is no file at " + o.Config + ", the settings file the service starts with"
		}
		return finding{
			Name:    "Port",
			Problem: fmt.Sprintf("the port of the installed service is unknown, its settings are not usable: %s.", why),
			Fix:     "correct the settings file, or run 'agent-monitor service install' again with -config naming a usable one.",
		}
	}
	return probedPort(h, port, "", "stop that program, or run 'agent-monitor service install' again with -port set to a free port (and the other options you want to keep).")
}

// probedPort is what a probe of the port says; note follows what was seen and
// fix is the way out when another program holds the port.
func probedPort(h *host, port int, note, fix string) finding {
	f := finding{Name: "Port"}
	switch h.probe(port) {
	case portFree:
		f.OK = fmt.Sprintf("%d on 127.0.0.1 is free%s", port, note)
	case portOurs:
		f.OK = fmt.Sprintf("%d on 127.0.0.1 is already served by the monitor%s", port, note)
	default:
		f.Problem = fmt.Sprintf("%d on 127.0.0.1 is used by another program%s.", port, note)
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
	if _, _, err := readServiceFile(plist); errors.Is(err, fs.ErrNotExist) {
		f.Problem = "the login service is not installed."
		f.Fix = "run 'agent-monitor service install'."
		return f
	}
	if _, err := h.ctl.Run("print", serviceTarget()); err != nil {
		f.Problem = fmt.Sprintf("the login service is installed (%s) but not loaded.", plist)
		f.Fix = loadAdvice(plist)
		return f
	}
	f.OK = fmt.Sprintf("installed and loaded (%s)", serviceLabel)
	return f
}
