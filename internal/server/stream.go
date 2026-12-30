package server

import (
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/trace"
)

// handleStream is the Server-Sent-Events stream: first a "snapshot", then
// "state", "activity" and "heartbeat" events as they happen, plus comment
// lines to keep the connection open.
func (s *Server) handleStream(w http.ResponseWriter, r *http.Request) {
	sub, ok := s.subscribe(w, r)
	if !ok {
		return
	}
	defer sub.Close()

	h := w.Header()
	h.Set("Content-Type", "text/event-stream; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	out := &eventStream{w: w, rc: http.NewResponseController(w), epoch: s.opts.Collector.Epoch()}
	if !out.write(fmt.Sprintf("retry: %d\n\n", streamRetryMS)) {
		return
	}
	if !out.send(sub.Snapshot) {
		return
	}
	s.follow(r, sub, out)
}

// subscribe subscribes to what the request asks for, or answers why not.
func (s *Server) subscribe(w http.ResponseWriter, r *http.Request) (*collector.Subscription, bool) {
	subscribe := s.opts.Collector.Subscribe
	if r.URL.Query().Get("entities") == "1" {
		// Entity records are closed to remote requests, as GET /api/state is.
		if isRemote(r) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "not available from this device"})
			return nil, false
		}
		subscribe = s.opts.Collector.SubscribeEntities
	}
	sub, err := subscribe()
	if err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": err.Error()})
		return nil, false
	}
	return sub, true
}

// follow sends what the collector publishes until the request or the server
// ends, or the client is too slow.
//
// Batching (coalesce.go): the messages are merged per connection and
// written at most every coalesceWindow, the first one after a quiet moment at
// once. The batcher (batch.go) decides when; this loop only owns the timer.
func (s *Server) follow(r *http.Request, sub *collector.Subscription, out *eventStream) {
	keep := time.NewTicker(s.opts.KeepAlive)
	defer keep.Stop()
	var (
		bt     batcher
		timer  *time.Timer
		timerC <-chan time.Time
	)
	defer func() {
		if timer != nil {
			timer.Stop()
		}
	}()
	arm := func(due time.Time, now time.Time) {
		d := due.Sub(now)
		if timer == nil {
			timer = time.NewTimer(d)
		} else {
			timer.Reset(d)
		}
		timerC = timer.C
	}
	for {
		select {
		case <-r.Context().Done():
			return
		case <-s.ctx.Done():
			return
		case m, ok := <-sub.C:
			if !ok {
				return // too slow; the browser reconnects and starts fresh
			}
			now := time.Now()
			trace.MarkOf("7 coalescer got", m.Event)
			if due, changed := bt.add(m, now); changed {
				arm(due, now)
			}
		case <-timerC:
			timerC = nil
			ms := splitEntities(bt.flush(time.Now()))
			trace.Mark("8 stream write start")
			if len(ms) > 0 && !out.send(ms...) {
				return
			}
			trace.Mark("9 stream write end")
		case <-keep.C:
			if !out.write(": keep-alive\n\n") {
				return
			}
		}
	}
}

// eventStream writes one connection's frames and numbers its events.
type eventStream struct {
	w     http.ResponseWriter
	rc    *http.ResponseController
	id    uint64
	epoch string
}

// write writes text in one write and flushes it; false ends the stream.
func (e *eventStream) write(text string) bool {
	_ = e.rc.SetWriteDeadline(time.Now().Add(writeTimeout))
	if _, err := io.WriteString(e.w, text); err != nil {
		return false
	}
	return e.rc.Flush() == nil
}

// send writes every message in ONE write: one frame each, one flush. Every
// message carries its rev and server_time (collector.Stamp).
func (e *eventStream) send(ms ...collector.Message) bool {
	var b strings.Builder
	for _, m := range ms {
		e.id++
		fmt.Fprintf(&b, "id: %d\nevent: %s\ndata: %s\n\n", e.id, m.Event, collector.Stamp(m.Data, e.epoch, m.Rev, m.At))
	}
	return e.write(b.String())
}
