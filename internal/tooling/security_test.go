// Tests of scripts/security-check.sh and .githooks/pre-commit using offline
// stub executables for gitleaks, trivy, and opengrep.
package tooling

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func needShell(t *testing.T) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("security-check.sh needs a POSIX shell")
	}
}

func securityScriptPath(t *testing.T) string {
	t.Helper()
	p, err := filepath.Abs("../../scripts/security-check.sh")
	if err != nil {
		t.Fatal(err)
	}
	return p
}

// basePathWithoutSecurityTools returns a PATH string with standard POSIX tools
// but without gitleaks, trivy, or opengrep.
func basePathWithoutSecurityTools(t *testing.T) string {
	t.Helper()
	base := "/usr/bin:/bin"
	hasAny := false
	for _, tool := range []string{"gitleaks", "trivy", "opengrep"} {
		for _, dir := range filepath.SplitList(base) {
			if _, err := os.Stat(filepath.Join(dir, tool)); err == nil {
				hasAny = true
			}
		}
	}
	if !hasAny {
		return base
	}
	filtered := t.TempDir()
	skip := map[string]bool{"gitleaks": true, "trivy": true, "opengrep": true}
	for _, dir := range filepath.SplitList(base) {
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, e := range entries {
			if skip[e.Name()] {
				continue
			}
			dst := filepath.Join(filtered, e.Name())
			if _, err := os.Lstat(dst); err == nil {
				continue
			}
			_ = os.Symlink(filepath.Join(dir, e.Name()), dst)
		}
	}
	return filtered
}

func writeSecurityStub(t *testing.T, dir, name, body string) {
	t.Helper()
	p := filepath.Join(dir, name)
	write(t, p, "#!/bin/sh\n"+body+"\n")
	if err := os.Chmod(p, 0o755); err != nil {
		t.Fatal(err)
	}
}

func runSecurity(t *testing.T, script, workDir, pathEnv string, extraEnv map[string]string, args ...string) (string, int) {
	t.Helper()
	cmd := exec.Command("/bin/sh", append([]string{script}, args...)...)
	if workDir != "" {
		cmd.Dir = workDir
	}
	cmd.Env = []string{
		"PATH=" + pathEnv,
		"HOME=" + t.TempDir(),
		"TMPDIR=" + t.TempDir(),
	}
	for k, v := range extraEnv {
		cmd.Env = append(cmd.Env, k+"="+v)
	}
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	err := cmd.Run()
	code := 0
	if ee, ok := err.(*exec.ExitError); ok {
		code = ee.ExitCode()
	} else if err != nil {
		t.Fatal(err)
	}
	return out.String(), code
}

func newCleanStubs(t *testing.T) (dir, pathEnv string) {
	t.Helper()
	dir = t.TempDir()
	for _, name := range []string{"gitleaks", "trivy", "opengrep"} {
		writeSecurityStub(t, dir, name, "exit 0")
	}
	return dir, dir + ":" + basePathWithoutSecurityTools(t)
}

func TestSecurityCLIArgParsing(t *testing.T) {
	needShell(t)
	script := securityScriptPath(t)
	_, pathEnv := newCleanStubs(t)

	out, code := runSecurity(t, script, "", pathEnv, nil, "--help")
	if code != 0 || !strings.Contains(out, "--trivy-weekly") || !strings.Contains(out, "--state-file") {
		t.Errorf("--help: exit %d:\n%s", code, out)
	}

	cases := []struct {
		name string
		args []string
		want string
	}{
		{"unknown flag", []string{"--bogus"}, "unknown argument"},
		{"mutually exclusive modes", []string{"--precommit", "--full"}, "choose one mode"},
		{"state-file without trivy-weekly", []string{"--trivy", "--state-file", "s.txt"}, "require --trivy-weekly"},
		{"on-new-finding without state-file", []string{"--trivy-weekly", "--on-new-finding", "true"}, "requires --state-file"},
		{"missing state-file value", []string{"--trivy-weekly", "--state-file"}, "requires a non-empty path"},
		{"missing on-new-finding value", []string{"--trivy-weekly", "--state-file", "s.txt", "--on-new-finding"}, "requires a non-empty command"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			out, code := runSecurity(t, script, "", pathEnv, nil, tc.args...)
			if code != 2 || !strings.Contains(out, tc.want) {
				t.Errorf("exit %d, want 2 with %q:\n%s", code, tc.want, out)
			}
		})
	}
}

func TestSecurityMissingToolStrictVsNonStrict(t *testing.T) {
	needShell(t)
	script := securityScriptPath(t)
	emptyPath := basePathWithoutSecurityTools(t)

	for _, mode := range []string{"--precommit", "--gitleaks", "--trivy", "--opengrep", "--full", "--trivy-weekly"} {
		t.Run(mode, func(t *testing.T) {
			out, code := runSecurity(t, script, "", emptyPath, nil, mode)
			if code != 0 || !strings.Contains(out, "not installed, skipping") {
				t.Errorf("non-strict exit %d, want 0:\n%s", code, out)
			}
			out, code = runSecurity(t, script, "", emptyPath, nil, mode, "--strict")
			if code != 2 || !strings.Contains(out, "is not installed (--strict)") {
				t.Errorf("strict exit %d, want 2:\n%s", code, out)
			}
		})
	}
}

func TestSecurityExitCodePrecedence(t *testing.T) {
	needShell(t)
	script := securityScriptPath(t)
	// gitleaks reports a finding (1), trivy is missing with --strict (2),
	// opengrep is clean (0): exit 2 must win over 1 and 0.
	dir := t.TempDir()
	writeSecurityStub(t, dir, "gitleaks", "exit 1")
	writeSecurityStub(t, dir, "opengrep", "exit 0")
	pathEnv := dir + ":" + basePathWithoutSecurityTools(t)

	out, code := runSecurity(t, script, "", pathEnv, nil, "--full", "--strict")
	if code != 2 {
		t.Errorf("exit %d, want 2 (strict missing tool beats finding):\n%s", code, out)
	}
	if !strings.Contains(out, "trivy is not installed (--strict)") {
		t.Errorf("missing trivy message:\n%s", out)
	}
}

func TestSecurityModesCleanAndFinding(t *testing.T) {
	needShell(t)
	script := securityScriptPath(t)
	modes := []struct {
		mode string
		tool string
		want string
	}{
		{"--precommit", "gitleaks", "gitleaks (staged)"},
		{"--gitleaks", "gitleaks", "gitleaks (working tree"},
		{"--trivy", "trivy", "trivy (go.mod"},
		{"--opengrep", "opengrep", "opengrep (Go/JS ERROR rules)"},
		{"--full", "opengrep", "opengrep (Go/JS ERROR rules)"},
	}
	for _, tc := range modes {
		t.Run(tc.mode, func(t *testing.T) {
			dir, pathEnv := newCleanStubs(t)
			out, code := runSecurity(t, script, "", pathEnv, nil, tc.mode, "--strict")
			if code != 0 || !strings.Contains(out, tc.want) {
				t.Errorf("clean exit %d:\n%s", code, out)
			}
			writeSecurityStub(t, dir, tc.tool, "exit 1")
			out, code = runSecurity(t, script, "", pathEnv, nil, tc.mode, "--strict")
			if code != 1 {
				t.Errorf("finding exit %d, want 1:\n%s", code, out)
			}
		})
	}
}

func TestSecurityPrecommitHook(t *testing.T) {
	needTools(t)
	repo, _ := newRepo(t)
	srcScript, err := os.ReadFile(securityScriptPath(t))
	if err != nil {
		t.Fatal(err)
	}
	hookSrc, err := os.ReadFile("../../.githooks/pre-commit")
	if err != nil {
		t.Fatal(err)
	}
	dstScript := filepath.Join(repo, "scripts", "security-check.sh")
	dstHook := filepath.Join(repo, ".githooks", "pre-commit")
	write(t, dstScript, string(srcScript))
	write(t, dstHook, string(hookSrc))
	if err := os.Chmod(dstScript, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dstHook, 0o755); err != nil {
		t.Fatal(err)
	}

	stubs := t.TempDir()
	logFile := filepath.Join(t.TempDir(), "gitleaks.args")
	writeSecurityStub(t, stubs, "gitleaks", `printf '%s\n' "$*" >>"$LOG_FILE"; exit "${GL_EXIT:-0}"`)
	pathEnv := stubs + ":" + basePathWithoutSecurityTools(t)

	out, code := runSecurity(t, dstHook, repo, pathEnv, map[string]string{"LOG_FILE": logFile})
	if code != 0 {
		t.Fatalf("clean hook exit %d:\n%s", code, out)
	}
	logged, err := os.ReadFile(logFile)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(logged), "protect --staged") {
		t.Errorf("expected staged scan, got %q", logged)
	}

	out, code = runSecurity(t, dstHook, repo, pathEnv, map[string]string{"LOG_FILE": logFile, "GL_EXIT": "1"})
	if code != 1 {
		t.Errorf("finding hook exit %d, want 1:\n%s", code, out)
	}
	// Missing tool must fail closed because the hook passes --strict.
	out, code = runSecurity(t, dstHook, repo, basePathWithoutSecurityTools(t), nil)
	if code != 2 {
		t.Errorf("missing tool hook exit %d, want 2:\n%s", code, out)
	}
}

func TestSecurityTrivyWeeklyDeduplication(t *testing.T) {
	needShell(t)
	script := securityScriptPath(t)
	tmp := t.TempDir()
	stubs := filepath.Join(tmp, "bin")
	stateFile := filepath.Join(tmp, "state", "trivy-seen.txt")
	notifyLog := filepath.Join(tmp, "notify.log")
	hookScript := filepath.Join(tmp, "hook.sh")
	jsonFile := filepath.Join(tmp, "trivy.json")

	writeSecurityStub(t, stubs, "trivy", `
is_json=0
is_gate=0
for arg in "$@"; do
	[ "$arg" = "json" ] && is_json=1
	[ "$arg" = "--ignore-unfixed" ] && is_gate=1
done
if [ "$is_json" -eq 1 ]; then
	cat "$FAKE_TRIVY_JSON"
	exit 0
fi
if [ "$is_gate" -eq 1 ]; then
	exit "${FAKE_TRIVY_GATE_EXIT:-0}"
fi
exit 0
`)
	write(t, hookScript, "#!/bin/sh\nset -eu\nprintf 'CALL\\n' >>\""+notifyLog+"\"\ncat \"$TRIVY_NEW_FINDINGS_FILE\" >>\""+notifyLog+"\"\n")
	if err := os.Chmod(hookScript, 0o755); err != nil {
		t.Fatal(err)
	}
	pathEnv := stubs + ":" + basePathWithoutSecurityTools(t)
	env := map[string]string{
		"FAKE_TRIVY_JSON":      jsonFile,
		"FAKE_TRIVY_GATE_EXIT": "0",
	}
	args := []string{"--trivy-weekly", "--strict", "--state-file", stateFile, "--on-new-finding", hookScript}

	run := func(jsonBody string) (string, int) {
		t.Helper()
		write(t, jsonFile, jsonBody)
		return runSecurity(t, script, "", pathEnv, env, args...)
	}

	cve1 := `{"Results":[{"Target":"go.mod","Vulnerabilities":[{"VulnerabilityID":"CVE-2026-0001","Severity":"HIGH"}]}]}`
	cve1And2 := `{"Results":[{"Target":"go.mod","Vulnerabilities":[{"VulnerabilityID":"CVE-2026-0001","Severity":"HIGH"},{"VulnerabilityID":"CVE-2026-0002","Severity":"CRITICAL"}]}]}`
	empty := `{"Results":[{"Target":"go.mod"}]}`

	// 1. First finding fires hook once and records state.
	if out, code := run(cve1); code != 0 {
		t.Fatalf("first run exit %d:\n%s", code, out)
	}
	got, _ := os.ReadFile(notifyLog)
	if strings.Count(string(got), "CALL\n") != 1 || !strings.Contains(string(got), "go.mod:CVE-2026-0001:HIGH") {
		t.Fatalf("after first finding, notifyLog:\n%s", got)
	}

	// 2. Repeat identical finding must NOT fire hook again.
	if out, code := run(cve1); code != 0 {
		t.Fatalf("repeat run exit %d:\n%s", code, out)
	}
	got, _ = os.ReadFile(notifyLog)
	if strings.Count(string(got), "CALL\n") != 1 {
		t.Fatalf("repeat finding should not notify, notifyLog:\n%s", got)
	}

	// 3. Adding a second new CVE fires hook once with only the new finding.
	if out, code := run(cve1And2); code != 0 {
		t.Fatalf("second CVE exit %d:\n%s", code, out)
	}
	got, _ = os.ReadFile(notifyLog)
	if strings.Count(string(got), "CALL\n") != 2 {
		t.Fatalf("second CVE should notify once, notifyLog:\n%s", got)
	}
	lastCall := strings.Split(string(got), "CALL\n")[2]
	if !strings.Contains(lastCall, "go.mod:CVE-2026-0002:CRITICAL") || strings.Contains(lastCall, "CVE-2026-0001") {
		t.Errorf("second notification should list only CVE-2026-0002, got:\n%s", lastCall)
	}

	// 4. Clearing findings removes state file without firing hook.
	if out, code := run(empty); code != 0 {
		t.Fatalf("empty run exit %d:\n%s", code, out)
	}
	if _, err := os.Stat(stateFile); !os.IsNotExist(err) {
		t.Errorf("state file should be removed when findings drop to 0: %v", err)
	}
	got, _ = os.ReadFile(notifyLog)
	if strings.Count(string(got), "CALL\n") != 2 {
		t.Errorf("empty run should not notify, notifyLog:\n%s", got)
	}
}
