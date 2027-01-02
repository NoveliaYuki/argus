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

const otherStarterWords = "starts the monitor through another program, so its port is not known from the service file"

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
	if !strings.HasPrefix(line, "ok       Port: ") || !strings.Contains(line, otherStarterWords) {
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

// A file that cannot be read as a property list (a binary one, say) is not
// "no service" either.
func TestDoctorClaimsNoPortForAServiceFileItCannotRead(t *testing.T) {
	h, _, _ := wrapped(t)
	writeFile(t, plistIn(os.Getenv("HOME")), "not a plist <")
	probed, out := probedBy(t, h, portBusy)
	if len(probed) != 0 {
		t.Errorf("probed %v", probed)
	}
	if line := portLine(t, out); !strings.HasPrefix(line, "ok       Port: not checked: the login service's file cannot be read, so its port is not known") {
		t.Errorf("line = %q", line)
	}
}

func TestServiceStatusClaimsNoAddressForAServiceStartedByAnotherProgram(t *testing.T) {
	h, _, _ := wrapped(t)
	code, out, _ := setup(t, h, "service", "status")
	if code != 0 {
		t.Errorf("code %d", code)
	}
	want := "Address:   not known: the login service " + otherStarterWords + "\n"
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
		if strings.Contains(out, "http://") || !strings.Contains(out, "The address is not known: the login service "+otherStarterWords) {
			t.Errorf("loaded %v:\n%s", loaded, out)
		}
	}
}

// notInstalls are service files "service install" did not write, each with
// what the refusal says of it.
var notInstalls = []struct{ name, text, why string }{
	{"started by a script", wrapperPlist, "starts the monitor through another program"},
	{"not a property list", "bplist00 <", "cannot be read as a service file"},
}

// onlyFile checks that the service's file still holds text, with nothing
// beside it and no log folder made.
func onlyFile(t *testing.T, home, text string) {
	t.Helper()
	if data, err := os.ReadFile(plistIn(home)); err != nil || string(data) != text {
		t.Errorf("the file changed (%v):\n%s", err, data)
	}
	if entries, err := os.ReadDir(filepath.Dir(plistIn(home))); err != nil || len(entries) != 1 {
		t.Errorf("the folder holds %v (%v)", entries, err)
	}
	if fileExists(filepath.Join(home, "Library", "Logs")) {
		t.Error("the log folder was made")
	}
}

func TestServiceInstallKeepsAServiceFileItDidNotWrite(t *testing.T) {
	for _, f := range notInstalls {
		for _, loaded := range []bool{true, false} {
			for _, args := range [][]string{nil, {"-port", "7906"}} {
				t.Run(fmt.Sprintf("%s, loaded %v, %v", f.name, loaded, args), func(t *testing.T) {
					home := isolate(t)
					h, ctl := testHost()
					writeFile(t, plistIn(home), f.text)
					ctl.loaded = loaded

					code, out, errb := setup(t, h, append([]string{"service", "install"}, args...)...)
					if code != 1 || out != "" {
						t.Errorf("code %d, stdout %q", code, out)
					}
					for _, want := range []string{plistIn(home) + " " + f.why, "does not replace it", "Nothing was changed", "move the file away first"} {
						if !strings.Contains(errb, want) {
							t.Errorf("stderr lacks %q:\n%s", want, errb)
						}
					}
					if calls := ctl.Calls(); len(calls) != 0 {
						t.Errorf("launchctl was called: %q", calls)
					}
					onlyFile(t, home, f.text)
				})
			}
		}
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

// The first "service install" wrote serve and no options; such a file, for a
// program that has since moved, is still replaced.
func TestServiceInstallStillReplacesAFileAnOlderInstallWrote(t *testing.T) {
	home := isolate(t)
	h, _ := testHost()
	writeFile(t, plistIn(home), `<plist version="1.0"><dict><key>ProgramArguments</key><array><string>/opt/older/agent-monitor</string><string>serve</string></array></dict></plist>`)
	code, out, errb := setup(t, h, "service", "install")
	if code != 0 || !strings.Contains(out, "Wrote "+plistIn(home)) {
		t.Fatalf("code %d, stderr %q:\n%s", code, errb, out)
	}
	if data, _ := os.ReadFile(plistIn(home)); !strings.Contains(string(data), "<string>/opt/test/bin/agent-monitor</string>") {
		t.Errorf("the file was not replaced:\n%s", data)
	}
}

const loadAdviceWords = "run 'agent-monitor service restart' to load it."

// unloaded is a healthy computer whose service file holds text and is not
// loaded.
func unloaded(t *testing.T, text string) (*host, *fakeLaunchctl) {
	t.Helper()
	h, ctl, _ := wrapped(t)
	writeFile(t, plistIn(os.Getenv("HOME")), text)
	ctl.loaded = false
	return h, ctl
}

func TestAnUnloadedServiceFileInstallDidNotWriteIsToBeLoaded(t *testing.T) {
	for _, f := range notInstalls {
		for command, want := range map[string]string{
			"service status": "Fix: " + loadAdviceWords + "\n",
			"service show":   "Fix: " + loadAdviceWords + "\n",
			"doctor":         "but not loaded. Fix: " + loadAdviceWords + "\n",
		} {
			t.Run(f.name+", "+command, func(t *testing.T) {
				h, _ := unloaded(t, f.text)
				code, out, errb := setup(t, h, strings.Fields(command)...)
				all := out + errb
				if code != 1 || !strings.Contains(all, want) {
					t.Errorf("code %d, output lacks %q:\n%s", code, want, all)
				}
				if strings.Contains(all, "service install") {
					t.Errorf("install is advised:\n%s", all)
				}
			})
		}
	}
}

func TestServiceShowAdvisesNothingForALoadedServiceFileInstallDidNotWrite(t *testing.T) {
	for _, f := range notInstalls {
		h, ctl := unloaded(t, f.text)
		ctl.loaded = true
		code, _, errb := setup(t, h, "service", "show")
		if code != 1 || strings.Contains(errb, "Fix:") {
			t.Errorf("%s: code %d, stderr %q", f.name, code, errb)
		}
	}
}
