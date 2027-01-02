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

// errOtherStarter tells that a service file starts something else than
// "serve", a wrapper script say: "service install" did not write it.
var errOtherStarter = errors.New("does not start the monitor with serve")

// foreignService says of the service file at path why "service install" did not
// write it, in words that follow the path. It is empty for a file it wrote, and
// when there is no file there.
func foreignService(path string) string {
	if st, err := os.Stat(path); err != nil || !st.Mode().IsRegular() {
		return "" // writing or removing it tells what is wrong there
	}
	_, _, err := readServicePlist(path)
	switch {
	case err == nil:
		return ""
	case errors.Is(err, errOtherStarter):
		return "starts the monitor through another program"
	}
	return "cannot be read as a service file"
}

// loadAdvice is the way to load the installed service. A file "service install"
// did not write is loaded as it is, never replaced.
func loadAdvice(plist string) string {
	if foreignService(plist) != "" {
		return "run 'agent-monitor service restart' to load it."
	}
	return "run 'agent-monitor service install' to load it."
}

// installedService reads the options the installed login service starts the
// monitor with. installed is false when there is no service file. With a file
// that does not tell the options, the error says so in words for the user:
// nothing is then known about the service's port.
func installedService() (o serviceOptions, installed bool, err error) {
	plist, err := servicePlistPath()
	if err != nil {
		return o, false, nil // without a home folder there is no service file
	}
	_, o, err = readServicePlist(plist)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return o, false, nil
	case errors.Is(err, errOtherStarter):
		return o, true, errors.New("the login service starts the monitor through another program, so its port is not known from the service file")
	case err != nil:
		return o, true, fmt.Errorf("the login service's file cannot be read, so its port is not known (%w)", err)
	}
	return o, true, nil
}

// readServicePlist returns the program and the options an installed service
// file starts it with.
func readServicePlist(path string) (exe string, o serviceOptions, err error) {
	f, err := os.Open(path)
	if err != nil {
		return "", o, err
	}
	defer func() { _ = f.Close() }() // only read
	strs, err := programArguments(xml.NewDecoder(f))
	if err != nil {
		return "", o, fmt.Errorf("%s is not a service file: %w", path, err)
	}
	if len(strs) < 2 || strs[1] != "serve" {
		return "", o, fmt.Errorf("%s %w", path, errOtherStarter)
	}
	o = optionsFromArgs(strs[2:])
	return strs[0], o, nil
}

// plistReader is where the reading of a service file stands.
type plistReader struct {
	dec             *xml.Decoder
	strs            []string // the strings of ProgramArguments
	inArgs, wantKey bool
	key             string // the last <key> read
}

// programArguments reads the program and its arguments from a property list.
func programArguments(dec *xml.Decoder) ([]string, error) {
	p := &plistReader{dec: dec}
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			return p.strs, nil
		}
		if err != nil {
			return nil, err
		}
		p.take(tok)
	}
}

func (p *plistReader) take(tok xml.Token) {
	switch t := tok.(type) {
	case xml.StartElement:
		p.open(t)
	case xml.CharData:
		if p.wantKey {
			p.key = strings.TrimSpace(string(t))
			p.wantKey = false
		}
	case xml.EndElement:
		if t.Name.Local == "array" {
			p.inArgs = false
		}
	}
}

func (p *plistReader) open(t xml.StartElement) {
	p.wantKey = t.Name.Local == "key"
	if t.Name.Local == "array" && p.key == "ProgramArguments" {
		p.inArgs = true
	}
	if t.Name.Local == "string" && p.inArgs {
		var s string
		// A broken one is left empty; the decoder tells of it at its next token.
		_ = p.dec.DecodeElement(&s, &t)
		p.strs = append(p.strs, s)
	}
}

// optionsFromArgs reads back what serviceOptions.args wrote.
func optionsFromArgs(a []string) (o serviceOptions) {
	for i := 0; i+1 < len(a); i += 2 {
		switch a[i] {
		case "-config":
			o.Config = a[i+1]
		case "-port":
			o.Port, _ = strconv.Atoi(a[i+1])
		case "-tailnet-port":
			o.TailnetPort, _ = strconv.Atoi(a[i+1])
		}
	}
	return o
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
	exe, o, err := readServicePlist(plist)
	if err != nil {
		fmt.Fprintf(stderr, "agent-monitor service show: %v\n", err)
		switch {
		case foreignService(plist) == "":
			fmt.Fprintln(stderr, "Fix: run 'agent-monitor service install'.")
		case !isLoaded(h):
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
