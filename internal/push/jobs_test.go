package push

import (
	"fmt"
	"testing"
	"time"
)

// Reading a job's document changes no file, so it raises nothing, also with
// more documents open than are followed. A write to a followed log still does.
func TestReadingAJobRaisesNoEvent(t *testing.T) {
	home := t.TempDir()
	for i := 1; i <= jobMost+2; i++ {
		mk(t, home, fmt.Sprintf("runs/T-1/J-%d/log.txt", i))
	}
	j := NewJobs(home)
	f := j.Files()
	f.Budget = NewBudget(100)
	got := make(chan string, 1)
	stop := f.Start(func(ev string, _ any) {
		select {
		case got <- ev:
		default: // one waits already; the test never holds the watch back
		}
	})
	defer stop()
	// An open page reads every document it shows, then again on every event.
	readAll := func() {
		for i := 1; i <= jobMost+2; i++ {
			j.Read(fmt.Sprintf("J-%d", i))
			time.Sleep(20 * time.Millisecond)
		}
	}
	readAll()
	events := 0
	for end := time.After(time.Second); ; {
		select {
		case <-got:
			events++
			readAll()
			continue
		case <-end:
		}
		break
	}
	if events != 0 {
		t.Fatalf("%d events for reads alone", events)
	}
	j.Read("J-1")
	time.Sleep(100 * time.Millisecond)
	mk(t, home, "runs/T-1/J-1/journal.jsonl")
	waitEvent(t, got)
}
