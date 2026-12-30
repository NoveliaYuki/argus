package push

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func stamped(t *testing.T, got chan string, what string) {
	t.Helper()
	select {
	case <-got:
	case <-time.After(3 * time.Second):
		t.Errorf("no stamp for %s", what)
	}
	for {
		select {
		case <-got:
		case <-time.After(150 * time.Millisecond):
			return
		}
	}
}

// A new file of a followed folder is seen by itself, in an empty folder too,
// with file-change notices and by polling.
func TestANewFileOfAFollowedFolderIsSeen(t *testing.T) {
	for _, c := range []struct {
		name   string
		budget int
		poll   time.Duration
	}{{"notices", 100, time.Hour}, {"polling", 0, 20 * time.Millisecond}} {
		dir := t.TempDir()
		got, stop := collect(&Files{Event: "usage", Paths: []string{dir}, Budget: NewBudget(c.budget), Poll: c.poll})
		for _, f := range []string{"a", "b"} {
			must(t, os.WriteFile(filepath.Join(dir, f), []byte("1"), 0o644))
			stamped(t, got, c.name+": the new file "+f)
		}
		must(t, os.WriteFile(filepath.Join(dir, "a"), []byte("22"), 0o644))
		stamped(t, got, c.name+": a write to a file that came later")
		stop()
	}
}

// A note that comes without any other change is seen, also in a new folder of
// the store.
func TestANewNoteAloneIsSeen(t *testing.T) {
	home := t.TempDir()
	store := filepath.Join(home, "memory", "store")
	must(t, os.MkdirAll(store, 0o755))
	got, stop := collect(&Files{Event: "memory", Source: func() []string { return HomePaths(home, "memory") }, Budget: NewBudget(100), Poll: time.Hour})
	defer stop()
	must(t, os.WriteFile(filepath.Join(store, "n.md"), []byte("1"), 0o644))
	stamped(t, got, "a new note")
	must(t, os.Mkdir(filepath.Join(store, "topics"), 0o755))
	stamped(t, got, "a new folder of notes")
	must(t, os.WriteFile(filepath.Join(store, "topics", "m.md"), []byte("1"), 0o644))
	stamped(t, got, "a note in the new folder")
}

// Past the limit of one folder no file is dropped: the newest are followed and
// the others are looked at.
func TestEveryFileOfAFullFolderIsCovered(t *testing.T) {
	dir := t.TempDir()
	old := time.Now().Add(-time.Hour)
	for i := 0; i < maxFiles+5; i++ {
		p := filepath.Join(dir, fmt.Sprintf("f%04d", i))
		must(t, os.WriteFile(p, []byte("1"), 0o644))
		at := old.Add(time.Duration(i) * time.Second)
		must(t, os.Chtimes(p, at, at))
	}
	got, stop := collect(&Files{Event: "usage", Paths: []string{dir}, Budget: NewBudget(1000), Poll: 20 * time.Millisecond})
	defer stop()
	for _, i := range []int{0, maxFiles + 4} {
		must(t, os.WriteFile(filepath.Join(dir, fmt.Sprintf("f%04d", i)), []byte("22"), 0o644))
		stamped(t, got, fmt.Sprintf("file %d", i))
	}
}

// Hidden files of a folder (locks, the temporary files of a write) are read by
// nobody: they raise nothing, and the file that takes a name by rename does.
func TestHiddenFilesOfAFolderAreNotFollowed(t *testing.T) {
	dir := t.TempDir()
	must(t, os.WriteFile(filepath.Join(dir, "a.md"), []byte("1"), 0o644))
	must(t, os.WriteFile(filepath.Join(dir, ".a.lock"), nil, 0o644))
	if fs := listFolders([]string{dir}); len(fs) != 1 || len(fs[0].Names) != 1 {
		t.Errorf("followed %+v, want a.md alone", fs)
	}
	got, stop := collect(&Files{Event: "pipeline", Paths: []string{dir}, Budget: NewBudget(100), Poll: time.Hour})
	defer stop()
	must(t, os.WriteFile(filepath.Join(dir, ".b.lock"), nil, 0o644))
	must(t, os.WriteFile(filepath.Join(dir, ".a.lock"), []byte("held"), 0o644))
	tmp := filepath.Join(dir, ".a.md.tmp")
	must(t, os.WriteFile(tmp, []byte("22"), 0o644))
	select {
	case <-got:
		t.Fatal("a stamp for a hidden file")
	case <-time.After(200 * time.Millisecond):
	}
	must(t, os.Rename(tmp, filepath.Join(dir, "a.md")))
	stamped(t, got, "the file renamed into place")
}

// A folder of thousands of files is followed by the folder itself: no fallback
// is needed, few descriptors are held, and a write by rename of any file (the
// oldest too) is seen at once.
func TestAFolderOfThousandsNeedsNoFallback(t *testing.T) {
	dir := t.TempDir()
	old := time.Now().Add(-time.Hour)
	for i := 0; i < 2000; i++ {
		p := filepath.Join(dir, fmt.Sprintf("T-%04d.md", i))
		must(t, os.WriteFile(p, []byte("1"), 0o644))
		at := old.Add(time.Duration(i) * time.Second)
		must(t, os.Chtimes(p, at, at))
	}
	b := NewBudget(MaxDescriptors)
	f := &Files{Event: "pipeline", Paths: []string{dir}, Replaced: []string{dir}, Budget: b, Poll: time.Hour}
	got, stop := collect(f)
	defer stop()
	if !f.Live() {
		t.Error("not live: the caller would start its own timer")
	}
	if f.Polling() {
		t.Error("a timer runs beside the watch")
	}
	if b.Used() > maxFiles+1 {
		t.Errorf("%d descriptors held", b.Used())
	}
	tmp := filepath.Join(dir, ".T-0000.md.tmp")
	must(t, os.WriteFile(tmp, []byte("22"), 0o644))
	start := time.Now()
	must(t, os.Rename(tmp, filepath.Join(dir, "T-0000.md")))
	waitEvent(t, got)
	t.Logf("the oldest of 2000 files: stamp after %v", time.Since(start))
}
