// Package server is the HTTP side of agent-monitor: it listens on
// 127.0.0.1 only, checks every request (Host, Origin, Fetch-Metadata),
// sends strict security headers, serves the embedded web folder, the
// checked theme pack, a JSON snapshot and a Server-Sent-Events stream of
// live changes.
package server

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"path"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/entities"
	"agentmonitor/internal/theme"
)

// The server's times and limits; DefaultKeepAlive is what Options.KeepAlive
// left at zero stands for.
const (
	DefaultKeepAlive = 25 * time.Second
	// DefaultBodyTimeout is ample for the 64 KiB an action may send.
	DefaultBodyTimeout = 20 * time.Second
	writeTimeout       = 10 * time.Second
	maxActionBody      = 64 << 10
	streamRetryMS      = 3000
)

// Options configure a Server.
type Options struct {
	// Port to listen on; 0 picks a free port.
	Port int
	// Web is the web folder (index.html at its root).
	Web fs.FS
	// Collector provides snapshots and the live stream.
	Collector *collector.Collector
	// Theme holds the theme pack served at /theme/bundle.json and
	// /theme/theme.css (nil: nothing is served there).
	Theme *theme.Manager
	// Log receives server errors; it should redact (see redact.Writer).
	Log *log.Logger
	// KeepAlive is the interval of SSE comment lines that keep proxies and
	// browsers from closing an idle stream. 0: DefaultKeepAlive.
	KeepAlive time.Duration
	// BodyTimeout is how long a request's body may take to arrive.
	// 0: DefaultBodyTimeout.
	BodyTimeout time.Duration
	// NoCache serves every file of the web folder with "Cache-Control:
	// no-store", with an ETag made from the bytes read at that moment and
	// no cached compressed copy, so a file edited on disk shows on the
	// next reload (the -web-dir development mode).
	NoCache bool
	// LiveReload (the -web-dir development mode, with NoCache) serves
	// GET /api/dev/version, the version of the web folder, and adds the
	// folder's dev/livereload.js to the page, which reloads the page when
	// the version changes. Off: neither the route nor the script exist.
	LiveReload bool
	// NoWeb serves no browser page (-no-web): the page shell, its scripts,
	// styles, fonts and images and the diagram frame answer 404 with no
	// body. Every /api route, every stream and the theme pack files stay.
	// Web may then be nil, and LiveReload and NoCache have no effect.
	NoWeb bool
	// Remote (nil: off) opens the second listener, on 127.0.0.1 and its own
	// port, that `tailscale serve` points at. Only requests that came in
	// there are remote: they may read, and answer task questions (see
	// remoteRules). The main listener never accepts a forwarded request.
	Remote *Remote
	// RemoteRules (nil: the built-in table, see remoterules.go) is the rule
	// of each route for remote requests. The server only reads the map it is
	// given and never writes it; a test that needs another rule passes its
	// own copy here.
	RemoteRules map[string]bool
	// Version is reported by GET /api/health.
	Version string
}

// Server is the HTTP server.
type Server struct {
	refresh refresher // POST /api/refresh
	opts    Options
	ln      net.Listener
	port    int
	token   string
	mux     *http.ServeMux
	srv     *http.Server
	rln     net.Listener // the remote listener (nil: none)
	rsrv    *http.Server
	rport   int
	ctx     context.Context
	cancel  context.CancelFunc

	etagMu sync.Mutex
	etags  map[string]string
	gz     gzCache
	dev    *devWatch // the web folder's version (LiveReload), else nil

	routesMu sync.Mutex
	routes   []string // every pattern registered, in order (Routes)
}

// New listens on 127.0.0.1 and prepares the routes. It does not serve yet.
func New(o Options) (*Server, error) {
	o, err := o.checked()
	if err != nil {
		return nil, err
	}
	ln, err := listenLoopback(o.Port)
	if err != nil {
		return nil, err
	}
	tok := make([]byte, 32)
	if _, err := rand.Read(tok); err != nil {
		_ = ln.Close() // the failure to report is the token's
		return nil, fmt.Errorf("cannot make the session token: %w", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	s := &Server{
		opts:   o,
		ln:     ln,
		port:   ln.Addr().(*net.TCPAddr).Port,
		token:  hex.EncodeToString(tok),
		mux:    http.NewServeMux(),
		ctx:    ctx,
		cancel: cancel,
		etags:  map[string]string{},
	}
	s.addRoutes()
	s.srv = &http.Server{
		Handler:           s.timeBody(guard{port: s.port}.secure(s.mux)),
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    64 << 10,
		ErrorLog:          o.Log,
		BaseContext:       func(net.Listener) context.Context { return ctx },
	}
	if o.Remote != nil {
		if err := s.openRemote(o.Remote, ctx); err != nil {
			_ = ln.Close() // the failure to report is the remote listener's
			cancel()
			return nil, err
		}
	}
	return s, nil
}

// checked refuses options that cannot be served and fills in the defaults.
func (o Options) checked() (Options, error) {
	if (o.Web == nil && !o.NoWeb) || o.Collector == nil {
		return o, errors.New("server: Web and Collector are required")
	}
	if o.NoWeb {
		o.LiveReload, o.NoCache = false, false
	}
	if o.Port < 0 || o.Port > 65535 {
		return o, fmt.Errorf("port %d is out of range", o.Port)
	}
	if o.Log == nil {
		o.Log = log.New(io.Discard, "", 0)
	}
	if o.KeepAlive <= 0 {
		o.KeepAlive = DefaultKeepAlive
	}
	if o.BodyTimeout <= 0 {
		o.BodyTimeout = DefaultBodyTimeout
	}
	if o.RemoteRules == nil {
		o.RemoteRules = remoteRules
	}
	return o, nil
}

// listenLoopback listens on the port of 127.0.0.1, and checks the address
// before and after.
func listenLoopback(port int) (net.Listener, error) {
	addr := net.JoinHostPort(ListenHost, strconv.Itoa(port))
	if err := CheckLoopback(addr); err != nil {
		return nil, err
	}
	ln, err := net.Listen("tcp4", addr)
	if err != nil {
		return nil, fmt.Errorf("cannot listen on %s: %w", addr, err)
	}
	if err := CheckLoopback(ln.Addr().String()); err != nil {
		_ = ln.Close() // the failure to report is the address's
		return nil, err
	}
	return ln, nil
}

// addRoutes registers the server's own routes, in the order Routes lists them.
func (s *Server) addRoutes() {
	s.route("GET /api/snapshot", http.HandlerFunc(s.handleSnapshot))
	s.route("GET /api/stream", http.HandlerFunc(s.handleStream))
	s.route("GET /api/state", http.HandlerFunc(s.handleState))
	s.route("GET /api/session", http.HandlerFunc(s.handleSession))
	s.route("GET /api/health", http.HandlerFunc(s.handleHealth))
	s.HandleAction("POST /api/refresh", http.HandlerFunc(s.handleRefresh))
	if s.opts.LiveReload {
		s.dev = newDevWatch(s.opts.Web)
		s.route("GET /api/dev/version", http.HandlerFunc(s.handleDevVersion))
	}
	s.route("GET /api/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
	}))
	s.route("GET /theme/bundle.json", http.HandlerFunc(s.handleThemeBundle))
	s.route("GET /theme/theme.css", http.HandlerFunc(s.handleThemeCSS))
	s.route("GET /theme/pics/{name...}", http.HandlerFunc(s.handleThemePicture))
	s.route("GET /theme/", http.HandlerFunc(http.NotFound))
	if s.opts.NoWeb {
		s.route("GET /", http.HandlerFunc(handleNoWeb))
	} else {
		s.route("GET /", http.HandlerFunc(s.handleStatic))
	}
}

// Port returns the port actually listened on.
func (s *Server) Port() int { return s.port }

// URL returns the address to open in a browser.
func (s *Server) URL() string { return fmt.Sprintf("http://%s:%d/", ListenHost, s.port) }

// Token returns the per-run secret for state-changing requests. It lives in
// memory only; never log it.
func (s *Server) Token() string { return s.token }

// Handler returns the full handler with all checks (for tests).
func (s *Server) Handler() http.Handler { return s.srv.Handler }

// Handle registers a read-only endpoint (pattern like "GET /api/things").
// It gets the same Host/Origin/Fetch-Metadata checks and headers.
// With NoWeb, a pattern that exists only for the browser (browserOnly) is
// not registered: it answers 404 like every other page.
func (s *Server) Handle(pattern string, h http.Handler) {
	if s.opts.NoWeb && browserOnly[pattern] {
		return
	}
	s.route(pattern, h)
}

// browserOnly lists the registered patterns outside "GET /" that only the
// browser page uses.
var browserOnly = map[string]bool{
	"GET /frames/mermaid.html": true,
}

// handleNoWeb answers every browser path with a bare 404 (-no-web).
func handleNoWeb(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNotFound)
}

// route registers a pattern and remembers it for Routes.
func (s *Server) route(pattern string, h http.Handler) {
	s.routesMu.Lock()
	s.routes = append(s.routes, pattern)
	s.routesMu.Unlock()
	s.mux.Handle(pattern, s.restrict(pattern, h))
}

// Routes lists every pattern the server answers, in the order they were
// registered ("GET /" serves the embedded web files, see StaticFiles).
func (s *Server) Routes() []string {
	s.routesMu.Lock()
	defer s.routesMu.Unlock()
	return append([]string(nil), s.routes...)
}

// StaticFiles lists every file "GET /" serves from the web folder, sorted
// (index.html also at "/"): the files of Options.Web whose names do not
// start with a dot.
func (s *Server) StaticFiles() ([]string, error) {
	var out []string
	if s.opts.NoWeb {
		return nil, nil
	}
	err := fs.WalkDir(s.opts.Web, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if p != "." && hiddenPath(p) {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if !d.IsDir() {
			out = append(out, p)
		}
		return nil
	})
	sort.Strings(out)
	return out, err
}

// timeBody gives a request's body a time to arrive in, so that a slow one
// does not hold its connection. It is set before any check: what is left of a
// refused request's body is read too. A request without a body, as the streams
// are, gets no deadline.
func (s *Server) timeBody(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.ContentLength != 0 {
			bodyDeadline(w, time.Now().Add(s.opts.BodyTimeout))
		}
		next.ServeHTTP(w, r)
	})
}

// bodyDeadline sets when reading the connection gives up (the zero time:
// never). A test's recorder has no connection, and needs no deadline.
func bodyDeadline(w http.ResponseWriter, at time.Time) {
	_ = http.NewResponseController(w).SetReadDeadline(at)
}

// HandleAction registers a state-changing endpoint (pattern like
// "POST /api/containers/{id}/start"). Besides the usual checks, the request
// must carry the per-run token in the X-Agent-Monitor-Token header, and its
// body is limited to 64 KiB. A body that is too large or is not one JSON value
// is refused before h runs; an empty one passes, as several actions have none.
func (s *Server) HandleAction(pattern string, h http.Handler) {
	s.route(pattern, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got := r.Header.Get(TokenHeader)
		if subtle.ConstantTimeCompare([]byte(got), []byte(s.token)) != 1 {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "missing or wrong session token"})
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, maxActionBody)
		if code, msg := checkBody(r); code != 0 {
			// The page reads "error"; some actions' own answers say "message".
			writeJSON(w, code, map[string]string{"error": msg, "message": msg})
			return
		}
		bodyDeadline(w, time.Time{}) // the body is whole; the action takes its own time
		h.ServeHTTP(w, r)
	}))
}

// checkBody reads the whole body of an action and hands it to r again. A body
// that cannot be run on answers the returned status and words (0: none).
func checkBody(r *http.Request) (int, string) {
	data, err := io.ReadAll(r.Body)
	var tooLarge *http.MaxBytesError
	switch {
	case errors.As(err, &tooLarge):
		return http.StatusRequestEntityTooLarge, "The request is too large."
	case err != nil:
		return http.StatusBadRequest, "The request cannot be read."
	case len(data) > 0 && !json.Valid(data):
		return http.StatusBadRequest, "That request is not understood."
	}
	r.Body = io.NopCloser(bytes.NewReader(data))
	return 0, ""
}

// Serve serves until Shutdown. It returns nil after a clean shutdown.
func (s *Server) Serve() error {
	if s.rsrv != nil {
		go s.serveRemote()
	}
	err := s.srv.Serve(s.ln)
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

// Shutdown ends open streams and stops the server.
func (s *Server) Shutdown(ctx context.Context) error {
	s.cancel()
	if s.rsrv != nil {
		err := s.rsrv.Shutdown(ctx)
		_ = s.rln.Close() // also when Serve never ran; closed already otherwise
		if err != nil {
			_ = s.srv.Shutdown(ctx) // the remote listener's error is the one told
			return err
		}
	}
	return s.srv.Shutdown(ctx)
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

func (s *Server) handleSnapshot(w http.ResponseWriter, r *http.Request) {
	// The rev is read before the picture is built, so the picture is at
	// least as new as its rev: a client drops it only when events with a
	// higher rev have already arrived.
	rev := s.opts.Collector.Rev()
	b, err := json.Marshal(s.opts.Collector.Snapshot(r.Context()))
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	w.Write(collector.Stamp(b, s.opts.Collector.Epoch(), rev, s.opts.Collector.Now()))
}

// handleHealth answers that the server is up (for a quick curl or a probe);
// it reads nothing and starts nothing.
func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "version": s.opts.Version,
		"dropped_subscribers": s.opts.Collector.Dropped(),
	})
}

// handleState answers GET /api/state?since=<rev>&epoch=<id>: the records that
// changed after that rev, or the whole entity table (full: true) when since
// is missing, 0, newer than the server, older than the history it keeps, or
// when the epoch is not this run's. The answer carries the epoch and says
// whether an entities stream keeps the table current ("live"); when none
// does, the table is read fresh before it is answered.
func (s *Server) handleState(w http.ResponseWriter, r *http.Request) {
	var since uint64
	if q := r.URL.Query().Get("since"); q != "" {
		n, err := strconv.ParseUint(q, 10, 64)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "since must be a rev (a whole number)"})
			return
		}
		since = n
	}
	d, live := s.opts.Collector.Entities(r.Context(), since, r.URL.Query().Get("epoch"))
	b, err := json.Marshal(struct {
		entities.Delta
		Live bool `json:"live"`
	}{d, live})
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	w.Write(collector.Stamp(b, s.opts.Collector.Epoch(), d.Rev, s.opts.Collector.Now()))
}

func (s *Server) handleSession(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"token": s.token})
}

// contentTypes is a fixed table so the answer never depends on the system's
// MIME database.
var contentTypes = map[string]string{
	".html":        "text/html; charset=utf-8",
	".css":         "text/css; charset=utf-8",
	".js":          "text/javascript; charset=utf-8",
	".mjs":         "text/javascript; charset=utf-8",
	".json":        "application/json",
	".map":         "application/json",
	".svg":         "image/svg+xml",
	".png":         "image/png",
	".jpg":         "image/jpeg",
	".jpeg":        "image/jpeg",
	".webp":        "image/webp",
	".gif":         "image/gif",
	".ico":         "image/x-icon",
	".webmanifest": "application/manifest+json",
	".woff2":       "font/woff2",
	".woff":        "font/woff",
	".txt":         "text/plain; charset=utf-8",
	".md":          "text/plain; charset=utf-8",
}

// ContentType returns the type served for a file name.
func ContentType(name string) string {
	if t, ok := contentTypes[strings.ToLower(path.Ext(name))]; ok {
		return t
	}
	return "application/octet-stream"
}

func (s *Server) handleStatic(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(r.URL.Path, "/")
	if name == "" {
		name = "index.html"
	}
	if strings.HasSuffix(name, "/") || !fs.ValidPath(name) || hiddenPath(name) {
		http.NotFound(w, r)
		return
	}
	data, err := fs.ReadFile(s.opts.Web, name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if s.opts.NoCache && name != "index.html" {
		sum := sha256.Sum256(data)
		s.serveText(w, r, name, data, `"`+hex.EncodeToString(sum[:8])+`"`, false)
		return
	}
	if name == "index.html" {
		// The page's default appearance (ui.theme) rides on its root
		// element, so the page's first script sets the theme before the
		// first paint; the picture, the theme pack and its
		// first pictures ride in it too (page.go). It is made per
		// request, so its ETag is that of its bytes: a reload that finds
		// nothing changed is answered 304.
		data = s.withDevReload(s.withBoot(stampUITheme(data, s.opts.Collector.UITheme())))
		s.serveText(w, r, name, data, pageETag(data), false)
		return
	}
	s.serveText(w, r, name, data, s.etag(name, data), true)
}

// stampUITheme adds data-ui-theme="<t>" to the page's <html> element.
// Only the three known values are written; anything else leaves the page
// as it is (the page then starts dark).
func stampUITheme(page []byte, t string) []byte {
	switch t {
	case "dark", "light", "system":
	default:
		return page
	}
	i := bytes.Index(page, []byte("<html"))
	if i < 0 {
		return page
	}
	i += len("<html")
	out := make([]byte, 0, len(page)+32)
	out = append(out, page[:i]...)
	out = append(out, ` data-ui-theme="`+t+`"`...)
	return append(out, page[i:]...)
}

// handleThemeBundle serves the checked theme pack: the theme file's fields,
// its id, whether it has a stylesheet, and every drawing's checked markup.
// It is passed on as checked, not through the redaction step (path data
// looks like random text); the pack's problems reach the page only in the
// redacted snapshot. A look at the pack's files first lets a page that
// opens after a change get the new version.
func (s *Server) handleThemeBundle(w http.ResponseWriter, r *http.Request) {
	if s.opts.Theme == nil {
		http.NotFound(w, r)
		return
	}
	s.opts.Theme.Check()
	p := s.opts.Theme.Current()
	serveTheme(w, r, "bundle.json", p.Bundle(), `"`+p.ID+`"`)
}

// handleThemeCSS serves the pack's checked stylesheet (empty without one).
func (s *Server) handleThemeCSS(w http.ResponseWriter, r *http.Request) {
	if s.opts.Theme == nil {
		http.NotFound(w, r)
		return
	}
	p := s.opts.Theme.Current()
	serveTheme(w, r, "theme.css", p.CSS, `"`+p.ID+`-css"`)
}

func serveTheme(w http.ResponseWriter, r *http.Request, name string, data []byte, etag string) {
	h := w.Header()
	h.Set("Content-Type", ContentType(name))
	h.Set("Cache-Control", "no-cache")
	h.Set("ETag", etag)
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(data))
}

func hiddenPath(name string) bool {
	for _, part := range strings.Split(name, "/") {
		if strings.HasPrefix(part, ".") {
			return true
		}
	}
	return false
}

func (s *Server) etag(name string, data []byte) string {
	s.etagMu.Lock()
	defer s.etagMu.Unlock()
	if e, ok := s.etags[name]; ok {
		return e
	}
	sum := sha256.Sum256(data)
	e := `"` + hex.EncodeToString(sum[:8]) + `"`
	s.etags[name] = e
	return e
}
