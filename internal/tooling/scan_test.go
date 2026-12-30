// Tests of scripts/scan-forbidden.sh against an invented repository and an
// invented term list (never a real one).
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

// Invented terms: the scan must find them and never print them. They are
// glued together here so that a trial scan of this repository with the same
// invented list finds nothing in this file.
var (
	town  = "Quokka" + "ville"
	relay = "zebra-" + "relay.example"
	team  = "Wombat" + " Team"
	terms = []string{town, relay, team}
)

func needTools(t *testing.T) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the scan script needs a POSIX shell")
	}
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed")
	}
}

func git(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_SYSTEM=/dev/null",
		"GIT_AUTHOR_NAME=Ada Example", "GIT_AUTHOR_EMAIL=ada@example.invalid",
		"GIT_COMMITTER_NAME=Ada Example", "GIT_COMMITTER_EMAIL=ada@example.invalid")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
}

func write(t *testing.T, path, text string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

// newRepo makes a clean invented repository and a term file outside it.
func newRepo(t *testing.T) (repo, termFile string) {
	t.Helper()
	root := t.TempDir()
	repo = filepath.Join(root, "repo")
	if err := os.MkdirAll(repo, 0o755); err != nil {
		t.Fatal(err)
	}
	git(t, repo, "init", "-q", "-b", "main")
	write(t, filepath.Join(repo, "README.md"), "# Demo\n\nAn invented project.\n")
	write(t, filepath.Join(repo, "src", "main.txt"), "one\ntwo\nthree\n")
	git(t, repo, "add", ".")
	git(t, repo, "commit", "-q", "-m", "Start the demo")
	termFile = filepath.Join(root, "terms.txt")
	write(t, termFile, "# invented terms\n\n  "+strings.Join(terms, "  \r\n")+"\n")
	return repo, termFile
}

func scan(t *testing.T, repo string, args []string, env ...string) (string, int) {
	t.Helper()
	script, _ := filepath.Abs("../../scripts/scan-forbidden.sh")
	cmd := exec.Command("/bin/sh", append([]string{script, "--repo", repo}, args...)...)
	cmd.Env = append(os.Environ(), env...)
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

func noTerms(t *testing.T, out string) {
	t.Helper()
	low := strings.ToLower(out)
	for _, term := range terms {
		if strings.Contains(low, strings.ToLower(term)) {
			t.Errorf("the output shows a forbidden term:\n%s", out)
		}
	}
}

func TestScanCleanRepository(t *testing.T) {
	needTools(t)
	repo, list := newRepo(t)
	out, code := scan(t, repo, []string{list})
	if code != 0 || !strings.Contains(out, "clean (3 terms;") {
		t.Fatalf("exit %d:\n%s", code, out)
	}
	// The same through the environment variable.
	out, code = scan(t, repo, nil, "AGENT_MONITOR_FORBIDDEN_TERMS="+list)
	if code != 0 {
		t.Fatalf("env: exit %d:\n%s", code, out)
	}
	// "~/..." as zsh leaves it in "make scan TERMS=~/...".
	out, code = scan(t, repo, []string{"~/" + filepath.Base(list)}, "HOME="+filepath.Dir(list))
	if code != 0 {
		t.Fatalf("~/ path: exit %d:\n%s", code, out)
	}
}

func TestScanFindsEveryKindOfHit(t *testing.T) {
	needTools(t)
	repo, list := newRepo(t)
	// A term in a file that is later deleted (history only).
	write(t, filepath.Join(repo, "notes.txt"), "a\nb\nask the "+strings.ToUpper(team)+"\n")
	git(t, repo, "add", ".")
	git(t, repo, "commit", "-q", "-m", "Add notes")
	if err := os.Remove(filepath.Join(repo, "notes.txt")); err != nil {
		t.Fatal(err)
	}
	git(t, repo, "add", "-A")
	git(t, repo, "commit", "-q", "-m", "Drop the notes")
	// A term in a commit message.
	write(t, filepath.Join(repo, "src", "x.txt"), "x\n")
	git(t, repo, "add", ".")
	git(t, repo, "commit", "-q", "-m", "Mention "+strings.ToLower(town)+" by accident")
	// A term on line 3 of a tracked file, in an untracked file and in a
	// file name; an ignored file is left alone.
	write(t, filepath.Join(repo, "src", "main.txt"), "one\ntwo\nhost "+relay+"\n")
	write(t, filepath.Join(repo, "draft.md"), town+"\n")
	write(t, filepath.Join(repo, "docs", strings.ToLower(town)+"-plan.txt"), "nothing here\n")
	write(t, filepath.Join(repo, ".gitignore"), "ignored.txt\n")
	write(t, filepath.Join(repo, "ignored.txt"), town+"\n")

	out, code := scan(t, repo, []string{list})
	if code != 1 {
		t.Fatalf("exit %d, want 1:\n%s", code, out)
	}
	noTerms(t, out)
	for _, want := range []string{
		"tree: src/main.txt: line 3",
		"tree: draft.md: line 1",
		"tree: a file name holds a forbidden term: docs/***-plan.txt",
		"history: notes.txt (version ",
		"): line 3",
		"message, author or committer holds a forbidden term",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("output lacks %q:\n%s", want, out)
		}
	}
	if strings.Contains(out, "ignored.txt") {
		t.Errorf("an ignored file was reported:\n%s", out)
	}
}

func TestScanRefusesToRunBlind(t *testing.T) {
	needTools(t)
	repo, list := newRepo(t)
	empty := filepath.Join(filepath.Dir(list), "empty.txt")
	write(t, empty, "# only a comment\n\n   \n")
	inside := filepath.Join(repo, "terms.txt")
	write(t, inside, town+"\n")
	cases := map[string][]string{
		"no terms file":        nil,
		"missing file":         {filepath.Join(filepath.Dir(list), "nope.txt")},
		"empty term list":      {empty},
		"file inside the repo": {inside},
	}
	for name, args := range cases {
		out, code := scan(t, repo, args, "AGENT_MONITOR_FORBIDDEN_TERMS=")
		if code != 2 {
			t.Errorf("%s: exit %d, want 2:\n%s", name, code, out)
		}
		noTerms(t, out)
	}
}
