//go:build !windows

package work

import (
	"context"
	"io"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// lateReader is the context of a reader that is slow to take its answer: the
// reading waits where it asks whether it was given up, its run under way, until
// release is closed.
type lateReader struct {
	context.Context
	waiting, release chan struct{}
	once             *sync.Once
}

func (l lateReader) Done() <-chan struct{} {
	l.once.Do(func() { close(l.waiting); <-l.release })
	return nil
}

// The Refresh button reads beside the loop: the reading that began first and
// ends last does not replace the newer one.
func TestAnOlderReadingDoesNotReplaceANewerOne(t *testing.T) {
	dir := t.TempDir()
	cmd := filepath.Join(dir, "feed")
	script := `#!/bin/sh
d="$(dirname "$0")"
if mkdir "$d/first" 2>/dev/null; then n=older; else n=newer; fi
echo '{"schema":1,"n":"'$n'"}'
`
	if err := os.WriteFile(cmd, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	s := New(Options{Command: []string{cmd}, Timeout: 20 * time.Second, Log: log.New(io.Discard, "", 0)})
	late := lateReader{context.Background(), make(chan struct{}), make(chan struct{}), new(sync.Once)}
	done := make(chan struct{})
	go func() { defer close(done); s.Refresh(late) }()
	// The first run has started: the next reading cannot share it.
	for end := time.Now().Add(10 * time.Second); ; time.Sleep(time.Millisecond) {
		if _, err := os.Stat(filepath.Join(dir, "first")); err == nil {
			break
		}
		if time.Now().After(end) {
			t.Fatal("the first reading ran nothing")
		}
	}
	<-late.waiting
	s.Refresh(context.Background())
	close(late.release)
	<-done
	s.mu.Lock()
	got := string(s.snap["n"])
	s.mu.Unlock()
	if !strings.Contains(got, "newer") {
		t.Fatalf("the feed holds %s", got)
	}
}
