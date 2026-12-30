// Negative tests of scripts/install-app.sh: the refusals and failures that
// the other tests do not reach, the second check that the app is not running
// and the end on INT/TERM among them. Same stand-ins as install_app_test.go.
package tooling

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// stubDir is the folder of stand-ins that comes first on the PATH.
func stubDir(e appEnv) string {
	return strings.SplitN(e.path, string(os.PathListSeparator), 2)[0]
}

func TestInstallAppRefusesWhenToolMissing(t *testing.T) {
	for _, missing := range []string{"go", "clang", "ditto", "codesign", "xattr", "pgrep"} {
		t.Run(missing, func(t *testing.T) {
			e := setupApp(t)
			script, built := realLayout(t, e)
			// A PATH with the stand-ins except one, and the few system tools
			// the script needs before its check.
			bare := filepath.Join(e.root, "bare")
			if err := os.MkdirAll(bare, 0o755); err != nil {
				t.Fatal(err)
			}
			entries, err := os.ReadDir(stubDir(e))
			if err != nil {
				t.Fatal(err)
			}
			for _, en := range entries {
				if en.Name() != missing {
					if err := os.Symlink(filepath.Join(stubDir(e), en.Name()), filepath.Join(bare, en.Name())); err != nil {
						t.Fatal(err)
					}
				}
			}
			for _, tool := range []string{"sed", "dirname"} {
				p, err := exec.LookPath(tool)
				if err != nil {
					t.Skip(tool, "not found")
				}
				if err := os.Symlink(p, filepath.Join(bare, tool)); err != nil {
					t.Fatal(err)
				}
			}
			e.path = bare
			dir := filepath.Join(e.root, "target")
			out, code := runInstallApp(t, e, script, []string{"APP_DIR=" + dir})
			if code == 0 || !strings.Contains(out, missing+" is not installed") {
				t.Fatalf("exit %d, want a refusal naming %q:\n%s", code, missing, out)
			}
			if c := calls(t, e); c != "" {
				t.Errorf("a tool ran after the refusal:\n%s", c)
			}
			if _, err := os.Stat(built); err == nil {
				t.Error("it built although a tool is missing")
			}
			if _, err := os.Stat(dir); err == nil {
				t.Error("it made the folder")
			}
		})
	}
}

func TestInstallAppRefusesOutsideMacOS(t *testing.T) {
	e := setupApp(t)
	script, built := realLayout(t, e)
	writeStub(t, filepath.Join(stubDir(e), "uname"), "#!/bin/sh\necho Linux\n")
	dir := filepath.Join(e.root, "target")
	out, code := runInstallApp(t, e, script, []string{"APP_DIR=" + dir})
	if code == 0 || !strings.Contains(out, "needs macOS") {
		t.Fatalf("exit %d, want a refusal naming macOS:\n%s", code, out)
	}
	if c := calls(t, e); c != "" {
		t.Errorf("a tool ran after the refusal:\n%s", c)
	}
	if _, err := os.Stat(built); err == nil {
		t.Error("it built on a system that is not macOS")
	}
}

func TestInstallAppFailsWhenBuildLeavesNoApp(t *testing.T) {
	e := setupApp(t)
	script, _ := realLayout(t, e)
	repo := filepath.Dir(filepath.Dir(script))
	writeStub(t, filepath.Join(repo, "app", "scripts", "bundle.sh"), "#!/bin/sh\nexit 0\n")
	dir := filepath.Join(e.root, "target")
	bin := oldApp(t, dir)
	out, code := runInstallApp(t, e, script, []string{"APP_DIR=" + dir})
	if code == 0 || !strings.Contains(out, "the build left no") {
		t.Fatalf("exit %d, want a failure about the missing build:\n%s", code, out)
	}
	if got := readFile(t, bin); got != "old\n" {
		t.Errorf("the old app was changed: %q", got)
	}
	noLeftovers(t, dir)
	if strings.Contains(calls(t, e), "ditto") {
		t.Error("it copied although the build left no app")
	}
}

func TestInstallAppLsregisterFailureIsNotFatal(t *testing.T) {
	e := setupApp(t)
	script, _ := realLayout(t, e)
	writeStub(t, e.lsregister, "#!/bin/sh\necho \"lsregister $*\" >> '"+e.calls+"'\nexit 1\n")
	out, code := runInstallApp(t, e, script, nil)
	if code != 0 || !strings.Contains(out, "could not register it") {
		t.Fatalf("exit %d, want success with a notice:\n%s", code, out)
	}
	target := filepath.Join(e.home, "Applications", "Argus.app")
	if _, err := os.Stat(target); err != nil {
		t.Error("the app is not installed:", err)
	}
	if !strings.Contains(calls(t, e), "lsregister -f "+target) {
		t.Errorf("lsregister was not tried:\n%s", calls(t, e))
	}
}

func TestInstallAppSkipsRegisterWhenLsregisterNotExecutable(t *testing.T) {
	e := setupApp(t)
	script, _ := realLayout(t, e)
	if err := os.Chmod(e.lsregister, 0o644); err != nil {
		t.Fatal(err)
	}
	out, code := runInstallApp(t, e, script, nil)
	if code != 0 || !strings.Contains(out, "skipped: lsregister not found") {
		t.Fatalf("exit %d, want success with a notice:\n%s", code, out)
	}
	if strings.Contains(calls(t, e), "lsregister") {
		t.Error("a file that is not executable was run")
	}
	if _, err := os.Stat(filepath.Join(e.home, "Applications", "Argus.app")); err != nil {
		t.Error("the app is not installed:", err)
	}
}

// A kept-running server or background process under Contents/MacOS/ has no
// window to quit with Cmd+Q: both checks must give a stop command instead,
// while the GUI app binary itself still advises Cmd+Q.
func TestInstallAppServerOnlyAdvice(t *testing.T) {
	for _, tc := range []struct {
		name    string
		proc    string
		wantGUI bool
	}{
		{"server", "agent-monitor-server --port 7999", false},
		{"prefix collision", "Argus-server", false},
		{"gui app", "Argus", true},
		{"gui app with args", "Argus -psn_0_12345", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := setupApp(t)
			script, built := realLayout(t, e)
			dir := filepath.Join(e.root, "target")
			oldApp(t, dir)
			target := filepath.Join(dir, "Argus.app")
			fakeProc := filepath.Join(target, "Contents", "MacOS", tc.proc)
			writeStub(t, filepath.Join(stubDir(e), "pgrep"), "#!/bin/sh\n"+
				"echo \"pgrep $*\" >> '"+e.calls+"'\n"+
				"[ \"$1\" = -f ] || exit 2\n"+
				"printf '%s\\n' \"$FAKE_PROC\" | /usr/bin/grep -Eq -- \"$2\"\n")
			repo := filepath.Dir(filepath.Dir(script))
			before := tree(t, dir) + tree(t, repo)

			out, code := runInstallApp(t, e, script, []string{"APP_DIR=" + dir, "FAKE_PROC=" + fakeProc})
			if code == 0 {
				t.Fatalf("it went on while a process runs:\n%s", out)
			}
			if tc.wantGUI {
				if !strings.Contains(out, "Cmd+Q") {
					t.Errorf("GUI app refusal lacks Cmd+Q:\n%s", out)
				}
			} else {
				if strings.Contains(out, "Cmd+Q") {
					t.Errorf("server-only refusal wrongly suggests Cmd+Q:\n%s", out)
				}
				if !strings.Contains(out, "pkill -f") || !strings.Contains(out, target) {
					t.Errorf("server-only refusal lacks actionable stop advice:\n%s", out)
				}
			}
			if _, err := os.Stat(built); err == nil {
				t.Error("it built although a process runs")
			}
			if tree(t, dir)+tree(t, repo) != before {
				t.Error("the refusal changed files")
			}
		})
	}
}

// Same server-only advice when the background process starts during the build.
func TestInstallAppServerOnlyStartedDuringBuild(t *testing.T) {
	e := setupApp(t)
	script, _ := realLayout(t, e)
	dir := filepath.Join(e.root, "target")
	bin := oldApp(t, dir)
	target := filepath.Join(dir, "Argus.app")
	fakeProc := filepath.Join(target, "Contents", "MacOS", "agent-monitor-server --port 7999")
	count := filepath.Join(e.root, "pgrep-count")
	writeStub(t, filepath.Join(stubDir(e), "pgrep"), "#!/bin/sh\n"+
		"echo x >> '"+count+"'\n"+
		"[ \"$(wc -l < '"+count+"')\" -ge 2 ] || exit 1\n"+
		"[ \"$1\" = -f ] || exit 2\n"+
		"printf '%s\\n' \"$FAKE_PROC\" | /usr/bin/grep -Eq -- \"$2\"\n")

	out, code := runInstallApp(t, e, script, []string{"APP_DIR=" + dir, "FAKE_PROC=" + fakeProc})
	if code == 0 {
		t.Fatalf("it went on when a server started during the build:\n%s", out)
	}
	if !strings.Contains(out, "started during the build") {
		t.Errorf("missing during-build explanation:\n%s", out)
	}
	if strings.Contains(out, "Cmd+Q") {
		t.Errorf("server-only refusal wrongly suggests Cmd+Q:\n%s", out)
	}
	if !strings.Contains(out, "pkill -f") {
		t.Errorf("server-only refusal lacks pkill advice:\n%s", out)
	}
	if got := readFile(t, bin); got != "old\n" {
		t.Errorf("the old app was changed: %q", got)
	}
	noLeftovers(t, dir)
}

// The app may be started during the long build: the second check, right
// before the swap, refuses and leaves the old app and no staged copy.
func TestInstallAppRefusesWhenStartedDuringBuild(t *testing.T) {
	e := setupApp(t)
	script, _ := realLayout(t, e)
	count := filepath.Join(e.root, "pgrep-count")
	writeStub(t, filepath.Join(stubDir(e), "pgrep"), "#!/bin/sh\necho x >> '"+count+"'\n[ \"$(wc -l < '"+count+"')\" -ge 2 ]\n")
	dir := filepath.Join(e.root, "target")
	bin := oldApp(t, dir)
	out, code := runInstallApp(t, e, script, []string{"APP_DIR=" + dir})
	if code == 0 || !strings.Contains(out, "started during the build") {
		t.Fatalf("exit %d, want a refusal:\n%s", code, out)
	}
	if got := readFile(t, bin); got != "old\n" {
		t.Errorf("the old app was changed: %q", got)
	}
	noLeftovers(t, dir)
}

// A TERM during the copy ends the script with status 1 and removes the staged
// copy; the old app stays.
func TestInstallAppTermEndsAndCleansUp(t *testing.T) {
	e := setupApp(t)
	script, _ := realLayout(t, e)
	writeStub(t, filepath.Join(stubDir(e), "ditto"), "#!/bin/sh\n/bin/cp -R \"$1\" \"$2\"\nkill -TERM $PPID\nsleep 1\n")
	dir := filepath.Join(e.root, "target")
	bin := oldApp(t, dir)
	out, code := runInstallApp(t, e, script, []string{"APP_DIR=" + dir})
	if code != 1 {
		t.Fatalf("exit %d, want 1:\n%s", code, out)
	}
	if strings.Contains(out, "installed:") {
		t.Errorf("it went on after the signal:\n%s", out)
	}
	if got := readFile(t, bin); got != "old\n" {
		t.Errorf("the old app was changed: %q", got)
	}
	noLeftovers(t, dir)
}

// A TERM in the gap after the new app is moved into place and before the old
// copy is deleted must still delete the moved-aside copy instead of leaving a
// hidden .Argus.app.old.* behind.
func TestInstallAppTermAfterSwapDeletesAside(t *testing.T) {
	t.Run("signal right after mv", func(t *testing.T) {
		e := setupApp(t)
		script, _ := realLayout(t, e)
		writeStub(t, filepath.Join(stubDir(e), "mv"), "#!/bin/sh\n"+
			"/bin/mv \"$@\" || exit $?\n"+
			"case \"$1\" in *.new.*) kill -TERM $PPID; sleep 1 ;; esac\n")
		dir := filepath.Join(e.root, "target")
		bin := oldApp(t, dir)
		out, code := runInstallApp(t, e, script, []string{"APP_DIR=" + dir})
		if code != 1 {
			t.Fatalf("exit %d, want 1:\n%s", code, out)
		}
		if strings.Contains(out, "installed:") {
			t.Errorf("it went on after the signal:\n%s", out)
		}
		if got := readFile(t, bin); got != "new\n" {
			t.Errorf("installed app is %q, want new", got)
		}
		noLeftovers(t, dir)
	})

	t.Run("signal before rm deletes aside", func(t *testing.T) {
		e := setupApp(t)
		script, _ := realLayout(t, e)
		fired := filepath.Join(e.root, "rm-fired")
		writeStub(t, filepath.Join(stubDir(e), "rm"), "#!/bin/sh\n"+
			"for a in \"$@\"; do\n"+
			"  case \"$a\" in\n"+
			"  *.old.*)\n"+
			"    if [ -e \"$a\" ] && [ ! -e '"+fired+"' ]; then\n"+
			"      : > '"+fired+"'\n"+
			"      kill -TERM $PPID\n"+
			"      sleep 1\n"+
			"      exit 1\n"+
			"    fi\n"+
			"    ;;\n"+
			"  esac\n"+
			"done\n"+
			"exec /bin/rm \"$@\"\n")
		dir := filepath.Join(e.root, "target")
		bin := oldApp(t, dir)
		out, code := runInstallApp(t, e, script, []string{"APP_DIR=" + dir})
		if code != 1 {
			t.Fatalf("exit %d, want 1:\n%s", code, out)
		}
		if strings.Contains(out, "installed:") {
			t.Errorf("it went on after the signal:\n%s", out)
		}
		if got := readFile(t, bin); got != "new\n" {
			t.Errorf("installed app is %q, want new", got)
		}
		noLeftovers(t, dir)
	})

	t.Run("signal before new app moves in restores old app", func(t *testing.T) {
		e := setupApp(t)
		script, _ := realLayout(t, e)
		writeStub(t, filepath.Join(stubDir(e), "mv"), "#!/bin/sh\n"+
			"/bin/mv \"$@\" || exit $?\n"+
			"case \"$2\" in *.old.*) kill -TERM $PPID; sleep 1 ;; esac\n")
		dir := filepath.Join(e.root, "target")
		bin := oldApp(t, dir)
		out, code := runInstallApp(t, e, script, []string{"APP_DIR=" + dir})
		if code != 1 {
			t.Fatalf("exit %d, want 1:\n%s", code, out)
		}
		if got := readFile(t, bin); got != "old\n" {
			t.Errorf("the old app was not put back: %q", got)
		}
		noLeftovers(t, dir)
	})
}
