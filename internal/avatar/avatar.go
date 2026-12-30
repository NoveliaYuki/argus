// Package avatar serves the picture of the owner's GitHub account that the
// PR previews show beside the author of a draft.
//
// The page may load nothing from another address (its Content-Security-Policy
// allows images from itself only), so the server does the one outgoing
// request: a GET of https://github.com/<login>.png?size=80 with a timeout,
// a size limit and a check that the answer decodes as a PNG, JPEG or GIF
// picture. The picture is re-encoded to PNG (which drops every piece of
// metadata), cached in the state folder, refreshed at most once a day with
// If-None-Match, and served from the program's own address. A local file
// (prDrafts.authorAvatar) goes through the same checks and wins. On any
// failure there is no picture and the page keeps its initial avatar.
package avatar

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	"image/png"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Path is where the picture is served.
const Path = "/api/avatar/author.png"

const (
	// Host is the only host the request goes to (the redirect GitHub
	// answers with stays on its own hosts).
	Host = "github.com"
	// Timeout bounds one request.
	Timeout = 5 * time.Second
	// MaxBytes bounds what is read (a file or an answer).
	MaxBytes = 1 << 20
	// MaxSide bounds the width and the height in pixels.
	MaxSide = 4096
	// Refresh is the shortest time between two requests when it worked.
	Refresh = 24 * time.Hour
	// RetryAfter is the shortest time before trying again after a failure.
	RetryAfter = time.Hour
)

// Options configure a Service.
type Options struct {
	// Login is the GitHub login ("" : no request is ever made).
	Login string
	// File is a local picture (already expanded); it wins over Login.
	File string
	// Dir is the state folder for the cache ("" keeps it in memory only).
	Dir string
	// Base replaces "https://github.com" (tests and the browser checks
	// point it at a stand-in on this computer; main.go allows only
	// loopback addresses).
	Base string
	// Client replaces the HTTP client (its Timeout should be Timeout).
	Client *http.Client
	Now    func() time.Time
	Log    *log.Logger
}

// Service holds the picture.
type Service struct {
	o Options

	mu       sync.Mutex
	png      []byte
	etag     string // the server's validator of the cached answer
	sum      string // validator of the served PNG
	checked  time.Time
	failed   time.Time
	fileMod  time.Time
	loaded   bool
	requests int
}

type meta struct {
	Login   string    `json:"login"`
	ETag    string    `json:"etag"`
	Checked time.Time `json:"checked"`
}

// New returns a Service, or nil when neither a login nor a file is set.
func New(o Options) *Service {
	if o.Login == "" && o.File == "" {
		return nil
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Base == "" {
		o.Base = "https://" + Host
	}
	if o.Client == nil {
		o.Client = &http.Client{Timeout: Timeout}
	}
	c := *o.Client
	c.CheckRedirect = checkRedirect(o.Base)
	o.Client = &c
	return &Service{o: o}
}

// Requests counts the requests made to the network (for tests).
func (s *Service) Requests() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.requests
}

func checkRedirect(base string) func(*http.Request, []*http.Request) error {
	bu, _ := url.Parse(base)
	return func(req *http.Request, via []*http.Request) error {
		if len(via) >= 3 {
			return errors.New("too many redirects")
		}
		h := req.URL.Hostname()
		if bu != nil && bu.Scheme == "http" {
			if h == bu.Hostname() {
				return nil
			}
			return errors.New("redirect to another host")
		}
		if req.URL.Scheme != "https" || !(h == Host || strings.HasSuffix(h, ".githubusercontent.com")) {
			return errors.New("redirect to another host")
		}
		return nil
	}
}

func (s *Service) logf(format string, a ...any) {
	if s.o.Log != nil {
		s.o.Log.Printf("avatar: "+format, a...)
	}
}

// Decode checks a picture and returns it as PNG without metadata.
func Decode(b []byte) ([]byte, error) {
	if len(b) > MaxBytes {
		return nil, errors.New("the picture is larger than 1 MB")
	}
	if len(b) >= 12 && string(b[:4]) == "RIFF" && string(b[8:12]) == "WEBP" {
		return nil, errors.New("WebP pictures cannot be re-encoded by this program")
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(b))
	if err != nil {
		return nil, errors.New("not a PNG, JPEG or GIF picture")
	}
	if cfg.Width < 1 || cfg.Height < 1 || cfg.Width > MaxSide || cfg.Height > MaxSide {
		return nil, fmt.Errorf("the %s picture is %dx%d pixels (at most %d a side)", format, cfg.Width, cfg.Height, MaxSide)
	}
	img, _, err := image.Decode(bytes.NewReader(b))
	if err != nil {
		return nil, errors.New("the picture cannot be decoded")
	}
	var out bytes.Buffer
	if err := png.Encode(&out, img); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

func (s *Service) metaPath() string { return filepath.Join(s.o.Dir, "author-avatar.json") }
func (s *Service) pngPath() string  { return filepath.Join(s.o.Dir, "author-avatar.png") }

func (s *Service) set(png []byte) {
	s.png = png
	h := sha256.Sum256(png)
	s.sum = `"` + hex.EncodeToString(h[:8]) + `"`
}

func (s *Service) loadCache() {
	s.loaded = true
	if s.o.Dir == "" || s.o.Login == "" {
		return
	}
	mb, err := os.ReadFile(s.metaPath())
	if err != nil {
		return
	}
	var m meta
	if json.Unmarshal(mb, &m) != nil || m.Login != s.o.Login {
		return
	}
	pb, err := os.ReadFile(s.pngPath())
	if err != nil {
		return
	}
	if out, err := Decode(pb); err == nil {
		s.set(out)
		s.etag, s.checked = m.ETag, m.Checked
	}
}

func (s *Service) saveCache() {
	if s.o.Dir == "" {
		return
	}
	// The cache is best effort: a step that fails only costs a new download.
	_ = os.MkdirAll(s.o.Dir, 0o700)
	write := func(p string, b []byte) {
		tmp := p + ".tmp"
		if os.WriteFile(tmp, b, 0o600) == nil {
			_ = os.Rename(tmp, p)
		}
	}
	write(s.pngPath(), s.png)
	mb, _ := json.Marshal(meta{Login: s.o.Login, ETag: s.etag, Checked: s.checked})
	write(s.metaPath(), mb)
}

// Get returns the PNG to serve and its validator; ok is false when there
// is none. It may make the one request (at most Timeout long) when the
// cache is empty or older than a day.
func (s *Service) Get() (png []byte, validator string, ok bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.o.File != "" {
		s.readFile()
		return s.png, s.sum, s.png != nil
	}
	if !s.loaded {
		s.loadCache()
	}
	now := s.o.Now()
	due := s.png == nil || now.Sub(s.checked) >= Refresh
	if due && (s.failed.IsZero() || now.Sub(s.failed) >= RetryAfter) {
		s.fetch(now)
	}
	return s.png, s.sum, s.png != nil
}

// readFile reads the local picture again when its modification time moved.
func (s *Service) readFile() {
	fi, err := os.Stat(s.o.File)
	if err != nil || !fi.Mode().IsRegular() || fi.Size() > MaxBytes {
		if !s.fileMod.IsZero() || s.png != nil {
			s.logf("the picture file cannot be used (missing, not a plain file or over 1 MB)")
		}
		s.png, s.fileMod = nil, time.Time{}
		return
	}
	if fi.ModTime().Equal(s.fileMod) {
		return
	}
	s.fileMod = fi.ModTime()
	s.png = nil
	f, err := os.Open(s.o.File)
	if err != nil {
		return
	}
	defer func() { _ = f.Close() }() // only read from
	b, err := io.ReadAll(io.LimitReader(f, MaxBytes+1))
	if err == nil {
		var out []byte
		if out, err = Decode(b); err == nil {
			s.set(out)
			return
		}
	}
	s.logf("the picture file is not used: %v", err)
}

// fetch makes the request; the caller holds s.mu.
func (s *Service) fetch(now time.Time) {
	s.requests++
	u := strings.TrimRight(s.o.Base, "/") + "/" + url.PathEscape(s.o.Login) + ".png?size=80"
	ctx, cancel := context.WithTimeout(context.Background(), Timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		s.failed = now
		return
	}
	req.Header.Set("User-Agent", "agent-monitor")
	req.Header.Set("Accept", "image/png,image/jpeg,image/gif")
	if s.etag != "" && s.png != nil {
		req.Header.Set("If-None-Match", s.etag)
	}
	resp, err := s.o.Client.Do(req)
	if err != nil {
		s.failed = now
		s.logf("the request failed")
		return
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusNotModified && s.png != nil:
		s.checked, s.failed = now, time.Time{}
		s.saveCache()
		return
	case resp.StatusCode != http.StatusOK:
		s.failed = now
		s.logf("the answer was %d", resp.StatusCode)
		return
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, MaxBytes+1))
	if err != nil {
		s.failed = now
		s.logf("the answer could not be read")
		return
	}
	out, err := Decode(b)
	if err != nil {
		s.failed = now
		s.logf("the answer is not used: %v", err)
		return
	}
	s.set(out)
	s.etag, s.checked, s.failed = resp.Header.Get("ETag"), now, time.Time{}
	s.saveCache()
}

// ServeHTTP serves the picture, or 404 when there is none.
func (s *Service) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	b, v, ok := s.Get()
	if !ok {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("ETag", v)
	w.Header().Set("Cache-Control", "private, max-age=3600")
	if r.Header.Get("If-None-Match") == v {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Write(b)
}
