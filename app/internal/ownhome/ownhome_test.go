package ownhome

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The guard of the test build (hook_drive.go). The person's home here is a
// stand-in.
func TestThePersonsHomeIsRefused(t *testing.T) {
	root := t.TempDir()
	users := filepath.Join(root, "Users")
	person := filepath.Join(users, "someone")
	inside := filepath.Join(person, "project", "run")
	other := filepath.Join(root, "run")
	for _, dir := range []string{inside, other} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	link := filepath.Join(root, "link")
	if err := os.Symlink(person, link); err != nil {
		t.Fatal(err)
	}
	refused := []string{"", person, person + "/", person + "/project/..", link, users, root, "/",
		filepath.Join(root, "absent"), "relative"}
	// Another case is the same folder where the volume does not tell them apart.
	upper := filepath.Join(users, strings.ToUpper("someone"))
	if _, err := os.Stat(upper); err == nil {
		refused = append(refused, upper)
	}
	for _, home := range refused {
		if Check(home, home, person) == nil {
			t.Errorf("%q is accepted", home)
		}
		// The person's home is also known through a link.
		if Check(home, home, link) == nil {
			t.Errorf("%q is accepted beside a linked home", home)
		}
	}
	if Check(other, inside, person) == nil {
		t.Error("two different homes are accepted")
	}
	for _, home := range []string{inside, other} {
		if err := Check(home, home, person); err != nil {
			t.Errorf("%q is refused: %v", home, err)
		}
	}
}
