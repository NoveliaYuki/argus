package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

	"agentmonitor/internal/updates"
)

// scripts/release.sh is run in a throwaway repository, with stand-ins for
// `mygo build`, signing and unregistering: what it refuses, that a dry run
// writes nothing, that the manifest is written last, and the tag.

const inventedKey = "invented-private-key"

// releaseRig is a repository whose main is clean, checked and ready to
// release 0.2.0 after 0.1.0.
type releaseRig struct {
	root, repo, home, asked, moved, unlisted, ghLog, ghNotes string
}

func newReleaseRig(t *testing.T) *releaseRig {
	t.Helper()
	root := t.TempDir()
	r := &releaseRig{
		root: root, repo: filepath.Join(root, "repo"), home: filepath.Join(root, "home"),
		asked: filepath.Join(root, "go-log"), moved: filepath.Join(root, "mv-log"),
		unlisted: filepath.Join(root, "lsregister-log"), ghLog: filepath.Join(root, "gh-log"),
		ghNotes: filepath.Join(root, "gh-notes"),
	}
	r.writeTools(t)
	r.writeRepo(t)
	r.git(t, "init", "-q", "--initial-branch=main")
	r.commit(t, "First")
	r.git(t, "tag", "v0.1.0")
	r.checked(t)
	return r
}

// shippedSlug is the slug of app/mygo.json, which mygo build names the
// archive by.
func shippedSlug(t *testing.T) string {
	t.Helper()
	var c struct{ Slug string }
	if err := json.Unmarshal([]byte(read(t, "mygo.json")), &c); err != nil || c.Slug == "" {
		t.Fatalf("no slug in mygo.json: %v", err)
	}
	return c.Slug
}

func (r *releaseRig) writeTools(t *testing.T) {
	t.Helper()
	// Writes what mygo build writes into the folder after -o.
	write(t, filepath.Join(r.root, "tools", "go"), 0o700, `#!/bin/sh
{ echo "$*"; echo "MYGO_LDFLAGS=$MYGO_LDFLAGS"; echo "GOFLAGS=$GOFLAGS"; } >>"$ASKED"
[ -z "$BUILD_FAILS" ] || exit 1
skip_dmg=
while [ "$1" != -o ]; do
	[ "$1" != -version ] || version="$2"
	[ "$1" != -skip-dmg ] || skip_dmg=1
	shift
done
stage="$2"
out="$stage/darwin-arm64"
mkdir -p "$out/Argus.app/Contents"
printf '{"CFBundleVersion":"0"}' >"$out/Argus.app/Contents/Info.plist"
[ -n "$NO_MANIFEST" ] || echo manifest >"$out/update-darwin-arm64.json"
[ -n "$NO_ARCHIVE" ] || echo archive >"$out/`+shippedSlug(t)+`-$version-darwin-arm64.tar.gz"
[ -n "$skip_dmg" ] || [ -n "$NO_DMG" ] || echo dmg >"$out/`+shippedSlug(t)+`-$version-arm64.dmg"
[ -n "$NO_INSTALL_SH" ] || echo install >"$out/install.sh"
[ -n "$NO_CHECKSUMS" ] || echo sums >"$stage/SHA256SUMS"
`)
	write(t, filepath.Join(r.root, "tools", "codesign"), 0o700, "#!/bin/sh\n")
	write(t, filepath.Join(r.root, "tools", "lsregister"), 0o700, "#!/bin/sh\necho \"$@\" >>\"$UNLISTED\"\n")
	write(t, filepath.Join(r.root, "gh-tools", "gh"), 0o700, `#!/bin/sh
echo "$*" >>"$GH_LOG"
while [ "$#" -gt 0 ]; do
	if [ "$1" = --notes-file ]; then
		cp "$2" "$GH_NOTES"
		shift
	fi
	shift
done
`)
	// Notes the order in which files take their places.
	write(t, filepath.Join(r.root, "tools", "mv"), 0o700, `#!/bin/sh
for last; do :; done
echo "$last" >>"$MOVED"
exec /bin/mv "$@"
`)
}

func (r *releaseRig) writeRepo(t *testing.T) {
	t.Helper()
	const system = "lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister\n"
	for _, name := range []string{"release.sh", "bundle.sh", "finish.sh", "update-port.sh"} {
		script, err := os.ReadFile(filepath.Join("scripts", name))
		if err != nil {
			t.Fatal(err)
		}
		if (name == "release.sh" || name == "bundle.sh") && strings.Count(string(script), system) != 1 {
			t.Fatalf("%s does not name the system's lsregister once", name)
		}
		write(t, filepath.Join(r.repo, "app", "scripts", name), 0o700, strings.Replace(string(script), system,
			"lsregister='"+filepath.Join(r.root, "tools", "lsregister")+"'\n", 1))
	}
	write(t, filepath.Join(r.repo, ".gitignore"), 0o600, "/build/\n")
	r.config(t, `{"publicKey": "invented", "url": "https://127.0.0.1:7901/updates"}`)
	write(t, filepath.Join(r.repo, "CHANGELOG.md"), 0o600, "# Changelog\n\n## [0.2.0] - 2031-03-02\n\n- Unified updater.\n\n## [0.1.0] - 2031-03-01\n")
	if err := os.MkdirAll(r.home, 0o700); err != nil {
		t.Fatal(err)
	}
}

// config sets the updates block of app/mygo.json.
func (r *releaseRig) config(t *testing.T, updates string) {
	t.Helper()
	write(t, filepath.Join(r.repo, "app", "mygo.json"), 0o600, `{"name": "Argus", "updates": `+updates+`}`)
}

func write(t *testing.T, path string, mode os.FileMode, text string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), mode); err != nil {
		t.Fatal(err)
	}
}

func (r *releaseRig) git(t *testing.T, arg ...string) string {
	t.Helper()
	c := exec.Command("git", append([]string{"-C", r.repo, "-c", "user.name=Wren", "-c", "user.email=wren@example.invalid",
		"-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", "-c", "core.hooksPath=/dev/null"}, arg...)...)
	said, err := c.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v %s", arg, err, said)
	}
	return strings.TrimSpace(string(said))
}

func (r *releaseRig) commit(t *testing.T, message string) {
	t.Helper()
	r.git(t, "add", "-A")
	r.git(t, "commit", "-q", "--allow-empty", "-m", message)
}

// checked records HEAD as `make check` does.
func (r *releaseRig) checked(t *testing.T) {
	t.Helper()
	write(t, filepath.Join(r.repo, ".git", "argus-checked", r.git(t, "rev-parse", "HEAD")), 0o600, "")
}

// release runs release.sh with env added last so that it wins.
func (r *releaseRig) release(t *testing.T, env []string, arg ...string) (string, error) {
	t.Helper()
	for _, log := range []string{r.asked, r.moved, r.unlisted, r.ghLog, r.ghNotes} {
		removeIfThere(t, log)
	}
	c := exec.Command("sh", append([]string{filepath.Join(r.repo, "app/scripts/release.sh")}, arg...)...)
	c.Env = append(os.Environ(), "PATH="+filepath.Join(r.root, "tools")+":"+filepath.Join(r.root, "gh-tools")+":"+os.Getenv("PATH"), "HOME="+r.home,
		"ASKED="+r.asked, "MOVED="+r.moved, "UNLISTED="+r.unlisted, "GH_LOG="+r.ghLog, "GH_NOTES="+r.ghNotes,
		"MYGO_UPDATER_PRIVATE_KEY="+inventedKey,
		"ARGUS_RELEASES=", "VERSION=", "BUILD_FAILS=", "NO_MANIFEST=", "NO_ARCHIVE=", "NO_DMG=", "NO_INSTALL_SH=", "NO_CHECKSUMS=")
	c.Env = append(c.Env, env...)
	said, err := c.CombinedOutput()
	if strings.Contains(string(said), inventedKey) {
		t.Errorf("%q printed the private key", arg)
	}
	return string(said), err
}

func read(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	return string(data)
}

// nothingWritten fails when there is a release folder or a new tag.
func (r *releaseRig) nothingWritten(t *testing.T, what string, tags ...string) {
	t.Helper()
	for _, dir := range []string{filepath.Join(r.home, "argus-releases"), filepath.Join(r.repo, "build", "argus.noindex", "releases")} {
		if _, err := os.Stat(dir); !os.IsNotExist(err) {
			t.Errorf("%s: there is a release folder %s (%v)", what, dir, err)
		}
	}
	if got := read(t, r.ghLog); got != "" {
		t.Errorf("%s: gh was called: %q", what, got)
	}
	want := append([]string{"v0.1.0"}, tags...)
	if got := strings.Fields(r.git(t, "tag")); !slices.Equal(got, want) {
		t.Errorf("%s: tags %q, want %q", what, got, want)
	}
}

// refusal is one thing release.sh does not release, and what it says of it.
type refusal struct {
	what, says string
	args       []string
	env        []string
	// change makes the repository what the refusal is about.
	change func(*testing.T, *releaseRig)
	// built is set where mygo build is asked before the refusal.
	built bool
	// noGH runs release.sh without the fake gh directory on PATH.
	noGH bool
}

// committed changes the repository, commits and records it as checked.
func committed(change func(*testing.T, *releaseRig)) func(*testing.T, *releaseRig) {
	return func(t *testing.T, r *releaseRig) {
		change(t, r)
		r.commit(t, "Changed")
		r.checked(t)
	}
}

func refusals() []refusal {
	next := []string{"0.2.0"}
	config := func(updates string) func(*testing.T, *releaseRig) {
		return committed(func(t *testing.T, r *releaseRig) { r.config(t, updates) })
	}
	return []refusal{
		{what: "no version", says: "usage:"},
		{what: "an unknown argument", says: "unknown argument", args: []string{"0.2.0", "--upload"}},
		{what: "two versions", says: "one version at a time", args: []string{"0.2.0", "0.3.0"}},
		{what: "two numbers", says: "three numbers", args: []string{"0.2"}},
		{what: "a leading v", says: "three numbers", args: []string{"v0.2.0"}},
		{what: "an edited file", says: "not committed", args: next, change: func(t *testing.T, r *releaseRig) {
			write(t, filepath.Join(r.repo, "CHANGELOG.md"), 0o600, "## [0.2.0]\n")
		}},
		{what: "a new file", says: "not committed", args: next, change: func(t *testing.T, r *releaseRig) {
			write(t, filepath.Join(r.repo, "new.txt"), 0o600, "new\n")
		}},
		{what: "no main", says: "there is no branch main", args: next, change: func(t *testing.T, r *releaseRig) {
			r.git(t, "branch", "-m", "trunk")
		}},
		{what: "not main's tip", says: "not at the tip of main", args: next, change: func(t *testing.T, r *releaseRig) {
			r.git(t, "checkout", "-q", "-b", "side")
			r.commit(t, "Aside")
			r.checked(t)
		}},
		{what: "a commit make check has not passed on", says: "make check has not passed", args: next,
			change: func(t *testing.T, r *releaseRig) { r.commit(t, "Unchecked") }},
		{what: "the last version again", says: "not newer than the last release, 0.1.0", args: []string{"0.1.0"}},
		{what: "an older version", says: "not newer", args: []string{"0.0.9"}},
		{what: "older by number, not by letter", says: "not newer than the last release, 0.10.0", args: []string{"0.9.0"},
			change: func(t *testing.T, r *releaseRig) { r.git(t, "tag", "v0.10.0") }},
		{what: "no changelog section", says: "no section for 0.3.0", args: []string{"0.3.0"}},
		{what: "no public key", says: "no updates.publicKey", args: next,
			change: config(`{"url": "https://127.0.0.1:7901/updates"}`)},
		{what: "no address", says: "either updates.github (owner/repo) or updates.url", args: next, change: config(`{"publicKey": "invented"}`)},
		{what: "both github and url", says: "both updates.github and updates.url", args: next,
			change: config(`{"publicKey": "invented", "github": "NoveliaYuki/argus", "url": "https://127.0.0.1:7901/updates"}`)},
		{what: "bad github repo", says: "updates.github", args: next,
			change: config(`{"publicKey": "invented", "github": "not-a-repo"}`)},
		{what: "github repo with extra slash", says: "updates.github", args: next,
			change: config(`{"publicKey": "invented", "github": "a/b/c"}`)},
		{what: "another host", says: "updates.url", args: next,
			change: config(`{"publicKey": "invented", "url": "https://example.invalid:7901/updates"}`)},
		{what: "no port", says: "updates.url", args: next,
			change: config(`{"publicKey": "invented", "url": "https://127.0.0.1/updates"}`)},
		{what: "a port too high", says: "updates.url", args: next,
			change: config(`{"publicKey": "invented", "url": "https://127.0.0.1:65536/updates"}`)},
		{what: "bad --port flag", says: "not a port", args: []string{"0.2.0", "--port=0"}},
		{what: "missing --out dir", says: "--out needs a directory", args: []string{"0.2.0", "--out"}},
		{what: "missing --local-dir dir", says: "--local-dir= needs a directory", args: []string{"0.2.0", "--local-dir="}},
		{what: "publish with updates.url", says: "--publish needs updates.github", args: []string{"0.2.0", "--publish"}},
		{what: "publish without gh", says: "--publish needs the gh CLI", args: []string{"0.2.0", "--publish"},
			noGH:   true,
			change: config(`{"publicKey": "invented", "github": "NoveliaYuki/argus"}`)},
		{what: "no private key", says: "set MYGO_UPDATER_PRIVATE_KEY", args: next, env: []string{"MYGO_UPDATER_PRIVATE_KEY="}},
		{what: "a build that fails", says: "", args: next, env: []string{"BUILD_FAILS=1"}, built: true},
		{what: "no manifest", says: "wrote no manifest", args: next, env: []string{"NO_MANIFEST=1"}, built: true},
		{what: "no archive", says: "wrote no archive", args: next, env: []string{"NO_ARCHIVE=1"}, built: true},
	}
}

func TestReleaseRefuses(t *testing.T) {
	for _, c := range refusals() {
		t.Run(c.what, func(t *testing.T) {
			r := newReleaseRig(t)
			if c.change != nil {
				c.change(t, r)
			}
			env := c.env
			if c.noGH {
				env = append([]string{"PATH=" + filepath.Join(r.root, "tools") + ":/usr/bin:/bin"}, env...)
			}
			said, err := r.release(t, env, c.args...)
			if err == nil || !strings.Contains(said, c.says) {
				t.Errorf("not refused with %q: %v %s", c.says, err, said)
			}
			if asked := read(t, r.asked) != ""; asked != c.built {
				t.Errorf("mygo build asked: %v, %s", asked, said)
			}
			var tags []string
			if c.what == "older by number, not by letter" {
				tags = []string{"v0.10.0"}
			}
			r.nothingWritten(t, c.what, tags...)
			if left, _ := filepath.Glob(filepath.Join(r.repo, "build", "argus.noindex", "release.*")); left != nil {
				t.Errorf("left %v", left)
			}
		})
	}
}

// built fails unless the app was built with the port of updates.url and taken
// out of LaunchServices again.
func (r *releaseRig) built(t *testing.T) {
	t.Helper()
	r.builtWithPort(t, "7901")
}

func (r *releaseRig) builtWithPort(t *testing.T, port string) {
	t.Helper()
	asked := read(t, r.asked)
	for _, want := range []string{"tool mygo build", "-version 0.2.0", "MYGO_LDFLAGS=-X main.defaultPort=" + port + "\n", "GOFLAGS=\n"} {
		if !strings.Contains(asked, want) {
			t.Errorf("go was asked %q, without %q", asked, want)
		}
	}
	if got := read(t, r.unlisted); !strings.HasPrefix(got, "-u ") || !strings.HasSuffix(got, "Argus.app\n") {
		t.Errorf("unregistered %q", got)
	}
}

func TestADryRunWritesNothing(t *testing.T) {
	r := newReleaseRig(t)
	said, err := r.release(t, []string{"GOFLAGS=-tags=drive"}, "0.2.0", "--dry-run")
	if err != nil || !strings.Contains(said, "a dry run of 0.2.0") {
		t.Fatalf("%v %s", err, said)
	}
	r.built(t)
	r.nothingWritten(t, "a dry run")
}

func TestAReleaseWritesTheManifestLastAndTags(t *testing.T) {
	r := newReleaseRig(t)
	folder := filepath.Join(r.home, "argus-releases")
	said, err := r.release(t, []string{"ARGUS_RELEASES=" + folder}, "0.2.0")
	if err != nil {
		t.Fatalf("%v %s", err, said)
	}
	r.built(t)
	slug := shippedSlug(t)
	want := strings.Join([]string{
		filepath.Join(folder, slug+"-0.2.0-darwin-arm64.tar.gz"),
		filepath.Join(folder, slug+"-0.2.0-arm64.dmg"),
		filepath.Join(folder, "install.sh"),
		filepath.Join(folder, "SHA256SUMS"),
		filepath.Join(folder, "update-darwin-arm64.json"),
	}, "\n") + "\n"
	if got := read(t, r.moved); got != want {
		t.Errorf("files took their places as %q, want %q", got, want)
	}
	entries, err := os.ReadDir(folder)
	if err != nil || len(entries) != 5 {
		t.Errorf("the folder holds %v: %v", entries, err)
	}
	// The monitor serves the update archive and manifest by their names.
	mux := http.NewServeMux()
	mux.Handle("GET "+updates.RoutePath, updates.Handler(folder))
	for _, name := range []string{slug + "-0.2.0-darwin-arm64.tar.gz", "update-darwin-arm64.json"} {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/updates/"+name, nil))
		if w.Code != http.StatusOK {
			t.Errorf("the monitor answers %d for %s", w.Code, name)
		}
	}
	if got := r.git(t, "rev-parse", "v0.2.0"); got != r.git(t, "rev-parse", "HEAD") {
		t.Errorf("v0.2.0 is %s", got)
	}
	// The same version is not released again.
	if said, err := r.release(t, nil, "0.2.0"); err == nil {
		t.Errorf("released twice: %s", said)
	}
}

func TestAGitHubReleaseWritesAllArtifactsAndManifestLast(t *testing.T) {
	r := newReleaseRig(t)
	r.config(t, `{"publicKey": "invented", "github": "NoveliaYuki/argus"}`)
	r.commit(t, "Use github")
	r.checked(t)
	said, err := r.release(t, nil, "0.2.0")
	if err != nil {
		t.Fatalf("%v %s", err, said)
	}
	r.builtWithPort(t, "7850")
	if strings.Contains(read(t, r.asked), "-skip-dmg") {
		t.Errorf("unexpected -skip-dmg in %q", read(t, r.asked))
	}
	folder := filepath.Join(r.repo, "build", "argus.noindex", "releases", "0.2.0")
	slug := shippedSlug(t)
	want := strings.Join([]string{
		filepath.Join(folder, slug+"-0.2.0-darwin-arm64.tar.gz"),
		filepath.Join(folder, slug+"-0.2.0-arm64.dmg"),
		filepath.Join(folder, "install.sh"),
		filepath.Join(folder, "SHA256SUMS"),
		filepath.Join(folder, "update-darwin-arm64.json"),
	}, "\n") + "\n"
	if got := read(t, r.moved); got != want {
		t.Errorf("files took their places as %q, want %q", got, want)
	}
	if read(t, r.ghLog) != "" {
		t.Errorf("gh should not run without --publish: %q", read(t, r.ghLog))
	}
}

func TestReleaseSkipDMGAndLocalDirAndPortOverride(t *testing.T) {
	r := newReleaseRig(t)
	r.config(t, `{"publicKey": "invented", "github": "NoveliaYuki/argus"}`)
	r.commit(t, "Use github")
	r.checked(t)
	localDir := filepath.Join(r.root, "custom-out")
	said, err := r.release(t, nil, "0.2.0", "--skip-dmg", "--port=7905", "--local-dir", localDir)
	if err != nil {
		t.Fatalf("%v %s", err, said)
	}
	r.builtWithPort(t, "7905")
	if !strings.Contains(read(t, r.asked), "-skip-dmg") {
		t.Errorf("missing -skip-dmg in %q", read(t, r.asked))
	}
	entries, err := os.ReadDir(localDir)
	if err != nil || len(entries) != 4 {
		t.Errorf("expected 4 files (no dmg), got %v: %v", entries, err)
	}
}

func TestReleasePublishDryRunAndUpload(t *testing.T) {
	r := newReleaseRig(t)
	r.config(t, `{"publicKey": "invented", "github": "NoveliaYuki/argus"}`)
	r.commit(t, "Use github")
	r.checked(t)

	said, err := r.release(t, nil, "0.2.0", "--publish", "--dry-run")
	if err != nil || !strings.Contains(said, "nothing published to NoveliaYuki/argus") {
		t.Fatalf("dry-run publish: %v %s", err, said)
	}
	r.nothingWritten(t, "dry-run publish")

	outDir := filepath.Join(r.root, "pub-out")
	said, err = r.release(t, nil, "0.2.0", "--publish", "--out", outDir)
	if err != nil || !strings.Contains(said, "published to NoveliaYuki/argus") {
		t.Fatalf("publish: %v %s", err, said)
	}
	ghCall := read(t, r.ghLog)
	head := r.git(t, "rev-parse", "HEAD")
	slug := shippedSlug(t)
	for _, want := range []string{
		"release create v0.2.0 --repo NoveliaYuki/argus --target " + head + " --title Argus 0.2.0 --notes-file",
		filepath.Join(outDir, slug+"-0.2.0-darwin-arm64.tar.gz"),
		filepath.Join(outDir, slug+"-0.2.0-arm64.dmg"),
		filepath.Join(outDir, "install.sh"),
		filepath.Join(outDir, "SHA256SUMS"),
		filepath.Join(outDir, "update-darwin-arm64.json"),
	} {
		if !strings.Contains(ghCall, want) {
			t.Errorf("gh call %q missing %q", ghCall, want)
		}
	}
	if !strings.Contains(read(t, r.ghNotes), "Unified updater.") {
		t.Errorf("release notes missing changelog text: %q", read(t, r.ghNotes))
	}
	if got := r.git(t, "rev-parse", "v0.2.0"); got != head {
		t.Errorf("v0.2.0 is %s, want %s", got, head)
	}
}

// The first version is built to be put in place by hand: no private key, no
// release, and the tag.
func TestTheVersionInstalledByHandIsTagged(t *testing.T) {
	r := newReleaseRig(t)
	noKey := []string{"MYGO_UPDATER_PRIVATE_KEY="}
	said, err := r.release(t, noKey, "0.2.0", "--by-hand", "--dry-run")
	if err != nil {
		t.Fatalf("%v %s", err, said)
	}
	r.nothingWritten(t, "a dry run by hand")
	said, err = r.release(t, noKey, "0.2.0", "--by-hand")
	if err != nil {
		t.Fatalf("%v %s", err, said)
	}
	r.built(t)
	r.nothingWritten(t, "by hand", "v0.2.0")
	if _, err := os.Stat(filepath.Join(r.repo, "build", "argus.noindex", "Argus.app")); err != nil {
		t.Error(err)
	}
}

// scripts/checked.sh, which `make check` runs first and last, records a commit
// that was clean throughout, where every worktree sees it, and keeps 20.
func TestMakeCheckRecordsTheCommitItPassedOn(t *testing.T) {
	r := newReleaseRig(t)
	script, err := os.ReadFile("../scripts/checked.sh")
	if err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(r.repo, "scripts", "checked.sh"), 0o700, string(script))
	r.commit(t, "Script")
	records := filepath.Join(r.repo, ".git", "argus-checked")
	if err := os.RemoveAll(records); err != nil {
		t.Fatal(err)
	}
	other := filepath.Join(r.root, "other")
	r.git(t, "worktree", "add", "-q", "--detach", other)
	run := func(at, step string) {
		t.Helper()
		if said, err := exec.Command("sh", filepath.Join(at, "scripts", "checked.sh"), step).CombinedOutput(); err != nil {
			t.Fatalf("%s: %v %s", step, err, said)
		}
	}
	recorded := func() int {
		entries, _ := os.ReadDir(records)
		return len(entries)
	}
	// Changes at the start, changes at the end, another commit at the end.
	for _, between := range []struct{ before, after func() }{
		{func() { write(t, filepath.Join(other, "new.txt"), 0o600, "n\n") }, func() { removeIfThere(t, filepath.Join(other, "new.txt")) }},
		{func() {}, func() { write(t, filepath.Join(other, "new.txt"), 0o600, "n\n") }},
		{func() { removeIfThere(t, filepath.Join(other, "new.txt")) }, func() {
			r.git(t, "-C", other, "commit", "-q", "--allow-empty", "-m", "During")
		}},
	} {
		between.before()
		run(other, "begin")
		between.after()
		run(other, "end")
		if recorded() != 0 {
			t.Fatal("a commit that was not clean throughout was recorded")
		}
	}
	for i := range 22 {
		r.git(t, "-C", other, "commit", "-q", "--allow-empty", "-m", "Step "+strconv.Itoa(i))
		run(other, "begin")
		run(other, "end")
	}
	head := r.git(t, "-C", other, "rev-parse", "HEAD")
	if _, err := os.Stat(filepath.Join(records, head)); err != nil || recorded() != 20 {
		t.Errorf("%d records, the last: %v", recorded(), err)
	}
	makefile, err := os.ReadFile("../Makefile")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"\ncheck: check-begin ", "\t@sh scripts/checked.sh begin\n", "sh scripts/check-parallel.sh\n\t@sh scripts/checked.sh end\n"} {
		if !strings.Contains(string(makefile), want) {
			t.Errorf("the Makefile is without %q", want)
		}
	}
	parallel, err := os.ReadFile("../scripts/check-parallel.sh")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"run_gate app ", `-C "$repo/app" vet cover`} {
		if !strings.Contains(string(parallel), want) {
			t.Errorf("scripts/check-parallel.sh is without %q", want)
		}
	}
}
