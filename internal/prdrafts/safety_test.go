package prdrafts

import (
	"context"
	"io"
	"log"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"agentmonitor/internal/filewatch"
)

// A watched drafts folder is not scanned on the interval, and the watch ends
// with the last stream, not at the next scan.
func TestAWatchedFolderIsNotScannedOnATimer(t *testing.T) {
	dir := t.TempDir()
	must(t, os.Mkdir(filepath.Join(dir, "one"), 0o750))
	var scans atomic.Int32
	before := filewatch.Active()
	s := New(Options{Dir: dir, Interval: 100 * time.Millisecond, Log: log.New(io.Discard, "", 0), OnCheck: func(bool) { scans.Add(1) }})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()
	sub, _, err := s.subscribe()
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(700 * time.Millisecond)
	if n := scans.Load(); n != 1 {
		t.Fatalf("%d scans of a watched folder at rest, want 1", n)
	}
	if filewatch.Active() == before {
		t.Skip("no file-change notices here")
	}
	s.unsubscribe(sub)
	for end := time.Now().Add(time.Second); filewatch.Active() != before; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("the watch outlives the last stream")
		}
	}
}
