package main

import (
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

const validDemoConfig = `{"version":1,"source":{"kind":"demo"},"bots":[{"id":"a"}]}`

// healthy makes a computer on which every check passes: Orca found with
// its bots folder, a valid configuration, a free port and the service
// installed and loaded.
func healthy(t *testing.T) (*host, *fakeLaunchctl, string) {
	t.Helper()
	home := isolate(t)
	h, ctl := testHost()
	if err := os.MkdirAll(filepath.Join(home, ".orca", "bots"), 0o755); err != nil {
		t.Fatal(err)
	}
	if code, _, errb := setup(t, h, "init"); code != 0 {
		t.Fatalf("init: %s", errb)
	}
	if code, _, errb := setup(t, h, "service", "install"); code != 0 {
		t.Fatalf("service install: %s", errb)
	}
	return h, ctl, home
}

func TestDoctorIsQuietWhenEverythingIsFine(t *testing.T) {
	h, _, _ := healthy(t)
	code, out, errb := setup(t, h, "doctor")
	if code != 0 || errb != "" {
		t.Fatalf("code %d, stderr %q:\n%s", code, errb, out)
	}
	lines := strings.Split(strings.TrimSpace(out), "\n")
	if len(lines) != 4 {
		t.Fatalf("want one line per check:\n%s", out)
	}
	for i, name := range []string{"Orca", "Configuration", "Port", "Service"} {
		if !strings.HasPrefix(lines[i], "ok       "+name+": ") {
			t.Errorf("line %d = %q", i, lines[i])
		}
	}
}

// TestDoctorSaysEachProblemWithItsFix is the table of the problems doctor
// knows: for each, the computer that has it, the line printed (the check,
// the problem) and the fix. The status is 1 for each of them.
func TestDoctorSaysEachProblemWithItsFix(t *testing.T) {
	cases := []struct {
		name    string
		prepare func(t *testing.T, h *host, ctl *fakeLaunchctl, home string)
		args    []string
		problem string // the start of the line
		fix     string
	}{
		{
			name:    "Orca command missing",
			prepare: func(t *testing.T, h *host, ctl *fakeLaunchctl, home string) { h.lookPath = notFound },
			problem: `problem  Orca: the command "/opt/test/bin/orca" was not found.`,
			fix:     "Fix: install Orca and its command line tool so that 'orca' works in a terminal, or set source.orcaCommand in the configuration to its full path.",
		},
		{
			name: "Orca bots folder missing",
			prepare: func(t *testing.T, h *host, ctl *fakeLaunchctl, home string) {
				must(t, os.RemoveAll(filepath.Join(home, ".orca")))
			},
			problem: "problem  Orca: Orca's bots folder ",
			fix:     "does not exist. Fix: start Orca once so that it makes the folder, or set source.botsDir in the configuration to the folder your bots live in.",
		},
		{
			name: "Orca bots folder unreadable",
			prepare: func(t *testing.T, h *host, ctl *fakeLaunchctl, home string) {
				if os.Geteuid() == 0 {
					t.Skip("root can read anything")
				}
				dir := filepath.Join(home, ".orca", "bots")
				must(t, os.Chmod(dir, 0))
				t.Cleanup(func() { must(t, os.Chmod(dir, 0o755)) })
			},
			problem: "problem  Orca: Orca's bots folder ",
			fix:     "(permission denied). Fix: give your user read access to it",
		},
		{
			name: "configuration missing",
			prepare: func(t *testing.T, h *host, ctl *fakeLaunchctl, home string) {
				must(t, os.Remove(configPath(t)))
			},
			problem: "problem  Configuration: there is no configuration file at ",
			fix:     "so the monitor shows its demo team. Fix: run 'agent-monitor init' to write one.",
		},
		{
			name: "configuration not valid",
			prepare: func(t *testing.T, h *host, ctl *fakeLaunchctl, home string) {
				writeFile(t, configPath(t), `{"version":1,"bots":[]}`)
			},
			problem: "problem  Configuration: ",
			fix:     "bots: the list is empty; describe at least one bot. Fix: run 'agent-monitor check' for the whole list and edit the file, or run 'agent-monitor init --force' to start over (the old file is kept).",
		},
		{
			name: "configuration with several problems",
			prepare: func(t *testing.T, h *host, ctl *fakeLaunchctl, home string) {
				writeFile(t, configPath(t), `{"version":2,"port":99999,"bots":[]}`)
			},
			problem: "problem  Configuration: ",
			fix:     "(and 2 more). Fix: run 'agent-monitor check'",
		},
		{
			name: "configuration not JSON",
			prepare: func(t *testing.T, h *host, ctl *fakeLaunchctl, home string) {
				writeFile(t, configPath(t), `not json at all`)
			},
			problem: "problem  Configuration: ",
			fix:     "Fix: run 'agent-monitor check'",
		},
		{
			name: "configuration holds the home folder path",
			prepare: func(t *testing.T, h *host, ctl *fakeLaunchctl, home string) {
				writeFile(t, configPath(t), `{"version":1,"source":{"botsDir":"`+home+`/.orca/bots"},"bots":[{"id":"a"}]}`)
			},
			problem: "problem  Configuration: ",
			fix:     "which only fits this computer. Fix: write such paths as ~/... so the file stays generic.",
		},
		{
			name: "configuration cannot be read",
			prepare: func(t *testing.T, h *host, ctl *fakeLaunchctl, home string) {
				if os.Geteuid() == 0 {
					t.Skip("root can read anything")
				}
				must(t, os.Chmod(configPath(t), 0))
				t.Cleanup(func() { must(t, os.Chmod(configPath(t), 0o644)) })
			},
			problem: "problem  Configuration: ",
			fix:     "(permission denied). Fix: give your user read access to the file.",
		},
		{
			name:    "built-in example unknown",
			args:    []string{"-config", "example:nothing"},
			prepare: func(t *testing.T, h *host, ctl *fakeLaunchctl, home string) {},
			problem: `problem  Configuration: there is no built-in example called "nothing".`,
			fix:     "Fix: choose one of: solo, studio.",
		},
		{
			name: "port used by another program",
			prepare: func(t *testing.T, h *host, ctl *fakeLaunchctl, home string) {
				h.probe = func(int) portState { return portBusy }
			},
			problem: "problem  Port: 7842 on 127.0.0.1 is used by another program.",
			fix:     "Fix: stop that program, or run 'agent-monitor service install' again with -port set to a free port",
		},
		{
			name: "port setting wrong",
			prepare: func(t *testing.T, h *host, ctl *fakeLaunchctl, home string) {
				must(t, os.Remove(plistIn(home))) // a service has its own settings
				t.Setenv("AGENT_MONITOR_PORT", "seventy")
			},
			problem: "problem  Port: AGENT_MONITOR_PORT is ",
			fix:     "Fix: set AGENT_MONITOR_PORT to a number from 1 to 65535, or unset it.",
		},
		{
			name: "service not installed",
			prepare: func(t *testing.T, h *host, ctl *fakeLaunchctl, home string) {
				must(t, os.Remove(plistIn(home)))
			},
			problem: "problem  Service: the login service is not installed.",
			fix:     "Fix: run 'agent-monitor service install'.",
		},
		{
			name: "service not loaded",
			prepare: func(t *testing.T, h *host, ctl *fakeLaunchctl, home string) {
				ctl.loaded = false
			},
			problem: "problem  Service: the login service is installed (",
			fix:     "but not loaded. Fix: run 'agent-monitor service install' to load it.",
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			h, ctl, home := healthy(t)
			c.prepare(t, h, ctl, home)
			code, out, _ := setup(t, h, append([]string{"doctor"}, c.args...)...)
			if code != 1 {
				t.Errorf("exit status = %d, want 1:\n%s", code, out)
			}
			var line string
			for _, l := range strings.Split(out, "\n") {
				if strings.HasPrefix(l, c.problem) {
					line = l
				}
			}
			if line == "" {
				t.Fatalf("no line starts with %q:\n%s", c.problem, out)
			}
			if !strings.Contains(line, c.fix) {
				t.Errorf("the line should hold the fix %q:\n%s", c.fix, line)
			}
			if !strings.Contains(out, " of 4 checks found a problem.") {
				t.Errorf("the summary is missing:\n%s", out)
			}
		})
	}
}

func TestDoctorNeedsNothingFromOrcaWithTheDemoSource(t *testing.T) {
	h, _, _ := healthy(t)
	writeFile(t, configPath(t), validDemoConfig)
	h.lookPath = notFound
	code, out, _ := setup(t, h, "doctor")
	if code != 0 || !strings.Contains(out, "ok       Orca: not used, the configuration shows the demo source") {
		t.Errorf("code %d:\n%s", code, out)
	}
}

func TestDoctorChecksTheFileNamedByTheFlagOrTheEnvironment(t *testing.T) {
	h, _, home := healthy(t)
	other := filepath.Join(home, "other.json")
	writeFile(t, other, validDemoConfig)

	_, out, _ := setup(t, h, "doctor", "-config", other)
	if !strings.Contains(out, "ok       Configuration: "+other+" is valid (source: demo)") {
		t.Errorf("flag:\n%s", out)
	}
	t.Setenv("AGENT_MONITOR_CONFIG", "example:studio")
	_, out, _ = setup(t, h, "doctor")
	if !strings.Contains(out, `ok       Configuration: the built-in "studio" example`) {
		t.Errorf("environment:\n%s", out)
	}
	t.Setenv("AGENT_MONITOR_CONFIG", "~/other.json")
	_, out, _ = setup(t, h, "doctor")
	if !strings.Contains(out, "ok       Configuration: "+other+" is valid") {
		t.Errorf("a ~ path:\n%s", out)
	}
}

func TestDoctorLooksAtTheConfiguredPort(t *testing.T) {
	h, _, _ := healthy(t)
	var probed []int
	h.probe = func(p int) portState { probed = append(probed, p); return portOurs }
	writeFile(t, configPath(t), `{"version":1,"port":7999,"source":{"kind":"demo"},"bots":[{"id":"a"}]}`)
	_, out, _ := setup(t, h, "doctor")
	if len(probed) != 1 || probed[0] != 7999 {
		t.Errorf("probed %v", probed)
	}
	if !strings.Contains(out, "ok       Port: 7999 on 127.0.0.1 is already served by the monitor") {
		t.Errorf("output:\n%s", out)
	}

	must(t, os.Remove(plistIn(os.Getenv("HOME")))) // a service has its own settings
	t.Setenv("AGENT_MONITOR_PORT", "0")
	probed = nil
	_, out, _ = setup(t, h, "doctor")
	if len(probed) != 0 || !strings.Contains(out, "ok       Port: any free port is used") {
		t.Errorf("port 0: probed %v:\n%s", probed, out)
	}
}

// portConfig is a settings file that names the port.
func portConfig(port int) string {
	return fmt.Sprintf(`{"version":1,"port":%d,"source":{"kind":"demo"},"bots":[{"id":"a"}]}`, port)
}

// portComputer is a computer whose default settings file, whose service.json
// and whose other.json in the home folder each name their own port.
func portComputer(t *testing.T) (h *host, service, other string) {
	t.Helper()
	h, _, home := healthy(t)
	service, other = filepath.Join(home, "service.json"), filepath.Join(home, "other.json")
	writeFile(t, configPath(t), portConfig(7901))
	writeFile(t, service, portConfig(7902))
	writeFile(t, other, portConfig(7903))
	return h, service, other
}

// probedBy runs doctor and returns the ports it probed, which all turn out
// to be in the given state.
func probedBy(t *testing.T, h *host, state portState, args ...string) (probed []int, out string) {
	t.Helper()
	h.probe = func(p int) portState { probed = append(probed, p); return state }
	_, out, _ = setup(t, h, append([]string{"doctor"}, args...)...)
	return probed, out
}

func TestDoctorLooksAtThePortTheInstalledServiceUses(t *testing.T) {
	cases := []struct {
		name    string
		install func(service string) []string
		env     string // AGENT_MONITOR_PORT of the shell that runs doctor
		other   bool   // doctor is given -config other.json
		want    int
	}{
		{name: "-config and -port", install: func(s string) []string { return []string{"-config", s, "-port", "7904"} }, want: 7904},
		{name: "-config", install: func(s string) []string { return []string{"-config", s} }, want: 7902},
		{name: "-port", install: func(string) []string { return []string{"-port", "7904"} }, want: 7904},
		{name: "no options", install: func(string) []string { return nil }, want: 7901},
		{name: "doctor's own -config does not count", install: func(s string) []string { return []string{"-config", s} }, other: true, want: 7902},
		{name: "the shell's variable does not reach the service", install: func(s string) []string { return []string{"-config", s} }, env: "7905", want: 7902},
		{name: "a wrong variable does not either", install: func(string) []string { return nil }, env: "seventy", want: 7901},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			h, service, other := portComputer(t)
			if code, _, errb := setup(t, h, append([]string{"service", "install"}, c.install(service)...)...); code != 0 {
				t.Fatalf("service install: %s", errb)
			}
			t.Setenv("AGENT_MONITOR_PORT", c.env)
			var args []string
			if c.other {
				args = []string{"-config", other}
			}
			probed, out := probedBy(t, h, portOurs, args...)
			if len(probed) != 1 || probed[0] != c.want {
				t.Errorf("probed %v, want %d", probed, c.want)
			}
			if want := fmt.Sprintf("ok       Port: %d on 127.0.0.1 is already served by the monitor", c.want); !strings.Contains(out, want) {
				t.Errorf("output lacks %q:\n%s", want, out)
			}
		})
	}
}

func TestDoctorLooksAtItsOwnPortWithoutAnInstalledService(t *testing.T) {
	h, _, other := portComputer(t)
	must(t, os.Remove(plistIn(os.Getenv("HOME"))))

	if probed, out := probedBy(t, h, portFree, "-config", other); len(probed) != 1 || probed[0] != 7903 {
		t.Errorf("-config: probed %v:\n%s", probed, out)
	}
	if probed, out := probedBy(t, h, portFree); len(probed) != 1 || probed[0] != 7901 {
		t.Errorf("default: probed %v:\n%s", probed, out)
	}
}

// A service file left in a home folder means nothing outside macOS.
func TestDoctorIgnoresAServiceFileOutsideMacOS(t *testing.T) {
	h, service, _ := portComputer(t)
	if code, _, errb := setup(t, h, "service", "install", "-config", service); code != 0 {
		t.Fatalf("service install: %s", errb)
	}
	h.goos = "linux"
	if probed, out := probedBy(t, h, portFree); len(probed) != 1 || probed[0] != 7901 {
		t.Errorf("probed %v:\n%s", probed, out)
	}
}

func TestDoctorDoesNotGuessThePortOfAServiceWithUnusableSettings(t *testing.T) {
	h, service, _ := portComputer(t)
	if code, _, errb := setup(t, h, "service", "install", "-config", service); code != 0 {
		t.Fatalf("service install: %s", errb)
	}
	must(t, os.Remove(service))

	probed, out := probedBy(t, h, portFree)
	if len(probed) != 0 {
		t.Errorf("probed %v", probed)
	}
	want := "problem  Port: the port of the installed service is unknown, its settings are not usable: there is no file at " + service + ", the settings file the service starts with."
	if line := portLine(t, out); !strings.HasPrefix(line, want) || strings.Contains(line, "-config flag") {
		t.Errorf("line = %q\nwant   %q", line, want)
	}
}

func TestDoctorSkipsTheServiceOutsideMacOS(t *testing.T) {
	h, ctl, _ := healthy(t)
	h.goos = "linux"
	ctl.calls = nil
	code, out, _ := setup(t, h, "doctor")
	if code != 0 || !strings.Contains(out, "ok       Service: not checked, the login service is for macOS only") {
		t.Errorf("code %d:\n%s", code, out)
	}
	if len(ctl.Calls()) != 0 {
		t.Errorf("launchctl was called: %q", ctl.Calls())
	}
}

func TestDoctorArgumentsAreChecked(t *testing.T) {
	isolate(t)
	h, _ := testHost()
	if code, _, _ := setup(t, h, "doctor", "--nope"); code != 2 {
		t.Errorf("unknown flag: code %d", code)
	}
	if code, _, _ := setup(t, h, "doctor", "-h"); code != 0 {
		t.Errorf("-h: code %d", code)
	}
}

// freePort returns a port on 127.0.0.1 nothing listens on.
func freePort(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { must(t, ln.Close()) }()
	return ln.Addr().(*net.TCPAddr).Port
}

func portOf(t *testing.T, srv *httptest.Server) int {
	t.Helper()
	_, p, err := net.SplitHostPort(strings.TrimPrefix(srv.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	var n int
	_, err = fmt.Sscanf(p, "%d", &n)
	must(t, err)
	return n
}

func TestProbeTellsFreeFromOursFromAnotherProgram(t *testing.T) {
	ours := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "<!doctype html><title>Argus</title>")
	}))
	defer ours.Close()
	older := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "<!doctype html><title>agent-monitor</title>")
	}))
	defer older.Close()
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "<title>Something else</title>")
	}))
	defer other.Close()
	raw, err := net.Listen("tcp", "127.0.0.1:0") // listens, never speaks HTTP
	if err != nil {
		t.Fatal(err)
	}
	defer func() { must(t, raw.Close()) }()
	go func() {
		for {
			c, err := raw.Accept()
			if err != nil {
				return
			}
			if err := c.Close(); err != nil {
				t.Error(err)
			}
		}
	}()

	cases := []struct {
		name string
		port int
		want portState
	}{
		{"free", freePort(t), portFree},
		{"this program's page", portOf(t, ours), portOurs},
		{"the page of a build from before the rename", portOf(t, older), portOurs},
		{"another web page", portOf(t, other), portBusy},
		{"a listener that does not speak HTTP", raw.Addr().(*net.TCPAddr).Port, portBusy},
	}
	for _, c := range cases {
		if got := probeLoopbackPort(c.port); got != c.want {
			t.Errorf("%s: got %d, want %d", c.name, got, c.want)
		}
	}
}

// The probe of the real program, with its pages and without them.
func TestProbeKnowsTheRunningMonitor(t *testing.T) {
	isolate(t)
	for _, args := range [][]string{nil, {"-no-web"}} {
		url, stop := serveFor(t, append([]string{"-example", "solo"}, args...)...)
		var port int
		_, err := fmt.Sscanf(url, "http://127.0.0.1:%d/", &port)
		must(t, err)
		if got := probeLoopbackPort(port); got != portOurs {
			t.Errorf("serve %v: got %d, want %d (the monitor)", args, got, portOurs)
		}
		stop()
	}
}

// answering is a program on 127.0.0.1 whose front page and health page are
// the given ones; asked holds the paths it was asked for.
func answering(t *testing.T, front, health http.HandlerFunc) (port int, asked func() []string) {
	t.Helper()
	var mu sync.Mutex
	var paths []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		paths = append(paths, r.Method+" "+r.URL.Path)
		mu.Unlock()
		if r.URL.Path == "/api/health" {
			health(w, r)
			return
		}
		front(w, r)
	}))
	t.Cleanup(srv.Close)
	return portOf(t, srv), func() []string {
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), paths...)
	}
}

func says(status int, contentType, body string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if contentType != "" {
			w.Header().Set("Content-Type", contentType)
		}
		w.WriteHeader(status)
		fmt.Fprint(w, body)
	}
}

// Another program with a health page is not the monitor, and the health page
// is asked for only behind a bare 404.
func TestProbeDoesNotTakeAnotherHealthPageForTheMonitor(t *testing.T) {
	const jsonType = "application/json; charset=utf-8"
	const real = `{"dropped_subscribers":0,"ok":true,"version":"1.2.3"}`
	bare := says(404, "", "")
	health := func(body string) http.HandlerFunc { return says(200, jsonType, body) }
	both := []string{"GET /", "GET /api/health"}
	front := []string{"GET /"}
	cases := []struct {
		name          string
		front, health http.HandlerFunc
		want          portState
		asked         []string
	}{
		{"a monitor without pages", bare, health(real), portOurs, both},
		{"its page", says(200, "text/html", "<title>Argus</title>"), health(real), portOurs, front},
		{"another page", says(200, "text/html", "<title>Other</title>"), health(real), portBusy, front},
		{"a 404 with words", http.NotFound, health(real), portBusy, front},
		{"no health page", bare, bare, portBusy, both},
		{"ok only", bare, health(`{"ok":true}`), portBusy, both},
		{"no version", bare, health(`{"dropped_subscribers":0,"ok":true}`), portBusy, both},
		{"no count", bare, health(`{"ok":true,"version":"1"}`), portBusy, both},
		{"one key more", bare, health(`{"dropped_subscribers":0,"ok":true,"version":"1","name":"x"}`), portBusy, both},
		{"not ok", bare, health(`{"dropped_subscribers":0,"ok":false,"version":"1"}`), portBusy, both},
		{"ok as a word", bare, health(`{"dropped_subscribers":0,"ok":"true","version":"1"}`), portBusy, both},
		{"a version that is a number", bare, health(`{"dropped_subscribers":0,"ok":true,"version":1}`), portBusy, both},
		{"a count that is null", bare, health(`{"dropped_subscribers":null,"ok":true,"version":"1"}`), portBusy, both},
		{"a count below zero", bare, health(`{"dropped_subscribers":-1,"ok":true,"version":"1"}`), portBusy, both},
		{"a count that is not whole", bare, health(`{"dropped_subscribers":0.5,"ok":true,"version":"1"}`), portBusy, both},
		{"more after the object", bare, health(real + `{}`), portBusy, both},
		{"a list", bare, health(`[` + real + `]`), portBusy, both},
		{"a page", bare, says(200, "text/html", "<title>Argus</title>"), portBusy, both},
		{"not said to be JSON", bare, says(200, "text/plain", real), portBusy, both},
		{"a failing health page", bare, says(503, jsonType, real), portBusy, both},
	}
	for _, c := range cases {
		port, asked := answering(t, c.front, c.health)
		if got := probeLoopbackPort(port); got != c.want {
			t.Errorf("%s: got %d, want %d", c.name, got, c.want)
		}
		if got := asked(); strings.Join(got, ", ") != strings.Join(c.asked, ", ") {
			t.Errorf("%s: asked %q, want %q", c.name, got, c.asked)
		}
	}
}

// A redirect could lead anywhere: the probe stays with the port it looks at.
func TestProbeFollowsNoRedirect(t *testing.T) {
	elsewhere, reached := answering(t, says(200, "text/html", "<title>Argus</title>"), says(404, "", ""))
	away := func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, fmt.Sprintf("http://127.0.0.1:%d/", elsewhere), http.StatusFound)
	}
	for name, front := range map[string]http.HandlerFunc{"front page": away, "health page": says(404, "", "")} {
		port, _ := answering(t, front, away)
		if got := probeLoopbackPort(port); got != portBusy {
			t.Errorf("%s redirects: got %d, want %d", name, got, portBusy)
		}
	}
	if got := reached(); len(got) != 0 {
		t.Errorf("the redirect was followed: %q", got)
	}
}

func TestDoctorNamesTheConfigurationFixForAPortWithoutAService(t *testing.T) {
	h, _, home := healthy(t)
	must(t, os.Remove(plistIn(home)))
	_, out := probedBy(t, h, portBusy)
	want := `Fix: stop that program, or set "port" in the configuration (or AGENT_MONITOR_PORT) to a free port.`
	if !strings.Contains(out, want) {
		t.Errorf("output lacks %q:\n%s", want, out)
	}
}

func TestDoctorFindsTheRealPortBusyOnALoopbackListener(t *testing.T) {
	h, _, _ := healthy(t)
	other := httptest.NewServer(http.NotFoundHandler())
	defer other.Close()
	h.probe = probeLoopbackPort
	port := portOf(t, other)
	writeFile(t, configPath(t), fmt.Sprintf(`{"version":1,"port":%d,"source":{"kind":"demo"},"bots":[{"id":"a"}]}`, port))
	code, out, _ := setup(t, h, "doctor")
	if code != 1 || !strings.Contains(out, fmt.Sprintf("problem  Port: %d on 127.0.0.1 is used by another program.", port)) {
		t.Errorf("code %d:\n%s", code, out)
	}
}

func TestFindingFormatsOkAndProblemLines(t *testing.T) {
	if got := (finding{Name: "X", OK: "fine"}).line(); got != "ok       X: fine" {
		t.Errorf("got %q", got)
	}
	if got := (finding{Name: "X", Problem: "broken.", Fix: "mend it."}).line(); got != "problem  X: broken. Fix: mend it." {
		t.Errorf("got %q", got)
	}
}
