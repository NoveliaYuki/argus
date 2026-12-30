package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestQuickStartStepsWorkInAFreshHomeFolder runs the steps of
// docs/QUICKSTART.md on an invented computer (a temporary home folder, a
// fake launchctl, a free port): init, doctor, service install, doctor
// again. Nothing outside the temporary folder is touched.
func TestQuickStartStepsWorkInAFreshHomeFolder(t *testing.T) {
	home := isolate(t)
	h, ctl := testHost()
	if err := os.MkdirAll(filepath.Join(home, ".orca", "bots"), 0o755); err != nil {
		t.Fatal(err)
	}

	// Step 1: agent-monitor init
	code, out, errb := setup(t, h, "init")
	if code != 0 || errb != "" || !strings.Contains(out, "Orca found: /opt/test/bin/orca") || !strings.Contains(out, "Wrote ") {
		t.Fatalf("init: code %d, stderr %q:\n%s", code, errb, out)
	}

	checkDoctorBeforeService(t, h)

	// Step 2: agent-monitor service install
	code, out, errb = setup(t, h, "service", "install")
	if code != 0 || errb != "" || !strings.Contains(out, "Open http://127.0.0.1:7842/") {
		t.Fatalf("service install: code %d, stderr %q:\n%s", code, errb, out)
	}
	if _, err := os.Stat(plistIn(home)); err != nil {
		t.Errorf("the service file is missing: %v", err)
	}

	code, out, _ = setup(t, h, "doctor")
	if code != 0 || strings.Contains(out, "problem") || strings.Count(out, "ok       ") != 4 {
		t.Errorf("doctor after the service: code %d:\n%s", code, out)
	}

	checkStepsAgain(t, h)

	// Only the fake launchctl was asked, and only about this service.
	for _, c := range ctl.Calls() {
		if !strings.Contains(c, "app.agent-monitor") {
			t.Errorf("unexpected launchctl call %q", c)
		}
	}
}

// checkDoctorBeforeService: the doctor sees everything but the service.
func checkDoctorBeforeService(t *testing.T, h *host) {
	t.Helper()
	code, out, _ := setup(t, h, "doctor")
	if code != 1 {
		t.Errorf("doctor before the service: code %d, want 1", code)
	}
	for _, want := range []string{
		"ok       Orca: found at /opt/test/bin/orca",
		"ok       Configuration: ",
		"ok       Port: 7842 on 127.0.0.1 is free",
		"problem  Service: the login service is not installed. Fix: run 'agent-monitor service install'.",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("doctor before the service lacks %q:\n%s", want, out)
		}
	}
}

// checkStepsAgain: doing the steps again changes nothing.
func checkStepsAgain(t *testing.T, h *host) {
	t.Helper()
	before, _ := os.ReadFile(configPath(t))
	if code, out, _ := setup(t, h, "init"); code != 0 || !strings.Contains(out, "nothing was changed") {
		t.Errorf("second init: code %d:\n%s", code, out)
	}
	if code, out, _ := setup(t, h, "service", "install"); code != 0 || !strings.Contains(out, "nothing more to do") {
		t.Errorf("second install: code %d:\n%s", code, out)
	}
	if after, _ := os.ReadFile(configPath(t)); string(after) != string(before) {
		t.Error("the configuration changed")
	}
}
