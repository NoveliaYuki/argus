// Tests of scripts/privacy-check.sh against invented repositories, an
// invented private theme pack and an invented term list (never real ones).
package tooling

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// An invented private pack. Its distinctive contents are glued together
// so that this file itself never holds them whole (a trial run of the
// check with the same pack finds nothing here).
var (
	privPath    = "M12.5 40.25 C 18.75 22.125, 31.5 19.875, " + "44.0 31.5 S 61.25 52.75, 70.5 38.0 Z"
	privPath2   = "M3 3 L 9 27 Q 14.5 33.25 22.75 29.5 " + "T 41.0 30.25 L 47.5 12.75 Z"
	privJSON    = `"about": "Lighthouse keepers and their ` + `lamps for the harbour crew",`
	privCSS     = `.mascot[data-mood="working"] .t-beacon-` + `sweep { animation: t-sweep 3s linear infinite; }`
	privName    = "harbour" + "-keeper.svg"
	shortCommon = `"format": "agent-monitor-theme/1",`
	gitOnly     = "content only in the pack's own git " + "folder, long enough to count"
)

func privateDrawing() string {
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
  <path id="a" d="` + privPath + `" fill="#123456"/>
  <path d='` + privPath2 + `'/>
  <circle r="2"/>
</svg>
`
}

// newPack writes the invented private pack into its own folder outside
// any repository.
func newPack(t *testing.T) string {
	t.Helper()
	pack := filepath.Join(t.TempDir(), "private-pack")
	write(t, filepath.Join(pack, "theme.json"), "{\n  "+shortCommon+"\n  "+privJSON+"\n  \"name\": \"Keepers\"\n}\n")
	write(t, filepath.Join(pack, "items", privName), privateDrawing())
	write(t, filepath.Join(pack, "theme.css"), "/* x */\n   "+privCSS+"   \n@media (prefers-reduced-motion: reduce) {\n  .t-a { animation: none; }\n}\n")
	write(t, filepath.Join(pack, "empty.txt"), "")
	write(t, filepath.Join(pack, ".git", "notes.txt"), gitOnly+"\n")
	return pack
}

// privacy runs the check on repo with exactly the given environment
// variables of the check (never the caller's own).
func privacy(t *testing.T, repo string, env map[string]string) (string, int) {
	t.Helper()
	script, _ := filepath.Abs("../../scripts/privacy-check.sh")
	cmd := exec.Command("/bin/sh", script, "--repo", repo)
	for _, kv := range os.Environ() {
		if !strings.HasPrefix(kv, "AGENT_MONITOR_PRIVATE_THEME=") && !strings.HasPrefix(kv, "AGENT_MONITOR_FORBIDDEN_TERMS=") {
			cmd.Env = append(cmd.Env, kv)
		}
	}
	for k, v := range env {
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

// nothingPrivate fails when the output shows anything of the private pack
// or the term list.
func nothingPrivate(t *testing.T, out, pack string) {
	t.Helper()
	for _, s := range []string{privPath[:20], privPath2[:20], "Lighthouse", "beacon", privName, "harbour", pack, "Keepers", gitOnly[:20]} {
		if strings.Contains(out, s) {
			t.Errorf("the output shows %q:\n%s", s, out)
		}
	}
	noTerms(t, out)
}

func TestPrivacySkippedWhenUnset(t *testing.T) {
	needTools(t)
	repo, _ := newRepo(t)
	out, code := privacy(t, repo, nil)
	if code != 0 || strings.Count(strings.TrimSpace(out), "\n") != 0 || !strings.Contains(out, "privacy check skipped") ||
		!strings.Contains(out, "AGENT_MONITOR_PRIVATE_THEME") || !strings.Contains(out, "AGENT_MONITOR_FORBIDDEN_TERMS") {
		t.Errorf("exit %d:\n%s", code, out)
	}
	// Set but empty is unset too.
	if out, code := privacy(t, repo, map[string]string{"AGENT_MONITOR_PRIVATE_THEME": "", "AGENT_MONITOR_FORBIDDEN_TERMS": ""}); code != 0 || !strings.Contains(out, "skipped") {
		t.Errorf("empty: exit %d:\n%s", code, out)
	}
}

func TestPrivacyCleanRepository(t *testing.T) {
	needTools(t)
	repo, terms := newRepo(t)
	pack := newPack(t)
	// Things in common that do not count: a short line, an empty file, a
	// file of the pack's own git folder, an unrelated drawing.
	write(t, filepath.Join(repo, "docs", "theme.json"), "{\n  "+shortCommon+"\n  \"name\": \"Plain\"\n}\n")
	write(t, filepath.Join(repo, "empty.txt"), "")
	write(t, filepath.Join(repo, "notes.txt"), gitOnly+"\n")
	write(t, filepath.Join(repo, "web", "dot.svg"), `<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L 2 2"/></svg>`)
	// The @media rules the format allows are in every stylesheet.
	write(t, filepath.Join(repo, "web", "page.css"), "@media (prefers-reduced-motion: reduce) {\n  .page { animation: none; }\n}\n")
	out, code := privacy(t, repo, map[string]string{"AGENT_MONITOR_PRIVATE_THEME": pack, "AGENT_MONITOR_FORBIDDEN_TERMS": terms})
	if code != 0 || !strings.Contains(out, "no content of the private theme in the working tree") || !strings.Contains(out, "working tree clean") {
		t.Errorf("exit %d:\n%s", code, out)
	}
	if strings.Contains(out, "history") && !strings.Contains(out, "history not scanned") {
		t.Errorf("the history was scanned:\n%s", out)
	}
	nothingPrivate(t, out, pack)
	// Only the pack: the term part says it is not run.
	out, code = privacy(t, repo, map[string]string{"AGENT_MONITOR_PRIVATE_THEME": pack})
	if code != 0 || !strings.Contains(out, "terms are not scanned") {
		t.Errorf("pack only: exit %d:\n%s", code, out)
	}
	out, code = privacy(t, repo, map[string]string{"AGENT_MONITOR_PRIVATE_THEME": "~/" + filepath.Base(pack), "HOME": filepath.Dir(pack)})
	if code != 0 {
		t.Errorf("~/ path: exit %d:\n%s", code, out)
	}
}

func TestPrivacyFindsPrivateContent(t *testing.T) {
	needTools(t)
	repo, terms := newRepo(t)
	pack := newPack(t)
	// A copy of a private drawing under another name.
	write(t, filepath.Join(repo, "web", "mascots", "copy.svg"), privateDrawing())
	// Its path data inside other text, on line 3.
	write(t, filepath.Join(repo, "web", "app.js"), "// app\nvar a = 1;\nvar shape = '"+privPath+"';\n")
	// The second path, in a document, line 2.
	write(t, filepath.Join(repo, "docs", "notes.md"), "# Notes\nThe path "+privPath2+" was used.\n")
	// The path data wrapped differently.
	wrapped := strings.Replace(privPath, ", ", ",\n      ", -1)
	write(t, filepath.Join(repo, "web", "wrapped.svg"), "<svg>\n  <path d=\""+wrapped+"\"/>\n</svg>\n")
	// A long line of the private theme.json, indented otherwise, untracked.
	write(t, filepath.Join(repo, "draft.json"), "[\n"+privJSON+"\n]\n")
	// A long line of the private stylesheet.
	write(t, filepath.Join(repo, "web", "look.css"), "a{}\nb{}\n.x{}\n"+privCSS+"\n")
	// An ignored file is left alone.
	write(t, filepath.Join(repo, ".gitignore"), "ignored.svg\n")
	write(t, filepath.Join(repo, "ignored.svg"), privateDrawing())
	// A tracked file with a term in its name holding private content: the
	// name is shown masked.
	write(t, filepath.Join(repo, "docs", strings.ToLower(town)+".css"), privCSS+"\n")
	git(t, repo, "add", "web/app.js")

	out, code := privacy(t, repo, map[string]string{"AGENT_MONITOR_PRIVATE_THEME": pack, "AGENT_MONITOR_FORBIDDEN_TERMS": terms})
	if code != 1 {
		t.Fatalf("exit %d, want 1:\n%s", code, out)
	}
	for _, want := range []string{
		"tree: web/mascots/copy.svg: the same content as a file of the private theme",
		"tree: web/app.js: line 3",
		"tree: docs/notes.md: line 2",
		"tree: web/wrapped.svg: path data of a private drawing, spread over other lines",
		"tree: draft.json: line 2",
		"tree: web/look.css: line 4",
		"tree: docs/***.css: line 1",
		"tree: a file name holds a forbidden term: docs/***.css",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("output lacks %q:\n%s", want, out)
		}
	}
	if strings.Contains(out, "ignored.svg") {
		t.Errorf("an ignored file was reported:\n%s", out)
	}
	nothingPrivate(t, out, pack)
}

func TestPrivacyLeavesTheHistoryAlone(t *testing.T) {
	needTools(t)
	repo, terms := newRepo(t)
	write(t, filepath.Join(repo, "old.txt"), relay+"\n")
	git(t, repo, "add", ".")
	git(t, repo, "commit", "-q", "-m", "Add a note")
	git(t, repo, "rm", "-q", "old.txt")
	git(t, repo, "commit", "-q", "-m", "Drop it")
	out, code := privacy(t, repo, map[string]string{"AGENT_MONITOR_FORBIDDEN_TERMS": terms})
	if code != 0 || !strings.Contains(out, "no private theme") {
		t.Errorf("exit %d:\n%s", code, out)
	}
	write(t, filepath.Join(repo, "now.txt"), "x\n"+team+"\n")
	out, code = privacy(t, repo, map[string]string{"AGENT_MONITOR_FORBIDDEN_TERMS": terms})
	if code != 1 || !strings.Contains(out, "tree: now.txt: line 2") {
		t.Errorf("exit %d:\n%s", code, out)
	}
	noTerms(t, out)
}

func TestPrivacyRefusesInputsInsideTheRepository(t *testing.T) {
	needTools(t)
	repo, terms := newRepo(t)
	inside := filepath.Join(repo, "my-pack")
	write(t, filepath.Join(inside, "theme.json"), "{}\n")
	insideTerms := filepath.Join(repo, "terms.txt")
	write(t, insideTerms, town+"\n")
	cases := map[string]map[string]string{
		"pack inside the repository":      {"AGENT_MONITOR_PRIVATE_THEME": inside},
		"pack is the repository":          {"AGENT_MONITOR_PRIVATE_THEME": repo},
		"pack holds the repository":       {"AGENT_MONITOR_PRIVATE_THEME": filepath.Dir(repo)},
		"pack missing":                    {"AGENT_MONITOR_PRIVATE_THEME": filepath.Join(filepath.Dir(terms), "nope")},
		"term list inside the repository": {"AGENT_MONITOR_FORBIDDEN_TERMS": insideTerms},
		"term list inside, pack outside":  {"AGENT_MONITOR_FORBIDDEN_TERMS": insideTerms, "AGENT_MONITOR_PRIVATE_THEME": newPack(t)},
		"term list missing, pack outside": {"AGENT_MONITOR_FORBIDDEN_TERMS": filepath.Join(filepath.Dir(terms), "none.txt"), "AGENT_MONITOR_PRIVATE_THEME": newPack(t)},
	}
	for name, env := range cases {
		out, code := privacy(t, repo, env)
		if code != 2 {
			t.Errorf("%s: exit %d, want 2:\n%s", name, code, out)
		}
		noTerms(t, out)
	}
}

// makePrivacy runs `make -s privacy` (with the given arguments) in repo,
// with none of the check's variables in the environment.
func makePrivacy(t *testing.T, repo string, args ...string) (string, int) {
	t.Helper()
	cmd := exec.Command("make", append([]string{"-s", "privacy"}, args...)...)
	cmd.Dir = repo
	for _, kv := range os.Environ() {
		name, _, _ := strings.Cut(kv, "=")
		switch name {
		case "AGENT_MONITOR_PRIVATE_THEME", "AGENT_MONITOR_FORBIDDEN_TERMS", "MAKEFLAGS", "MFLAGS", "MAKELEVEL":
			continue
		}
		cmd.Env = append(cmd.Env, kv)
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

// `make check` takes the two paths from an optional local.mk beside the
// Makefile, so that a checkout that has one always runs the privacy check;
// the file may hold only the two paths and git must ignore it.
func TestPrivacyLocalMk(t *testing.T) {
	needTools(t)
	if _, err := exec.LookPath("make"); err != nil {
		t.Skip("make is not installed")
	}
	repo, terms := newRepo(t)
	pack := newPack(t)
	for from, to := range map[string]string{"../../Makefile": "Makefile", "../../scripts/privacy-check.sh": "scripts/privacy-check.sh", "../../scripts/scan-forbidden.sh": "scripts/scan-forbidden.sh"} {
		raw, err := os.ReadFile(from)
		if err != nil {
			t.Fatal(err)
		}
		write(t, filepath.Join(repo, to), string(raw))
		if err := os.Chmod(filepath.Join(repo, to), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	write(t, filepath.Join(repo, ".gitignore"), "/local.mk\n")
	git(t, repo, "add", ".")
	git(t, repo, "commit", "-q", "-m", "Add the checks")
	local := filepath.Join(repo, "local.mk")

	out, code := makePrivacy(t, repo)
	if code != 0 || !strings.Contains(out, "privacy check skipped") {
		t.Errorf("without local.mk: exit %d:\n%s", code, out)
	}

	write(t, local, "# The privacy check on this machine.\nAGENT_MONITOR_PRIVATE_THEME = "+pack+"\n\nAGENT_MONITOR_FORBIDDEN_TERMS := "+terms+"\n")
	out, code = makePrivacy(t, repo)
	if code != 0 || !strings.Contains(out, "no content of the private theme in the working tree") || !strings.Contains(out, "working tree clean") {
		t.Errorf("with local.mk: exit %d:\n%s", code, out)
	}
	nothingPrivate(t, out, pack)

	// It finds what it is there for.
	copied := filepath.Join(repo, "web", "copy.svg")
	write(t, copied, privateDrawing())
	out, code = makePrivacy(t, repo)
	if code == 0 || !strings.Contains(out, "tree: web/copy.svg: the same content as a file of the private theme") {
		t.Errorf("a private drawing in the tree: exit %d:\n%s", code, out)
	}
	nothingPrivate(t, out, pack)
	if err := os.Remove(copied); err != nil {
		t.Fatal(err)
	}

	// The command line wins over local.mk.
	out, code = makePrivacy(t, repo, "AGENT_MONITOR_PRIVATE_THEME=", "AGENT_MONITOR_FORBIDDEN_TERMS=")
	if code != 0 || !strings.Contains(out, "privacy check skipped") {
		t.Errorf("emptied on the command line: exit %d:\n%s", code, out)
	}

	checkRefusedLocalMk(t, repo, pack)
}

func checkRefusedLocalMk(t *testing.T, repo, pack string) {
	t.Helper()
	local := filepath.Join(repo, "local.mk")
	// Anything else in it is refused, naming the line only.
	write(t, local, "AGENT_MONITOR_PRIVATE_THEME = "+pack+"\n\nGO = /somewhere/else/go\n")
	out, code := makePrivacy(t, repo)
	if code == 0 || !strings.Contains(out, "line 3 is something else") || strings.Contains(out, "somewhere") {
		t.Errorf("another setting: exit %d:\n%s", code, out)
	}
	write(t, local, "AGENT_MONITOR_PRIVATE_THEME = $(HOME)/pack\n")
	if out, code = makePrivacy(t, repo); code == 0 || !strings.Contains(out, "line 1 is something else") {
		t.Errorf("a make expansion: exit %d:\n%s", code, out)
	}

	// A local.mk git would publish is refused.
	write(t, local, "AGENT_MONITOR_PRIVATE_THEME = "+pack+"\n")
	write(t, filepath.Join(repo, ".gitignore"), "*.log\n")
	if out, code = makePrivacy(t, repo); code == 0 || !strings.Contains(out, "git does not ignore local.mk") {
		t.Errorf("not ignored: exit %d:\n%s", code, out)
	}
	write(t, filepath.Join(repo, ".gitignore"), "/local.mk\n")
	git(t, repo, "add", "-f", "local.mk")
	if out, code = makePrivacy(t, repo); code == 0 || !strings.Contains(out, "local.mk is tracked by git") {
		t.Errorf("tracked: exit %d:\n%s", code, out)
	}
}

// This repository's own .gitignore keeps local.mk out of git.
func TestLocalMkIgnoredHere(t *testing.T) {
	needTools(t)
	cmd := exec.Command("git", "check-ignore", "-q", "--no-index", "local.mk")
	cmd.Dir = "../.."
	if err := cmd.Run(); err != nil {
		t.Errorf("git does not ignore local.mk in this repository: %v", err)
	}
}

// Several runs at once (as `make check` and a test run may overlap), with
// no hit, one hit and many hits: every run keeps its own work folder, gives
// its own right answer, and never prints a shell error.
func TestPrivacyConcurrentRunsWithZeroOneAndManyHits(t *testing.T) {
	needTools(t)
	pack := newPack(t)
	type kase struct {
		name  string
		files int
		code  int
	}
	cases := []kase{{"zero", 0, 0}, {"one", 1, 1}, {"many", 12, 1}}
	type result struct {
		out  string
		code int
		k    kase
	}
	results := make(chan result, 3*6)
	repos := map[string]string{}
	for _, k := range cases {
		repo, _ := newRepo(t)
		for i := 0; i < k.files; i++ {
			write(t, filepath.Join(repo, "web", "copy"+string(rune('a'+i))+".svg"), privateDrawing())
		}
		repos[k.name] = repo
	}
	n := 0
	for round := 0; round < 6; round++ {
		for _, k := range cases {
			n++
			go func(k kase) {
				out, code := privacy(t, repos[k.name], map[string]string{"AGENT_MONITOR_PRIVATE_THEME": pack})
				results <- result{out, code, k}
			}(k)
		}
	}
	for i := 0; i < n; i++ {
		r := <-results
		if r.code != r.k.code {
			t.Errorf("%s: exit %d, want %d:\n%s", r.k.name, r.code, r.k.code, r.out)
		}
		for _, bad := range []string{"No such file", "integer expression", "vanished", "could not count"} {
			if strings.Contains(r.out, bad) {
				t.Errorf("%s: the output shows %q:\n%s", r.k.name, bad, r.out)
			}
		}
		if r.k.files > 0 && strings.Count(r.out, "tree: ") != r.k.files {
			t.Errorf("%s: %d hits expected:\n%s", r.k.name, r.k.files, r.out)
		}
		nothingPrivate(t, r.out, pack)
	}
}

// A signal ends a run (it does not carry on without its work folder).
func TestPrivacySignalEndsTheRun(t *testing.T) {
	needTools(t)
	repo, _ := newRepo(t)
	pack := newPack(t)
	for i := 0; i < 40; i++ {
		write(t, filepath.Join(repo, "web", "f"+string(rune('a'+i%26))+string(rune('a'+i/26))+".svg"), privateDrawing())
	}
	script, _ := filepath.Abs("../../scripts/privacy-check.sh")
	cmd := exec.Command("/bin/sh", script, "--repo", repo)
	cmd.Env = append(os.Environ(), "AGENT_MONITOR_PRIVATE_THEME="+pack)
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	time.Sleep(150 * time.Millisecond)
	_ = cmd.Process.Signal(syscall.SIGTERM)
	err := cmd.Wait()
	for _, bad := range []string{"No such file", "integer expression"} {
		if strings.Contains(out.String(), bad) {
			t.Errorf("the output shows %q after a signal:\n%s", bad, out.String())
		}
	}
	// Either it ended on the signal (not 0) or it had already finished with its hits (1).
	if ee, ok := err.(*exec.ExitError); !ok || ee.ExitCode() == 0 {
		t.Errorf("exit %v, want a non-zero status:\n%s", err, out.String())
	}
}
