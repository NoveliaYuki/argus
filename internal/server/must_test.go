package server

import (
	"context"
	"testing"

	"agentmonitor/internal/collector"
)

// must ends the test when a step it cannot go on without fails.
func must(t testing.TB, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// collect runs the collector until the test ends or the returned stop is
// called, and fails the test when the run ended with an error.
func collect(t testing.TB, coll *collector.Collector) context.CancelFunc {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	ran := make(chan error, 1)
	go func() { ran <- coll.Run(ctx) }()
	t.Cleanup(func() {
		cancel()
		must(t, <-ran)
	})
	return cancel
}

// shutdownLater stops the server when the test ends.
func shutdownLater(t testing.TB, s *Server) {
	t.Helper()
	t.Cleanup(func() { must(t, s.Shutdown(context.Background())) })
}

// serve serves until the test ends, and fails the test when serving ended with
// an error.
func serve(t testing.TB, s *Server) {
	t.Helper()
	served := make(chan error, 1)
	go func() { served <- s.Serve() }()
	t.Cleanup(func() {
		must(t, s.Shutdown(context.Background()))
		must(t, <-served)
	})
}
