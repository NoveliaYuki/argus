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

// OpenFolders: one watch for several folders (the bots' folders, Orca's
// data folder and its profiles).

type dirRecorder struct {
	mu   sync.Mutex
	ch   chan [2]string
	lost []error
}

func newDirRecorder() *dirRecorder { return &dirRecorder{ch: make(chan [2]string, 1024)} }

func (r *dirRecorder) changed(dir, name string) {
	select {
	case r.ch <- [2]string{dir, name}:
	default:
	}
}

func (r *dirRecorder) lostFn(err error) {
	r.mu.Lock()
	r.lost = append(r.lost, err)
	r.mu.Unlock()
}

func (r *dirRecorder) expect(t *testing.T, dir, name, what string) {
	t.Helper()
	deadline := time.After(3 * time.Second)
	for {
		select {
		case got := <-r.ch:
			if got == [2]string{dir, name} {
				return
			}
		case <-deadline:
			t.Fatalf("%s: %q in %q was not reported", what, name, dir)
		}
	}
}

func (r *dirRecorder) drain() {
	time.Sleep(30 * time.Millisecond)
	for {
		select {
		case <-r.ch:
		default:
			return
		}
	}
}

func openFoldersOrSkip(t *testing.T, folders []Folder, r *dirRecorder) *Watch {
	t.Helper()
	w, err := OpenFolders(folders, r.changed, r.lostFn)
	if errors.Is(err, ErrUnsupported) {
		t.Skipf("no file-change notifications on %s", runtime.GOOS)
	}
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Close() })
	return w
}

func TestOpenFoldersFollowsSeveralFolders(t *testing.T) {
	root := t.TempDir()
	a, b := filepath.Join(root, "a"), filepath.Join(root, "b")
	missing := filepath.Join(root, "missing")
	for _, d := range []string{a, b} {
		if err := os.Mkdir(d, 0o700); err != nil {
			t.Fatal(err)
		}
		write(t, filepath.Join(d, "digest.md"), "x")
	}
	before := Active()
	r := newDirRecorder()
	w := openFoldersOrSkip(t, []Folder{{Dir: a, Names: []string{"digest.md", "tasks.md"}}, {Dir: b, Names: []string{"digest.md"}}, {Dir: missing, Names: []string{"digest.md"}}}, r)
	if Active() != before+1 {
		t.Errorf("Active() = %d, want one watch for all folders", Active()-before)
	}
	if sk := w.Skipped(); len(sk) != 1 || sk[missing] == nil {
		t.Errorf("Skipped() = %v, want only the missing folder", sk)
	}
	appendTo(t, filepath.Join(a, "digest.md"), "y")
	r.expect(t, a, "digest.md", "a write in the first folder")
	appendTo(t, filepath.Join(b, "digest.md"), "y")
	r.expect(t, b, "digest.md", "a write in the second folder")
	write(t, filepath.Join(a, "tasks.md"), "new")
	r.expect(t, a, "tasks.md", "a file created later")
	r.drain()
	write(t, filepath.Join(b, "other.md"), "not followed")
	select {
	case got := <-r.ch:
		if got[1] != "" && got[1] != "digest.md" {
			t.Errorf("a name not asked for was reported: %v", got)
		}
	case <-time.After(150 * time.Millisecond):
	}
	if _, err := OpenFolders([]Folder{{Dir: a, Names: nil}, {Dir: a, Names: nil}}, nil, nil); err == nil {
		t.Error("a folder given twice was accepted")
	}
}

func TestOpenFoldersReportsAFolderThatGoes(t *testing.T) {
	root := t.TempDir()
	a, b := filepath.Join(root, "a"), filepath.Join(root, "b")
	for _, d := range []string{a, b} {
		if err := os.Mkdir(d, 0o700); err != nil {
			t.Fatal(err)
		}
		write(t, filepath.Join(d, "digest.md"), "x")
	}
	r := newDirRecorder()
	openFoldersOrSkip(t, []Folder{{Dir: a, Names: []string{"digest.md"}}, {Dir: b, Names: []string{"digest.md"}}}, r)
	if err := os.RemoveAll(a); err != nil {
		t.Fatal(err)
	}
	r.expect(t, a, "", "the removed folder")
	appendTo(t, filepath.Join(b, "digest.md"), "y")
	r.expect(t, b, "digest.md", "a write in the folder that stayed")
	r.mu.Lock()
	lost := len(r.lost)
	r.mu.Unlock()
	if lost != 0 {
		t.Errorf("the watch was lost: %v", r.lost)
	}
}

func TestOpenFoldersReportsAFolderUnderAName(t *testing.T) {
	// The parent of a bot folder that does not exist yet is followed for
	// the folder's name.
	parent := t.TempDir()
	r := newDirRecorder()
	openFoldersOrSkip(t, []Folder{{Dir: parent, Names: []string{"ghost"}}}, r)
	if err := os.Mkdir(filepath.Join(parent, "ghost"), 0o700); err != nil {
		t.Fatal(err)
	}
	r.expect(t, parent, "ghost", "a folder created under a followed name")
	r.drain()
	if err := os.Remove(filepath.Join(parent, "ghost")); err != nil {
		t.Fatal(err)
	}
	r.expect(t, parent, "ghost", "the folder removed again")
}
