package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const demoConfig = `{"version":1,"port":7999,"source":{"kind":"demo"},"bots":[{"id":"a"}]}`

// tailnetDemoConfig has the remote mode on, so a -tailnet-port is accepted.
const tailnetDemoConfig = `{"version":1,"port":7999,"source":{"kind":"demo"},"bots":[{"id":"a"}],` +
	`"access":{"tailnet":true,"tailnet_logins":["owner@example.com"],"tailnet_host":"studio.example-tailnet.ts.net","tailnet_port":7901}}`

func TestServicePlistHoldsExactlyTheGivenOptions(t *testing.T) {
	got := servicePlist("/opt/test/bin/agent-monitor", "/tmp/log", serviceOptions{Config: "/srv/m/live.json", Port: 7900, TailnetPort: 7901})
	want := `		<array>
		<string>/opt/test/bin/agent-monitor</string>
		<string>serve</string>
		<string>-config</string>
		<string>/srv/m/live.json</string>
		<string>-port</string>
		<string>7900</string>
		<string>-tailnet-port</string>
		<string>7901</string>
	</array>`
	if !strings.Contains(got, strings.TrimLeft(want, "\t")) {
		t.Errorf("arguments:\n%s", got)
	}
	// Each option alone writes only itself.
	for o, args := range map[serviceOptions]string{
		{Port: 7900}:        "serve -port 7900",
		{Config: "/a/b"}:    "serve -config /a/b",
		{TailnetPort: 7901}: "serve -tailnet-port 7901",
		{}:                  "serve",
	} {
		if got := strings.Join(o.args(), " "); got != args {
			t.Errorf("%+v: %q, want %q", o, got, args)
		}
	}
	if !strings.Contains(got, "<key>KeepAlive</key>") || !strings.Contains(got, "<key>RunAtLoad</key>") {
		t.Error("the file does not keep the service alive")
	}
}

func TestServiceInstallWritesTheOptionsAndShowPrintsThem(t *testing.T) {
	home := isolate(t)
	cfg := filepath.Join(home, "live.json")
	writeFile(t, cfg, tailnetDemoConfig)
	h, ctl := testHost()
	code, out, errb := setup(t, h, "service", "install", "-config", cfg, "-port", "7900", "-tailnet-port", "7901")
	if code != 0 || errb != "" {
		t.Fatalf("code %d, stderr %q", code, errb)
	}
	data, err := os.ReadFile(plistIn(home))
	if err != nil {
		t.Fatal(err)
	}
	logPath := filepath.Join(home, "Library", "Logs", "agent-monitor", "agent-monitor.log")
	if want := servicePlist("/opt/test/bin/agent-monitor", logPath, serviceOptions{Config: cfg, Port: 7900, TailnetPort: 7901}); string(data) != want {
		t.Errorf("file:\n%s", data)
	}
	if !strings.Contains(out, "http://127.0.0.1:7900/") {
		t.Errorf("output:\n%s", out)
	}
	_, show, _ := setup(t, h, "service", "show")
	for _, want := range []string{"Starts with: serve -config " + cfg + " -port 7900 -tailnet-port 7901", "Settings:    " + cfg, "Port:        7900", "Remote port: 7901", "Address:     http://127.0.0.1:7900/", "Keep alive:"} {
		if !strings.Contains(show, want) {
			t.Errorf("show lacks %q:\n%s", want, show)
		}
	}
	// Status names the address the installed service uses.
	ctl.printOut = "pid = 7"
	if _, st, _ := setup(t, h, "service", "status"); !strings.Contains(st, "Address:   http://127.0.0.1:7900/") {
		t.Errorf("status:\n%s", st)
	}
	// A different set of options replaces the file and loads it again.
	ctl.calls = nil
	setup(t, h, "service", "install", "-port", "7950")
	if got := strings.Join(ctl.Calls(), "|"); !strings.Contains(got, "bootout") || !strings.Contains(got, "bootstrap") {
		t.Errorf("launchctl calls after a change: %s", got)
	}
	if _, show, _ := setup(t, h, "service", "show"); !strings.Contains(show, "Starts with: serve -port 7950\n") || !strings.Contains(show, "(the default settings file)") {
		t.Errorf("show after a change:\n%s", show)
	}
}

func TestServiceInstallWithConfigOnlyShowsItsPort(t *testing.T) {
	home := isolate(t)
	cfg := filepath.Join(home, "live.json")
	writeFile(t, cfg, demoConfig)
	h, _ := testHost()
	_, out, _ := setup(t, h, "service", "install", "-config", cfg)
	if !strings.Contains(out, "http://127.0.0.1:7999/") {
		t.Errorf("output:\n%s", out)
	}
	_, show, _ := setup(t, h, "service", "show")
	if !strings.Contains(show, "Port:        (from the settings file)") || !strings.Contains(show, "http://127.0.0.1:7999/") {
		t.Errorf("show:\n%s", show)
	}
}

func TestServiceInstallRefusesBadOptionsAndWritesNothing(t *testing.T) {
	home := isolate(t)
	cfg := filepath.Join(home, "live.json")
	writeFile(t, cfg, demoConfig)
	h, ctl := testHost()
	for name, c := range map[string]struct {
		args []string
		code int
		err  string
	}{
		"port zero":        {[]string{"-port", "0"}, 2, "-port is 0"},
		"port too high":    {[]string{"-port", "70000"}, 2, "-port is 70000"},
		"tailnet port low": {[]string{"-tailnet-port", "-4"}, 2, "-tailnet-port is -4"},
		"equal ports":      {[]string{"-port", "7900", "-tailnet-port", "7900"}, 2, "must differ"},
		"unknown flag":     {[]string{"-host", "x"}, 2, "flag provided but not defined"},
		"not a number":     {[]string{"-port", "abc"}, 2, "invalid value"},
		"empty config":     {[]string{"-config", " "}, 2, "-config is empty"},
		"missing config":   {[]string{"-config", filepath.Join(home, "nope.json")}, 1, "cannot read the settings file"},
		"extra argument":   {[]string{"-config", cfg, "now"}, 2, `unexpected argument "now"`},
	} {
		code, _, errb := setup(t, h, append([]string{"service", "install"}, c.args...)...)
		if code != c.code || !strings.Contains(errb, c.err) {
			t.Errorf("%s: code %d, stderr %q", name, code, errb)
		}
	}
	if _, err := os.Stat(filepath.Join(home, "Library")); err == nil {
		t.Error("a refused install wrote something")
	}
	if len(ctl.Calls()) != 0 {
		t.Errorf("a refused install called launchctl: %q", ctl.Calls())
	}
}

func TestServiceInstallMakesTheConfigPathAbsolute(t *testing.T) {
	home := isolate(t)
	writeFile(t, filepath.Join(home, "rel.json"), demoConfig)
	t.Chdir(home)
	h, _ := testHost()
	setup(t, h, "service", "install", "-config", "rel.json")
	data, _ := os.ReadFile(plistIn(home))
	abs, _ := filepath.Abs("rel.json")
	if !strings.Contains(string(data), "<string>"+abs+"</string>") {
		t.Errorf("the file lacks %s:\n%s", abs, data)
	}
}

func TestServiceShowProblems(t *testing.T) {
	home := isolate(t)
	h, _ := testHost()
	if code, _, errb := setup(t, h, "service", "show"); code != 1 || !strings.Contains(errb, "service install") {
		t.Errorf("not installed: code %d, stderr %q", code, errb)
	}
	writeFile(t, plistIn(home), "not a plist <")
	if code, _, errb := setup(t, h, "service", "show"); code != 1 || !strings.Contains(errb, "not a service file") {
		t.Errorf("garbage file: code %d, stderr %q", code, errb)
	}
	writeFile(t, plistIn(home), `<plist><dict><key>ProgramArguments</key><array><string>/opt/x</string><string>run</string></array></dict></plist>`)
	if code, _, errb := setup(t, h, "service", "show"); code != 1 || !strings.Contains(errb, "does not start the monitor with serve") {
		t.Errorf("other command: code %d, stderr %q", code, errb)
	}
	if code, _, _ := setup(t, h, "service", "show", "more"); code != 2 {
		t.Errorf("show with an argument: %d", code)
	}
}

// installRefused runs "service install" and expects it to stop with code 1,
// the message in stderr, and nothing written or loaded.
func installRefused(t *testing.T, h *host, ctl *fakeLaunchctl, home, want string, args ...string) {
	t.Helper()
	code, _, errb := setup(t, h, append([]string{"service", "install"}, args...)...)
	if code != 1 || !strings.Contains(errb, want) {
		t.Errorf("%v: code %d, stderr %q, want %q", args, code, errb, want)
	}
	if !strings.Contains(errb, "Nothing was written") {
		t.Errorf("%v: stderr does not say nothing was written: %q", args, errb)
	}
	if _, err := os.Stat(plistIn(home)); err == nil {
		t.Errorf("%v: the service file was written", args)
	}
	for _, c := range ctl.Calls() {
		if strings.HasPrefix(c, "bootstrap") || strings.HasPrefix(c, "bootout") {
			t.Errorf("%v: launchctl was called: %q", args, c)
		}
	}
}

func TestServiceInstallRefusesWhatWouldCrashInALoop(t *testing.T) {
	home := isolate(t)
	good := filepath.Join(home, "good.json")
	writeFile(t, good, tailnetDemoConfig)
	off := filepath.Join(home, "off.json")
	writeFile(t, off, demoConfig)
	broken := filepath.Join(home, "broken.json")
	writeFile(t, broken, `{"version":1,"bots":[{"id":"a"},{"id":"a"}],"typo":1}`)
	noRemote := filepath.Join(home, "noremote.json")
	writeFile(t, noRemote, strings.Replace(tailnetDemoConfig, `,"tailnet_port":7901`, "", 1))
	badTheme := filepath.Join(home, "badtheme.json")
	writeFile(t, badTheme, `{"version":1,"source":{"kind":"demo"},"bots":[{"id":"a"}],"theme":{"dir":"`+filepath.ToSlash(filepath.Join(home, "no-theme"))+`"}}`)

	h, ctl := testHost()
	installRefused(t, h, ctl, home, "has no effect while access.tailnet is off", "-config", off, "-tailnet-port", "7901")
	installRefused(t, h, ctl, home, "is the main port", "-config", good, "-port", "7901")
	installRefused(t, h, ctl, home, "not usable", "-config", good, "-tailnet-port", "80")
	installRefused(t, h, ctl, home, "has a problem", "-config", broken)
	installRefused(t, h, ctl, home, "access.tailnet_port", "-config", noRemote)
	installRefused(t, h, ctl, home, "theme", "-config", badTheme)

	// A port that another program holds.
	h.probe = func(p int) portState {
		if p == 7900 || p == 7901 {
			return portBusy
		}
		return portFree
	}
	installRefused(t, h, ctl, home, "port 7900 on 127.0.0.1 is used by another program", "-config", good, "-port", "7900")
	installRefused(t, h, ctl, home, "port 7901 on 127.0.0.1 is used by another program", "-config", good, "-port", "7902")

	// The same ports are fine when the installed service holds them itself.
	ctl.loaded = true
	code, _, errb := setup(t, h, "service", "install", "-config", good, "-port", "7900", "-tailnet-port", "7901")
	if code != 0 || errb != "" {
		t.Errorf("ports held by the loaded service: code %d, stderr %q", code, errb)
	}
}
