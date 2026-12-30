//go:build !windows

package push

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// A followed file that is a link: a write to its target is seen, and so is the
// link pointed elsewhere and a write to that one.
func TestALinkIsFollowedToItsTarget(t *testing.T) {
	dir, away := t.TempDir(), t.TempDir()
	one, two := filepath.Join(away, "one"), filepath.Join(away, "two")
	must(t, os.WriteFile(one, []byte("1"), 0o644))
	must(t, os.WriteFile(two, []byte("22"), 0o644))
	link := filepath.Join(dir, "linked")
	if err := os.Symlink(one, link); err != nil {
		t.Fatal(err)
	}
	got, stop := collect(&Files{Event: "system", Paths: []string{link}})
	defer stop()
	await := func(what string) {
		t.Helper()
		select {
		case <-got:
		case <-time.After(2 * time.Second):
			t.Fatal("no event after " + what)
		}
		time.Sleep(Floor)
	}
	must(t, os.WriteFile(one, []byte("changed"), 0o644))
	await("a write to the target")
	next := filepath.Join(dir, ".next")
	must(t, os.Symlink(two, next))
	if err := os.Rename(next, link); err != nil {
		t.Fatal(err)
	}
	await("the link pointed elsewhere")
	must(t, os.WriteFile(two, []byte("changed again"), 0o644))
	await("a write to the new target")
}
