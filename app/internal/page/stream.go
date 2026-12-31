package page

// Event streams on Android. Its web view holds back small pieces, so padding
// follows each event. It also never tells the app that the page closed a
// stream: the page names each one it opens (shell/streams.js) and says which it
// closed (Streams.Close). A stream's name begins with the page's own, which the
// page says as it loads (Streams.Page).
//
// A page's name is when it began, so the order in which names arrive does not
// matter: the window's page is the newest one heard of, by its own word or by a
// stream of its. A newer one ends the streams of the one before; an older one
// is gone, ends nothing and begins nothing.

import (
	"bytes"
	"context"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
)

// streamParam carries the page's name of a stream. The server does not get it.
const streamParam = "argus-stream"

// comment is an event stream's comment of n spaces, which the page ignores.
func comment(n int) []byte {
	return []byte(":" + strings.Repeat(" ", n) + "\n\n")
}

// padded writes a comment behind each event of an event stream. Any other
// answer goes through as it is.
type padded struct {
	http.ResponseWriter
	pad     []byte
	decided bool
	stream  bool
	tail    []byte // the last two bytes of the stream
}

func (p *padded) decide() {
	if !p.decided {
		p.decided = true
		p.stream = strings.HasPrefix(p.Header().Get("Content-Type"), "text/event-stream")
	}
}

func (p *padded) WriteHeader(status int) {
	p.decide()
	p.ResponseWriter.WriteHeader(status)
}

func (p *padded) Write(b []byte) (int, error) {
	p.decide()
	n, err := p.ResponseWriter.Write(b)
	if !p.stream || err != nil || n == 0 {
		return n, err
	}
	// An event ends with an empty line, which may arrive in two writes. Inside
	// an event a comment would be harmless, but it would not push it out.
	p.tail = append(p.tail, b[max(0, n-2):n]...)
	p.tail = p.tail[max(0, len(p.tail)-2):]
	if bytes.Equal(p.tail, []byte("\n\n")) {
		_, err = p.ResponseWriter.Write(p.pad)
	}
	return n, err
}

// Unwrap lets http.ResponseController flush what is written.
func (p *padded) Unwrap() http.ResponseWriter { return p.ResponseWriter }

// remembered is how many names are kept of streams closed before they arrived.
const remembered = 256

// streams are the event streams under way, by the page's name of each.
type streams struct {
	mu   sync.Mutex
	open map[string]*context.CancelFunc
	// early are names closed with no stream yet, the oldest first.
	early []string
	// page is the name of the window's page, whose streams alone are open, and
	// lost that of the last one the system ended.
	page, lost string
}

// pageOf is the page's part of a stream's name.
func pageOf(stream string) string {
	page, _, _ := strings.Cut(stream, "-")
	return page
}

// began is when the page of that name did, in milliseconds: 0 for a name that
// does not say.
func began(page string) int64 {
	ms, err := strconv.ParseInt(page, 10, 64)
	if err != nil {
		return 0
	}
	return ms
}

// hear takes note of a page and reports whether it is still there. One newer
// than the window's takes its place. The lock is held.
func (s *streams) hear(page string) bool {
	if page == s.page {
		return true
	}
	if page == s.lost || (s.page != "" && began(page) <= began(s.page)) {
		return false
	}
	s.endAll()
	s.page = page
	return true
}

// endAll ends every stream under way. The lock is held.
func (s *streams) endAll() {
	for name, cancel := range s.open {
		(*cancel)()
		delete(s.open, name)
	}
}

// begin starts the stream of that name: its context ends when the page closes
// it or is gone. done forgets it. A name that is taken is a reconnection, so
// the older stream ends. One of a page that is gone, asked late, has ended.
func (s *streams) begin(parent context.Context, name string) (ctx context.Context, done func()) {
	ctx, cancel := context.WithCancel(parent)
	s.mu.Lock()
	defer s.mu.Unlock()
	if slices.Contains(s.early, name) || !s.hear(pageOf(name)) {
		cancel()
		return ctx, func() {}
	}
	if old := s.open[name]; old != nil {
		(*old)()
	}
	if s.open == nil {
		s.open = map[string]*context.CancelFunc{}
	}
	mine := &cancel
	s.open[name] = mine
	return ctx, func() {
		cancel()
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.open[name] == mine {
			delete(s.open, name)
		}
	}
}

func (s *streams) close(name string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if cancel := s.open[name]; cancel != nil {
		(*cancel)()
		delete(s.open, name)
	}
	// Also for a stream that was open: the web view may be about to ask again.
	s.early = append(s.early, name)
	s.early = s.early[max(0, len(s.early)-remembered):]
}

// enter is a page's word that it is in the window. A page's own late word, or
// one older than the window's, changes nothing.
func (s *streams) enter(page string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.hear(page)
}

// cancelAll ends every stream under way without retiring the current page, so
// the active page can immediately reconnect to a new server.
func (s *streams) cancelAll() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.endAll()
}

// closeAll ends every stream when the system ended the window's page. That page
// is gone; the next one is taken whatever time it says.
func (s *streams) closeAll() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.endAll()
	if s.page != "" {
		s.lost, s.page = s.page, ""
	}
}

// CloseStreams ends every stream of the page, which the system has ended.
func (h *Handler) CloseStreams() { h.streams.closeAll() }

// Streams is the service the page calls (mygo.Bind) as it loads and when it
// closes an event stream (shell/streams.js): Streams.Page and Streams.Close.
type Streams struct{ Handler *Handler }

// Page says which page is in the window now.
func (s *Streams) Page(name string) { s.Handler.streams.enter(name) }

// Close ends the stream of that name.
func (s *Streams) Close(name string) { s.Handler.streams.close(name) }
