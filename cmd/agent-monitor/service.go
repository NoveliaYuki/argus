package main

import (
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// The login service: a launchd agent in the user's LaunchAgents folder that
// starts the monitor at login and starts it again after it stopped
// unexpectedly. It is macOS only. The program writes only this one file and
// its own log folder.

const (
	// serviceLabel names the service; the file is <label>.plist.
	serviceLabel = "app.agent-monitor"
	// legacyLabel is the label the macOS install script uses.
	legacyLabel = "local.agent-monitor"
	// servicePath is the PATH the service starts with, so that it finds
	// orca and the container tools in their usual places.
	servicePath = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
	// serviceThrottle is the least number of seconds between two starts.
	serviceThrottle = 10
)

const serviceUsage = `Usage: agent-monitor service install [-config FILE] [-port N] [-tailnet-port N]
       agent-monitor service uninstall | restart | status | show

Manages the login service (a launchd agent, macOS only) that starts the
monitor at login and starts it again after it stopped unexpectedly.

  install     write ~/Library/LaunchAgents/app.agent-monitor.plist and load it;
              the service starts "agent-monitor serve" with exactly the options
              given here (none given: the program's own defaults)
                -config FILE       the settings file (written as an absolute path)
                -port N            the main port, 1-65535
                -tailnet-port N    the remote listener's port (needs access.tailnet)
  uninstall   unload it and remove the file (the logs stay)
  restart     start the monitor again now
  status      say whether it is installed and running
  show        print the options the installed service starts the monitor with
`

func launchAgentsDir() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("cannot find your home folder: %w", err)
	}
	return filepath.Join(home, "Library", "LaunchAgents"), nil
}

func servicePlistPath() (string, error) {
	dir, err := launchAgentsDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, serviceLabel+".plist"), nil
}

// serviceLogPath is the service's log file, in the program's own folder.
func serviceLogPath() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("cannot find your home folder: %w", err)
	}
	return filepath.Join(home, "Library", "Logs", "agent-monitor", "agent-monitor.log"), nil
}

// serviceDomain is the launchd domain of this user's login session.
func serviceDomain() string { return "gui/" + strconv.Itoa(os.Getuid()) }

// serviceTarget names the service inside that domain.
func serviceTarget() string { return serviceDomain() + "/" + serviceLabel }

// serviceOptions are the settings the service starts the program with. A
// zero value is "not given": the program then uses its own default.
type serviceOptions struct {
	Config      string // absolute path of the settings file
	Port        int    // the main port (-port)
	TailnetPort int    // the remote listener's port (-tailnet-port)
}

// args are the program's arguments: serve, then exactly the given options.
func (o serviceOptions) args() []string {
	a := []string{"serve"}
	if o.Config != "" {
		a = append(a, "-config", o.Config)
	}
	if o.Port > 0 {
		a = append(a, "-port", strconv.Itoa(o.Port))
	}
	if o.TailnetPort > 0 {
		a = append(a, "-tailnet-port", strconv.Itoa(o.TailnetPort))
	}
	return a
}

// servicePlist is the text of the service's file: the program at its
// absolute path with the given options, started at login and kept running
// (started again after a crash), with a throttle between restarts. It holds
// no secrets.
func servicePlist(exe, logPath string, opts serviceOptions) string {
	esc := func(s string) string {
		var b bytes.Buffer
		_ = xml.EscapeText(&b, []byte(s)) // a buffer takes every write
		return b.String()
	}
	var argLines strings.Builder
	for _, a := range opts.args() {
		argLines.WriteString("\t\t<string>" + esc(a) + "</string>\n")
	}
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>` + serviceLabel + `</string>
	<key>ProgramArguments</key>
	<array>
		<string>` + esc(exe) + `</string>
` + argLines.String() + `	</array>
	<key>EnvironmentVariables</key>
	<dict>
		<key>PATH</key>
		<string>` + servicePath + `</string>
	</dict>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<dict>
		<key>SuccessfulExit</key>
		<false/>
	</dict>
	<key>ThrottleInterval</key>
	<integer>` + strconv.Itoa(serviceThrottle) + `</integer>
	<key>ProcessType</key>
	<string>Background</string>
	<key>StandardOutPath</key>
	<string>` + esc(logPath) + `</string>
	<key>StandardErrorPath</key>
	<string>` + esc(logPath) + `</string>
</dict>
</plist>
`
}

func serviceCommand(h *host, args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 || args[0] == "-h" || args[0] == "-help" || args[0] == "--help" || args[0] == "help" {
		fmt.Fprint(stdout, serviceUsage)
		if len(args) == 0 {
			return 2
		}
		return 0
	}
	var opts serviceOptions
	if args[0] == "install" {
		o, code := parseServiceFlags(args[1:], stderr)
		if code != 0 {
			return code
		}
		opts, args = o, args[:1]
	}
	if len(args) > 1 {
		fmt.Fprintf(stderr, "agent-monitor service: unexpected argument %q\n\n%s", args[1], serviceUsage)
		return 2
	}
	action := serviceAction(args[0], opts)
	if action == nil {
		fmt.Fprintf(stderr, "agent-monitor service: unknown action %q\n\n%s", args[0], serviceUsage)
		return 2
	}
	if h.goos != "darwin" {
		fmt.Fprintln(stderr, "agent-monitor service: this command is for macOS, where it manages a launchd service; see docs/PLATFORMS.md for Linux and Windows.")
		return 1
	}
	return action(h, stdout, stderr)
}

// serviceAction is what an action of "service" runs; nil for an unknown one.
func serviceAction(name string, opts serviceOptions) func(*host, io.Writer, io.Writer) int {
	switch name {
	case "install":
		return func(h *host, stdout, stderr io.Writer) int { return serviceInstall(h, opts, stdout, stderr) }
	case "show":
		return serviceShow
	case "uninstall":
		return serviceUninstall
	case "restart":
		return serviceRestart
	case "status":
		return serviceStatus
	}
	return nil
}

// isLoaded tells whether launchd knows the service.
func isLoaded(h *host) bool {
	_, err := h.ctl.Run("print", serviceTarget())
	return err == nil
}

// waitUnloaded waits a few seconds for launchd to let go of the service
// after a bootout (it returns before the old process is gone).
func waitUnloaded(h *host) {
	for i := 0; i < 20 && isLoaded(h); i++ {
		h.sleep(250 * time.Millisecond)
	}
}

func serviceInstall(h *host, opts serviceOptions, stdout, stderr io.Writer) int {
	fail := func(format string, a ...any) int {
		fmt.Fprintf(stderr, "agent-monitor service install: "+format+"\n", a...)
		return 1
	}
	at, err := installPaths(h)
	if err != nil {
		return fail("%v", err)
	}
	if !checkServiceOptions(h, opts, func() bool { return isLoaded(h) }, stderr) {
		return 1
	}
	changed, err := writeService(at, opts, stdout)
	if err != nil {
		return fail("%v", err)
	}
	if isLoaded(h) {
		if !changed {
			fmt.Fprintf(stdout, "The service %s is already loaded, so there is nothing more to do.\n", serviceLabel)
			return 0
		}
		fmt.Fprintf(stdout, "Unloading the old service: launchctl bootout %s\n", serviceTarget())
		if out, err := h.ctl.Run("bootout", serviceTarget()); err != nil {
			return fail("launchctl bootout failed: %s", launchctlReason(out, err))
		}
		waitUnloaded(h)
	}
	fmt.Fprintf(stdout, "Loading the service: launchctl bootstrap %s %s\n", serviceDomain(), at.plist)
	if out, err := h.ctl.Run("bootstrap", serviceDomain(), at.plist); err != nil {
		return fail("launchctl bootstrap failed: %s", launchctlReason(out, err))
	}
	fmt.Fprintf(stdout, "The monitor now starts at login. Open %s\n", opts.urlFor())
	return 0
}

// servicePaths are the files an installed service is made of.
type servicePaths struct{ plist, log, exe string }

// installPaths finds them, and refuses while the older service is installed or
// when the service's file is not one "service install" wrote.
func installPaths(h *host) (at servicePaths, err error) {
	if at.plist, err = servicePlistPath(); err != nil {
		return at, err
	}
	if at.log, err = serviceLogPath(); err != nil {
		return at, err
	}
	if old := filepath.Join(filepath.Dir(at.plist), legacyLabel+".plist"); fileExists(old) {
		return at, fmt.Errorf("the older service %s is installed and would fight for the same port.\nFix: remove it first with packaging/macos/remove.sh, then run this again.", old)
	}
	if _, _, err := readServiceFile(at.plist); errors.Is(err, errNotOurs) {
		return at, fmt.Errorf("%w (%s).\nIt is not replaced, and nothing was changed. Fix: to have it replaced, move the file away first, then run this again.", err, at.plist)
	}
	at.exe, err = h.exe()
	if err == nil {
		at.exe, err = filepath.Abs(at.exe)
	}
	if err != nil {
		return at, fmt.Errorf("cannot find the program's own file: %w", err)
	}
	return at, nil
}

// writeService makes the log folder and writes the service's file when it
// differs from the one there.
func writeService(at servicePaths, opts serviceOptions, stdout io.Writer) (changed bool, err error) {
	want := servicePlist(at.exe, at.log, opts)
	have, _ := os.ReadFile(at.plist) // none, or unreadable: it is written
	changed = string(have) != want

	if err := os.MkdirAll(filepath.Dir(at.log), 0o755); err != nil {
		return false, fmt.Errorf("cannot make the log folder %s: %w", filepath.Dir(at.log), err)
	}
	fmt.Fprintf(stdout, "Logs go to %s.\n", at.log)
	if !changed {
		fmt.Fprintf(stdout, "%s is up to date.\n", at.plist)
		return false, nil
	}
	if err := os.MkdirAll(filepath.Dir(at.plist), 0o755); err != nil {
		return false, fmt.Errorf("cannot make the folder %s: %w", filepath.Dir(at.plist), err)
	}
	if err := writeFileAtomic(at.plist, []byte(want)); err != nil {
		return false, fmt.Errorf("cannot write %s: %w", at.plist, err)
	}
	fmt.Fprintf(stdout, "Wrote %s (starts %s serve at login, restarts it after a crash).\n", at.plist, at.exe)
	return true, nil
}

func serviceUninstall(h *host, stdout, stderr io.Writer) int {
	plist, err := servicePlistPath()
	if err != nil {
		fmt.Fprintf(stderr, "agent-monitor service uninstall: %v\n", err)
		return 1
	}
	loaded := isLoaded(h)
	if !loaded && !fileExists(plist) {
		fmt.Fprintf(stdout, "The service %s is not installed, so there is nothing to remove.\n", serviceLabel)
		return 0
	}
	if loaded {
		fmt.Fprintf(stdout, "Unloading the service: launchctl bootout %s\n", serviceTarget())
		if out, err := h.ctl.Run("bootout", serviceTarget()); err != nil {
			fmt.Fprintf(stderr, "agent-monitor service uninstall: launchctl bootout failed: %s\n", launchctlReason(out, err))
			return 1
		}
		waitUnloaded(h)
	}
	if err := os.Remove(plist); err != nil && !errors.Is(err, fs.ErrNotExist) {
		fmt.Fprintf(stderr, "agent-monitor service uninstall: cannot remove %s: %v\n", plist, err)
		return 1
	}
	fmt.Fprintf(stdout, "Removed %s. The logs are kept.\n", plist)
	return 0
}

func serviceRestart(h *host, stdout, stderr io.Writer) int {
	plist, err := servicePlistPath()
	if err != nil {
		fmt.Fprintf(stderr, "agent-monitor service restart: %v\n", err)
		return 1
	}
	if !fileExists(plist) {
		if _, _, err := readServiceFile(plist); errors.Is(err, errNotOurs) { // a link to nothing
			fmt.Fprintf(stderr, "agent-monitor service restart: %v.\nFix: %s\n", err, loadAdvice(plist))
			return 1
		}
		fmt.Fprintln(stderr, "agent-monitor service restart: the service is not installed.\nFix: run 'agent-monitor service install'.")
		return 1
	}
	if !isLoaded(h) {
		fmt.Fprintf(stdout, "The service was not loaded. Loading it: launchctl bootstrap %s %s\n", serviceDomain(), plist)
		if out, err := h.ctl.Run("bootstrap", serviceDomain(), plist); err != nil {
			fmt.Fprintf(stderr, "agent-monitor service restart: launchctl bootstrap failed: %s\n", launchctlReason(out, err))
			return 1
		}
		fmt.Fprintf(stdout, "Started. %s\n", openMonitor())
		return 0
	}
	fmt.Fprintf(stdout, "Restarting: launchctl kickstart -k %s\n", serviceTarget())
	if out, err := h.ctl.Run("kickstart", "-k", serviceTarget()); err != nil {
		fmt.Fprintf(stderr, "agent-monitor service restart: launchctl kickstart failed: %s\n", launchctlReason(out, err))
		return 1
	}
	fmt.Fprintf(stdout, "Restarted. %s\n", openMonitor())
	return 0
}

// openMonitor says where to open the monitor, or why that is not known.
func openMonitor() string {
	url, err := monitorURL()
	if err != nil {
		return "The address is not known: " + err.Error()
	}
	return "Open " + url
}

var pidLine = regexp.MustCompile(`(?m)^\s*pid = (\d+)\s*$`)

func serviceStatus(h *host, stdout, stderr io.Writer) int {
	plist, err := servicePlistPath()
	if err != nil {
		fmt.Fprintf(stderr, "agent-monitor service status: %v\n", err)
		return 1
	}
	logPath, _ := serviceLogPath()
	_, _, fileErr := readServiceFile(plist)
	installed := !errors.Is(fileErr, fs.ErrNotExist)
	out, err := h.ctl.Run("print", serviceTarget())
	loaded := err == nil

	yesNo := func(b bool) string {
		if b {
			return "yes"
		}
		return "no"
	}
	fmt.Fprintf(stdout, "Service:   %s\n", serviceLabel)
	fmt.Fprintf(stdout, "Installed: %s (%s)\n", yesNo(installed), plist)
	fmt.Fprintf(stdout, "Loaded:    %s\n", yesNo(loaded))
	if m := pidLine.FindStringSubmatch(out); loaded && m != nil {
		fmt.Fprintf(stdout, "Running:   yes (process %s)\n", m[1])
	} else if loaded {
		fmt.Fprintln(stdout, "Running:   no (loaded, waiting to start)")
	}
	fmt.Fprintf(stdout, "Log:       %s\n", logPath)
	address, err := monitorURL()
	if err != nil {
		address = "not known: " + err.Error()
	}
	fmt.Fprintf(stdout, "Address:   %s\n", address)
	switch {
	case installed && loaded:
		return 0
	case installed:
		fmt.Fprintf(stdout, "Fix: %s\n", loadAdvice(plist))
	default:
		fmt.Fprintln(stdout, "Fix: run 'agent-monitor service install'.")
	}
	return 1
}

func fileExists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

// launchctlReason is launchctl's own explanation, or the error.
func launchctlReason(out string, err error) string {
	if out = strings.TrimSpace(out); out != "" {
		return out
	}
	return err.Error()
}

// writeFileAtomic writes a file by making a new one beside it and renaming.
func writeFileAtomic(path string, data []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".service-*")
	if err != nil {
		return err
	}
	name := tmp.Name()
	_, err = tmp.Write(data)
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Chmod(name, 0o644)
	}
	if err == nil {
		err = os.Rename(name, path)
	}
	if err != nil {
		_ = os.Remove(name) // the failure to tell is the one above
	}
	return err
}
