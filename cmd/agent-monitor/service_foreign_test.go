package main

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// wrapperPlist is a service file written by hand: launchd starts a script
// with an argument of its own, and the script starts the monitor.
const wrapperPlist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>app.agent-monitor</string>
	<key>ProgramArguments</key>
	<array>
		<string>/opt/test/folder/run-script</string>
		<string>7906</string>
	</array>
</dict>
</plist>
`

// notOursWords is all that is said of a service file "service install" did not
// write, whatever its shape.
const notOursWords = "the login service uses a file that service install did not write, so its port is not known from it"

// wrapped is a healthy computer whose service file is the wrapper's, with the
// port settings of portComputer.
func wrapped(t *testing.T) (h *host, ctl *fakeLaunchctl, other string) {
	t.Helper()
	h, _, other = portComputer(t)
	writeFile(t, plistIn(os.Getenv("HOME")), wrapperPlist)
	ctl = h.ctl.(*fakeLaunchctl)
	return h, ctl, other
}

// portLine is doctor's line about the port.
func portLine(t *testing.T, out string) string {
	t.Helper()
	for _, l := range strings.Split(out, "\n") {
		if strings.Contains(l, " Port: ") {
			return l
		}
	}
	t.Fatalf("no Port line:\n%s", out)
	return ""
}

func TestDoctorClaimsNoPortForAServiceStartedByAnotherProgram(t *testing.T) {
	h, _, _ := wrapped(t)
	probed, out := probedBy(t, h, portBusy)
	if len(probed) != 0 {
		t.Errorf("probed %v", probed)
	}
	line := portLine(t, out)
	if !strings.HasPrefix(line, "ok       Port: ") || !strings.Contains(line, notOursWords) {
		t.Errorf("line = %q", line)
	}
	if regexp.MustCompile(`\b(7842|7901|7906)\b`).MatchString(line) {
		t.Errorf("the line claims a port: %q", line)
	}
	if code, out, _ := setup(t, h, "doctor"); code != 0 {
		t.Errorf("it is no fault of the setup, code %d:\n%s", code, out)
	}
}

func TestDoctorChecksTheNamedConfigurationOfAServiceStartedByAnotherProgram(t *testing.T) {
	const named = "the port of the configuration you named"
	const variable = "the port AGENT_MONITOR_PORT names"
	cases := []struct {
		name       string
		flag       bool   // doctor is given -config other.json
		configEnv  bool   // AGENT_MONITOR_CONFIG names other.json
		portEnv    string // AGENT_MONITOR_PORT
		want       int
		wantSource string
	}{
		{name: "-config", flag: true, want: 7903, wantSource: named},
		{name: "AGENT_MONITOR_CONFIG", configEnv: true, want: 7903, wantSource: named},
		{name: "AGENT_MONITOR_PORT", portEnv: "7905", want: 7905, wantSource: variable},
		{name: "the variable wins over the file", flag: true, portEnv: "7905", want: 7905, wantSource: variable},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			h, _, other := wrapped(t)
			var args []string
			if c.flag {
				args = []string{"-config", other}
			}
			if c.configEnv {
				t.Setenv("AGENT_MONITOR_CONFIG", other)
			}
			t.Setenv("AGENT_MONITOR_PORT", c.portEnv)
			probed, out := probedBy(t, h, portOurs, args...)
			if len(probed) != 1 || probed[0] != c.want {
				t.Errorf("probed %v, want %d", probed, c.want)
			}
			want := fmt.Sprintf("ok       Port: %d on 127.0.0.1 is already served by the monitor (%s; the service's own port is not known)", c.want, c.wantSource)
			if line := portLine(t, out); line != want {
				t.Errorf("line = %q\nwant   %q", line, want)
			}
		})
	}
}

// The fix must not be "service install": that would replace the file written
// by hand.
func TestDoctorReportsABusyPortOfTheNamedConfiguration(t *testing.T) {
	h, _, other := wrapped(t)
	probed, out := probedBy(t, h, portBusy, "-config", other)
	if len(probed) != 1 || probed[0] != 7903 {
		t.Errorf("probed %v", probed)
	}
	line := portLine(t, out)
	if !strings.HasPrefix(line, "problem  Port: 7903 on 127.0.0.1 is used by another program (the port of the configuration you named;") {
		t.Errorf("line = %q", line)
	}
	if !strings.Contains(line, `set "port" in the configuration`) || strings.Contains(line, "service install") {
		t.Errorf("fix: %q", line)
	}
}

func TestDoctorDoesNotGuessAPortForAnUnusableNamedConfiguration(t *testing.T) {
	h, _, other := wrapped(t)
	writeFile(t, other, "not json")
	probed, out := probedBy(t, h, portBusy, "-config", other)
	if len(probed) != 0 {
		t.Errorf("probed %v", probed)
	}
	if line := portLine(t, out); !strings.HasPrefix(line, "ok       Port: not checked: ") || strings.Contains(line, "7842") {
		t.Errorf("line = %q", line)
	}
	if !strings.Contains(out, "problem  Configuration: ") {
		t.Errorf("the configuration's fault is not told:\n%s", out)
	}
}

func TestServiceStatusClaimsNoAddressForAServiceStartedByAnotherProgram(t *testing.T) {
	h, _, _ := wrapped(t)
	code, out, _ := setup(t, h, "service", "status")
	if code != 0 {
		t.Errorf("code %d", code)
	}
	want := "Address:   not known: " + notOursWords + "\n"
	if !strings.Contains(out, want) {
		t.Errorf("output lacks %q:\n%s", want, out)
	}
	if strings.Contains(out, "http://") {
		t.Errorf("an address is claimed:\n%s", out)
	}
}

func TestServiceRestartClaimsNoAddressForAServiceStartedByAnotherProgram(t *testing.T) {
	for _, loaded := range []bool{true, false} {
		h, ctl, _ := wrapped(t)
		ctl.loaded = loaded
		code, out, errb := setup(t, h, "service", "restart")
		if code != 0 {
			t.Fatalf("loaded %v: code %d, stderr %q", loaded, code, errb)
		}
		if strings.Contains(out, "http://") || !strings.Contains(out, "The address is not known: "+notOursWords) {
			t.Errorf("loaded %v:\n%s", loaded, out)
		}
	}
}

// writersFile is the file "service install" writes for the test computer with
// a -config and a -port.
func writersFile(home string) string {
	return servicePlist("/opt/test/bin/agent-monitor", serviceLogIn(home), serviceOptions{Config: "/opt/test/folder/live.json", Port: 7906})
}

func serviceLogIn(home string) string {
	return filepath.Join(home, "Library", "Logs", "agent-monitor", "agent-monitor.log")
}

// argLines are arguments as the writer lays them out.
func argLines(args ...string) string {
	return "<string>" + strings.Join(args, "</string>\n\t\t<string>") + "</string>"
}

// shape puts at path something "service install" did not write; ours is what
// it does write, so that each shape differs from it in one thing.
type shape struct {
	name string
	make func(t *testing.T, path, ours string)
}

func holding(text string) func(*testing.T, string, string) {
	return func(t *testing.T, path, _ string) { writeFile(t, path, text) }
}

func edited(old, new string) func(*testing.T, string, string) {
	return func(t *testing.T, path, ours string) {
		t.Helper()
		if !strings.Contains(ours, old) {
			t.Fatalf("the writer's file has no %q:\n%s", old, ours)
		}
		writeFile(t, path, strings.Replace(ours, old, new, 1))
	}
}

// linked makes the service file a symbolic link; without a target text the
// link leads nowhere.
func linked(withTarget bool) func(*testing.T, string, string) {
	return func(t *testing.T, path, ours string) {
		t.Helper()
		target := filepath.Join(os.Getenv("HOME"), "elsewhere.plist")
		if withTarget {
			writeFile(t, target, ours)
		}
		must(t, os.MkdirAll(filepath.Dir(path), 0o755))
		if err := os.Symlink(target, path); err != nil {
			t.Skipf("no symbolic links here: %v", err)
		}
	}
}

func unreadable(t *testing.T, path, ours string) {
	t.Helper()
	if os.Geteuid() == 0 {
		t.Skip("root can read anything")
	}
	writeFile(t, path, ours)
	must(t, os.Chmod(path, 0))
	t.Cleanup(func() { must(t, os.Chmod(path, 0o644)) })
}

var notOurs = []shape{
	{"started by a script", holding(wrapperPlist)},
	{"another command", edited(argLines("serve"), argLines("run"))},
	{"-no-web", edited(argLines("serve"), argLines("serve", "-no-web"))},
	{"an unknown argument", edited(argLines("7906"), argLines("7906", "-host", "x"))},
	{"a repeated argument", edited(argLines("7906"), argLines("7906", "-port", "7907"))},
	{"an argument without a value", edited(argLines("7906"), argLines("7906", "-tailnet-port"))},
	{"-flag=value", edited(argLines("-port", "7906"), argLines("-port=7906"))},
	{"--flag", edited(argLines("-port"), argLines("--port"))},
	{"a port that is not a number", edited(argLines("7906"), argLines("seventy"))},
	{"a port out of range", edited(argLines("7906"), argLines("70000"))},
	{"port 0", edited(argLines("7906"), argLines("0"))},
	{"a port written another way", edited(argLines("7906"), argLines("07906"))},
	{"two equal ports", edited(argLines("7906"), argLines("7906", "-tailnet-port", "7906"))},
	{"a relative settings file", edited(argLines("/opt/test/folder/live.json"), argLines("live.json"))},
	{"a relative program", edited(argLines("/opt/test/bin/agent-monitor"), argLines("agent-monitor"))},
	{"another variable", edited("<key>PATH</key>", "<key>AGENT_MONITOR_PORT</key>\n\t\t<string>7907</string>\n\t\t<key>PATH</key>")},
	{"another PATH", edited(servicePath, "/opt/test/folder:"+servicePath)},
	{"another launchd key", edited("\t<key>RunAtLoad</key>", "\t<key>WorkingDirectory</key>\n\t<string>/opt/test/folder</string>\n\t<key>RunAtLoad</key>")},
	{"another log path", edited("agent-monitor.log</string>", "other.log</string>")},
	{"another label", edited("<string>"+serviceLabel+"</string>", "<string>app.other</string>")},
	{"a binary property list", holding("bplist00\xd1\x01\x02_\x10\x10ProgramArguments")},
	{"an empty file", holding("")},
	{"no ProgramArguments", holding(`<plist version="1.0"><dict><key>Label</key><string>app.agent-monitor</string></dict></plist>`)},
	{"a symbolic link", linked(true)},
	{"a dangling symbolic link", linked(false)},
	{"a folder", func(t *testing.T, path, _ string) { must(t, os.MkdirAll(filepath.Join(path, "inside"), 0o755)) }},
	{"a file that cannot be read", unreadable},
}

// stateOf is what is at path: a link's target, or the bytes of a file.
func stateOf(t *testing.T, path string) string {
	t.Helper()
	st, err := os.Lstat(path)
	must(t, err)
	if st.Mode()&os.ModeSymlink != 0 {
		target, err := os.Readlink(path)
		must(t, err)
		return "link to " + target
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return fmt.Sprintf("%v, %d bytes", st.Mode(), st.Size())
	}
	return string(data)
}

// shaped is a computer whose service file has the shape.
func shaped(t *testing.T, s shape, loaded bool) (*host, *fakeLaunchctl) {
	t.Helper()
	h, _, _ := portComputer(t)
	home := os.Getenv("HOME")
	must(t, os.Remove(plistIn(home)))
	must(t, os.RemoveAll(filepath.Join(home, "Library", "Logs")))
	s.make(t, plistIn(home), writersFile(home))
	ctl := h.ctl.(*fakeLaunchctl)
	ctl.loaded, ctl.calls = loaded, nil
	return h, ctl
}

// noInstallAdvice checks that the output neither advises installing nor claims
// an address.
func noInstallAdvice(t *testing.T, out string) {
	t.Helper()
	if strings.Contains(out, "agent-monitor service install") || strings.Contains(out, "http://") {
		t.Errorf("install is advised or an address claimed:\n%s", out)
	}
}

func keptByInstall(t *testing.T, s shape) {
	for _, loaded := range []bool{true, false} {
		for _, args := range [][]string{nil, {"-port", "7908"}} {
			h, ctl := shaped(t, s, loaded)
			home := os.Getenv("HOME")
			before := stateOf(t, plistIn(home))
			code, out, errb := setup(t, h, append([]string{"service", "install"}, args...)...)
			if code != 1 || out != "" {
				t.Errorf("loaded %v %v: code %d, stdout %q", loaded, args, code, out)
			}
			for _, want := range []string{notOursWords, plistIn(home), "nothing was changed", "move the file away first"} {
				if !strings.Contains(errb, want) {
					t.Errorf("stderr lacks %q:\n%s", want, errb)
				}
			}
			if after := stateOf(t, plistIn(home)); after != before {
				t.Errorf("the file changed:\n%s", after)
			}
			if entries, err := os.ReadDir(filepath.Dir(plistIn(home))); err != nil || len(entries) != 1 {
				t.Errorf("the folder holds %v (%v)", entries, err)
			}
			if calls := ctl.Calls(); len(calls) != 0 {
				t.Errorf("launchctl was called: %q", calls)
			}
			if fileExists(filepath.Join(home, "Library", "Logs")) {
				t.Error("the log folder was made")
			}
		}
	}
}

func toldByOthers(t *testing.T, s shape) {
	for _, loaded := range []bool{true, false} {
		h, _ := shaped(t, s, loaded)

		code, out, errb := setup(t, h, "service", "show")
		if code != 1 || out != "" || !strings.Contains(errb, notOursWords) || strings.Contains(errb, "Fix:") == loaded {
			t.Errorf("show, loaded %v: code %d, %q, %q", loaded, code, out, errb)
		}
		noInstallAdvice(t, errb)

		_, out, _ = setup(t, h, "service", "status")
		if !strings.Contains(out, "Installed: yes") || !strings.Contains(out, "Address:   not known: "+notOursWords+"\n") {
			t.Errorf("status, loaded %v:\n%s", loaded, out)
		}
		noInstallAdvice(t, out)

		probed, out := probedBy(t, h, portBusy)
		want := "ok       Port: not checked: " + notOursWords + " (-config <file> checks the port of that configuration)"
		if line := portLine(t, out); line != want || len(probed) != 0 {
			t.Errorf("doctor, loaded %v: probed %v, line %q", loaded, probed, line)
		}
		if strings.Contains(out, "is not installed") {
			t.Errorf("doctor, loaded %v:\n%s", loaded, out)
		}
		noInstallAdvice(t, out)

		_, out, errb = setup(t, h, "service", "restart")
		noInstallAdvice(t, out+errb)

		code, out, errb = setup(t, h, "init", "--force")
		if code != 0 || !strings.Contains(out, "Next: 'agent-monitor doctor' checks the setup") {
			t.Errorf("init: code %d, %q:\n%s", code, errb, out)
		}
		noInstallAdvice(t, out+errb)
	}
}

func TestAServiceFileInstallDidNotWrite(t *testing.T) {
	for _, s := range notOurs {
		t.Run(s.name, func(t *testing.T) {
			keptByInstall(t, s)
			toldByOthers(t, s)
		})
	}
}

// olderFile is a service file as the writer has laid it out since its first
// version, spelled out here so that a change of the template shows: such files
// must stay replaceable. args are the lines after the program's.
func olderFile(home, args string) string {
	log := serviceLogIn(home)
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>app.agent-monitor</string>
	<key>ProgramArguments</key>
	<array>
		<string>/opt/older/agent-monitor</string>
		` + args + `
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
	<string>` + log + `</string>
	<key>StandardErrorPath</key>
	<string>` + log + `</string>
</dict>
</plist>
`
}

func TestServiceInstallReplacesTheFilesTheWriterProduced(t *testing.T) {
	forms := map[string]string{
		"the first version, serve alone": argLines("serve"),
		"with every option":              argLines("serve", "-config", "/opt/test/folder/live.json", "-port", "7906", "-tailnet-port", "7907"),
	}
	for name, args := range forms {
		t.Run(name, func(t *testing.T) {
			home := isolate(t)
			h, _ := testHost()
			writeFile(t, plistIn(home), olderFile(home, args))
			if code, out, errb := setup(t, h, "service", "show"); code != 0 || !strings.Contains(out, "Program:     /opt/older/agent-monitor\n") {
				t.Fatalf("show: code %d, stderr %q:\n%s", code, errb, out)
			}
			code, out, errb := setup(t, h, "service", "install")
			if code != 0 || !strings.Contains(out, "Wrote "+plistIn(home)) {
				t.Fatalf("code %d, stderr %q:\n%s", code, errb, out)
			}
			if data, _ := os.ReadFile(plistIn(home)); !strings.Contains(string(data), "<string>/opt/test/bin/agent-monitor</string>") {
				t.Errorf("the file was not replaced:\n%s", data)
			}
		})
	}
}

// Characters the file escapes do not make the writer's own file foreign.
func TestTheWritersFileIsItsOwnWithEscapedCharacters(t *testing.T) {
	home := isolate(t)
	h, _ := testHost()
	h.exe = func() (string, error) { return `/opt/test/a & 'b' "c" <d>/agent-monitor`, nil }
	cfg := filepath.Join(home, `x & 'y' <z>`, "live.json")
	writeFile(t, cfg, demoConfig)
	for range 2 {
		if code, _, errb := setup(t, h, "service", "install", "-config", cfg); code != 0 {
			t.Fatalf("code %d, stderr %q", code, errb)
		}
	}
	if code, out, errb := setup(t, h, "service", "show"); code != 0 || !strings.Contains(out, "Settings:    "+cfg+"\n") {
		t.Errorf("show: code %d, stderr %q:\n%s", code, errb, out)
	}
}

func TestInitAdvisesInstallingWithoutAServiceFile(t *testing.T) {
	home := isolate(t)
	h, _ := testHost()
	writeFile(t, filepath.Join(home, ".orca", "bots", "a"), "")
	_, out, _ := setup(t, h, "init")
	if !strings.Contains(out, "'agent-monitor service install' starts it at login.") {
		t.Errorf("init:\n%s", out)
	}
}

func TestServiceInstallWritesItsFileOnceTheOtherIsMovedAway(t *testing.T) {
	home := isolate(t)
	h, _ := testHost()
	writeFile(t, plistIn(home), wrapperPlist)
	must(t, os.Rename(plistIn(home), plistIn(home)+".mine"))
	if code, _, errb := setup(t, h, "service", "install"); code != 0 {
		t.Fatalf("code %d, stderr %q", code, errb)
	}
	if data, _ := os.ReadFile(plistIn(home) + ".mine"); string(data) != wrapperPlist {
		t.Errorf("the moved file changed:\n%s", data)
	}
}

// An unloaded file that install did not write is to be loaded as it is; one
// that leads to nothing that can be loaded is to be looked at.
func TestAnUnloadedServiceFileInstallDidNotWriteIsNotToBeReplaced(t *testing.T) {
	for _, s := range []struct {
		shape
		fix string
	}{
		{shape{"started by a script", holding(wrapperPlist)}, "run 'agent-monitor service restart' to load it."},
		{shape{"a symbolic link", linked(true)}, "run 'agent-monitor service restart' to load it."},
		{shape{"a dangling symbolic link", linked(false)}, "look at "},
	} {
		for command, before := range map[string]string{
			"service status": "Fix: ",
			"service show":   "Fix: ",
			"doctor":         "but not loaded. Fix: ",
		} {
			t.Run(s.name+", "+command, func(t *testing.T) {
				h, _ := shaped(t, s.shape, false)
				code, out, errb := setup(t, h, strings.Fields(command)...)
				if all := out + errb; code != 1 || !strings.Contains(all, before+s.fix) {
					t.Errorf("code %d, output lacks %q:\n%s", code, before+s.fix, all)
				}
			})
		}
	}
}
