package main

import (
	"encoding/xml"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"

	"agentmonitor/internal/config"
)

// parseServiceFlags reads the options of "service install". The code is not
// 0 when the command must stop (2 for a usage problem, 1 for a file that is
// not usable).
func parseServiceFlags(args []string, stderr io.Writer) (serviceOptions, int) {
	var o serviceOptions
	fs := flag.NewFlagSet("agent-monitor service install", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	cfg := fs.String("config", "", "settings file")
	port := fs.Int("port", 0, "main port")
	tport := fs.Int("tailnet-port", 0, "remote listener port")
	if err := fs.Parse(args); err != nil {
		fmt.Fprintf(stderr, "agent-monitor service install: %v\n\n%s", err, serviceUsage)
		return o, 2
	}
	if fs.NArg() > 0 {
		fmt.Fprintf(stderr, "agent-monitor service: unexpected argument %q\n\n%s", fs.Arg(0), serviceUsage)
		return o, 2
	}
	given := map[string]bool{}
	fs.Visit(func(f *flag.Flag) { given[f.Name] = true })
	for name, v := range map[string]int{"port": *port, "tailnet-port": *tport} {
		if given[name] && (v < 1 || v > 65535) {
			fmt.Fprintf(stderr, "agent-monitor service install: -%s is %d; it must be between 1 and 65535\n", name, v)
			return o, 2
		}
	}
	if given["port"] && given["tailnet-port"] && *port == *tport {
		fmt.Fprintln(stderr, "agent-monitor service install: -port and -tailnet-port must differ")
		return o, 2
	}
	o.Port, o.TailnetPort = *port, *tport
	if given["config"] {
		if strings.TrimSpace(*cfg) == "" {
			fmt.Fprintln(stderr, "agent-monitor service install: -config is empty")
			return o, 2
		}
		abs, err := filepath.Abs(config.ExpandHome(*cfg))
		if err != nil {
			fmt.Fprintf(stderr, "agent-monitor service install: cannot make %s an absolute path: %v\n", *cfg, err)
			return o, 1
		}
		if _, err := os.Stat(abs); err != nil {
			fmt.Fprintf(stderr, "agent-monitor service install: cannot read the settings file %s: %v\n", abs, err)
			return o, 1
		}
		o.Config = abs
	}
	return o, 0
}

// checkServiceOptions tells whether "agent-monitor serve" with these options
// would start. The service restarts the program after every failed exit, so a
// start that cannot work must never be written: it would fail and start again
// every few seconds. It loads the settings file the way serve does (the
// service has no environment variables), checks it as "agent-monitor check"
// does, resolves the ports, and refuses a port that another program holds.
// While the service is loaded, a busy port is its own and is not counted.
func checkServiceOptions(h *host, o serviceOptions, loaded func() bool, stderr io.Writer) bool {
	bad := func(format string, a ...any) bool {
		fmt.Fprintf(stderr, "agent-monitor service install: "+format+"\nNothing was written: the service would stop at once and be started again every %d seconds.\n", append(a, serviceThrottle)...)
		return false
	}
	noEnv := func(string) string { return "" }
	cfg, origin, err := config.Resolve(config.ResolveOptions{ConfigFlag: o.Config, Getenv: noEnv})
	if err != nil {
		describeProblems(stderr, origin, err)
		return bad("the settings file is not valid; fix it ('agent-monitor check' lists the problems).")
	}
	if _, ok := checkSetup(stderr, cfg, origin); !ok {
		return bad("the theme or designs are not valid; fix them ('agent-monitor check' lists the problems).")
	}
	port, err := config.ResolvePort(o.Port > 0, o.Port, noEnv, cfg)
	if err != nil {
		return bad("%v.", err)
	}
	rport, err := cfg.ResolveRemote(o.TailnetPort, port)
	if err != nil {
		return bad("%v.", err)
	}
	for _, p := range []int{port, rport} {
		if p != 0 && h.probe(p) == portBusy && !loaded() {
			return bad("port %d on 127.0.0.1 is used by another program; give -port or -tailnet-port a free port, or stop that program.", p)
		}
	}
	return true
}

// errNotOurs is all that is said of a service file "service install" did not
// write: anything else there than what it writes, whatever its shape.
var errNotOurs = errors.New("the login service uses a file that service install did not write, so its port is not known from it")

// readServiceFile returns the program and the options the installed service
// file starts it with. The error wraps fs.ErrNotExist when nothing is there,
// and is errNotOurs unless the file is, byte for byte, what "service install"
// writes for that program and those options. The first version wrote the same
// text with serve alone, so its files are among them.
func readServiceFile(path string) (exe string, o serviceOptions, err error) {
	st, err := os.Lstat(path) // a link is not a file it wrote, wherever it leads
	if errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ENOTDIR) {
		return "", o, &fs.PathError{Op: "open", Path: path, Err: syscall.ENOENT}
	}
	if err != nil || !st.Mode().IsRegular() {
		return "", o, errNotOurs
	}
	data, readErr := os.ReadFile(path)
	logPath, homeErr := serviceLogPath()
	exe, o = programAndOptions(data)
	if readErr != nil || homeErr != nil || !installable(exe, o) || servicePlist(exe, logPath, o) != string(data) {
		return "", serviceOptions{}, errNotOurs
	}
	return exe, o, nil
}

// programAndOptions takes the program and the options from the arguments in a
// service file. Whether the file holds these and nothing else is for the
// caller to compare.
func programAndOptions(data []byte) (exe string, o serviceOptions) {
	var file struct {
		Args []string `xml:"dict>array>string"` // ProgramArguments
	}
	if xml.Unmarshal(data, &file) != nil || len(file.Args) == 0 {
		return "", o
	}
	for i := 2; i+1 < len(file.Args); i += 2 { // after the program and "serve"
		switch value := file.Args[i+1]; file.Args[i] {
		case "-config":
			o.Config = value
		case "-port":
			o.Port, _ = strconv.Atoi(value)
		case "-tailnet-port":
			o.TailnetPort, _ = strconv.Atoi(value)
		}
	}
	return file.Args[0], o
}

// installable tells whether "service install" can write these values: clean
// absolute paths, and ports in range that differ.
func installable(exe string, o serviceOptions) bool {
	absolute := func(p string) bool { return filepath.IsAbs(p) && filepath.Clean(p) == p }
	return absolute(exe) && (o.Config == "" || absolute(o.Config)) &&
		o.Port <= 65535 && o.TailnetPort <= 65535 && (o.Port == 0 || o.Port != o.TailnetPort)
}

// loadAdvice is the way to load the installed service. A file "service install"
// did not write is loaded as it is, never replaced.
func loadAdvice(plist string) string {
	if _, _, err := readServiceFile(plist); !errors.Is(err, errNotOurs) {
		return "run 'agent-monitor service install' to load it."
	}
	if st, err := os.Stat(plist); err != nil || !st.Mode().IsRegular() {
		return "look at " + plist + ", which leads to no file that can be loaded."
	}
	return "run 'agent-monitor service restart' to load it."
}

// installedService reads the options the installed login service starts the
// monitor with. installed is false when there is no service file. With a file
// "service install" did not write the error is errNotOurs: nothing is then
// known about the service's port.
func installedService() (o serviceOptions, installed bool, err error) {
	plist, err := servicePlistPath()
	if err != nil {
		return o, false, nil // without a home folder there is no service file
	}
	_, o, err = readServiceFile(plist)
	if errors.Is(err, fs.ErrNotExist) {
		return o, false, nil
	}
	return o, true, err
}

// mainPort is the port the monitor listens on when started with these
// options: the given port, else the one in the settings file it is started
// with, else the default settings file, else the default port. The service has
// no environment variables, so none count. The error tells that the settings
// file is not usable.
func (o serviceOptions) mainPort() (int, error) {
	if o.Port > 0 {
		return o.Port, nil
	}
	noEnv := func(string) string { return "" }
	cfg, _, err := config.Resolve(config.ResolveOptions{ConfigFlag: o.Config, Getenv: noEnv})
	if err != nil {
		return 0, err
	}
	return cfg.EffectivePort(), nil
}

// urlFor is the address the monitor answers at when started with these
// options; with an unusable settings file, that of the default port.
func (o serviceOptions) urlFor() string {
	port, err := o.mainPort()
	if err != nil {
		port = config.DefaultPort
	}
	return fmt.Sprintf("http://127.0.0.1:%d/", port)
}

func serviceShow(h *host, stdout, stderr io.Writer) int {
	plist, err := servicePlistPath()
	if err != nil {
		fmt.Fprintf(stderr, "agent-monitor service show: %v\n", err)
		return 1
	}
	exe, o, err := readServiceFile(plist)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		fmt.Fprintf(stderr, "agent-monitor service show: %v\nFix: run 'agent-monitor service install'.\n", err)
		return 1
	case err != nil:
		fmt.Fprintf(stderr, "agent-monitor service show: %v (%s)\n", err, plist)
		if !isLoaded(h) {
			fmt.Fprintf(stderr, "Fix: %s\n", loadAdvice(plist))
		}
		return 1
	}
	or := func(s, none string) string {
		if s == "" || s == "0" {
			return none
		}
		return s
	}
	fmt.Fprintf(stdout, "File:        %s\n", plist)
	fmt.Fprintf(stdout, "Program:     %s\n", exe)
	fmt.Fprintf(stdout, "Starts with: %s\n", strings.Join(o.args(), " "))
	fmt.Fprintf(stdout, "Settings:    %s\n", or(o.Config, "(the default settings file)"))
	fmt.Fprintf(stdout, "Port:        %s\n", or(strconv.Itoa(o.Port), "(from the settings file)"))
	fmt.Fprintf(stdout, "Remote port: %s\n", or(strconv.Itoa(o.TailnetPort), "(from the settings file; off unless access.tailnet is on)"))
	fmt.Fprintf(stdout, "Address:     %s\n", o.urlFor())
	fmt.Fprintln(stdout, "Keep alive:  started at login and again after a crash")
	return 0
}
