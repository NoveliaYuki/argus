package suites

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// The owner's reorder or cancel made while the mode is asked is not refused:
// it waits for the ask, and only as long as its own request does.
func TestActionsWaitForAModeReading(t *testing.T) {
	for name, a := range map[string]Action{
		"reorder": {Action: "reorder", ID: "w2", Before: "w1"},
		"cancel":  {Action: "cancel", ID: "r2"},
	} {
		t.Run(name, func(t *testing.T) { actionBesideAReading(t, a) })
	}
}

// actionBesideAReading makes the action while the invented tool is held in an
// ask of the mode.
func actionBesideAReading(t *testing.T, a Action) {
	t.Helper()
	set, dir := setup(t, queueJSON())
	set.Command = fakeTool(t, t.TempDir(), `
if [ "$1" != mode ]; then echo '{"ok":true}'; exit 0; fi
echo asked >> "$PWD/calls.txt"
while [ ! -e "$PWD/go" ]; do sleep 0.01; done
echo '{"mode":"normal","effective":"normal"}'
`)
	s := New(nil, nil, nil)
	s.Configure(set)
	s.Fresh()
	asked := make(chan int, 1)
	go func() {
		_, code := s.SetMode(context.Background(), "")
		asked <- code
	}()
	waitForFile(t, filepath.Join(dir, "calls.txt"))
	gone, cancel := context.WithCancel(context.Background())
	cancel()
	if r, code := s.Run(gone, a); code != 409 || r.OK {
		t.Errorf("an action whose request is gone: %d %+v", code, r)
	}
	done := make(chan int, 1)
	go func() {
		r, code := s.Run(context.Background(), a)
		if !r.OK {
			t.Errorf("the action that waited: %+v", r)
		}
		done <- code
	}()
	select {
	case code := <-done:
		t.Errorf("an action while the mode is asked did not wait: %d", code)
		done <- code
	case <-time.After(100 * time.Millisecond):
	}
	must(t, os.WriteFile(filepath.Join(dir, "go"), nil, 0o600))
	if code := <-done; code != 200 {
		t.Errorf("the action that waited: %d", code)
	}
	if code := <-asked; code != 200 {
		t.Errorf("the reading: %d", code)
	}
}
