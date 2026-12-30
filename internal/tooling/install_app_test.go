// Tests of scripts/install-app.sh. Two kinds, both with HOME pointing at a
// temporary folder and with recording stand-ins first on the PATH for every
// tool that could build or change something (ditto, codesign, xattr, pgrep,
// clang, go, ...) and a stand-in for lsregister, which the script takes from
// LSREGISTER so that no test can touch the real Launch Services database:
//
//   - dry runs prove that every step is printed and that nothing runs and no
//     file changes;
//   - real runs, in a temporary copy of the repository layout with a stand-in
//     app/scripts/bundle.sh, prove the install logic: the copy, the
//     refusal while the app runs, a signature that does not verify, the
//     replace and its undo, and the clean-up of the staged copy.
//
// What these cannot prove is that the real build makes a working app. For
// that, build it and check its structure (app/scripts/bundle-check.sh);
// its behaviour is tried with the test build (app/drive).
package tooling

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

const realLsregister = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

// appEnv is env plus the stand-in for lsregister.
type appEnv struct {
	env
	lsregister string
	root       string
}

func writeStub(t *testing.T, path, body string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
}

// setupApp is setup plus recording stand-ins for the tools the install uses.
// pgrep finds nothing unless PGREP_FOUND=1; codesign fails when
// CODESIGN_FAIL=1; mv fails for the staged copy when MV_FAIL=1; ditto copies.
func setupApp(t *testing.T) appEnv {
	t.Helper()
	e := setup(t)
	stubs := strings.SplitN(e.path, string(os.PathListSeparator), 2)[0]
	rec := func(tool string) string { return "echo \"" + tool + " $*\" >> '" + e.calls + "'\n" }
	for _, tool := range []string{"xattr", "lipo", "clang"} {
		writeStub(t, filepath.Join(stubs, tool), "#!/bin/sh\n"+rec(tool)+"exit 0\n")
	}
	writeStub(t, filepath.Join(stubs, "pgrep"), "#!/bin/sh\n"+rec("pgrep")+"[ \"${PGREP_FOUND:-}\" = 1 ]\n")
	writeStub(t, filepath.Join(stubs, "codesign"), "#!/bin/sh\n"+rec("codesign")+"[ \"${CODESIGN_FAIL:-}\" != 1 ]\n")
	writeStub(t, filepath.Join(stubs, "ditto"), "#!/bin/sh\n"+rec("ditto")+"/bin/cp -R \"$1\" \"$2\"\n")
	writeStub(t, filepath.Join(stubs, "uname"), "#!/bin/sh\necho Darwin\n")
	writeStub(t, filepath.Join(stubs, "mv"), "#!/bin/sh\ncase \"$1\" in *.new.*) [ \"${MV_FAIL:-}\" != 1 ] || exit 1 ;; esac\nexec /bin/mv \"$@\"\n")
	ls := filepath.Join(stubs, "lsregister")
	writeStub(t, ls, "#!/bin/sh\n"+rec("lsregister")+"exit 0\n")
	return appEnv{env: e, lsregister: ls, root: filepath.Dir(e.home)}
}

// runInstallApp runs the install script (script is its path) with the given
// extra environment. LSREGISTER is always the stand-in.
func runInstallApp(t *testing.T, e appEnv, script string, extra []string, args ...string) (string, int) {
	t.Helper()
	cmd := exec.Command("/bin/sh", append([]string{script}, args...)...)
	cmd.Env = append([]string{"HOME=" + e.home, "PATH=" + e.path, "TMPDIR=" + e.root, "LANG=C", "LSREGISTER=" + e.lsregister}, extra...)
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

var realScript = filepath.Join("..", "..", "scripts", "install-app.sh")

func calls(t *testing.T, e appEnv) string {
	t.Helper()
	data, _ := os.ReadFile(e.calls)
	return string(data)
}

func TestInstallAppDryRunDefaultFolder(t *testing.T) {
	e := setupApp(t)
	before := tree(t, e.root)
	out, code := runInstallApp(t, e, realScript, nil, "--dry-run")
	if code != 0 {
		t.Fatalf("exit %d:\n%s", code, out)
	}
	noCalls(t, e.env)
	if tree(t, e.root) != before {
		t.Error("the dry run changed files")
	}
	target := filepath.Join(e.home, "Applications", "Argus.app")
	steps := []string{
		"==> 1/5 check that Argus is not running from " + filepath.Join(e.home, "Applications"),
		"would run: pgrep -f",
		"==> 2/5 build the app into build/argus.noindex",
		"app/scripts/bundle.sh",
		"==> 3/5 copy the app to " + filepath.Join(e.home, "Applications"),
		"would run: codesign --verify --deep --strict",
		"==> 4/5 put it in place as " + target,
		"would run: xattr -dr com.apple.quarantine '" + target + "'",
		"==> 5/5 register it with Launch Services",
		"would run: " + e.lsregister + " -f '" + target + "'",
		"installed: " + target,
	}
	last := -1
	for _, s := range steps {
		i := strings.Index(out, s)
		if i < 0 {
			t.Errorf("step missing: %q\n%s", s, out)
			continue
		}
		if i < last {
			t.Errorf("step out of order: %q", s)
		}
		last = i
	}
	// The pattern given to pgrep has its dots escaped.
	if !strings.Contains(out, `Argus\.app/Contents/MacOS/'`) {
		t.Errorf("the pgrep pattern is not escaped:\n%s", out)
	}
}

func TestInstallAppDryRunOtherFolder(t *testing.T) {
	e := setupApp(t)
	other := filepath.Join(e.root, "try here")
	out, code := runInstallApp(t, e, realScript, []string{"APP_DIR=" + other + "//", "VERSION=9.9.9"}, "-n")
	if code != 0 {
		t.Fatalf("exit %d:\n%s", code, out)
	}
	noCalls(t, e.env)
	if _, err := os.Stat(other); err == nil {
		t.Error("the dry run made the folder")
	}
	for _, want := range []string{
		"put it in place as " + filepath.Join(other, "Argus.app"),
		"VERSION=9.9.9",
		"skipped: " + other + " is not ~/Applications",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("output lacks %q:\n%s", want, out)
		}
	}
	if strings.Contains(out, "lsregister -f") || strings.Contains(out, realLsregister) {
		t.Errorf("a folder other than ~/Applications would be registered:\n%s", out)
	}
}

// A dry run never touches the real Launch Services database: the script runs
// the program named by LSREGISTER (here a recording stand-in), so a dry run
// that called it would show in the record.
func TestInstallAppDryRunNeverRegisters(t *testing.T) {
	e := setupApp(t)
	for _, args := range [][]string{{"--dry-run"}, {"-n"}} {
		out, code := runInstallApp(t, e, realScript, nil, args...)
		if code != 0 {
			t.Fatalf("exit %d:\n%s", code, out)
		}
	}
	if c := calls(t, e); strings.Contains(c, "lsregister") {
		t.Errorf("a dry run called lsregister:\n%s", c)
	}
}

func TestInstallAppRefusals(t *testing.T) {
	e := setupApp(t)
	before := tree(t, e.root)
	for _, c := range []struct {
		appDir, want string
	}{
		{"relative/folder", "absolute"},
		{"/", "root folder"},
		{"//", "root folder"},
		{"///", "root folder"},
	} {
		if out, code := runInstallApp(t, e, realScript, []string{"APP_DIR=" + c.appDir}, "--dry-run"); code == 0 || !strings.Contains(out, c.want) {
			t.Errorf("APP_DIR=%q: exit %d, want a refusal naming %q:\n%s", c.appDir, code, c.want, out)
		}
	}
	if out, code := runInstallApp(t, e, realScript, nil, "--now"); code != 2 || !strings.Contains(out, "unknown argument") {
		t.Errorf("an unknown argument was accepted (exit %d):\n%s", code, out)
	}
	noCalls(t, e.env)
	if tree(t, e.root) != before {
		t.Error("a refusal changed files")
	}
}

func TestInstallAppHelp(t *testing.T) {
	e := setupApp(t)
	before := tree(t, e.root)
	for _, flag := range []string{"--help", "-h"} {
		out, code := runInstallApp(t, e, realScript, nil, flag)
		if code != 0 {
			t.Fatalf("%s: exit %d:\n%s", flag, code, out)
		}
		for _, want := range []string{"scripts/install-app.sh [--dry-run]", "APP_DIR", "LSREGISTER", "Steps, in order"} {
			if !strings.Contains(out, want) {
				t.Errorf("%s: help lacks %q:\n%s", flag, want, out)
			}
		}
		if strings.Contains(out, "set -eu") {
			t.Errorf("%s: help runs on into the code:\n%s", flag, out)
		}
	}
	noCalls(t, e.env)
	if tree(t, e.root) != before {
		t.Error("--help changed files")
	}
}

// realLayout copies the script into a temporary repository layout whose
// app/scripts/bundle.sh is a stand-in that makes a small "app" in
// build/argus.noindex and records that it ran. It returns the script's path.
func realLayout(t *testing.T, e appEnv) (script, built string) {
	t.Helper()
	repo := filepath.Join(e.root, "repo")
	for _, d := range []string{"scripts", filepath.Join("app", "scripts")} {
		if err := os.MkdirAll(filepath.Join(repo, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	src, err := os.ReadFile(realScript)
	if err != nil {
		t.Fatal(err)
	}
	script = filepath.Join(repo, "scripts", "install-app.sh")
	writeStub(t, script, string(src))
	built = filepath.Join(repo, "build", "argus.noindex", "Argus.app")
	writeStub(t, filepath.Join(repo, "app", "scripts", "bundle.sh"), "#!/bin/sh\n"+
		"echo \"bundle $*\" >> '"+e.calls+"'\n"+
		"mkdir -p '"+built+"/Contents/MacOS'\n"+
		"echo new > '"+built+"/Contents/MacOS/Argus'\n")
	return script, built
}

func readFile(t *testing.T, p string) string {
	t.Helper()
	data, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

// oldApp makes an installed app holding "old" and returns its binary's path.
func oldApp(t *testing.T, dir string) string {
	t.Helper()
	bin := filepath.Join(dir, "Argus.app", "Contents", "MacOS", "Argus")
	if err := os.MkdirAll(filepath.Dir(bin), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(bin, []byte("old\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return bin
}

// noLeftovers fails when dir holds anything but the installed app.
func noLeftovers(t *testing.T, dir string) {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, en := range entries {
		if en.Name() != "Argus.app" {
			t.Errorf("left over in %s: %s", dir, en.Name())
		}
	}
}

func TestInstallAppReal(t *testing.T) {
	e := setupApp(t)
	script, _ := realLayout(t, e)
	dir := filepath.Join(e.root, "target folder")
	oldApp(t, dir)
	out, code := runInstallApp(t, e, script, []string{"APP_DIR=" + dir + "/"})
	if code != 0 {
		t.Fatalf("exit %d:\n%s", code, out)
	}
	if got := readFile(t, filepath.Join(dir, "Argus.app", "Contents", "MacOS", "Argus")); got != "new\n" {
		t.Errorf("the installed app is %q, want the new one", got)
	}
	noLeftovers(t, dir)
	c := calls(t, e)
	for _, want := range []string{"pgrep -f ", "bundle ", "ditto ", "codesign --verify --deep --strict ", "xattr -dr com.apple.quarantine "} {
		if !strings.Contains(c, want) {
			t.Errorf("tool not called: %q\n%s", want, c)
		}
	}
	if strings.Contains(c, "lsregister") {
		t.Errorf("a folder other than ~/Applications was registered:\n%s", c)
	}
	if strings.Index(c, "pgrep") > strings.Index(c, "bundle ") {
		t.Errorf("the running check came after the build:\n%s", c)
	}
}

func TestInstallAppRealRegistersDefaultFolder(t *testing.T) {
	e := setupApp(t)
	script, _ := realLayout(t, e)
	out, code := runInstallApp(t, e, script, nil)
	if code != 0 {
		t.Fatalf("exit %d:\n%s", code, out)
	}
	target := filepath.Join(e.home, "Applications", "Argus.app")
	if !strings.Contains(calls(t, e), "lsregister -f "+target) {
		t.Errorf("~/Applications was not registered:\n%s", calls(t, e))
	}
	if _, err := os.Stat(target); err != nil {
		t.Error(err)
	}
}

func TestInstallAppRefusesWhileRunning(t *testing.T) {
	e := setupApp(t)
	script, built := realLayout(t, e)
	dir := filepath.Join(e.root, "target")
	oldApp(t, dir)
	repo := filepath.Dir(filepath.Dir(script))
	before := tree(t, dir) + tree(t, repo)
	out, code := runInstallApp(t, e, script, []string{"APP_DIR=" + dir, "PGREP_FOUND=1"})
	if code == 0 || !strings.Contains(out, "is running") {
		t.Fatalf("it went on while the app runs (exit %d):\n%s", code, out)
	}
	c := calls(t, e)
	if strings.Contains(c, "bundle ") || strings.Contains(c, "ditto ") {
		t.Errorf("it built or copied although the app runs:\n%s", c)
	}
	if _, err := os.Stat(built); err == nil {
		t.Error("it built although the app runs")
	}
	if tree(t, dir)+tree(t, repo) != before {
		t.Error("the refusal changed files")
	}
}

func TestInstallAppKeepsOldAppWhenSignatureFails(t *testing.T) {
	e := setupApp(t)
	script, _ := realLayout(t, e)
	dir := filepath.Join(e.root, "target")
	bin := oldApp(t, dir)
	out, code := runInstallApp(t, e, script, []string{"APP_DIR=" + dir, "CODESIGN_FAIL=1"})
	if code == 0 || !strings.Contains(out, "signature does not verify") {
		t.Fatalf("a bad signature was accepted (exit %d):\n%s", code, out)
	}
	if got := readFile(t, bin); got != "old\n" {
		t.Errorf("the old app was replaced: %q", got)
	}
	noLeftovers(t, dir)
	if strings.Contains(calls(t, e), "xattr") {
		t.Error("it went on after the failed check")
	}
}

func TestInstallAppPutsOldAppBackWhenMoveFails(t *testing.T) {
	e := setupApp(t)
	script, _ := realLayout(t, e)
	dir := filepath.Join(e.root, "target")
	bin := oldApp(t, dir)
	out, code := runInstallApp(t, e, script, []string{"APP_DIR=" + dir, "MV_FAIL=1"})
	if code == 0 || !strings.Contains(out, "old app is back") {
		t.Fatalf("a failed move was not reported (exit %d):\n%s", code, out)
	}
	if got := readFile(t, bin); got != "old\n" {
		t.Errorf("the old app was not put back: %q", got)
	}
	noLeftovers(t, dir)
}

func TestInstallAppFirstInstallFailureLeavesNothing(t *testing.T) {
	e := setupApp(t)
	script, _ := realLayout(t, e)
	dir := filepath.Join(e.root, "target")
	out, code := runInstallApp(t, e, script, []string{"APP_DIR=" + dir, "CODESIGN_FAIL=1"})
	if code == 0 {
		t.Fatalf("a bad signature was accepted:\n%s", out)
	}
	noLeftovers(t, dir)
	if _, err := os.Stat(filepath.Join(dir, "Argus.app")); err == nil {
		t.Error("an app was installed although its signature failed")
	}
}

func deadPID(t *testing.T) int {
	t.Helper()
	cmd := exec.Command("/bin/sh", "-c", "exit 0")
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
	return cmd.Process.Pid
}

func mkLeftover(t *testing.T, path string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(path, "Contents"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(path, "Contents", "marker"), []byte("x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
}

// Leftover .Argus.app.old.* and .Argus.app.new.* copies belonging to dead PIDs
// are pruned on the next install, while copies belonging to live PIDs (or
// entries that do not carry a positive PID) are left alone.
func TestInstallAppPrunesDeadLeftovers(t *testing.T) {
	e := setupApp(t)
	script, _ := realLayout(t, e)
	dir := filepath.Join(e.root, "target folder")
	oldApp(t, dir)

	deadOld := filepath.Join(dir, ".Argus.app.old."+strconv.Itoa(deadPID(t)))
	deadNew := filepath.Join(dir, ".Argus.app.new."+strconv.Itoa(deadPID(t)))
	live := strconv.Itoa(os.Getpid())
	liveOld := filepath.Join(dir, ".Argus.app.old."+live)
	liveNew := filepath.Join(dir, ".Argus.app.new."+live)
	pid1Old := filepath.Join(dir, ".Argus.app.old.1")
	zeroOld := filepath.Join(dir, ".Argus.app.old.0")
	otherOld := filepath.Join(dir, ".Argus.app.old.keep")

	for _, p := range []string{deadOld, deadNew, liveOld, liveNew, pid1Old, zeroOld, otherOld} {
		mkLeftover(t, p)
	}

	// A dry run must not delete any leftovers.
	if out, code := runInstallApp(t, e, script, []string{"APP_DIR=" + dir}, "--dry-run"); code != 0 {
		t.Fatalf("dry-run exit %d:\n%s", code, out)
	}
	for _, p := range []string{deadOld, deadNew} {
		if _, err := os.Stat(p); err != nil {
			t.Fatalf("dry-run removed %s", filepath.Base(p))
		}
	}

	out, code := runInstallApp(t, e, script, []string{"APP_DIR=" + dir})
	if code != 0 {
		t.Fatalf("exit %d:\n%s", code, out)
	}
	if got := readFile(t, filepath.Join(dir, "Argus.app", "Contents", "MacOS", "Argus")); got != "new\n" {
		t.Errorf("installed app is %q, want new", got)
	}
	for _, gone := range []string{deadOld, deadNew} {
		if _, err := os.Stat(gone); !os.IsNotExist(err) {
			t.Errorf("dead leftover was not removed: %s", filepath.Base(gone))
		}
	}
	for _, kept := range []string{liveOld, liveNew, pid1Old, zeroOld, otherOld} {
		if _, err := os.Stat(kept); err != nil {
			t.Errorf("entry should have been kept: %s (%v)", filepath.Base(kept), err)
		}
	}
}
