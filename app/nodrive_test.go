package main

import (
	"go/build/constraint"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

const driveDir = "drive"

// buildTag returns the file's //go:build expression, or nil.
func buildTag(t *testing.T, path string) constraint.Expr {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for line := range strings.SplitSeq(string(data), "\n") {
		if constraint.IsGoBuild(line) {
			e, err := constraint.Parse(line)
			if err != nil {
				t.Fatal(err)
			}
			return e
		}
	}
	return nil
}

// The code that drives a hidden window, and every private web view call with
// it, is in no build that ships.
func TestTheShippedBuildHoldsNoneOfTheDriveCode(t *testing.T) {
	checkDriveSourcesAreTagged(t)
	checkImportsOfDrive(t)
	checkNoNativeCodeShips(t)
	checkShippedPackages(t)
}

// Every source file in drive/ compiles only with the tag.
func checkDriveSourcesAreTagged(t *testing.T) {
	t.Helper()
	var sources int
	entries, err := os.ReadDir(driveDir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		switch filepath.Ext(e.Name()) {
		case ".go", ".m", ".h", ".c":
			sources++
			tag := buildTag(t, filepath.Join(driveDir, e.Name()))
			if tag == nil || tag.String() != "drive" {
				t.Errorf("drive/%s is not behind the drive tag", e.Name())
			}
		}
	}
	if sources < 3 {
		t.Fatalf("only %d sources in drive/", sources)
	}
}

// Nothing outside drive/ imports it without the tag.
func checkImportsOfDrive(t *testing.T) {
	t.Helper()
	files, _ := filepath.Glob("*.go")
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		data, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(data), `"agentmonitor/app/drive"`) {
			if tag := buildTag(t, f); tag == nil || tag.String() != "drive" {
				t.Errorf("%s imports drive without the drive tag", f)
			}
		}
	}
}

// Native code is only in drive/: what ships is Go and uses MyGo's own calls.
func checkNoNativeCodeShips(t *testing.T) {
	t.Helper()
	private := regexp.MustCompile(`NSSelectorFromString|objc_msgSend|performSelector|dlsym|@selector\(_|ebitengine/purego`)
	err := filepath.WalkDir(".", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if path != "." && (path == driveDir || strings.HasPrefix(d.Name(), ".")) {
				return filepath.SkipDir
			}
			return nil
		}
		ext := filepath.Ext(path)
		if ext != ".go" && ext != ".m" && ext != ".h" && ext != ".c" || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		return checkShippedSource(t, path, private)
	})
	if err != nil {
		t.Fatal(err)
	}
}

// checkShippedSource fails for native code or a private call in one file.
func checkShippedSource(t *testing.T, path string, private *regexp.Regexp) error {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if filepath.Ext(path) != ".go" || strings.Contains(string(data), `import "C"`) {
		t.Errorf("%s: native code outside drive/", path)
	}
	if call := private.Find(data); call != nil {
		t.Errorf("%s: %s in code that ships", path, call)
	}
	return nil
}

// The packages of the shipped build do not include drive, nor what only the
// test build uses.
func checkShippedPackages(t *testing.T) {
	t.Helper()
	for _, pkg := range linked(t, "CGO_ENABLED=0") {
		for _, only := range []string{"drive", "internal/openfiles", "internal/ownhome"} {
			if pkg == "agentmonitor/app/"+only || strings.HasPrefix(pkg, "agentmonitor/app/"+only+"/") {
				t.Errorf("the shipped build holds %s", pkg)
			}
		}
	}
}

// linked is every package a build of the app holds.
func linked(t *testing.T, env string) []string {
	t.Helper()
	list := exec.Command("go", "list", "-deps", ".")
	list.Env = append(os.Environ(), env)
	out, err := list.Output()
	if err != nil {
		t.Fatalf("go list: %v", err)
	}
	return strings.Fields(string(out))
}
