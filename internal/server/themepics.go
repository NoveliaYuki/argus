package server

import (
	"bytes"
	"fmt"
	"hash/crc32"
	"net/http"
	"time"
)

// handleThemePicture serves one picture of the pack in use: a
// sprite sheet the pack's items name, checked and stripped of metadata when
// the pack was loaded. Only those exact names are served, from memory, with
// the type the file was found to have (never one taken from its name).
func (s *Server) handleThemePicture(w http.ResponseWriter, r *http.Request) {
	if s.opts.Theme == nil {
		http.NotFound(w, r)
		return
	}
	p := s.opts.Theme.Current()
	f := p.Pics[r.PathValue("name")]
	if f == nil {
		http.NotFound(w, r)
		return
	}
	h := w.Header()
	h.Set("Content-Type", f.Type)
	h.Set("Cache-Control", "no-cache")
	h.Set("ETag", fmt.Sprintf(`"%s-%08x"`, p.ID, crc32.ChecksumIEEE(f.Data)))
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(f.Data))
}
