// Package page is the one handler behind the window: the embedded page is
// served from the app itself, and /api and /theme are passed to the server
// that runs on this computer. Nothing here listens on a port.
package page

import (
	"bytes"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"agentmonitor/internal/prdrafts"
	"agentmonitor/internal/server"
	"agentmonitor/web"
)

// The scheme, host and origin of the page's address inside the window: MyGo's
// own, on every system alike. WebKit keeps a page's stored preferences by
// origin. What the page's requests name as their origin differs (system.go).
const (
	Scheme = "mygo"
	Host   = "localhost"
	Origin = Scheme + "://" + Host
)

// shellFiles are the window's own files, served under /shell/.
//
//go:embed shell
var shellFiles embed.FS

// Handler serves the window's requests.
type Handler struct {
	upstream atomic.Pointer[url.URL]
	// readOnly refuses everything but GET and HEAD before it leaves the app.
	readOnly atomic.Bool
	proxy    *httputil.ReverseProxy
	client   *http.Client
	// long fetches a download, which may take longer than client waits.
	long *http.Client
	// downloading is what End gives up (download.go).
	downloading downloading
	files       fs.FS
	frame       http.Handler
	system      system
	// streams are those the page named (stream.go).
	streams streams
	// Fill does what a double-click on the bar does.
	Fill func()
	// Say shows a short line in the window (notice.go).
	Say func(string)
	// Themed is told the theme of each answer Theme gets.
	Themed func(theme string)
	// Painted is told the theme and the top bar's colour the page shows
	// (bars.go).
	Painted func(theme, colour string)
	// Back is told when the pages have the monitor again (release.go).
	Back func()
	// heard is set while the live stream was not seen to break.
	heard atomic.Bool
}

// upstreamURL is the address of the server on this computer.
func upstreamURL(port int) *url.URL {
	return &url.URL{Scheme: "http", Host: "127.0.0.1:" + strconv.Itoa(port)}
}

// New returns a handler that passes requests to the server on the port; 0
// asks no server. A read-only handler sends on nothing but GET and HEAD.
func New(port int, readOnly bool) *Handler {
	h := &Handler{
		files:  web.FS(),
		frame:  diagramFrame(),
		system: native,
		client: &http.Client{
			Timeout: 2 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}
	h.long = &http.Client{CheckRedirect: h.client.CheckRedirect}
	h.downloading.alive, h.downloading.end = context.WithCancel(context.Background())
	h.readOnly.Store(readOnly)
	h.SetPort(port)
	// The default transport never sends a loopback address through a proxy of
	// the environment, and puts no limit on connections to one host.
	h.proxy = &httputil.ReverseProxy{
		FlushInterval: -1, // event streams: every write goes on at once
		Rewrite: func(p *httputil.ProxyRequest) {
			to := h.upstream.Load()
			p.SetURL(to) // also sets Host to the server's own address
			p.Out.Host = to.Host
			p.Out.Header.Del("Accept-Encoding")
			if h.system.namedStreams {
				if q := p.Out.URL.Query(); q.Has(streamParam) {
					q.Del(streamParam)
					p.Out.URL.RawQuery = q.Encode()
				}
			}
			// The server accepts changes only from its own origin. The
			// request was checked in ServeHTTP to name no other place; the
			// app speaks for the page only when it carries the token header.
			p.Out.Header.Del("Origin")
			p.Out.Header.Del("Referer")
			if ownChange(p.In) {
				p.Out.Header.Set("Origin", to.Scheme+"://"+to.Host)
			}
		},
		ModifyResponse: h.answered,
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			if r.Context().Err() == nil {
				h.heard.Store(false)
			}
			http.Error(w, "the monitor does not answer", http.StatusBadGateway)
		},
	}
	return h
}

// NewPhone is New with what a phone's web view needs, on any computer: the
// page at Android's origin, padded event streams that the page names.
func NewPhone(port int, readOnly bool) *Handler {
	h := New(port, readOnly)
	h.system = androidSystem()
	return h
}

// SetPort passes the requests from now on to the server on that port.
func (h *Handler) SetPort(port int) { h.upstream.Store(upstreamURL(port)) }

// SetReadOnly refuses, or passes on again, what would change something.
func (h *Handler) SetReadOnly(on bool) { h.readOnly.Store(on) }

// ownChange reports whether a change carries the page's session token header.
// The window's web view sends neither Origin nor fetch metadata to the app, so
// this is what shows the request is the page's own: only a script of the same
// origin can add such a header without the app first allowing it, which it
// never does. The server still checks the token itself.
func ownChange(r *http.Request) bool {
	switch r.Method {
	case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
		return r.Header.Get(server.TokenHeader) != ""
	}
	return false
}

// fromPage reports whether a request can have come from the page in the
// window: it is for the window's host, and nothing about it names another
// origin or another site.
func (h *Handler) fromPage(r *http.Request) bool {
	if r.Host != Host {
		return false
	}
	if o := r.Header.Get("Origin"); o != "" && o != h.system.origin {
		return false
	}
	if ref := r.Header.Get("Referer"); ref != "" && !strings.HasPrefix(ref, h.system.origin+"/") {
		return false
	}
	switch r.Header.Get("Sec-Fetch-Site") {
	case "", "same-origin", "none":
		return true
	}
	return false
}

func passedOn(path string) bool {
	return strings.HasPrefix(path, "/api/") || strings.HasPrefix(path, "/theme/")
}

// canonical gives the request's header names the form Header.Get looks for:
// MyGo on Android hands them on as the page wrote them.
func canonical(r *http.Request) *http.Request {
	for name := range r.Header {
		if http.CanonicalHeaderKey(name) == name {
			continue
		}
		header := make(http.Header, len(r.Header))
		for name, values := range r.Header {
			key := http.CanonicalHeaderKey(name)
			header[key] = append(header[key], values...)
		}
		r = r.Clone(r.Context())
		r.Header = header
		break
	}
	return r
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	r = canonical(r)
	safe := r.Method == http.MethodGet || r.Method == http.MethodHead
	switch {
	case passedOn(r.URL.Path):
		if !h.fromPage(r) {
			http.Error(w, "cross-origin request refused", http.StatusForbidden)
			return
		}
		if h.badPort() {
			http.Error(w, h.system.badSetting, http.StatusBadGateway)
			return
		}
		if h.readOnly.Load() && !safe {
			http.Error(w, "this window only reads", http.StatusForbidden)
			return
		}
		h.pass(w, r)
	case !safe:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	case r.URL.Path == prdrafts.MermaidFramePath:
		h.frame.ServeHTTP(w, r) // sends its own, stricter headers
	case r.URL.Path == "/shell/ready":
		// The "not connected" page asks this until the server answers.
		w.Header().Set("Cache-Control", "no-store")
		if _, ok := h.Theme(r.Context()); !ok {
			http.Error(w, "the monitor does not answer", http.StatusBadGateway)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	default:
		h.serveFile(w, r)
	}
}

// pass hands a request to the server, with what the system's web view needs of
// an event stream.
func (h *Handler) pass(w http.ResponseWriter, r *http.Request) {
	if h.system.namedStreams {
		if name := r.URL.Query().Get(streamParam); name != "" {
			ctx, done := h.streams.begin(r.Context(), name)
			defer done()
			r = r.WithContext(ctx)
		}
	}
	if h.system.padding != nil {
		w = &padded{ResponseWriter: w, pad: h.system.padding}
	}
	h.proxy.ServeHTTP(w, r)
}

// badPort reports that no port could be taken from the settings (port.go):
// the window then asks no server.
func (h *Handler) badPort() bool { return h.upstream.Load().Port() == "0" }

// Theme asks the server for the configuration's ui.theme. ok is false when no
// monitor answers.
func (h *Handler) Theme(ctx context.Context) (theme string, ok bool) {
	if h.badPort() {
		return "", false
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, h.upstream.Load().String()+"/api/snapshot", nil)
	if err != nil {
		return "", false
	}
	res, err := h.client.Do(req)
	if err != nil {
		return "", false
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return "", false
	}
	var snap struct {
		App struct {
			Name string `json:"name"`
			UI   struct {
				Theme string `json:"theme"`
			} `json:"ui"`
		} `json:"app"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 32<<20)).Decode(&snap); err != nil || snap.App.Name == "" {
		return "", false
	}
	if h.Themed != nil {
		h.Themed(snap.App.UI.Theme)
	}
	return snap.App.UI.Theme, true
}

// stampTheme adds data-ui-theme="<t>" to the page's <html> element, as the
// server does when it serves the page itself (internal/server).
func stampTheme(page []byte, t string) []byte {
	switch t {
	case "dark", "light", "system":
	default:
		return page
	}
	return insert(page, "<html", ` data-ui-theme="`+t+`"`, true)
}

// insert puts text before the first mark, or after it.
func insert(page []byte, mark, text string, after bool) []byte {
	i := bytes.Index(page, []byte(mark))
	if i < 0 {
		return page
	}
	if after {
		i += len(mark)
	}
	out := make([]byte, 0, len(page)+len(text))
	out = append(out, page[:i]...)
	out = append(out, text...)
	return append(out, page[i:]...)
}

func (h *Handler) serveFile(w http.ResponseWriter, r *http.Request) {
	header := w.Header()
	header.Set("Content-Security-Policy", server.ContentSecurityPolicy)
	header.Set("X-Content-Type-Options", "nosniff")
	header.Set("Referrer-Policy", "no-referrer")
	header.Set("Permissions-Policy", server.PermissionsPolicy)
	name := strings.TrimPrefix(r.URL.Path, "/")
	if name == "" {
		name = "index.html"
	}
	theme, connected := "", true
	if name == "index.html" {
		if theme, connected = h.Theme(r.Context()); !connected {
			name = "shell/offline.html"
		}
	}
	data, err := h.file(name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if name == "shell/offline.html" && h.badPort() {
		data = bytes.Replace(data, []byte(">Not connected<"), []byte(">"+h.system.badSetting+"<"), 1)
	}
	if name == "index.html" || name == "shell/offline.html" {
		data = insert(stampTheme(data, theme), "</head>", h.system.parts, false)
	}
	header.Set("Content-Type", server.ContentType(name))
	header.Set("Cache-Control", "no-cache")
	header.Set("Content-Length", strconv.Itoa(len(data)))
	if r.Method == http.MethodHead {
		return
	}
	w.Write(data)
}

func (h *Handler) file(name string) ([]byte, error) {
	if !fs.ValidPath(name) {
		return nil, errors.New("bad name")
	}
	for part := range strings.SplitSeq(name, "/") {
		if strings.HasPrefix(part, ".") {
			return nil, errors.New("hidden")
		}
	}
	if strings.HasPrefix(name, "shell/") {
		return shellFiles.ReadFile(name)
	}
	return fs.ReadFile(h.files, name)
}

// frameOnly takes the one route of the PR previews that is a page and not
// data: the sandboxed diagram frame, which a server started with -no-web
// does not serve.
type frameOnly struct{ h http.Handler }

func (f *frameOnly) Handle(pattern string, h http.Handler) {
	if pattern == "GET "+prdrafts.MermaidFramePath {
		f.h = h
	}
}

func diagramFrame() http.Handler {
	var f frameOnly
	prdrafts.New(prdrafts.Options{}).Register(&f)
	if f.h == nil {
		return http.NotFoundHandler()
	}
	return f.h
}
