package server

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"maps"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
)

// A seamless reload. The page's first response carries what its
// first frame needs, so that nothing is fetched before the first render:
//
//   - the current picture (bots, teams, board, log head) as a JSON data
//     block, which the browser never runs (a type of application/json is
//     not a script; the Content-Security-Policy stays as strict as it was);
//   - the checked theme pack's bundle in the same block and its stylesheet
//     as a <style> element at the end of <head> (style-src already allows inline styles);
//   - a preload hint for the first frame of each picture item, inert in a
//     <template> until app/theme-boot.js knows that slimes will be drawn;
//   - gzip for every text answer, ETags for the files.
//
// The page marks its place with bootMarker in index.html; a page without
// the marker is served as it is.
const bootMarker = "<!--am-boot-->"

// maxPreloads limits the preload hints of picture sheets.
const maxPreloads = 8

type bootData struct {
	Snapshot json.RawMessage `json:"snapshot,omitempty"`
	Theme    json.RawMessage `json:"theme,omitempty"`
	ThemeID  string          `json:"themeId,omitempty"`
}

// htmlSafe makes JSON safe inside a data block of an HTML page: "<" can
// only occur inside a string there, where its escape means the same.
func htmlSafe(b []byte) []byte {
	return bytes.ReplaceAll(b, []byte("<"), []byte(`\u003c`))
}

// bootHTML is the markup that goes where bootMarker stands: the preload hints
// and the data block (early), and the theme's stylesheet (late).
func (s *Server) bootHTML() (early, late []byte) {
	var out bytes.Buffer
	bd, sheet, hints := s.bootTheme()
	if len(hints) > 0 {
		out.WriteString(`<template id="am-pictures">`)
		out.Write(hints)
		out.WriteString("</template>\n")
	}
	if snap := s.opts.Collector.Peek(); len(snap.Bots) > 0 {
		if b, err := json.Marshal(snap); err == nil {
			bd.Snapshot = b
		}
	}
	if b, err := json.Marshal(bd); err == nil {
		out.WriteString(`<script type="application/json" id="am-boot">`)
		out.Write(htmlSafe(b))
		out.WriteString("</script>\n")
	}
	return out.Bytes(), sheet
}

// bootTheme is what the first frame takes from the theme pack: the data
// block's part, the stylesheet's element and the preload hints. All are empty
// without a pack whose bundle is JSON.
func (s *Server) bootTheme() (bd bootData, sheet, hints []byte) {
	if s.opts.Theme == nil {
		return bd, nil, nil
	}
	s.opts.Theme.Check()
	p := s.opts.Theme.Current()
	if p == nil || len(p.Bundle()) == 0 || !json.Valid(p.Bundle()) {
		return bd, nil, nil
	}
	bd.Theme, bd.ThemeID = p.Bundle(), p.ID
	has := func(sheet string) bool { return p.Pics[sheet] != nil }
	return bd, styleElement(p.CSS, p.ID), pictureHints(p.Bundle(), p.ID, has)
}

// styleElement is the pack's stylesheet as a <style> element; none for an
// empty one, or one that could end the element or open a comment.
func styleElement(css []byte, id string) []byte {
	if len(css) == 0 || bytes.Contains(bytes.ToLower(css), []byte("</style")) || bytes.Contains(css, []byte("<!--")) {
		return nil
	}
	var out bytes.Buffer
	out.WriteString(`<style id="mascots-theme-css" data-v="` + htmlAttr(id) + `">`)
	out.Write(css)
	out.WriteString("</style>\n")
	return out.Bytes()
}

// bundleItems is the part of a theme bundle that names the pictures.
type bundleItems struct {
	Items map[string]struct {
		Parts []struct {
			Pictures *struct {
				Clips map[string]struct {
					Sheet string `json:"sheet"`
				} `json:"clips"`
			} `json:"pictures"`
		} `json:"parts"`
	} `json:"items"`
}

// pictureHints preloads the sleeping sheet of the pictured items, at most
// maxPreloads of those has knows. They go in the items' order: the page's ETag
// is that of its bytes.
func pictureHints(bundle []byte, id string, has func(sheet string) bool) []byte {
	var b bundleItems
	if json.Unmarshal(bundle, &b) != nil {
		return nil
	}
	var hints bytes.Buffer
	seen := map[string]bool{}
	for _, item := range slices.Sorted(maps.Keys(b.Items)) {
		for _, part := range b.Items[item].Parts {
			if part.Pictures == nil || len(seen) >= maxPreloads {
				continue
			}
			c, ok := part.Pictures.Clips["sleep"]
			if !ok || c.Sheet == "" || seen[c.Sheet] || !has(c.Sheet) {
				continue
			}
			seen[c.Sheet] = true
			href := "/theme/pics/" + (&url.URL{Path: c.Sheet}).EscapedPath() + "?v=" + url.QueryEscape(id)
			hints.WriteString(`<link rel="preload" as="image" href="` + htmlAttr(href) + `">`)
		}
	}
	return hints.Bytes()
}

func htmlAttr(s string) string {
	return strings.NewReplacer("&", "&amp;", `"`, "&quot;", "<", "&lt;", ">", "&gt;").Replace(s)
}

// withBoot puts the boot markup in the page: the data and the hints where
// the marker stands, the pack's stylesheet last in <head>, after the page's
// own, so its rules come later in the cascade.
func (s *Server) withBoot(page []byte) []byte {
	i := bytes.Index(page, []byte(bootMarker))
	if i < 0 {
		return page
	}
	early, late := s.bootHTML()
	out := make([]byte, 0, len(page)+len(early)+len(late))
	out = append(out, page[:i]...)
	out = append(out, early...)
	rest := page[i+len(bootMarker):]
	if j := bytes.Index(rest, []byte("</head>")); j >= 0 {
		out = append(out, rest[:j]...)
		out = append(out, late...)
		rest = rest[j:]
	}
	return append(out, rest...)
}

// compressible says which answers are worth compressing.
func compressible(name string) bool {
	switch strings.ToLower(name[strings.LastIndex(name, ".")+1:]) {
	case "html", "css", "js", "mjs", "json", "svg", "map", "txt", "md", "webmanifest":
		return true
	}
	return false
}

func acceptsGzip(r *http.Request) bool {
	for _, part := range strings.Split(r.Header.Get("Accept-Encoding"), ",") {
		f := strings.Split(strings.TrimSpace(part), ";")
		if strings.EqualFold(strings.TrimSpace(f[0]), "gzip") {
			for _, q := range f[1:] {
				if strings.TrimSpace(q) == "q=0" {
					return false
				}
			}
			return true
		}
	}
	return false
}

func gzipBytes(data []byte) []byte {
	var b bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&b, gzip.BestSpeed)
	// Neither can fail: the writer under them is a buffer in memory.
	_, _ = zw.Write(data)
	_ = zw.Close()
	return b.Bytes()
}

// gzCache keeps the compressed form of each static file by its ETag.
type gzCache struct {
	mu sync.Mutex
	m  map[string][]byte
}

func (g *gzCache) get(key string, data []byte) []byte {
	g.mu.Lock()
	defer g.mu.Unlock()
	if b, ok := g.m[key]; ok {
		return b
	}
	if g.m == nil {
		g.m = map[string][]byte{}
	}
	b := gzipBytes(data)
	g.m[key] = b
	return b
}

// serveText answers with data, compressed when the browser accepts gzip, no
// range is asked for and the type is text; etag is the identity form's ETag
// (the gzip form adds "-gz"). With cache, the compressed form of a stable
// answer is kept by its ETag; otherwise it is made per request.
func (s *Server) serveText(w http.ResponseWriter, r *http.Request, name string, data []byte, etag string, cache bool) {
	h := w.Header()
	h.Set("Content-Type", ContentType(name))
	h.Set("Cache-Control", "no-cache")
	if s.opts.NoCache {
		h.Set("Cache-Control", "no-store")
	}
	body := data
	if compressible(name) && len(data) > 256 {
		h.Add("Vary", "Accept-Encoding")
		if acceptsGzip(r) && r.Header.Get("Range") == "" {
			if cache {
				body = s.gz.get(etag, data)
			} else {
				body = gzipBytes(data)
			}
			h.Set("Content-Encoding", "gzip")
			etag = strings.TrimSuffix(etag, `"`) + `-gz"`
		}
	}
	h.Set("ETag", etag)
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(body))
}

// pageETag is the ETag of a page that is made per request.
func pageETag(data []byte) string {
	sum := sha256.Sum256(data)
	return `"` + hex.EncodeToString(sum[:8]) + `"`
}
