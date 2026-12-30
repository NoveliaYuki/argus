package server

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// Remote is the second listener, for the owner's other devices. It is the
// one `tailscale serve` points at. The listener a request arrived on is the
// only thing that makes it a remote request: nothing in the request itself
// (a header, the Host, the path) can turn a main-listener request into one
// or the other way round. Remote requests may only read and answer task
// questions (see remoteRules); every other route answers 403 on it.
type Remote struct {
	// Port is the local port of the listener (127.0.0.1 only); 0 picks a
	// free one. It must differ from the main port.
	Port int
	// Tailnet holds the login list and the served host. Every request on
	// this listener must carry an allowed identity, forwarded or not.
	Tailnet *Tailnet
}

type remoteKey struct{}

// isRemote reports whether the request came in on the remote listener.
func isRemote(r *http.Request) bool {
	v, _ := r.Context().Value(remoteKey{}).(bool)
	return v
}

// IsRemote reports whether the request came in on the remote listener, for a
// route whose answer holds more than a remote request may see.
func IsRemote(r *http.Request) bool { return isRemote(r) }

// markRemote tags every request that this handler sees as remote, before
// any other check runs.
func markRemote(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx := context.WithValue(r.Context(), remoteKey{}, true)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

// openRemote listens for the remote side. It is called by New with the main
// listener already open.
func (s *Server) openRemote(o *Remote, base context.Context) error {
	if o.Port < 0 || o.Port > 65535 {
		return fmt.Errorf("remote port %d is out of range", o.Port)
	}
	if o.Port != 0 && o.Port == s.port {
		return fmt.Errorf("remote port %d is the main port; the two listeners need different ports", o.Port)
	}
	addr := net.JoinHostPort(ListenHost, strconv.Itoa(o.Port))
	if err := CheckLoopback(addr); err != nil {
		return err
	}
	ln, err := net.Listen("tcp4", addr)
	if err != nil {
		return fmt.Errorf("cannot listen on %s: %w", addr, err)
	}
	if err := CheckLoopback(ln.Addr().String()); err != nil {
		_ = ln.Close() // the failure to report is the address's
		return err
	}
	s.rln = ln
	s.rport = ln.Addr().(*net.TCPAddr).Port
	g := guard{port: s.rport, tailnet: o.Tailnet, remote: true}
	s.rsrv = &http.Server{
		Handler:           markRemote(s.timeBody(g.secure(s.mux))),
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    64 << 10,
		ErrorLog:          s.opts.Log,
		BaseContext:       func(net.Listener) context.Context { return base },
	}
	return nil
}

// RemotePort returns the port of the remote listener (0: there is none).
func (s *Server) RemotePort() int { return s.rport }

// RemoteHandler returns the remote listener's full handler (for tests); nil
// when there is no remote listener.
func (s *Server) RemoteHandler() http.Handler {
	if s.rsrv == nil {
		return nil
	}
	return s.rsrv.Handler
}

// serveRemote serves the remote listener until Shutdown.
func (s *Server) serveRemote() {
	if err := s.rsrv.Serve(s.rln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		s.opts.Log.Printf("remote listener: %v", err)
	}
}

// restrict wraps a registered route: on the remote listener the route runs
// only when remoteRules allows its pattern (and, for the static files, the
// path). A pattern with no rule is refused, so a new route is closed to
// remote requests until someone decides.
func (s *Server) restrict(pattern string, h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if isRemote(r) && !remoteAllowed(s.opts.RemoteRules, pattern, r.URL.Path) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "not available from this device"})
			return
		}
		h.ServeHTTP(w, r)
	})
}

// remoteAllowed is the rule of one route for a request path.
func remoteAllowed(rules map[string]bool, pattern, path string) bool {
	if !rules[pattern] { // a pattern with no rule is false too
		return false
	}
	if pattern == "GET /" {
		// The web folder may lie on a disk that does not tell the cases
		// apart. Upper case first: some letters fold only that way.
		p := strings.ToLower(strings.ToUpper(strings.TrimPrefix(path, "/")))
		for _, d := range remoteDeniedFiles {
			if strings.HasPrefix(p, d) {
				return false
			}
		}
	}
	return true
}
