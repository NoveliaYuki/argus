package main

import (
	"context"
	"io"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"time"

	"agentmonitor/internal/config"
)

// The setup commands (init, doctor and service) look at the computer
// through a host, so that their tests can stand in for the operating
// system, the PATH, the program's own file, the port and launchctl.

// launchctl runs the macOS launchctl program with the given arguments and
// returns its combined output.
type launchctl interface {
	Run(args ...string) (string, error)
}

// portState is what a probe of one port on 127.0.0.1 found.
type portState int

const (
	portFree portState = iota // nothing listens there
	portOurs                  // this program's page is served there
	portBusy                  // something else listens there
)

type host struct {
	goos     string
	lookPath func(file string) (string, error)
	exe      func() (string, error)
	ctl      launchctl
	probe    func(port int) portState
	sleep    func(time.Duration)
}

// realHost is the computer the program runs on.
func realHost() *host {
	return &host{
		goos:     runtime.GOOS,
		lookPath: exec.LookPath,
		exe:      os.Executable,
		ctl:      execLaunchctl{},
		probe:    probeLoopbackPort,
		sleep:    time.Sleep,
	}
}

// currentHost makes the host of a command (tests replace it).
var currentHost = realHost

// setupCommand runs init, doctor or service when args names one of them;
// ok is false for anything else, which the usual commands handle.
func setupCommand(args []string, stdout, stderr io.Writer) (code int, ok bool) {
	if len(args) == 0 {
		return 0, false
	}
	switch args[0] {
	case "init":
		return initCommand(currentHost(), args[1:], stdout, stderr), true
	case "doctor":
		return doctorCommand(currentHost(), args[1:], stdout, stderr), true
	case "service":
		return serviceCommand(currentHost(), args[1:], stdout, stderr), true
	}
	return 0, false
}

// execLaunchctl runs the real launchctl.
type execLaunchctl struct{}

func (execLaunchctl) Run(args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "launchctl", args...).CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

// orcaInfo is what the computer says about Orca.
type orcaInfo struct {
	Command string // the command as configured ("orca" or a path)
	Path    string // where it was found ("" when it was not)
	BotsDir string
	BotsErr error // nil when the folder can be read
}

// findOrca looks for Orca the way the live source does: its command (the
// configured one, "orca" by default) and its bots folder. A nil
// configuration means the defaults.
func findOrca(h *host, cfg *config.Config) orcaInfo {
	if cfg == nil {
		cfg = &config.Config{}
	}
	in := orcaInfo{Command: cfg.OrcaCommand(), BotsDir: cfg.BotsDir()}
	if p, err := h.lookPath(in.Command); err == nil {
		in.Path = p
	}
	_, in.BotsErr = os.ReadDir(in.BotsDir)
	return in
}

// withTilde writes a path under the home folder as "~/...", so nothing
// personal ends up in a file that is written for later.
func withTilde(p string) string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" || home == "/" {
		return p
	}
	if p == home {
		return "~"
	}
	if rest, ok := strings.CutPrefix(p, home+string(os.PathSeparator)); ok {
		return "~/" + strings.ReplaceAll(rest, string(os.PathSeparator), "/")
	}
	return p
}

// monitorURL is the address the monitor shows its page at: the one the
// installed service starts it with, else the default configuration file's
// (the default port without one). The error tells that a service is installed
// whose file does not say it.
func monitorURL() (string, error) {
	o, _, err := installedService()
	if err != nil {
		return "", err
	}
	return o.urlFor(), nil
}
