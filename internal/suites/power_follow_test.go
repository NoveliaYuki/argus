package suites

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

// A change of mode.json is told by the notice of the change, without the queue
// tool being run; while the file stays as it is, nothing is told.
func TestPowerModeIsFollowedFromItsFile(t *testing.T) {
	set, dir := setup(t, queueJSON())
	set.Command = fakeTool(t, t.TempDir(), `echo asked >> "$PWD/calls.txt"`)
	told := make(chan Power, 32)
	s := New(nil, nil, func(v View) { told <- v.Power })
	s.Configure(set)
	s.Fresh() // as a page's first snapshot does
	s.SetWatched(true)
	defer s.Close()
	waitNotified(t, s)
	path := filepath.Join(dir, ModeFile)
	// The file appears, is written over in place, and is replaced.
	must(t, os.WriteFile(path, []byte(`{"mode":"auto","effective":"saver"}`), 0o600))
	waitForPower(t, told, "saver")
	must(t, os.WriteFile(path, []byte(`{"mode":"auto","effective":"normal"}`), 0o600))
	waitForPower(t, told, "normal")
	must(t, os.WriteFile(path+".new", []byte(`{"mode":"auto","effective":"saver"}`), 0o600))
	must(t, os.Rename(path+".new", path))
	waitForPower(t, told, "saver")
	select {
	case p := <-told:
		t.Errorf("told of an unchanged file: %+v", p)
	case <-time.After(safetyNet + time.Second): // past one look of the safety net
	}
	if _, err := os.Stat(filepath.Join(dir, "calls.txt")); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("the queue tool was run: %v", err)
	}
}

// Another queue folder says nothing of the power mode until it is read: the
// view of the meantime marks it absent, so a page keeps what it does, and does
// not take it for full power.
func TestAChangedQueueFolderSaysNothingOfThePowerMode(t *testing.T) {
	set, dir := setup(t, queueJSON())
	must(t, os.WriteFile(filepath.Join(dir, ModeFile), []byte(`{"mode":"saver","effective":"saver"}`), 0o600))
	s := New(nil, nil, nil)
	s.Configure(set)
	if p := s.Fresh().Power; p.Effective != "saver" || p.Absent {
		t.Fatalf("the mode of the first folder: %+v", p)
	}
	set.Dir = t.TempDir()
	s.Configure(set)
	if p := s.View().Power; !p.Absent || p.Mode != "normal" || p.Effective != "normal" {
		t.Errorf("before the new folder is read: %+v", p)
	}
}

// waitNotified waits until the service follows the folder's notices, where the
// system has them; elsewhere it looks every second.
func waitNotified(t *testing.T, s *Service) {
	t.Helper()
	for range 1000 {
		if s.Notified() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	if runtime.GOOS == "darwin" || runtime.GOOS == "linux" {
		t.Fatal("the folder's notices were not followed within 10 s")
	}
}

// waitForPower waits for the told mode to be effective so, sooner than the
// safety net would have looked.
func waitForPower(t *testing.T, told <-chan Power, effective string) {
	t.Helper()
	late := time.After(safetyNet - 2*time.Second)
	for {
		select {
		case p := <-told:
			if p.Mode == "auto" && p.Effective == effective && p.Problem == "" {
				return
			}
		case <-late:
			t.Fatalf("not told of auto, %s", effective)
		}
	}
}
