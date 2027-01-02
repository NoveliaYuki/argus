package main

import (
	"fmt"
	"os"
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
