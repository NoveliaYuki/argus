package work

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"

	"agentmonitor/internal/filewatch"
)

// MaxPushBytes is the largest work feed sent whole on the stream: for a
// larger one the "work" event carries only a stamp and the client fetches
// GET /api/work.
const MaxPushBytes = 64 << 10

// ClockKey tells whether a field only follows the clock (so that it does not
// count as a change).
func ClockKey(k string) bool {
	return k == "generated_at" || k == "fresh_s" || k == "age_s" || strings.HasSuffix(k, "_age_s") || k == "now"
}

// DropClocks removes the clock-only fields of a decoded JSON value, in place.
func DropClocks(v any) any {
	switch x := v.(type) {
	case map[string]any:
		for k, e := range x {
			if ClockKey(k) {
				delete(x, k)
				continue
			}
			x[k] = DropClocks(e)
		}
	case []any:
		for i := range x {
			x[i] = DropClocks(x[i])
		}
	}
	return v
}

// fingerprint sums up what the page shows of a reading: the snapshot without
// its clocks and the error.
func fingerprint(snap map[string]json.RawMessage, errMsg string) string {
	raw, _ := json.Marshal(struct {
		Snap map[string]json.RawMessage
		Err  string
	}{snap, errMsg})
	var doc any
	if json.Unmarshal(raw, &doc) != nil {
		return string(raw)
	}
	b, _ := json.Marshal(DropClocks(doc))
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

// Start keeps the feed read while somebody is subscribed to the stream and
// calls emit("work", ...) whenever a reading changed what the page shows: the
// feed itself, or nil (a stamp) when it is larger than MaxPushBytes. The
// returned function stops it and waits. It is the collector's Watcher.
func (s *Service) Start(emit func(event string, v any)) (stop func()) {
	quit, ended := make(chan struct{}), make(chan struct{})
	s.mu.Lock()
	seen := s.changes // taken before the reading that follows
	s.opened = s.reads
	s.mu.Unlock()
	s.open.Store(true)
	s.Poke() // what changed while nothing was watched
	// A file feed is read again as soon as the file changes (the loop's own
	// look at it every second stays as the fallback).
	var fw *filewatch.Watch
	if s.kind == SourceFile {
		fw, _ = filewatch.Open(filepath.Dir(s.o.File), []string{filepath.Base(s.o.File)}, func(string) { s.Poke() }, nil)
	}
	go func() {
		defer close(ended)
		for {
			s.mu.Lock()
			done, n := s.done, s.changes
			s.mu.Unlock()
			if n != seen {
				seen = n
				s.emitWork(emit)
			}
			select {
			case <-quit:
				return
			case <-done:
			}
		}
	}()
	return func() {
		close(quit)
		<-ended
		_ = fw.Close()
		// The last stream is gone: no more readings until somebody asks.
		s.open.Store(false)
		s.nudge()
	}
}

func (s *Service) emitWork(emit func(string, any)) {
	b, err := json.Marshal(s.view())
	if err != nil || len(b) > MaxPushBytes {
		emit("work", nil)
		return
	}
	emit("work", json.RawMessage(b))
}

// RefreshNow takes one reading now and reports why it failed. A change goes
// to the stream as after any reading.
func (s *Service) RefreshNow(ctx context.Context) error {
	s.Refresh(ctx)
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.errMsg != "" {
		return errors.New(s.errMsg)
	}
	return ctx.Err()
}
