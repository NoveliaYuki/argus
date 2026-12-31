package main

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// scripts/bundle.sh is run in a copy of its folders, with stand-ins for go and
// for the unregistering: what it refuses, what it asks mygo build for, and
// where the app lands.
func TestTheBundleScript(t *testing.T) {
	r := newBundleRig(t)
	r.checkRefusedArguments(t)
	r.checkBuilds(t)
	r.checkPortOfTheUpdatesKey(t)
	r.checkUncommittedIsSaid(t)
	r.checkVersions(t)
	r.checkNoCheckout(t)
	r.checkSigningFailure(t)
	r.checkUnregisteringFailure(t)
}

// bundleRig is a checkout of three invented commits that holds a copy of the
// script, and the stand-ins for the tools it calls.
type bundleRig struct {
	root, script, asked, unregistered, signed, out, head string
}

func newBundleRig(t *testing.T) *bundleRig {
	t.Helper()
	root := t.TempDir()
	script, err := os.ReadFile("scripts/bundle.sh")
	if err != nil {
		t.Fatal(err)
	}
	finish, err := os.ReadFile("scripts/finish.sh")
	if err != nil {
		t.Fatal(err)
	}
	updatePort, err := os.ReadFile("scripts/update-port.sh")
	if err != nil {
		t.Fatal(err)
	}
	// The system's tool is named in the script; the copy names a stand-in.
	const system = "lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister\n"
	if strings.Count(string(script), system) != 1 {
		t.Fatal("bundle.sh does not name the system's lsregister once")
	}
	script = []byte(strings.Replace(string(script), system,
		"lsregister='"+filepath.Join(root, "tools", "lsregister")+"'\n", 1))
	asked := filepath.Join(root, "go-arguments")
	unregistered := filepath.Join(root, "lsregister-arguments")
	for name, content := range map[string]string{
		"app/scripts/bundle.sh":      string(script),
		"app/scripts/finish.sh":      string(finish),
		"app/scripts/update-port.sh": string(updatePort),
		// Says what it was asked and makes the app where mygo build would.
		"tools/go": "#!/bin/sh\n" +
			"{ echo \"$*\"; echo \"GOFLAGS=$GOFLAGS\"; echo \"MYGO_LDFLAGS=$MYGO_LDFLAGS\"; echo \"CGO_ENABLED=$CGO_ENABLED\"; } >\"$ASKED\"\n" +
			"for last; do :; done\nname=Argus\n[ \"$last\" = drive ] && name='Argus test'\n" +
			"while [ \"$1\" != -o ]; do shift; done\nmkdir -p \"$2/darwin-arm64/$name.app/Contents\"\n" +
			"printf '{\"CFBundleVersion\":\"0\"}' >\"$2/darwin-arm64/$name.app/Contents/Info.plist\"\n",
		"tools/codesign": "#!/bin/sh\necho \"$@\" >\"$SIGNED\"\n" +
			"if [ -n \"$UNSIGNABLE\" ]; then echo \"$UNSIGNABLE\" >&2; exit 1; fi\n",
		"tools/lsregister": "#!/bin/sh\necho \"$@\" >\"$UNREGISTERED\"\n" +
			"if [ -n \"$FAILS\" ]; then echo \"$FAILS\" >&2; exit 1; fi\n",
	} {
		path := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	return &bundleRig{
		root: root, script: string(script), asked: asked, unregistered: unregistered,
		signed: filepath.Join(root, "codesign-arguments"), out: filepath.Join(root, "build", "argus.noindex"),
		head: inventedCommits(t, root),
	}
}

// inventedCommits makes root a repository and returns the short id of its head.
func inventedCommits(t *testing.T, root string) string {
	t.Helper()
	// Three invented commits in a repository of their own, the last late on
	// its day in its own time zone (2031-03-05 23:30 -0800).
	git := func(stream string, arg ...string) string {
		c := exec.Command("git", append([]string{"-C", root}, arg...)...)
		c.Stdin = strings.NewReader(stream)
		said, err := c.Output()
		if err != nil {
			t.Fatalf("git %v: %v %s", arg, err, said)
		}
		return strings.TrimSpace(string(said))
	}
	git("", "init", "-q", "--initial-branch=main")
	history := ""
	for _, when := range []string{"1925110800 +0100", "1927875600 +0100", "1930548600 -0800"} {
		history += "commit refs/heads/main\ncommitter Wren <wren@example.invalid> " + when + "\ndata 4\nStep\n"
	}
	// The last commit holds one file, checked out below.
	history += "M 100644 inline note.txt\ndata 4\none\n\n"
	git(history, "fast-import", "--quiet")
	git("", "reset", "-q", "--hard")
	// What this test puts beside it is no change of the checkout.
	exclude := filepath.Join(root, ".git", "info", "exclude")
	if err := os.MkdirAll(filepath.Dir(exclude), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(exclude, []byte("/app/\n/tools/\n/build/\n/CHANGELOG.md\n*-arguments\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	return git("", "rev-parse", "--short=8", "HEAD")
}

// run runs the script at root, or a copy of it elsewhere, with env added last
// so that it wins.
func (r *bundleRig) run(t *testing.T, at string, env []string, arg ...string) (string, error) {
	t.Helper()
	removeIfThere(t, r.asked)
	removeIfThere(t, r.unregistered)
	c := exec.Command("sh", append([]string{filepath.Join(at, "app/scripts/bundle.sh")}, arg...)...)
	c.Env = append(os.Environ(), "PATH="+filepath.Join(r.root, "tools")+":"+os.Getenv("PATH"),
		"ASKED="+r.asked, "PORT=9999", "VERSION=", "UNREGISTERED="+r.unregistered, "SIGNED="+r.signed,
		// What a shell may hold already, which the script must not pass on.
		"GOFLAGS=-tags=drive", "MYGO_LDFLAGS=-X main.defaultPort=9999")
	c.Env = append(c.Env, env...)
	said, err := c.CombinedOutput()
	return string(said), err
}

func (r *bundleRig) bundle(t *testing.T, arg ...string) (string, error) {
	t.Helper()
	return r.run(t, r.root, nil, arg...)
}

func (r *bundleRig) checkRefusedArguments(t *testing.T) {
	t.Helper()
	for _, arg := range []string{"--port=", "--port=x", "--port=12a", "--port=0", "--port=080",
		"--port=65536", "--port=100000", "--port=-1", "--port", "--other"} {
		said, err := r.bundle(t, arg)
		if _, built := os.Stat(r.asked); err == nil || built == nil {
			t.Errorf("%s was not refused: %v %s", arg, err, said)
		}
	}
}

// bundleCase is what one set of arguments asks mygo build for.
type bundleCase struct {
	args                  []string
	app, project, goflags string
	ldflags, cgo          string
}

func (r *bundleRig) checkBuilds(t *testing.T) {
	t.Helper()
	for _, c := range []bundleCase{
		{nil, "Argus.app", ".", "", "", "0"},
		{[]string{"--port=1"}, "Argus.app", ".", "", "-X main.defaultPort=1", "0"},
		{[]string{"--port=7901"}, "Argus.app", ".", "", "-X main.defaultPort=7901", "0"},
		{[]string{"--port=65535"}, "Argus.app", ".", "", "-X main.defaultPort=65535", "0"},
		// Only the test build is made with the code that drives it.
		{[]string{"--test"}, "Argus test.app", "drive", "-tags=drive", "", "1"},
	} {
		if said, err := r.bundle(t, c.args...); err != nil {
			t.Fatalf("%q: %v %s", c.args, err, said)
		}
		r.checkAsked(t, c)
		r.checkBuilt(t, c)
	}
}

// A build that carries the updates key asks the port of updates.url unless
// --port names another; the test build, which carries none, stays as it is.
// An address that is not the monitor's builds nothing.
func (r *bundleRig) checkPortOfTheUpdatesKey(t *testing.T) {
	t.Helper()
	config := filepath.Join(r.root, "app", "mygo.json")
	defer removeIfThere(t, config)
	keyed := func(url string) {
		write(t, config, 0o600, `{"updates": {"publicKey": "invented", "url": "`+url+`"}}`)
	}
	keyed("https://127.0.0.1:7901/updates")
	for _, c := range []bundleCase{
		{nil, "Argus.app", ".", "", "-X main.defaultPort=7901", "0"},
		{[]string{"--port=7902"}, "Argus.app", ".", "", "-X main.defaultPort=7902", "0"},
		{[]string{"--test"}, "Argus test.app", "drive", "-tags=drive", "", "1"},
	} {
		said, err := r.bundle(t, c.args...)
		if err != nil {
			t.Fatalf("%q: %v %s", c.args, err, said)
		}
		r.checkAsked(t, c)
	}
	if said, err := r.bundle(t); err != nil || !strings.Contains(said, "server port 7901)") {
		t.Errorf("said %q %v", said, err)
	}
	for _, url := range []string{"https://example.invalid:7901/updates", "https://127.0.0.1/updates",
		"https://127.0.0.1:65536/updates"} {
		keyed(url)
		said, err := r.bundle(t)
		if _, built := os.Stat(r.asked); err == nil || built == nil || !strings.Contains(said, "updates.url in "+filepath.Join(r.root, "app")+"/./mygo.json is not") {
			t.Errorf("%s was not refused: %v %s", url, err, said)
		}
	}
	r.checkGitHubUpdatesKey(t, config)
	// Without the key there is nothing to agree with.
	write(t, config, 0o600, `{"updates": {"url": "https://127.0.0.1:7901/updates"}}`)
	if said, err := r.bundle(t); err != nil || !strings.Contains(said, "server port 7842)") {
		t.Errorf("without a key: %v %s", err, said)
	}
}

func (r *bundleRig) checkGitHubUpdatesKey(t *testing.T, config string) {
	t.Helper()
	// With updates.github there is no URL port: default is 7850, and --port overrides it.
	write(t, config, 0o600, `{"updates": {"publicKey": "invented", "github": "NoveliaYuki/argus"}}`)
	for _, c := range []bundleCase{
		{nil, "Argus.app", ".", "", "-X main.defaultPort=7850", "0"},
		{[]string{"--port=7905"}, "Argus.app", ".", "", "-X main.defaultPort=7905", "0"},
	} {
		said, err := r.bundle(t, c.args...)
		if err != nil {
			t.Fatalf("github %q: %v %s", c.args, err, said)
		}
		r.checkAsked(t, c)
	}
	write(t, config, 0o600, `{"updates": {"publicKey": "invented", "github": "bad"}}`)
	said, err := r.bundle(t)
	if _, built := os.Stat(r.asked); err == nil || built == nil || !strings.Contains(said, "updates.github in") {
		t.Errorf("bad updates.github was not refused: %v %s", err, said)
	}
}

// checkAsked compares what go was asked for with what the arguments mean.
func (r *bundleRig) checkAsked(t *testing.T, c bundleCase) {
	t.Helper()
	data, err := os.ReadFile(r.asked)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	if len(lines) != 4 {
		t.Fatalf("%q: asked %q", c.args, data)
	}
	command := lines[0]
	if !strings.HasPrefix(command, "-C "+filepath.Join(r.root, "app")+" tool mygo build -skip-dmg -version 2031.3.5 -o "+r.out+"/") ||
		!strings.HasSuffix(command, " "+c.project) {
		t.Errorf("%q: go %s", c.args, command)
	}
	want := []string{"GOFLAGS=" + c.goflags, "MYGO_LDFLAGS=" + c.ldflags, "CGO_ENABLED=" + c.cgo}
	if !reflect.DeepEqual(lines[1:], want) {
		t.Errorf("%q: built with %q, want %q", c.args, lines[1:], want)
	}
}

// checkBuilt looks at what the script left behind.
func (r *bundleRig) checkBuilt(t *testing.T, c bundleCase) {
	t.Helper()
	// The app is in its place, the folder it was built in is gone, and
	// the app is taken out of LaunchServices again.
	app := filepath.Join(r.out, c.app)
	if info, err := os.Stat(app); err != nil || !info.IsDir() {
		t.Errorf("%q: no app: %v", c.args, err)
	}
	if left, _ := filepath.Glob(filepath.Join(r.out, "stage.*")); left != nil {
		t.Errorf("%q: left %v", c.args, left)
	}
	if got, err := os.ReadFile(r.unregistered); err != nil || string(got) != "-u "+app+"\n" {
		t.Errorf("%q: unregistered %q %v", c.args, got, err)
	}
	// The build number is the number of commits, the commit is in the
	// About panel's credits, and both are signed with the app.
	number, err := exec.Command("plutil", "-extract", "CFBundleVersion", "raw", "-o", "-",
		filepath.Join(app, "Contents", "Info.plist")).Output()
	if err != nil || string(number) != "3\n" {
		t.Errorf("%q: build number %q %v, want 3", c.args, number, err)
	}
	credits, err := os.ReadFile(filepath.Join(app, "Contents", "Resources", "Credits.rtf"))
	if err != nil || !strings.Contains(string(credits), " Commit "+r.head+"}") {
		t.Errorf("%q: credits %q %v", c.args, credits, err)
	}
	if got, err := os.ReadFile(r.signed); err != nil || string(got) != "--force --deep --sign - "+app+"\n" {
		t.Errorf("%q: signed %q %v", c.args, got, err)
	}
}

func (r *bundleRig) checkUncommittedIsSaid(t *testing.T) {
	t.Helper()
	// About and the script's last line say when what was built is not the
	// commit: a file of it edited, or a new one beside it.
	for _, c := range []struct{ name, file, text string }{
		{"an edited file", "note.txt", "two\n"},
		{"a new file", "new.txt", "new\n"},
		{"the commit as it is", "note.txt", "one\n"},
	} {
		// Each case is the commit as it is but for its own change.
		removeIfThere(t, filepath.Join(r.root, "new.txt"))
		for _, f := range [][2]string{{"note.txt", "one\n"}, {c.file, c.text}} {
			if err := os.WriteFile(filepath.Join(r.root, f[0]), []byte(f[1]), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		said, err := r.bundle(t)
		if err != nil {
			t.Fatalf("%s: %v %s", c.name, err, said)
		}
		words := "Commit " + r.head
		if c.name != "the commit as it is" {
			words += " with uncommitted changes"
		}
		credits, err := os.ReadFile(filepath.Join(r.out, "Argus.app", "Contents", "Resources", "Credits.rtf"))
		if err != nil || !strings.Contains(string(credits), " "+words+"}") {
			t.Errorf("%s: credits %q %v", c.name, credits, err)
		}
		if !strings.Contains(said, " build 3, c"+words[1:]+", server port") {
			t.Errorf("%s: said %q", c.name, said)
		}
	}
}

// VERSION replaces the version, and may start with a v.
func (r *bundleRig) checkVersions(t *testing.T) {
	t.Helper()
	if said, err := r.run(t, r.root, []string{"VERSION=v1.2.0"}); err != nil || !strings.Contains(said, "(1.2.0 build 3,") {
		t.Errorf("VERSION=v1.2.0: %v %s", err, said)
	}
	if data, err := os.ReadFile(r.asked); err != nil || !strings.Contains(string(data), " -version 1.2.0 ") {
		t.Errorf("VERSION=v1.2.0: asked %q %v", data, err)
	}
	// The newest release of the changelog is the version without one.
	changelog := filepath.Join(r.root, "CHANGELOG.md")
	if err := os.WriteFile(changelog, []byte("# Changelog\n\n## [Unreleased]\n\n## [3.4.5] - 2031-01-02\n\n## 3.4.4\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	defer removeIfThere(t, changelog)
	if said, err := r.bundle(t); err != nil || !strings.Contains(said, "(3.4.5 build 3,") {
		t.Errorf("with a changelog: %v %s", err, said)
	}
	// What is no version is refused before anything is built.
	for _, version := range []string{"1.2.x", "1.2.0-rc1", "v", "1 2"} {
		said, err := r.run(t, r.root, []string{"VERSION=" + version})
		if _, built := os.Stat(r.asked); err == nil || built == nil || !strings.Contains(said, "VERSION must be numbers and dots") {
			t.Errorf("VERSION=%s was not refused: %v %s", version, err, said)
		}
	}
}

// A folder that is no checkout is refused too: there is no commit to name.
func (r *bundleRig) checkNoCheckout(t *testing.T) {
	t.Helper()
	bare := t.TempDir()
	if err := os.MkdirAll(filepath.Join(bare, "app", "scripts"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bare, "app", "scripts", "bundle.sh"), []byte(r.script), 0o700); err != nil {
		t.Fatal(err)
	}
	said, err := r.run(t, bare, []string{"GIT_CEILING_DIRECTORIES=" + filepath.Dir(bare)})
	if _, built := os.Stat(r.asked); err == nil || built == nil || !strings.Contains(said, "not a git checkout") {
		t.Errorf("no checkout was not refused: %v %s", err, said)
	}
}

// An app that cannot be signed again is told, not reported as built.
func (r *bundleRig) checkSigningFailure(t *testing.T) {
	t.Helper()
	said, err := r.run(t, r.root, []string{"UNSIGNABLE=no identity found"})
	if err == nil || !strings.Contains(said, "could not sign") || !strings.Contains(said, "no identity found") ||
		strings.Contains(said, "built ") {
		t.Errorf("a signing failure: %v %s", err, said)
	}
}

// A failure to unregister is told, unless the app was not listed.
func (r *bundleRig) checkUnregisteringFailure(t *testing.T) {
	t.Helper()
	for says, told := range map[string]bool{"error -10814": false, "error -54": true} {
		t.Setenv("FAILS", says)
		said, err := r.bundle(t)
		if err != nil || strings.Contains(said, "may still be registered") != told {
			t.Errorf("%q: %v %s", says, err, said)
		}
	}
}

// removeIfThere removes what an earlier run of the script may have left.
func removeIfThere(t *testing.T, path string) {
	t.Helper()
	if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		t.Fatal(err)
	}
}

// The test build is configured as the shipped app, under a name and an id of
// its own, and without a Dock icon.
func TestTheTestBuildIsConfiguredAsTheShippedApp(t *testing.T) {
	read := func(dir string) map[string]any {
		data, err := os.ReadFile(filepath.Join(dir, "mygo.json"))
		if err != nil {
			t.Fatal(err)
		}
		var c map[string]any
		if err := json.Unmarshal(data, &c); err != nil {
			t.Fatal(err)
		}
		// Paths are relative to the file that names them.
		from := func(at map[string]any, key string) {
			p := filepath.Join(dir, at[key].(string))
			if _, err := os.Stat(p); err != nil && key != "out" {
				t.Errorf("%s: %s: %v", dir, key, err)
			}
			at[key] = p
		}
		from(c, "icon")
		from(c, "out")
		from(c["macos"].(map[string]any), "icon")
		return c
	}
	shipped, test := read("."), read("drive")
	delete(shipped, "android") // the test build is for a Mac only
	// The shipped app is finished before mygo build archives it for updates.
	macos := shipped["macos"].(map[string]any)
	if macos["signCommand"] != "sh scripts/finish.sh %1" {
		t.Errorf("signCommand is %v", macos["signCommand"])
	}
	delete(macos, "signCommand")
	// The shipped app alone reads releases, once a public key is set there:
	// the test build has neither the key nor the address.
	if _, ok := test["updates"]; ok {
		t.Error("the test build is configured to update itself")
	}
	delete(shipped, "updates")
	// The shipped project alone has a resources folder, where the icon lies
	// without being copied into the app a second time.
	if got := shipped["resourcesExclude"]; !reflect.DeepEqual(got, []any{"AppIcon.icns"}) {
		t.Errorf("resourcesExclude is %v", got)
	}
	delete(shipped, "resourcesExclude")
	plist := func(c map[string]any) map[string]any {
		return c["macos"].(map[string]any)["infoPlist"].(map[string]any)
	}
	for _, want := range []struct {
		at      map[string]any
		key     string
		of, got any
	}{
		{shipped, "name", "Argus", "Argus test"},
		{shipped, "identifier", "io.github.noveliayuki.argus", "io.github.noveliayuki.argus.test"},
		{shipped, "slug", "argus", "argus-test"},
		{shipped, "main", nil, ".."},
		{plist(shipped), "LSUIElement", false, true},
	} {
		other := test
		if want.key == "LSUIElement" {
			other = plist(test)
		}
		if want.at[want.key] != want.of || other[want.key] != want.got {
			t.Errorf("%s is %v and %v, want %v and %v", want.key, want.at[want.key], other[want.key], want.of, want.got)
		}
		delete(want.at, want.key)
		delete(other, want.key)
	}
	if !reflect.DeepEqual(shipped, test) {
		t.Errorf("the two differ:\n%v\n%v", shipped, test)
	}
}
