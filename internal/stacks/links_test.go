package stacks

import (
	"context"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A repository may hold links: the .env the server writes goes through none.

const linkCompose = `services:
  web:
    image: invented/web
    environment:
      - MODE=${MODE:-fast}
`

// outside makes a file that is no part of any clone.
func outside(t *testing.T) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "outside.txt")
	must(t, os.WriteFile(p, []byte("keep me\n"), 0o644))
	return p
}

func untouched(t *testing.T, p string) {
	t.Helper()
	b, err := os.ReadFile(p)
	must(t, err)
	fi, err := os.Stat(p)
	must(t, err)
	if string(b) != "keep me\n" || fi.Mode().Perm() != 0o644 {
		t.Errorf("the file outside the clone was changed: mode %v, %q", fi.Mode().Perm(), b)
	}
}

// runMode asks to build the compose file with one variable set.
func runMode(e *env, name, compose string) (int, map[string]any) {
	e.t.Helper()
	return e.post("/api/stacks/"+name+"/run", RunRequest{Project: "shop", Compose: compose, Vars: map[string]string{"MODE": "slow"}})
}

// checkWritten runs a build and checks that .env is a file of its own, 0600.
func checkWritten(e *env, name, compose, envPath string) {
	t := e.t
	t.Helper()
	code, out := runMode(e, name, compose)
	if code != 200 {
		t.Fatalf("run: %d %v", code, out)
	}
	if _, ok, text := e.wait(out["op"].(string)); !ok {
		t.Fatalf("build failed: %s", text)
	}
	fi, err := os.Lstat(envPath)
	must(t, err)
	if !fi.Mode().IsRegular() || fi.Mode().Perm() != 0o600 {
		t.Errorf(".env is %v", fi.Mode())
	}
	if b, err := os.ReadFile(envPath); err != nil || !strings.Contains(string(b), "MODE='slow'") {
		t.Errorf(".env: %v %q", err, b)
	}
}

// checkRefused runs a build and checks that nothing is built or written.
func checkRefused(e *env, name, compose string) {
	t := e.t
	t.Helper()
	before := e.calls()
	code, out := runMode(e, name, compose)
	if code != 400 {
		if op, ok := out["op"].(string); ok {
			e.wait(op)
		}
		t.Errorf("a .env that is a link was not refused: %d %v", code, out)
		return
	}
	if e.calls() != before {
		t.Errorf("a refused request ran something: %s", e.calls())
	}
}

func TestEnvTemporaryFileIsNoLink(t *testing.T) {
	e := newEnv(t)
	e.repo("acme-shop", map[string]string{"compose.yaml": linkCompose})
	name := e.add("https://github.com/acme/shop")
	target := outside(t)
	dir := filepath.Join(e.dir, name)
	must(t, os.Symlink(target, filepath.Join(dir, ".env.tmp")))
	checkWritten(e, name, "compose.yaml", filepath.Join(dir, ".env"))
	untouched(t, target)
}

func TestEnvThatIsALinkIsRefused(t *testing.T) {
	e := newEnv(t)
	e.repo("acme-shop", map[string]string{"compose.yaml": linkCompose})
	name := e.add("https://github.com/acme/shop")
	target := outside(t)
	link := filepath.Join(e.dir, name, ".env")
	must(t, os.Symlink(target, link))
	checkRefused(e, name, "compose.yaml")
	untouched(t, target)
	if fi, err := os.Lstat(link); err != nil || fi.Mode()&os.ModeSymlink == 0 {
		t.Errorf("the repository's link was moved or replaced: %v", err)
	}
}

const portsCompose = `services:
  web:
    image: invented/web
    ports: ["8081:80"]
    environment:
      - MODE=${MODE:-fast}
`

// onDisk is every file of the stacks folder: its mode, time and content.
func onDisk(e *env) map[string]string {
	t := e.t
	t.Helper()
	out := map[string]string{}
	must(t, filepath.WalkDir(e.dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		fi, err := d.Info()
		if err != nil {
			return err
		}
		b, err := os.ReadFile(p)
		out[p] = fmt.Sprintf("%v %d %s", fi.Mode(), fi.ModTime().UnixNano(), b)
		return err
	}))
	return out
}

// A build refused because another action runs changes no file: not the saved
// stack, the override, the generated compose file or the .env.
func TestARefusedBuildChangesNothingOnDisk(t *testing.T) {
	for what, c := range map[string]struct {
		files         map[string]string
		first, second RunRequest
		written       []string
	}{
		"a compose file": {
			map[string]string{"compose.yaml": portsCompose},
			RunRequest{Project: "shop", Compose: "compose.yaml", Vars: map[string]string{"MODE": "slow"},
				Ports: []PortChange{{Service: "web", Port: "80/tcp", Host: 9090}}},
			RunRequest{Project: "other", Compose: "compose.yaml", Vars: map[string]string{"MODE": "other"}},
			[]string{"acme-shop.stack.json", "acme-shop.override.yaml", "acme-shop/.env"},
		},
		"a Dockerfile": {
			map[string]string{"Dockerfile": "FROM invented\nEXPOSE 80\n"},
			RunRequest{Project: "shop", Dockerfile: true, Port: 8081},
			RunRequest{Project: "other", Dockerfile: true, Port: 9090},
			[]string{"acme-shop.stack.json", "acme-shop.generated.yaml"},
		},
	} {
		e := newEnv(t)
		e.repo("acme-shop", c.files)
		name := e.add("https://github.com/acme/shop")
		code, out := e.post("/api/stacks/"+name+"/run", c.first)
		if code != 200 {
			t.Fatalf("%s: first run: %d %v", what, code, out)
		}
		e.wait(out["op"].(string))
		release := make(chan struct{})
		busy, err := e.svc.start(name, "update", time.Minute, nil, func(context.Context, *op) error {
			<-release
			return nil
		})
		must(t, err)
		before := onDisk(e)
		for _, f := range c.written {
			if before[filepath.Join(e.dir, f)] == "" {
				t.Fatalf("%s: the first run wrote no %s", what, f)
			}
		}
		if code, out := e.post("/api/stacks/"+name+"/run", c.second); code != 409 {
			t.Errorf("%s: run beside another action: %d %v", what, code, out)
		}
		if after := onDisk(e); !maps.Equal(before, after) {
			t.Errorf("%s: the refused request changed files:\n%v\nwere\n%v", what, after, before)
		}
		close(release)
		e.wait(busy.id)
	}
}

// The compose file's folder itself must be inside the clone.
func TestEnvFolderOutsideTheClone(t *testing.T) {
	clone, away := t.TempDir(), t.TempDir()
	must(t, os.Symlink(away, filepath.Join(clone, "sub")))
	if err := writeEnv(clone, "sub", envMarker+"\n"); err == nil {
		t.Error("a folder that is a link out of the clone was written into")
	}
	if left, err := os.ReadDir(away); err != nil || len(left) != 0 {
		t.Errorf("outside the clone: %v %v", err, left)
	}
}

// A .env of the repository's own is kept under another name, once.
func TestAForeignEnvIsKept(t *testing.T) {
	clone := t.TempDir()
	p := filepath.Join(clone, ".env")
	must(t, os.WriteFile(p, []byte("OWN=1\n"), 0o644))
	for range 2 {
		must(t, writeEnv(clone, ".", envMarker+"\n"))
	}
	if b, err := os.ReadFile(p + ".before-agent-monitor"); err != nil || string(b) != "OWN=1\n" {
		t.Errorf("the repository's .env: %v %q", err, b)
	}
	if left, err := os.ReadDir(clone); err != nil || len(left) != 2 {
		t.Errorf("files left: %v %v", err, left)
	}
}

// The clone is git's, with the server's own arguments and environment; only
// the protocol is widened, so that it can read a repository on this disk.
func TestAClonedRepositoryWithLinks(t *testing.T) {
	realGit, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git is not installed")
	}
	e := newEnv(t)
	target := outside(t)
	src := t.TempDir()
	must(t, os.Mkdir(filepath.Join(src, "sub"), 0o755))
	for _, f := range []string{"compose.yaml", filepath.Join("sub", "compose.yaml")} {
		must(t, os.WriteFile(filepath.Join(src, f), []byte(linkCompose), 0o644))
	}
	must(t, os.Symlink(target, filepath.Join(src, ".env.tmp")))
	must(t, os.Symlink(target, filepath.Join(src, "sub", ".env")))
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	for _, args := range [][]string{
		{"init", "-q"},
		{"add", "-A"},
		{"-c", "user.name=Invented", "-c", "user.email=invented@example.test", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "links"},
	} {
		cmd := exec.Command(realGit, args...)
		cmd.Dir = src
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	wrap := filepath.Join(t.TempDir(), "git")
	must(t, os.WriteFile(wrap, []byte("#!/bin/sh\nGIT_ALLOW_PROTOCOL=file exec \""+realGit+"\" \"$@\"\n"), 0o755))
	e.svc.opts.Git = wrap
	must(t, os.MkdirAll(e.dir, 0o700))
	dir := filepath.Join(e.dir, "acme-shop")
	o, err := e.svc.clone(addition{name: "acme-shop", repo: "shop", url: "file://" + src}, dir)
	must(t, err)
	if _, ok, text := e.wait(o.id); !ok {
		t.Fatalf("clone failed: %s", text)
	}
	for _, l := range []string{".env.tmp", filepath.Join("sub", ".env")} {
		if fi, err := os.Lstat(filepath.Join(dir, l)); err != nil || fi.Mode()&os.ModeSymlink == 0 {
			t.Fatalf("the clone does not hold the link %s: %v", l, err)
		}
	}
	checkRefused(e, "acme-shop", "sub/compose.yaml")
	untouched(t, target)
	checkWritten(e, "acme-shop", "compose.yaml", filepath.Join(dir, ".env"))
	untouched(t, target)
}
