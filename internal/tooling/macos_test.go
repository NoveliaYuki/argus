// Tests of the macOS install and remove scripts. They run the scripts only
// with --dry-run, with HOME pointing at a temporary folder and with
// recording stand-ins for every tool that could change something
// (launchctl, go, curl, plutil, git) first on the PATH: the tests prove
// that a dry run prints every step and neither runs any of them nor
// changes a single file. The real LaunchAgents folder is never touched.
package tooling

import (
	"bytes"
	"encoding/xml"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

type env struct {
	home, calls, path string
}

func setup(t *testing.T) env {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the macOS scripts need a POSIX shell")
	}
	root := t.TempDir()
	// A home folder whose name needs escaping in the property list.
	home := filepath.Join(root, "home & <co>")
	stubs := filepath.Join(root, "stubs")
	calls := filepath.Join(root, "calls.txt")
	for _, d := range []string{home, stubs} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for _, tool := range []string{"launchctl", "go", "curl", "plutil", "git"} {
		stub := "#!/bin/sh\necho \"" + tool + " $*\" >> '" + calls + "'\nexit 0\n"
		if err := os.WriteFile(filepath.Join(stubs, tool), []byte(stub), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	return env{home: home, calls: calls, path: stubs + string(os.PathListSeparator) + "/usr/bin:/bin:/usr/sbin:/sbin"}
}

func (e env) run(t *testing.T, script string, args ...string) (string, int) {
	t.Helper()
	cmd := exec.Command("/bin/sh", append([]string{filepath.Join("..", "..", "packaging", "macos", script)}, args...)...)
	cmd.Env = []string{"HOME=" + e.home, "PATH=" + e.path, "TMPDIR=" + filepath.Dir(e.home), "LANG=C"}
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

// tree lists every file and folder under dir with size, mode and time.
func tree(t *testing.T, dir string) string {
	t.Helper()
	var b strings.Builder
	if err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		info, _ := d.Info()
		rel, _ := filepath.Rel(dir, p)
		b.WriteString(rel + " " + info.Mode().String() + " " + info.ModTime().Format(time.RFC3339Nano))
		if !d.IsDir() {
			data, _ := os.ReadFile(p)
			b.WriteString(" " + string(data))
		}
		b.WriteString("\n")
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return b.String()
}

func noCalls(t *testing.T, e env) {
	t.Helper()
	if data, err := os.ReadFile(e.calls); err == nil {
		t.Errorf("a dry run ran tools:\n%s", data)
	}
}

func TestInstallDryRun(t *testing.T) {
	e := setup(t)
	conf := filepath.Join(e.home, "Library", "Application Support", "agent-monitor")
	if err := os.MkdirAll(conf, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(conf, "config.json"), []byte("{\n  \"version\": 1,\n  \"port\": 51234,\n  \"bots\": []\n}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	marker := filepath.Join(filepath.Dir(e.home), "hook-ran")
	if err := os.WriteFile(filepath.Join(conf, "sync-config.sh"), []byte("#!/bin/sh\ntouch '"+marker+"'\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	before := tree(t, filepath.Dir(e.home))

	out, code := e.run(t, "install.sh", "--dry-run")
	if code != 0 {
		t.Fatalf("exit %d:\n%s", code, out)
	}
	noCalls(t, e)
	if _, err := os.Stat(marker); err == nil {
		t.Error("the dry run ran the sync-config.sh hook")
	}
	if after := tree(t, filepath.Dir(e.home)); after != before {
		t.Errorf("the dry run changed files:\nbefore:\n%s\nafter:\n%s", before, after)
	}
	steps := []string{
		"would: run the local hook " + filepath.Join(conf, "sync-config.sh"),
		"would: build a new binary",
		"would: check " + filepath.Join(conf, "config.json") + " with the new binary",
		"would: install the binary as " + filepath.Join(conf, "agent-monitor"),
		"would: write the LaunchAgent " + filepath.Join(e.home, "Library", "LaunchAgents", "local.agent-monitor.plist"),
		"would: stop the running agent: launchctl bootout gui/",
		"would: start the agent: launchctl bootstrap gui/",
		"would: wait until http://127.0.0.1:51234/ answers",
		"Dry run finished; nothing was changed.",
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

	checkDryRunAgent(t, out, e.home, conf)
}

func checkDryRunAgent(t *testing.T, out, home, conf string) {
	t.Helper()
	// The LaunchAgent it would write is well-formed and escapes the paths.
	start, end := strings.Index(out, "<?xml"), strings.Index(out, "</plist>")
	if start < 0 || end < 0 {
		t.Fatalf("no property list in the output:\n%s", out)
	}
	pl := out[start : end+len("</plist>")]
	dec := xml.NewDecoder(strings.NewReader(pl))
	dec.Strict = true
	var texts []string
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("property list is not well-formed XML: %v\n%s", err, pl)
		}
		if cd, ok := tok.(xml.CharData); ok && strings.TrimSpace(string(cd)) != "" {
			texts = append(texts, string(cd))
		}
	}
	joined := strings.Join(texts, "\n")
	for _, want := range []string{"local.agent-monitor", filepath.Join(conf, "agent-monitor"),
		filepath.Join(home, "Library", "Logs", "agent-monitor", "agent-monitor.log")} {
		if !strings.Contains(joined, want) {
			t.Errorf("property list lacks %q:\n%s", want, pl)
		}
	}
	if !strings.Contains(pl, "home &amp; &lt;co&gt;") {
		t.Errorf("paths are not escaped:\n%s", pl)
	}
	if runtime.GOOS == "darwin" {
		// plutil only reads the file it checks.
		f := filepath.Join(t.TempDir(), "agent.plist")
		if err := os.WriteFile(f, []byte(pl), 0o600); err != nil {
			t.Fatal(err)
		}
		if b, err := exec.Command("/usr/bin/plutil", "-lint", f).CombinedOutput(); err != nil {
			t.Errorf("plutil: %v %s", err, b)
		}
	}
}

func TestInstallDryRunWithoutConfig(t *testing.T) {
	e := setup(t)
	before := tree(t, filepath.Dir(e.home))
	out, code := e.run(t, "install.sh", "-n")
	if code != 0 {
		t.Fatalf("exit %d:\n%s", code, out)
	}
	noCalls(t, e)
	if tree(t, filepath.Dir(e.home)) != before {
		t.Error("the dry run changed files")
	}
	for _, want := range []string{"skip the local hook", "starts in demo mode", "wait until http://127.0.0.1:7842/ answers"} {
		if !strings.Contains(out, want) {
			t.Errorf("output lacks %q:\n%s", want, out)
		}
	}
}

func TestRemoveDryRun(t *testing.T) {
	e := setup(t)
	conf := filepath.Join(e.home, "Library", "Application Support", "agent-monitor")
	agents := filepath.Join(e.home, "Library", "LaunchAgents")
	logs := filepath.Join(e.home, "Library", "Logs", "agent-monitor")
	for _, d := range []string{conf, agents, logs} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(conf, "agent-monitor"), []byte("binary"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(agents, "local.agent-monitor.plist"), []byte("<plist/>"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(logs, "agent-monitor.log"), []byte("log"), 0o644); err != nil {
		t.Fatal(err)
	}
	before := tree(t, filepath.Dir(e.home))
	for _, args := range [][]string{{"--dry-run"}, {"--dry-run", "--purge"}} {
		out, code := e.run(t, "remove.sh", args...)
		if code != 0 {
			t.Fatalf("%v: exit %d:\n%s", args, code, out)
		}
		noCalls(t, e)
		if tree(t, filepath.Dir(e.home)) != before {
			t.Errorf("%v: the dry run changed files", args)
		}
		for _, want := range []string{"would: stop the agent: launchctl bootout gui/", "would: delete " + filepath.Join(agents, "local.agent-monitor.plist"),
			"would: delete " + filepath.Join(conf, "agent-monitor"), "keep " + filepath.Join(conf, "config.json")} {
			if !strings.Contains(out, want) {
				t.Errorf("%v: output lacks %q:\n%s", args, want, out)
			}
		}
		purge := strings.Contains(out, "would: delete the logs in "+logs)
		if purge != (len(args) == 2) {
			t.Errorf("%v: logs step wrong:\n%s", args, out)
		}
	}
}

func TestUnknownArgumentsAreRefused(t *testing.T) {
	e := setup(t)
	for _, s := range []string{"install.sh", "remove.sh"} {
		if out, code := e.run(t, s, "--now"); code != 2 {
			t.Errorf("%s --now: exit %d\n%s", s, code, out)
		}
		if out, code := e.run(t, s, "--help"); code != 0 || !strings.Contains(out, "--dry-run") {
			t.Errorf("%s --help: exit %d\n%s", s, code, out)
		}
	}
	noCalls(t, e)
}
