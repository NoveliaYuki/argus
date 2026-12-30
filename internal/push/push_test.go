package push

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func collect(f *Files) (chan string, func()) {
	got := make(chan string, 16)
	stop := f.Start(func(ev string, v any) {
		if v != nil {
			panic("a stamp has no payload")
		}
		got <- ev
	})
	return got, stop
}

// A write to a file (or to a file of a folder) gives one stamp soon; writes
// that follow each other are merged by the settle time.
func TestFileAndFolderChangesGiveOneStamp(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "a.txt")
	must(t, os.WriteFile(file, []byte("1"), 0o644))
	sub := filepath.Join(dir, "notes")
	must(t, os.Mkdir(sub, 0o755))
	must(t, os.WriteFile(filepath.Join(sub, "n.md"), []byte("1"), 0o644))
	for _, path := range []string{file, sub} {
		got, stop := collect(&Files{Event: "memory", Paths: []string{path}})
		target := file
		if path == sub {
			target = filepath.Join(sub, "n.md")
		}
		for i := 0; i < 3; i++ {
			must(t, os.WriteFile(target, []byte{byte('a' + i)}, 0o644))
		}
		select {
		case ev := <-got:
			if ev != "memory" {
				t.Errorf("%s: %q, want a memory stamp", path, ev)
			}
		case <-time.After(10 * time.Second): // a hang guard; the delay is measured by make freshness
			t.Errorf("%s: no stamp", path)
		}
		select {
		case ev := <-got:
			t.Errorf("%s: a second stamp %q for one burst", path, ev)
		case <-time.After(100 * time.Millisecond):
		}
		stop()
		stop() // a second stop is harmless
	}
}

// Without file-change notices (a folder that does not exist yet) the files
// are looked at on a timer.
func TestPollingFallbackSeesAFileThatAppears(t *testing.T) {
	file := filepath.Join(t.TempDir(), "gone", "x.txt")
	got, stop := collect(&Files{Event: "usage", Paths: []string{file}, Poll: 20 * time.Millisecond})
	defer stop()
	must(t, os.MkdirAll(filepath.Dir(file), 0o755))
	must(t, os.WriteFile(file, []byte("x"), 0o644))
	select {
	case <-got:
	case <-time.After(2 * time.Second):
		t.Fatal("the new file was not noticed")
	}
}

// A reader changes attributes and makes the files a database has while it is
// open: none of that is a change. New content and a new name are.
func TestOnlyContentAndNamesCount(t *testing.T) {
	dir := t.TempDir()
	db := filepath.Join(dir, "x.db")
	must(t, os.WriteFile(db, []byte("rows"), 0o600))
	got, stop := collect(&Files{Event: "usage", Paths: []string{db, db + "-wal", db + "-shm"}})
	defer stop()
	must(t, os.Chmod(db, 0o600))
	_, err := os.ReadFile(db)
	must(t, err)
	must(t, os.WriteFile(db+"-wal", nil, 0o600))
	must(t, os.WriteFile(db+"-shm", []byte("index"), 0o600))
	time.Sleep(50 * time.Millisecond) // longer than the settle time
	must(t, os.Remove(db+"-wal"))
	must(t, os.Remove(db+"-shm"))
	select {
	case <-got:
		t.Fatal("a stamp for a read")
	case <-time.After(300 * time.Millisecond):
	}
	must(t, os.WriteFile(db+"-wal", []byte("a row"), 0o600))
	waitEvent(t, got)
	must(t, os.Remove(db+"-wal"))
	waitEvent(t, got)
}

// When the system's notices end, everything is polled from then on.
func TestLostNoticesLeadToPolling(t *testing.T) {
	root := t.TempDir()
	mk(t, root, "store/a.md")
	f := &Files{Event: "memory", Poll: 10 * time.Millisecond, Budget: NewBudget(100), Paths: []string{filepath.Join(root, "store")}}
	got := make(chan string, 64)
	w := f.newWatch(func(ev string, _ any) { got <- ev })
	stop := w.start()
	defer stop()
	if !f.Live() || f.Polling() {
		t.Skip("no file-change notices here")
	}
	// No notice comes any more, and the watch is told so.
	must(t, w.fw.Close())
	w.lose(errors.New("lost"))
	// Changed again and again: the first change may come before the polling.
	limit := time.After(time.Minute)
	for n := 0; ; n++ {
		must(t, os.WriteFile(filepath.Join(root, "store", "a.md"), bytes.Repeat([]byte("x"), n+2), 0o644))
		select {
		case <-got:
			if f.Live() || !f.Polling() {
				t.Errorf("live %v polling %v", f.Live(), f.Polling())
			}
			return
		case <-limit:
			t.Fatal("a change is not told after the notices ended")
		case <-time.After(500 * time.Millisecond):
		}
	}
}

// A change made between the end of the notices and the first poll is told.
func TestAChangeAsNoticesEndIsTold(t *testing.T) {
	root := t.TempDir()
	mk(t, root, "store/a.md")
	f := &Files{Event: "memory", Poll: time.Hour, Budget: NewBudget(100), Paths: []string{filepath.Join(root, "store")}}
	got := make(chan string, 64)
	w := f.newWatch(func(ev string, _ any) { got <- ev })
	stop := w.start()
	defer stop()
	if !f.Live() || f.Polling() {
		t.Skip("no file-change notices here")
	}
	must(t, w.fw.Close())
	must(t, os.WriteFile(filepath.Join(root, "store", "a.md"), []byte("changed"), 0o644))
	w.lose(errors.New("lost"))
	// No poll comes within the test: only the look taken as the notices end.
	select {
	case <-got:
	case <-time.After(time.Minute):
		t.Fatal("the change is not told")
	}
}
