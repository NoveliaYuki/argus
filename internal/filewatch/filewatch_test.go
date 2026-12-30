package filewatch

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"testing"
	"time"
)

// recorder collects what a watch reports.
type recorder struct {
	mu    sync.Mutex
	names []string
	lost  []error
	ch    chan string
}

func newRecorder() *recorder { return &recorder{ch: make(chan string, 1024)} }

func (r *recorder) changed(name string) {
	r.mu.Lock()
	r.names = append(r.names, name)
	r.mu.Unlock()
	select {
	case r.ch <- name:
	default:
	}
}

func (r *recorder) lostFn(err error) {
	r.mu.Lock()
	r.lost = append(r.lost, err)
	r.mu.Unlock()
	select {
	case r.ch <- "(lost)":
	default:
	}
}

func (r *recorder) count() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.names)
}

func (r *recorder) expect(t *testing.T, name, what string) {
	t.Helper()
	deadline := time.After(3 * time.Second)
	for {
		select {
		case got := <-r.ch:
			if got == name {
				return
			}
		case <-deadline:
			t.Fatalf("%s: %q was not reported", what, name)
		}
	}
}

// quiet makes sure nothing is reported for a while.
func (r *recorder) quiet(t *testing.T, what string) {
	t.Helper()
	select {
	case got := <-r.ch:
		t.Fatalf("%s: %q was reported", what, got)
	case <-time.After(150 * time.Millisecond):
	}
}

// drain forgets what was reported so far (one write may be reported more
// than once).
func (r *recorder) drain() {
	time.Sleep(30 * time.Millisecond)
	for {
		select {
		case <-r.ch:
		default:
			return
		}
	}
}

func openOrSkip(t *testing.T, dir string, names []string, r *recorder) *Watch {
	t.Helper()
	w, err := Open(dir, names, r.changed, r.lostFn)
	if errors.Is(err, ErrUnsupported) {
		t.Skipf("no file-change notifications on %s", runtime.GOOS)
	}
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Close() })
	return w
}

func write(t *testing.T, path, data string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}
}

func appendTo(t *testing.T, path, data string) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	if _, err := f.WriteString(data); err != nil {
		t.Fatal(err)
	}
}

func TestReportsWritesTimesAndNewFiles(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, "data.db"), "x")
	write(t, filepath.Join(dir, "data.db-wal"), "x")
	write(t, filepath.Join(dir, "other.db"), "x")
	r := newRecorder()
	openOrSkip(t, dir, []string{"data.db", "data.db-wal", "late.db"}, r)
	r.quiet(t, "nothing written yet")

	appendTo(t, filepath.Join(dir, "data.db-wal"), "y")
	r.expect(t, "data.db-wal", "a write")
	r.drain()
	later := time.Now().Add(time.Hour)
	if err := os.Chtimes(filepath.Join(dir, "data.db"), later, later); err != nil {
		t.Fatal(err)
	}
	r.expect(t, "data.db", "a change of times alone")
	r.drain()
	write(t, filepath.Join(dir, "late.db"), "new")
	r.expect(t, "late.db", "a file created after the start")
	r.drain()
	appendTo(t, filepath.Join(dir, "late.db"), "more")
	r.expect(t, "late.db", "a write to the file created after the start")
	r.drain()
	appendTo(t, filepath.Join(dir, "other.db"), "y")
	write(t, filepath.Join(dir, "unrelated"), "y")
	r.quiet(t, "other files changed")
}

func TestFollowsReplacedFiles(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "data.db-wal")
	write(t, path, "first")
	r := newRecorder()
	openOrSkip(t, dir, []string{"data.db-wal"}, r)

	// Another file renamed over it (an atomic replace).
	tmp := filepath.Join(dir, "data.db-wal.tmp")
	write(t, tmp, "second")
	if err := os.Rename(tmp, path); err != nil {
		t.Fatal(err)
	}
	r.expect(t, "data.db-wal", "a file renamed over it")
	r.drain()
	appendTo(t, path, "more")
	r.expect(t, "data.db-wal", "a write to the file that replaced it")
	r.drain()

	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	r.expect(t, "data.db-wal", "the deletion")
	r.drain()
	write(t, path, "third")
	r.expect(t, "data.db-wal", "the new file")
	r.drain()
	appendTo(t, path, "more")
	r.expect(t, "data.db-wal", "a write to the new file")
	r.drain()
	// And once more, so a second replacement is followed too.
	write(t, tmp, "fourth")
	if err := os.Rename(tmp, path); err != nil {
		t.Fatal(err)
	}
	r.expect(t, "data.db-wal", "a second replacement")
	r.drain()
	appendTo(t, path, "more")
	r.expect(t, "data.db-wal", "a write after the second replacement")
}

func TestNeverFollowsALink(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(t.TempDir(), "elsewhere.db")
	write(t, target, "x")
	if err := os.Symlink(target, filepath.Join(dir, "data.db")); err != nil {
		t.Skipf("no symbolic links here: %v", err)
	}
	r := newRecorder()
	openOrSkip(t, dir, []string{"data.db"}, r)
	appendTo(t, target, "y")
	r.quiet(t, "the file a link points to changed")
}

// openFDs counts the process's open descriptors where the system lists
// them.
func openFDs(t *testing.T) int {
	t.Helper()
	for _, d := range []string{"/proc/self/fd", "/dev/fd"} {
		if ents, err := os.ReadDir(d); err == nil {
			return len(ents)
		}
	}
	return -1
}

func TestCloseReleasesEverything(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, "data.db"), "x")
	write(t, filepath.Join(dir, "data.db-wal"), "x")
	before, fds := Active(), openFDs(t)
	r := newRecorder()
	w := openOrSkip(t, dir, []string{"data.db", "data.db-wal"}, r)
	if Active() != before+1 {
		t.Fatalf("Active() = %d with one watch open, want %d", Active(), before+1)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	_ = w.Close() // a second Close is harmless
	if Active() != before {
		t.Errorf("Active() = %d after Close, want %d", Active(), before)
	}
	if fds >= 0 {
		if now := openFDs(t); now != fds {
			t.Errorf("%d descriptors open after Close, %d before Open", now, fds)
		}
	}
	appendTo(t, filepath.Join(dir, "data.db"), "y")
	time.Sleep(100 * time.Millisecond)
	if n := r.count(); n != 0 {
		t.Errorf("%d reports after Close", n)
	}
}

func TestLostWhenTheFolderGoes(t *testing.T) {
	parent := t.TempDir()
	dir := filepath.Join(parent, "data")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(dir, "data.db"), "x")
	before := Active()
	r := newRecorder()
	w := openOrSkip(t, dir, []string{"data.db"}, r)
	if err := os.Rename(dir, filepath.Join(parent, "moved")); err != nil {
		t.Fatal(err)
	}
	r.expect(t, "(lost)", "the folder moved away")
	deadline := time.Now().Add(3 * time.Second)
	for Active() != before && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if Active() != before {
		t.Errorf("the lost watch still counts as open")
	}
	if err := w.Close(); err != nil {
		t.Errorf("Close after lost: %v", err)
	}
}

func TestOpenRefuses(t *testing.T) {
	dir := t.TempDir()
	for _, names := range [][]string{{"../data.db"}, {"sub/data.db"}, {""}, {".."}} {
		if w, err := Open(dir, names, nil, nil); err == nil {
			_ = w.Close()
			t.Errorf("Open accepted %q", names)
		}
	}
	if w, err := Open("", []string{"data.db"}, nil, nil); err == nil {
		_ = w.Close()
		t.Error("Open accepted no folder")
	}
	if w, err := Open(filepath.Join(dir, "missing"), []string{"data.db"}, nil, nil); err == nil {
		_ = w.Close()
		t.Error("Open accepted a missing folder")
	}
	if Active() != 0 {
		t.Errorf("Active() = %d after refused opens", Active())
	}
}
