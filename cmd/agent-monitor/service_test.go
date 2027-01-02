package main

import (
	"encoding/xml"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func target() string { return "gui/" + strconv.Itoa(os.Getuid()) + "/app.agent-monitor" }
func domain() string { return "gui/" + strconv.Itoa(os.Getuid()) }

// plistIn is where the service's file goes in the temporary home folder.
func plistIn(home string) string {
	return filepath.Join(home, "Library", "LaunchAgents", "app.agent-monitor.plist")
}

const goldenPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>app.agent-monitor</string>
	<key>ProgramArguments</key>
	<array>
		<string>/opt/test/bin/agent-monitor</string>
		<string>serve</string>
	</array>
	<key>EnvironmentVariables</key>
	<dict>
		<key>PATH</key>
		<string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
	</dict>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<dict>
		<key>SuccessfulExit</key>
		<false/>
	</dict>
	<key>ThrottleInterval</key>
	<integer>10</integer>
	<key>ProcessType</key>
	<string>Background</string>
	<key>StandardOutPath</key>
	<string>/tmp/home/Library/Logs/agent-monitor/agent-monitor.log</string>
	<key>StandardErrorPath</key>
	<string>/tmp/home/Library/Logs/agent-monitor/agent-monitor.log</string>
</dict>
</plist>
`

func TestServicePlistIsExactlyTheDocumentedFile(t *testing.T) {
	got := servicePlist("/opt/test/bin/agent-monitor", "/tmp/home/Library/Logs/agent-monitor/agent-monitor.log", serviceOptions{})
	if got != goldenPlist {
		t.Errorf("the file changed:\n%s", got)
	}
	dec := xml.NewDecoder(strings.NewReader(got))
	dec.Strict = true
	for {
		if _, err := dec.Token(); err == io.EOF {
			break
		} else if err != nil {
			t.Fatalf("the file is not well-formed XML: %v", err)
		}
	}
}

func TestServicePlistEscapesThePathsItHolds(t *testing.T) {
	got := servicePlist("/opt/a&b/<monitor>", "/tmp/log", serviceOptions{})
	if !strings.Contains(got, "<string>/opt/a&amp;b/&lt;monitor&gt;</string>") {
		t.Errorf("program path not escaped:\n%s", got)
	}
}

func TestServiceInstallWritesTheFileAndLoadsIt(t *testing.T) {
	home := isolate(t)
	h, ctl := testHost()
	code, out, errb := setup(t, h, "service", "install")
	if code != 0 || errb != "" {
		t.Fatalf("code %d, stderr %q", code, errb)
	}
	plist := plistIn(home)
	logPath := filepath.Join(home, "Library", "Logs", "agent-monitor", "agent-monitor.log")
	data, err := os.ReadFile(plist)
	if err != nil {
		t.Fatal(err)
	}
	if want := servicePlist("/opt/test/bin/agent-monitor", logPath, serviceOptions{}); string(data) != want {
		t.Errorf("file:\n%s", data)
	}
	if st, err := os.Stat(filepath.Dir(logPath)); err != nil || !st.IsDir() {
		t.Error("the log folder was not made")
	}
	wantCalls := []string{"print " + target(), "bootstrap " + domain() + " " + plist}
	if got := ctl.Calls(); strings.Join(got, "|") != strings.Join(wantCalls, "|") {
		t.Errorf("launchctl calls:\n got %q\nwant %q", got, wantCalls)
	}
	for _, want := range []string{"Wrote " + plist, "launchctl bootstrap " + domain() + " " + plist, "starts at login", "http://127.0.0.1:7842/"} {
		if !strings.Contains(out, want) {
			t.Errorf("output lacks %q:\n%s", want, out)
		}
	}
}

func TestServiceInstallShowsThePortOfTheConfiguration(t *testing.T) {
	isolate(t)
	writeFile(t, configPath(t), `{"version":1,"port":7999,"source":{"kind":"demo"},"bots":[{"id":"a"}]}`)
	h, _ := testHost()
	_, out, _ := setup(t, h, "service", "install")
	if !strings.Contains(out, "http://127.0.0.1:7999/") {
		t.Errorf("output:\n%s", out)
	}
}

func TestServiceInstallTwiceChangesNothing(t *testing.T) {
	home := isolate(t)
	h, ctl := testHost()
	setup(t, h, "service", "install")
	before, _ := os.ReadFile(plistIn(home))
	ctl.calls = nil

	code, out, _ := setup(t, h, "service", "install")
	if code != 0 {
		t.Fatalf("code %d", code)
	}
	if !strings.Contains(out, "is up to date") || !strings.Contains(out, "already loaded") {
		t.Errorf("output should say there is nothing to do:\n%s", out)
	}
	if after, _ := os.ReadFile(plistIn(home)); string(after) != string(before) {
		t.Error("the file changed")
	}
	if got := ctl.Calls(); len(got) != 1 || got[0] != "print "+target() {
		t.Errorf("launchctl calls: %q", got)
	}
}

func TestServiceInstallLoadsAFileThatIsNotLoaded(t *testing.T) {
	home := isolate(t)
	h, ctl := testHost()
	setup(t, h, "service", "install")
	ctl.loaded, ctl.calls = false, nil

	code, out, _ := setup(t, h, "service", "install")
	if code != 0 || !strings.Contains(out, "is up to date") {
		t.Errorf("code %d:\n%s", code, out)
	}
	want := []string{"print " + target(), "bootstrap " + domain() + " " + plistIn(home)}
	if got := ctl.Calls(); strings.Join(got, "|") != strings.Join(want, "|") {
		t.Errorf("launchctl calls: %q", got)
	}
}

func TestServiceInstallReplacesTheServiceWhenTheProgramMoved(t *testing.T) {
	home := isolate(t)
	h, ctl := testHost()
	setup(t, h, "service", "install")
	ctl.calls = nil
	h.exe = func() (string, error) { return "/opt/other/agent-monitor", nil }

	code, out, _ := setup(t, h, "service", "install")
	if code != 0 {
		t.Fatalf("code %d", code)
	}
	if data, _ := os.ReadFile(plistIn(home)); !strings.Contains(string(data), "<string>/opt/other/agent-monitor</string>") {
		t.Errorf("the file still names the old program:\n%s", data)
	}
	want := []string{"print " + target(), "bootout " + target(), "print " + target(), "bootstrap " + domain() + " " + plistIn(home)}
	if got := ctl.Calls(); strings.Join(got, "|") != strings.Join(want, "|") {
		t.Errorf("launchctl calls:\n got %q\nwant %q", got, want)
	}
	if !strings.Contains(out, "Unloading the old service") {
		t.Errorf("output:\n%s", out)
	}
}

func TestServiceInstallStopsWaitingForASlowShutdown(t *testing.T) {
	isolate(t)
	h, ctl := testHost()
	setup(t, h, "service", "install")
	ctl.stuck = true
	sleeps := 0
	h.sleep = func(d time.Duration) { sleeps++ }
	h.exe = func() (string, error) { return "/opt/other/agent-monitor", nil }
	setup(t, h, "service", "install")
	if sleeps != 20 {
		t.Errorf("slept %d times, want 20", sleeps)
	}
	if last := ctl.Calls()[len(ctl.Calls())-1]; !strings.HasPrefix(last, "bootstrap ") {
		t.Errorf("the load was not tried: %q", last)
	}
}

func TestServiceInstallReportsWhatLaunchctlRefuses(t *testing.T) {
	cases := []struct {
		name      string
		prepare   func(*fakeLaunchctl)
		reinstall bool
		want      string
	}{
		{"bootstrap", func(c *fakeLaunchctl) { c.failures = map[string]error{"bootstrap": errors.New("exit status 5")} }, false, "launchctl bootstrap failed: launchctl said no"},
		{"bootout", func(c *fakeLaunchctl) { c.failures = map[string]error{"bootout": errors.New("exit status 5")} }, true, "launchctl bootout failed: launchctl said no"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			isolate(t)
			h, ctl := testHost()
			if c.reinstall {
				setup(t, h, "service", "install")
				h.exe = func() (string, error) { return "/opt/other/agent-monitor", nil }
			}
			c.prepare(ctl)
			code, _, errb := setup(t, h, "service", "install")
			if code != 1 || !strings.Contains(errb, c.want) {
				t.Errorf("code %d, stderr %q", code, errb)
			}
		})
	}
}

func TestServiceInstallRefusesWhileTheOlderServiceIsInstalled(t *testing.T) {
	home := isolate(t)
	old := filepath.Join(home, "Library", "LaunchAgents", "local.agent-monitor.plist")
	writeFile(t, old, "<plist/>")
	h, ctl := testHost()
	code, _, errb := setup(t, h, "service", "install")
	if code != 1 || !strings.Contains(errb, old) || !strings.Contains(errb, "Fix: remove it first") {
		t.Errorf("code %d, stderr %q", code, errb)
	}
	if _, err := os.Stat(plistIn(home)); err == nil {
		t.Error("the new file was written")
	}
	if len(ctl.Calls()) != 0 {
		t.Errorf("launchctl was called: %q", ctl.Calls())
	}
}

func TestServiceInstallNeedsTheProgramsOwnPath(t *testing.T) {
	isolate(t)
	h, _ := testHost()
	h.exe = func() (string, error) { return "", errors.New("no such file") }
	code, _, errb := setup(t, h, "service", "install")
	if code != 1 || !strings.Contains(errb, "cannot find the program's own file") {
		t.Errorf("code %d, stderr %q", code, errb)
	}
}

func TestServiceInstallReportsFoldersItCannotMake(t *testing.T) {
	home := isolate(t)
	h, _ := testHost()
	// A file where the Library folder should be.
	writeFile(t, filepath.Join(home, "Library"), "in the way")
	cfg := filepath.Join(home, "live.json")
	writeFile(t, cfg, demoConfig)
	code, _, errb := setup(t, h, "service", "install", "-config", cfg)
	if code != 1 || !strings.Contains(errb, "cannot make the log folder") {
		t.Errorf("code %d, stderr %q", code, errb)
	}
}

func TestServiceInstallReportsAFileItCannotWrite(t *testing.T) {
	home := isolate(t)
	h, _ := testHost()
	// A file where the LaunchAgents folder should be; the logs are fine.
	writeFile(t, filepath.Join(home, "Library", "LaunchAgents"), "in the way")
	code, _, errb := setup(t, h, "service", "install")
	if code != 1 || !strings.Contains(errb, "cannot make the folder") {
		t.Errorf("code %d, stderr %q", code, errb)
	}
}

func TestServiceInstallReportsAFileItCannotReplace(t *testing.T) {
	home := isolate(t)
	h, _ := testHost()
	// A folder for the file that takes no new file.
	if os.Geteuid() == 0 {
		t.Skip("root can write anywhere")
	}
	dir := filepath.Dir(plistIn(home))
	must(t, os.MkdirAll(dir, 0o755))
	must(t, os.Chmod(dir, 0o500))
	t.Cleanup(func() { must(t, os.Chmod(dir, 0o755)) })
	code, _, errb := setup(t, h, "service", "install")
	if code != 1 || !strings.Contains(errb, "cannot write "+plistIn(home)) {
		t.Errorf("code %d, stderr %q", code, errb)
	}
}

func TestServiceUninstallUnloadsAndRemovesTheFile(t *testing.T) {
	home := isolate(t)
	h, ctl := testHost()
	setup(t, h, "service", "install")
	logs := filepath.Join(home, "Library", "Logs", "agent-monitor")
	ctl.calls = nil

	code, out, _ := setup(t, h, "service", "uninstall")
	if code != 0 {
		t.Fatalf("code %d", code)
	}
	if _, err := os.Stat(plistIn(home)); err == nil {
		t.Error("the file is still there")
	}
	if _, err := os.Stat(logs); err != nil {
		t.Error("the logs were removed")
	}
	if got := ctl.Calls(); len(got) < 2 || got[1] != "bootout "+target() {
		t.Errorf("launchctl calls: %q", got)
	}
	if !strings.Contains(out, "Removed "+plistIn(home)) {
		t.Errorf("output:\n%s", out)
	}

	// Again: nothing to do, and it says so.
	ctl.calls = nil
	code, out, _ = setup(t, h, "service", "uninstall")
	if code != 0 || !strings.Contains(out, "nothing to remove") {
		t.Errorf("second run: code %d:\n%s", code, out)
	}
	for _, c := range ctl.Calls() {
		if strings.HasPrefix(c, "bootout") {
			t.Errorf("unloaded something that is not loaded: %q", ctl.Calls())
		}
	}
}

func TestServiceUninstallRemovesAFileThatIsNotLoaded(t *testing.T) {
	home := isolate(t)
	h, ctl := testHost()
	setup(t, h, "service", "install")
	ctl.loaded = false
	code, _, _ := setup(t, h, "service", "uninstall")
	if _, err := os.Stat(plistIn(home)); code != 0 || err == nil {
		t.Errorf("code %d, file still there: %v", code, err == nil)
	}
}

func TestServiceUninstallKeepsTheFileWhenItCannotUnload(t *testing.T) {
	home := isolate(t)
	h, ctl := testHost()
	setup(t, h, "service", "install")
	ctl.failures = map[string]error{"bootout": errors.New("exit status 5")}
	code, _, errb := setup(t, h, "service", "uninstall")
	if code != 1 || !strings.Contains(errb, "launchctl bootout failed") {
		t.Errorf("code %d, stderr %q", code, errb)
	}
	if _, err := os.Stat(plistIn(home)); err != nil {
		t.Error("the file was removed although the service is still loaded")
	}
}

func TestServiceUninstallReportsAFileItCannotRemove(t *testing.T) {
	home := isolate(t)
	h, _ := testHost()
	// A non-empty folder where the file should be: it exists, removal fails.
	if err := os.MkdirAll(filepath.Join(plistIn(home), "inside"), 0o755); err != nil {
		t.Fatal(err)
	}
	code, _, errb := setup(t, h, "service", "uninstall")
	if code != 1 || !strings.Contains(errb, "cannot remove "+plistIn(home)) {
		t.Errorf("code %d, stderr %q", code, errb)
	}
}

func TestServiceRestartKicksTheLoadedService(t *testing.T) {
	isolate(t)
	h, ctl := testHost()
	setup(t, h, "service", "install")
	ctl.calls = nil
	code, out, _ := setup(t, h, "service", "restart")
	if code != 0 {
		t.Fatalf("code %d", code)
	}
	want := []string{"print " + target(), "kickstart -k " + target()}
	if got := ctl.Calls(); strings.Join(got, "|") != strings.Join(want, "|") {
		t.Errorf("launchctl calls: %q", got)
	}
	if !strings.Contains(out, "Restarted") {
		t.Errorf("output:\n%s", out)
	}
}

func TestServiceRestartLoadsAServiceThatWasNotLoaded(t *testing.T) {
	home := isolate(t)
	h, ctl := testHost()
	setup(t, h, "service", "install")
	ctl.loaded, ctl.calls = false, nil
	code, out, _ := setup(t, h, "service", "restart")
	want := []string{"print " + target(), "bootstrap " + domain() + " " + plistIn(home)}
	if got := ctl.Calls(); code != 0 || strings.Join(got, "|") != strings.Join(want, "|") {
		t.Errorf("code %d, launchctl calls: %q", code, got)
	}
	if !strings.Contains(out, "was not loaded") {
		t.Errorf("output:\n%s", out)
	}
}

func TestServiceRestartNeedsTheServiceToBeInstalled(t *testing.T) {
	isolate(t)
	h, ctl := testHost()
	code, _, errb := setup(t, h, "service", "restart")
	if code != 1 || !strings.Contains(errb, "not installed") || !strings.Contains(errb, "Fix: run 'agent-monitor service install'") {
		t.Errorf("code %d, stderr %q", code, errb)
	}
	if len(ctl.Calls()) != 0 {
		t.Errorf("launchctl was called: %q", ctl.Calls())
	}
}

func TestServiceRestartReportsWhatLaunchctlRefuses(t *testing.T) {
	for _, verb := range []string{"kickstart", "bootstrap"} {
		t.Run(verb, func(t *testing.T) {
			isolate(t)
			h, ctl := testHost()
			setup(t, h, "service", "install")
			ctl.loaded = verb == "kickstart"
			ctl.failures = map[string]error{verb: errors.New("exit status 5")}
			code, _, errb := setup(t, h, "service", "restart")
			if code != 1 || !strings.Contains(errb, "launchctl "+verb+" failed") {
				t.Errorf("code %d, stderr %q", code, errb)
			}
		})
	}
}

func TestServiceStatusSaysWhatIsInstalledAndRunning(t *testing.T) {
	home := isolate(t)
	cases := []struct {
		name     string
		prepare  func(h *host, ctl *fakeLaunchctl)
		code     int
		contains []string
	}{
		{"not installed", func(h *host, ctl *fakeLaunchctl) {}, 1,
			[]string{"Installed: no", "Loaded:    no", "Fix: run 'agent-monitor service install'."}},
		{"installed but not loaded", func(h *host, ctl *fakeLaunchctl) {
			setup(t, h, "service", "install")
			ctl.loaded = false
		}, 1, []string{"Installed: yes", "Loaded:    no", "Fix: run 'agent-monitor service install' to load it."}},
		{"running", func(h *host, ctl *fakeLaunchctl) {
			setup(t, h, "service", "install")
			ctl.printOut = "app.agent-monitor = {\n\tstate = running\n\tpid = 4242\n}"
		}, 0, []string{"Installed: yes", "Loaded:    yes", "Running:   yes (process 4242)", "Address:   http://127.0.0.1:7842/"}},
		{"loaded but waiting", func(h *host, ctl *fakeLaunchctl) {
			setup(t, h, "service", "install")
			ctl.printOut = "state = waiting"
		}, 0, []string{"Loaded:    yes", "Running:   no (loaded, waiting to start)"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if err := os.RemoveAll(filepath.Join(home, "Library")); err != nil {
				t.Fatal(err)
			}
			h, ctl := testHost()
			c.prepare(h, ctl)
			code, out, _ := setup(t, h, "service", "status")
			if code != c.code {
				t.Errorf("code %d, want %d", code, c.code)
			}
			for _, want := range append(c.contains, "Service:   app.agent-monitor", "Log:       "+filepath.Join(home, "Library", "Logs")) {
				if !strings.Contains(out, want) {
					t.Errorf("output lacks %q:\n%s", want, out)
				}
			}
		})
	}
}

func TestServiceCommandsSayTheyAreForMacOnOtherSystems(t *testing.T) {
	home := isolate(t)
	for _, goos := range []string{"linux", "windows"} {
		for _, action := range []string{"install", "uninstall", "restart", "status"} {
			h, ctl := testHost()
			h.goos = goos
			code, out, errb := setup(t, h, "service", action)
			if code != 1 || !strings.Contains(errb, "this command is for macOS") || out != "" {
				t.Errorf("%s %s: code %d, stdout %q, stderr %q", goos, action, code, out, errb)
			}
			if len(ctl.Calls()) != 0 {
				t.Errorf("%s %s called launchctl: %q", goos, action, ctl.Calls())
			}
		}
	}
	if _, err := os.Stat(filepath.Join(home, "Library")); err == nil {
		t.Error("something was written on a system without launchd")
	}
}

func TestServiceArgumentsAreChecked(t *testing.T) {
	isolate(t)
	h, _ := testHost()
	cases := []struct {
		args []string
		code int
		out  string // in stdout
		err  string // in stderr
	}{
		{[]string{"service"}, 2, "Usage: agent-monitor service", ""},
		{[]string{"service", "help"}, 0, "Usage: agent-monitor service", ""},
		{[]string{"service", "--help"}, 0, "Usage: agent-monitor service", ""},
		{[]string{"service", "dance"}, 2, "", `unknown action "dance"`},
		{[]string{"service", "install", "now"}, 2, "", `unexpected argument "now"`},
	}
	for _, c := range cases {
		code, out, errb := setup(t, h, c.args...)
		if code != c.code || !strings.Contains(out, c.out) || !strings.Contains(errb, c.err) {
			t.Errorf("%v: code %d, stdout %q, stderr %q", c.args, code, out, errb)
		}
	}
}

func TestLaunchctlReasonPrefersWhatLaunchctlSaid(t *testing.T) {
	if got := launchctlReason("  Bootstrap failed: 5  ", errors.New("exit status 5")); got != "Bootstrap failed: 5" {
		t.Errorf("got %q", got)
	}
	if got := launchctlReason("", errors.New("exit status 5")); got != "exit status 5" {
		t.Errorf("got %q", got)
	}
}
