package push

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"agentmonitor/internal/filewatch"
)

type logged struct {
	mu   sync.Mutex
	list []string
}

func (l *logged) add(s string) { l.mu.Lock(); l.list = append(l.list, s); l.mu.Unlock() }
func (l *logged) all() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]string(nil), l.list...)
}

// capture routes the notices of the package into the returned list.
func capture(t *testing.T) *logged {
	t.Helper()
	l := &logged{}
	warned.Clear()
	SetLog(l.add)
	t.Cleanup(func() { SetLog(nil); warned.Clear() })
	return l
}

func manyFiles(t *testing.T, n int) (string, []string) {
	t.Helper()
	dir := t.TempDir()
	var names []string
	for i := 0; i < n; i++ {
		name := fmt.Sprintf("f%03d.md", i)
		if err := os.WriteFile(filepath.Join(dir, name), []byte("0"), 0o644); err != nil {
			t.Fatal(err)
		}
		names = append(names, name)
	}
	return dir, names
}

func TestBudgetSplitKeepsWhatFitsInOrder(t *testing.T) {
	b := NewBudget(10)
	names := make([]string, 30)
	for i := range names {
		names[i] = fmt.Sprintf("n%02d", i)
	}
	kept, rest, taken := b.split([]filewatch.Folder{{Dir: "/a", Names: names}, {Dir: "/b", Names: []string{"x"}}})
	if taken != 10 || b.Used() != 10 {
		t.Fatalf("taken %d, used %d, want 10", taken, b.Used())
	}
	if len(kept) != 1 || len(kept[0].Names) != 9 || kept[0].Names[0] != "n00" {
		t.Errorf("kept %+v", kept)
	}
	if len(rest) != 2 || len(rest[0].Names) != 21 || rest[0].Names[0] != "n09" || rest[1].Dir != "/b" {
		t.Errorf("rest %+v", rest)
	}
	b.give(taken)
	if b.Used() != 0 {
		t.Errorf("used %d after give", b.Used())
	}
}

// A folder with no room for a single file is not followed at all, and a budget
// of nothing grants nothing.
func TestBudgetWithNoRoom(t *testing.T) {
	b := NewBudget(1)
	kept, rest, taken := b.split([]filewatch.Folder{{Dir: "/a", Names: []string{"x", "y"}}})
	if len(kept) != 0 || len(rest) != 1 || taken != 0 || b.Used() != 0 {
		t.Errorf("limit 1: kept %v rest %v taken %d used %d", kept, rest, taken, b.Used())
	}
	b = NewBudget(0)
	if got := b.take(5); got != 0 {
		t.Errorf("a zero budget granted %d", got)
	}
}

// With more files than descriptors, the budget is never exceeded, the limit
// is logged once (however many watches meet it), the files that fit give
// events at once, and the rest are polled.
func TestFilesOverBudgetArePolledAndLoggedOnce(t *testing.T) {
	l := capture(t)
	dir, names := manyFiles(t, 20)
	b := NewBudget(6)
	a := &Files{Event: "memory", Paths: []string{dir}, Budget: b, Poll: 20 * time.Millisecond}
	c := &Files{Event: "usage", Paths: []string{dir}, Budget: b, Poll: 20 * time.Millisecond}
	gotA, stopA := collect(a)
	gotC, stopC := collect(c)
	if b.Used() > 6 {
		t.Fatalf("%d descriptors held, limit 6", b.Used())
	}
	if a.Live() || c.Live() {
		t.Error("Live is true while some files are only polled")
	}
	msgs := l.all()
	if len(msgs) != 1 || !strings.Contains(msgs[0], "limit") {
		t.Fatalf("notices %q, want the limit logged once", msgs)
	}
	// The second watch got nothing from the budget: all of it is polled, and
	// a change of any file still gives its event.
	for _, name := range []string{names[0], names[len(names)-1]} {
		must(t, os.WriteFile(filepath.Join(dir, name), []byte("changed "+name), 0o644))
		waitEvent(t, gotA)
		waitEvent(t, gotC)
	}
	stopA()
	stopC()
	if b.Used() != 0 {
		t.Errorf("%d descriptors held after stop", b.Used())
	}
}

// A folder list that shrinks or grows opens the watch again without leaking
// descriptors.
func TestReopenReturnsDescriptors(t *testing.T) {
	capture(t)
	dir, _ := manyFiles(t, 3)
	idx := filepath.Join(t.TempDir(), "index")
	must(t, os.WriteFile(idx, []byte("0"), 0o644))
	b := NewBudget(50)
	f := &Files{Event: "memory", Budget: b, Source: func() []string { return append([]string{idx}, noteFolders(dir)...) }}
	got, stop := collect(f)
	defer stop()
	if b.Used() != 6 {
		t.Fatalf("used %d, want 6 (two folders, four files)", b.Used())
	}
	must(t, os.WriteFile(filepath.Join(dir, "f999.md"), []byte("new"), 0o644))
	must(t, os.WriteFile(idx, []byte("1"), 0o644))
	waitEvent(t, got)
	if b.Used() != 7 {
		t.Errorf("used %d after a note came, want 7", b.Used())
	}
	stop()
	if b.Used() != 0 {
		t.Errorf("used %d after stop", b.Used())
	}
}

// A folder over the per-folder bound is logged once, and no file is dropped.
func TestFolderOverTheFileBoundIsLogged(t *testing.T) {
	l := capture(t)
	dir, _ := manyFiles(t, maxFiles+5)
	for i := 0; i < 2; i++ {
		fs := listFolders([]string{dir})
		kept, rest := newest(fs)
		if len(kept) != 1 || len(kept[0].Names) != maxFiles || len(rest) != 1 || len(rest[0].Names) != 5 {
			t.Fatalf("kept %d, rest %d", len(kept), len(rest))
		}
	}
	if msgs := l.all(); len(msgs) != 1 || !strings.Contains(msgs[0], "more than 300") {
		t.Errorf("notices %q", msgs)
	}
}

// The databases are followed before the whole folders, and a whole folder
// that does not fit is still followed as a folder.
func TestNamedFilesComeBeforeWholeFolders(t *testing.T) {
	b := NewBudget(5)
	kept, _, _ := b.split([]filewatch.Folder{{Dir: "/a", Names: []string{"1", "2", "3", "4"}, All: true}, {Dir: "/b", Names: []string{"db", "db-wal", "db-shm"}}})
	if len(kept) != 2 || kept[0].Dir != "/b" || len(kept[0].Names) != 3 || kept[1].Dir != "/a" || !kept[1].All || len(kept[1].Names) != 0 {
		t.Fatalf("kept %+v", kept)
	}
}

func TestNoLogFunctionDropsNotices(t *testing.T) {
	warned.Clear()
	SetLog(nil)
	warnOnce("x", "nobody listens %d", 1) // must not panic
	SetLog(func(string) {})
	SetLog(nil)
	warned.Clear()
}
