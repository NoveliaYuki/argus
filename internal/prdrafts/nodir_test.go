package prdrafts

import (
	"context"
	"testing"
	"time"

	"agentmonitor/internal/filewatch"
)

// With no drafts folder set, an open stream watches nothing: not the folder
// the server runs in.
func TestNoFolderNoWatch(t *testing.T) {
	before := filewatch.Active()
	svc := New(Options{Interval: time.Hour})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { svc.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()
	sub, _, err := svc.subscribe()
	if err != nil {
		t.Fatal(err)
	}
	defer svc.unsubscribe(sub)
	time.Sleep(200 * time.Millisecond)
	if n := filewatch.Active() - before; n != 0 {
		t.Errorf("%d watches open", n)
	}
}
