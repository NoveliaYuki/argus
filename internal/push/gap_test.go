package push

import (
	"os"
	"path/filepath"
	"strconv"
	"sync/atomic"
	"testing"
	"time"
)

// A file made after the folder was listed and before the watch opened is told.
// The warning for a full folder is written just in between.
func TestAWriteWhileTheWatchOpensIsNotLost(t *testing.T) {
	dir := t.TempDir()
	for i := range maxFiles + 1 {
		must(t, os.WriteFile(filepath.Join(dir, strconv.Itoa(i)), []byte("1"), 0o644))
	}
	SetLog(func(string) {
		if err := os.WriteFile(filepath.Join(dir, "late"), []byte("1"), 0o644); err != nil {
			t.Error(err)
		}
	})
	defer SetLog(func(string) {})
	got, stop := collect(&Files{Event: "work", Paths: []string{dir}, Replaced: []string{dir}, Budget: NewBudget(maxFiles + 8)})
	defer stop()
	select {
	case <-got:
	case <-time.After(2 * time.Second):
		t.Fatal("no event for the file made while the watch opened")
	}
}

// A change that only a look sees (here one made while the watch opened) is
// counted from that look, not from a notice left over from before.
func TestAChangeWithoutANoticeIsNotCountedFromAnOlderOne(t *testing.T) {
	dir := t.TempDir()
	for i := range maxFiles + 1 {
		must(t, os.WriteFile(filepath.Join(dir, strconv.Itoa(i)), []byte("1"), 0o644))
	}
	var wrote atomic.Int64
	SetLog(func(string) {
		wrote.Store(time.Now().UnixNano())
		must(t, os.WriteFile(filepath.Join(dir, "late"), []byte("1"), 0o644))
	})
	defer SetLog(func(string) {})
	at := make(chan time.Time, 16)
	f := &Files{Event: "work", Paths: []string{dir}, Replaced: []string{dir}, Budget: NewBudget(maxFiles + 8)}
	f.noticed.Store(1) // as a stopped run leaves it
	f.Before = func() { at <- f.Noticed() }
	_, stop := collect(f)
	defer stop()
	select {
	case got := <-at:
		if wrote.Load() == 0 || got.UnixNano() < wrote.Load() {
			t.Errorf("the change at %d is counted from %d", wrote.Load(), got.UnixNano())
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no event for the file made while the watch opened")
	}
}
