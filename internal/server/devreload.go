package server

import (
	"bytes"
	"fmt"
	"io/fs"
	"net/http"
	"sync"
	"time"
)

// Live reload for the -web-dir development mode (Options.LiveReload).
//
// The server reports a version of the web folder at GET /api/dev/version
// and the page, through the script web/dev/livereload.js, polls it and
// reloads itself when it changes. Nothing of this exists without the
// option: the route is not registered, the page gets no script tag, and the
// script lives in web/dev, which the embedded build does not include (see
// web/web.go), so the product never ships or runs it.

// devScript is the script's place in the web folder.
const devScript = "dev/livereload.js"

// devVersionTTL is how long a computed version is reused, so that many
// pages polling at once cost one walk of the folder.
const devVersionTTL = 250 * time.Millisecond

type devVersion struct {
	// Version changes when any file of the folder is added, removed,
	// resized or touched.
	Version string `json:"version"`
	// Code is the same without the stylesheets: while it stays and only
	// Version changes, the page may swap its stylesheets instead of
	// reloading.
	Code  string `json:"code"`
	Files int    `json:"files"`
	// Newest is the latest modification time (RFC 3339, UTC).
	Newest string `json:"newest"`
}

// devWatch computes and caches the version of the web folder.
type devWatch struct {
	fsys fs.FS
	now  func() time.Time // the clock of the cache (tests move it)

	mu   sync.Mutex
	at   time.Time
	last devVersion
}

func newDevWatch(fsys fs.FS) *devWatch {
	return &devWatch{fsys: fsys, now: time.Now}
}

// get returns the version, computed at most every devVersionTTL; fresh
// forces a new walk.
func (d *devWatch) get(fresh bool) devVersion {
	d.mu.Lock()
	defer d.mu.Unlock()
	if t := d.now(); fresh || d.at.IsZero() || t.Sub(d.at) >= devVersionTTL || t.Before(d.at) {
		d.last = d.compute()
		d.at = t
	}
	return d.last
}

// compute walks the folder once. Hidden files and folders are skipped, as
// the server never serves them.
func (d *devWatch) compute() devVersion {
	var n, nCode int
	var newest, newestCode time.Time
	var size, sizeCode int64
	_ = fs.WalkDir(d.fsys, ".", func(p string, e fs.DirEntry, err error) error {
		if err != nil {
			return nil // a file that vanishes while walking is a change anyway
		}
		if p != "." && hiddenPath(p) {
			if e.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if e.IsDir() {
			return nil
		}
		info, err := e.Info()
		if err != nil {
			return nil
		}
		mt, sz := info.ModTime(), info.Size()
		n++
		size += sz
		if mt.After(newest) {
			newest = mt
		}
		if !isStylesheet(p) {
			nCode++
			sizeCode += sz
			if mt.After(newestCode) {
				newestCode = mt
			}
		}
		return nil
	})
	return devVersion{
		Version: fmt.Sprintf("%d-%d-%d", n, newest.UnixNano(), size),
		Code:    fmt.Sprintf("%d-%d-%d", nCode, newestCode.UnixNano(), sizeCode),
		Files:   n,
		Newest:  newest.UTC().Format(time.RFC3339Nano),
	}
}

func isStylesheet(name string) bool {
	return len(name) > 4 && name[len(name)-4:] == ".css"
}

func (s *Server) handleDevVersion(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, s.dev.get(false))
}

// withDevReload adds the live-reload script to the page, with the version
// the page was served at (so a change between serving and the first poll is
// not missed). A folder without the script gets the page as it is.
func (s *Server) withDevReload(page []byte) []byte {
	if s.dev == nil {
		return page
	}
	if st, err := fs.Stat(s.opts.Web, devScript); err != nil || !st.Mode().IsRegular() {
		return page
	}
	i := bytes.Index(page, []byte("</head>"))
	if i < 0 {
		return page
	}
	v := s.dev.get(true)
	tag := `<script src="/` + devScript + `" data-version="` + htmlAttr(v.Version) + `" data-code="` + htmlAttr(v.Code) + `" defer></script>` + "\n"
	out := make([]byte, 0, len(page)+len(tag))
	out = append(out, page[:i]...)
	out = append(out, tag...)
	return append(out, page[i:]...)
}
