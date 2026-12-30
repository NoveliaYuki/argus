package push

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// A folder made after the tree was listed and before its watch is open has
// no notice of its own to come: it is followed all the same.
func TestAFolderMadeWhileTheWatchOpensIsFollowed(t *testing.T) {
	root := t.TempDir()
	sub := filepath.Join(root, "sub")
	made := false
	got, stop := collect(&Files{Event: "memory", Poll: time.Hour, Source: func() []string {
		list := Tree(root)
		if !made {
			made = true
			must(t, os.Mkdir(sub, 0o755))
		}
		return list
	}})
	defer stop()
	time.Sleep(600 * time.Millisecond)
	for len(got) > 0 {
		<-got
	}
	must(t, os.WriteFile(filepath.Join(sub, "n.md"), []byte("1"), 0o644))
	stamped(t, got, "a note in the folder made while the watch opened")
}
