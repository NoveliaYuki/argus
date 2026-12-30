//go:build !windows

package v3

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/entities"
)

// lateReader is the context of a reader that is slow to take its answer: the
// reading waits where it asks whether it was given up, its run under way, until
// release is closed. So the answer comes to it as late as to a reader that is
// long at cutting a big document.
type lateReader struct {
	context.Context
	waiting, release chan struct{}
	once             *sync.Once
}

func (l lateReader) Done() <-chan struct{} {
	l.once.Do(func() { close(l.waiting); <-l.release })
	return nil
}

// The watcher, a first client and a plain request read the pipeline side by
// side: a reading that began before a change and ends last is not handed on.
func TestAnOlderPipelineReadingIsNotHandedOn(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "asys")
	script := `#!/bin/sh
d="$(dirname "$0")"
if mkdir "$d/first" 2>/dev/null; then n=older; else n=newer; fi
echo '{"schema":1,"lanes":[],"reading":"'$n'"}'
`
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	s := New(Options{Asys: config.Asys{Bin: bin, Timeout: 20}})
	var handed []string
	p := s.Pipeline().OnEntities(func(_ []string, items map[entities.Key]entities.Item) {
		var all strings.Builder
		for _, it := range items {
			if it.Data == nil && it.Make != nil {
				it.Data = it.Make()
			}
			all.Write(it.Data)
		}
		handed = append(handed, all.String())
	})
	late := lateReader{context.Background(), make(chan struct{}), make(chan struct{}), new(sync.Once)}
	done := make(chan struct{})
	go func() { defer close(done); p.Read(late) }()
	// The first run has answered or is about to: it began before the change.
	for end := time.Now().Add(10 * time.Second); ; time.Sleep(time.Millisecond) {
		if _, err := os.Stat(filepath.Join(dir, "first")); err == nil {
			break
		}
		if time.Now().After(end) {
			t.Fatal("the first reading ran nothing")
		}
	}
	<-late.waiting
	s.Invalidate()
	p.Read(context.Background())
	close(late.release)
	<-done
	if len(handed) != 1 || !strings.Contains(handed[0], "newer") {
		t.Fatalf("handed on: %q, want the newer reading alone", handed)
	}
}
