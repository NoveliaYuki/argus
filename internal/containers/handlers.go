package containers

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"

	"agentmonitor/internal/redact"
)

// Registrar is the part of the HTTP server the section needs:
// read-only endpoints and state-changing ones (which the server only lets
// through with the per-run token).
type Registrar interface {
	Handle(pattern string, h http.Handler)
	HandleAction(pattern string, h http.Handler)
}

// Endpoints (all under the server's request checks):
//
//	GET  /api/containers                 the current view (one reading when nobody watches)
//	GET  /api/containers/stream          Server-Sent Events: "containers" with a View on every change
//	GET  /api/containers/{id}/logs       Server-Sent Events: "lines" and finally "end"
//	GET  /api/containers/{id}/log.txt    the whole log as a text file (?name= names it)
//	POST /api/containers/{id}/{verb}     start, stop or restart (token required)
const (
	EventContainers = "containers"
	EventLines      = "lines"
	EventEnd        = "end"
	logTail         = 200
	logBatch        = 200
	logFlushEvery   = 120 * time.Millisecond
	writeTimeout    = 10 * time.Second
)

// Register adds the section's endpoints to the server.
func (s *Service) Register(r Registrar) {
	r.Handle("GET /api/containers", http.HandlerFunc(s.handleView))
	r.Handle("GET /api/containers/stream", http.HandlerFunc(s.handleStream))
	r.Handle("GET /api/containers/{id}/logs", http.HandlerFunc(s.handleLogs))
	r.Handle("GET /api/containers/{id}/log.txt", http.HandlerFunc(s.handleLogFile))
	r.HandleAction("POST /api/containers/refresh", http.HandlerFunc(s.handleRefresh))
	r.HandleAction("POST /api/containers/{id}/{verb}", http.HandlerFunc(s.handleAction))
}

// handleRefresh makes the reading loop read the runtimes again now (the
// refresh button of the section header). It reads nothing itself, so it
// does nothing while no page is open.
func (s *Service) handleRefresh(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	seq, watched := s.checkSeq, len(s.subs) > 0
	s.mu.Unlock()
	if !watched {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "read": false})
		return
	}
	s.poke()
	// Wait (a few seconds at most) for the reading it asked for, so the
	// page can say "checked just now" at once.
	deadline := time.NewTimer(5 * time.Second)
	defer deadline.Stop()
	tick := time.NewTicker(20 * time.Millisecond)
	defer tick.Stop()
	read := false
	for !read {
		select {
		case <-r.Context().Done():
			return
		case <-deadline.C:
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "read": false})
			return
		case <-tick.C:
			s.mu.Lock()
			read = s.checkSeq != seq
			s.mu.Unlock()
		}
	}
	now := s.opts.Now().UTC()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "read": true, "checkedAt": now, "serverTime": now})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	b, err := json.Marshal(v)
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	w.Write(b)
}

func errJSON(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": redact.Line(msg, 300)})
}

func (s *Service) handleView(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.current(r.Context(), runtimeParam(r)))
}

// runtimeParam is the runtime a page asks for (?runtime=Colima · bench);
// "" means the first that answers. It is only ever compared with the
// names of the runtimes found.
func runtimeParam(r *http.Request) string {
	v := r.URL.Query().Get("runtime")
	if len(v) > 120 {
		return ""
	}
	return v
}

// sse prepares a Server-Sent-Events answer and returns a send function.
func sse(w http.ResponseWriter, retryMS int) func(event string, data []byte) bool {
	h := w.Header()
	h.Set("Content-Type", "text/event-stream; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	rc := http.NewResponseController(w)
	id := 0
	send := func(event string, data []byte) bool {
		_ = rc.SetWriteDeadline(time.Now().Add(writeTimeout))
		var b strings.Builder
		if event != "" {
			id++
			fmt.Fprintf(&b, "id: %d\nevent: %s\ndata: %s\n\n", id, event, data)
		} else {
			b.Write(data)
		}
		if _, err := io.WriteString(w, b.String()); err != nil {
			return false
		}
		return rc.Flush() == nil
	}
	if !send("", []byte(fmt.Sprintf("retry: %d\n\n", retryMS))) {
		return nil
	}
	return send
}

func (s *Service) handleStream(w http.ResponseWriter, r *http.Request) {
	sub, err := s.subscribe(runtimeParam(r))
	if err != nil {
		errJSON(w, http.StatusServiceUnavailable, err.Error())
		return
	}
	defer s.unsubscribe(sub)
	send := sse(w, 3000)
	if send == nil {
		return
	}
	keep := time.NewTicker(s.opts.KeepAlive)
	defer keep.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case b := <-sub.ch:
			if !send(EventContainers, b) {
				return
			}
		case <-keep.C:
			if !send("", []byte(": keep-alive\n\n")) {
				return
			}
		}
	}
}

var shortID = regexp.MustCompile(`^[0-9a-f]{12}$`)

// resolve maps a short id from the page to a container of the last list of
// the runtime it came from (reading once more when it is unknown), so only
// listed containers can be touched and nothing but an id reaches the
// runtime's paths. rt is the runtime the page shows ("": any).
func (s *Service) resolve(ctx context.Context, rt, id string) (full, key string, cl *client, code int, msg string) {
	if !shortID.MatchString(id) {
		return "", "", nil, http.StatusBadRequest, "That is not a container id."
	}
	lookup := func() (full, key string, n int) {
		s.mu.Lock()
		defer s.mu.Unlock()
		for k, m := range s.known {
			if rt != "" && k != rt {
				continue
			}
			if f, ok := m[id]; ok {
				full, key = f, k
				n++
			}
		}
		return full, key, n
	}
	full, key, n := lookup()
	if n == 0 {
		// Not in the last list (or nobody watches): read now.
		s.setKnown(s.read(ctx, []string{rt}))
		full, key, n = lookup()
	}
	switch {
	case n == 0:
		return "", "", nil, http.StatusNotFound, "That container is not in the list (any more)."
	case n > 1:
		return "", "", nil, http.StatusConflict, "Two runtimes have a container with that id; pick the runtime first."
	}
	cl = s.clientOf(key)
	if cl == nil {
		// Connections are dropped while nobody watches; a read opens them again.
		s.setKnown(s.read(ctx, []string{rt}))
		cl = s.clientOf(key)
	}
	if cl == nil {
		return "", "", nil, http.StatusServiceUnavailable, "No container runtime is running."
	}
	return full, key, cl, 0, ""
}

func (s *Service) handleAction(w http.ResponseWriter, r *http.Request) {
	verb := r.PathValue("verb")
	if !verbs[verb] {
		errJSON(w, http.StatusNotFound, "Unknown action.")
		return
	}
	_, _ = io.Copy(io.Discard, r.Body) // an action has no body to read
	full, key, cl, code, msg := s.resolve(r.Context(), runtimeParam(r), r.PathValue("id"))
	if code != 0 {
		errJSON(w, code, msg)
		return
	}
	// One action per container at a time (also across pages).
	s.mu.Lock()
	if running, busy := s.acting[full]; busy {
		s.mu.Unlock()
		errJSON(w, http.StatusConflict, "Another action on this container is still running ("+running+").")
		return
	}
	s.acting[full] = verb
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.acting, full)
		s.mu.Unlock()
	}()
	// A container stopped from here ends as "Stopped", whatever its code;
	// said before the stop, so the first list after it knows.
	s.markStopped(key, full, verb == "stop")
	ctx, cancel := context.WithTimeout(r.Context(), actionTimeout)
	defer cancel()
	err := cl.act(ctx, full, verb)
	s.forget(full)
	if verb == "stop" {
		// Done (or failed): from now on a list that shows it running means
		// it runs again.
		s.markStopped(key, full, err == nil || errors.Is(err, context.DeadlineExceeded))
	}
	s.poke()
	if err != nil {
		switch {
		case errors.Is(err, errNotFound):
			errJSON(w, http.StatusNotFound, "That container no longer exists.")
		case errors.Is(err, context.DeadlineExceeded):
			errJSON(w, http.StatusGatewayTimeout, "The runtime did not finish in time; the list shows what happened.")
		default:
			errJSON(w, http.StatusBadGateway, "The runtime refused: "+err.Error())
		}
		return
	}
	s.opts.Log.Printf("containers: %s %s", verb, full[:12])
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": full[:12], "action": verb})
}

// handleLogs streams a container's recent log lines and follows new ones.
func (s *Service) handleLogs(w http.ResponseWriter, r *http.Request) {
	if !s.takeLogStream() {
		errJSON(w, http.StatusServiceUnavailable, "too many open log streams")
		return
	}
	defer s.leaveLogStream()

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	full, _, cl, code, msg := s.resolve(ctx, runtimeParam(r), r.PathValue("id"))
	send := sse(w, 600000) // the page decides itself when to open it again
	if send == nil {
		return
	}
	end := func(text string) {
		// The request is over first (the server is stopping, or the page is
		// gone): the log is not, so nothing is said of it.
		if ctx.Err() != nil {
			return
		}
		b, _ := json.Marshal(map[string]string{"text": redact.Line(text, 300)})
		send(EventEnd, b)
	}
	if code != 0 {
		end(msg)
		return
	}
	// A stream opened again asks for one line more: a page that has not got
	// that one knows that lines are missing.
	tail := logTail
	if r.URL.Query().Get("resume") != "" {
		tail++
	}
	body, err := cl.logs(ctx, full, tail)
	if err != nil {
		if errors.Is(err, errNotFound) {
			end("That container no longer exists.")
		} else {
			end("The runtime cannot show this log: " + err.Error())
		}
		return
	}
	defer body.Close()
	s.followLog(ctx, body, send, end)
}

// takeLogStream takes one of the MaxLogs places for a log stream.
func (s *Service) takeLogStream() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.logs >= s.opts.MaxLogs {
		return false
	}
	s.logs++
	return true
}

func (s *Service) leaveLogStream() {
	s.mu.Lock()
	s.logs--
	s.mu.Unlock()
}

// followLog sends the lines of an open log in batches until it ends or the
// page is gone.
func (s *Service) followLog(ctx context.Context, body io.Reader, send func(string, []byte) bool, end func(string)) {
	lines := make(chan LogLine, 256)
	readErr := make(chan error, 1)
	go func() {
		defer close(lines)
		readErr <- readLogs(body, func(l LogLine) {
			select {
			case lines <- l:
			case <-ctx.Done():
			}
		})
	}()

	keep := time.NewTicker(s.opts.KeepAlive)
	defer keep.Stop()
	batch := lineBatch{send: send, flush: time.NewTimer(time.Hour)}
	batch.flush.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case l, ok := <-lines:
			if !ok {
				if batch.sendAll() {
					endOfLog(<-readErr, end)
				}
				return
			}
			if !batch.add(l) {
				return
			}
		case <-batch.flush.C:
			if !batch.sendAll() {
				return
			}
		case <-keep.C:
			if !send("", []byte(": keep-alive\n\n")) {
				return
			}
		}
	}
}

// lineBatch gathers the lines of a log and sends them together.
type lineBatch struct {
	send  func(string, []byte) bool
	flush *time.Timer // fires when a batch has waited long enough
	lines []LogLine
}

// add takes one line; false when the page takes no more.
func (b *lineBatch) add(l LogLine) bool {
	if len(b.lines) == 0 {
		b.flush.Reset(logFlushEvery)
	}
	b.lines = append(b.lines, l)
	if len(b.lines) < logBatch {
		return true
	}
	b.flush.Stop()
	return b.sendAll()
}

// sendAll sends the lines gathered; false when the page takes no more.
func (b *lineBatch) sendAll() bool {
	if len(b.lines) == 0 {
		return true
	}
	data, _ := json.Marshal(map[string]any{"lines": b.lines})
	b.lines = b.lines[:0]
	return b.send(EventLines, data)
}

// endOfLog tells the page why the log gave no more lines.
func endOfLog(err error, end func(string)) {
	if err != nil {
		end("The log stream broke off: " + err.Error())
		return
	}
	end("The log ended: the container stopped.")
}

// logFileTimeout bounds one download of a whole log.
const logFileTimeout = 30 * time.Minute

var unsafeName = regexp.MustCompile(`[^A-Za-z0-9._-]+`)

// handleLogFile streams the container's whole log (both streams, redacted
// like the view, each line as "<time>  <text>") as a file download. Nothing
// is held in memory beyond one line; stopped containers work too.
func (s *Service) handleLogFile(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), logFileTimeout)
	defer cancel()
	full, _, cl, code, msg := s.resolve(ctx, runtimeParam(r), r.PathValue("id"))
	if code != 0 {
		errJSON(w, code, msg)
		return
	}
	body, err := cl.logsAll(ctx, full)
	if err != nil {
		if errors.Is(err, errNotFound) {
			errJSON(w, http.StatusNotFound, "That container no longer exists.")
		} else {
			errJSON(w, http.StatusBadGateway, "The runtime cannot show this log: "+err.Error())
		}
		return
	}
	defer body.Close()
	name := strings.Trim(unsafeName.ReplaceAllString(r.URL.Query().Get("name"), "_"), "._-")
	if len(name) > 80 {
		name = name[:80]
	}
	if name == "" {
		name = full[:12]
	}
	h := w.Header()
	h.Set("Content-Type", "text/plain; charset=utf-8")
	h.Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s-%s.log"`, name, time.Now().Format("20060102-150405")))
	h.Set("Cache-Control", "no-store")
	h.Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	rc := http.NewResponseController(w)
	bw := bufio.NewWriterSize(w, 32<<10)
	failed := false
	put := func(str string) {
		if failed {
			return
		}
		_ = rc.SetWriteDeadline(time.Now().Add(writeTimeout))
		if _, err := bw.WriteString(str); err != nil {
			failed = true
			cancel() // the reader goes: nobody listens any more
		}
	}
	err = readLogs(body, func(l LogLine) {
		if l.Time != "" {
			put(l.Time + "  ")
		}
		put(l.Text + "\n")
	})
	if err != nil && ctx.Err() == nil {
		put("[the log stream broke off: " + redact.Line(err.Error(), 200) + "]\n")
	}
	if !failed {
		_ = bw.Flush() // a page that went away gets no more
	}
}

// Reread has the runtimes read now and waits for it. With no page open
// nothing is kept of them, so nothing is read.
func (s *Service) Reread(ctx context.Context) error {
	s.mu.Lock()
	seq, watched := s.checkSeq, len(s.subs) > 0
	s.mu.Unlock()
	if !watched {
		return nil
	}
	s.poke()
	tick := time.NewTicker(20 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-tick.C:
		}
		s.mu.Lock()
		read := s.checkSeq != seq
		s.mu.Unlock()
		if read {
			return nil
		}
	}
}
