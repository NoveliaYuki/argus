package board

import (
	"testing"
	"time"
)

// A page that comes back after the last one left finds the board followed
// with file-change notifications again, not polled once a second.
func TestWatchIsOpenedAgainForTheNextPage(t *testing.T) {
	s := New(nil, nil, func(Change) {})
	s.Configure(Settings{Kind: KindFolder, Dir: t.TempDir(), Bots: realBots})
	defer s.Close()
	notified := func() bool {
		for end := time.Now().Add(2 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
			if s.Notified() {
				return true
			}
		}
		return false
	}
	s.SetWatched(true)
	if !notified() {
		t.Fatal("the first page: no notifications")
	}
	s.SetWatched(false)
	s.SetWatched(true)
	if !notified() {
		t.Fatal("a page that came back: no notifications (the board is polled once a second)")
	}
}
