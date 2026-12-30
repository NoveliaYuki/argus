package prdrafts

// The diagram frame of the "Render like GitHub" mode.
//
// Each mermaid diagram of a description is drawn inside its own sandboxed
// frame: GET /frames/mermaid.html, a document that holds the program's own
// copy of mermaid (thirdparty/mermaid, see docs/THIRD-PARTY.md) and a small
// script (frame/mermaid-frame.js) inline. The page loads it into an
// <iframe sandbox="allow-scripts"> only when a description has a diagram,
// sends it the diagram's source with postMessage and gets back only the
// height to give the frame.
//
// The document is sent with its own headers instead of the page's:
//
//   - Content-Security-Policy: nothing may be fetched (no connect, image,
//     font, frame or script source), the two inline scripts run only by
//     their SHA-256 hashes, inline styles are allowed (mermaid styles its
//     drawing), "sandbox allow-scripts" (an opaque origin even when the
//     address is opened directly), and "frame-ancestors 'self'": only the
//     monitor page may show it;
//   - X-Frame-Options: SAMEORIGIN instead of DENY, for the same reason.
//
// Because both scripts are inline, the frame never asks the server for
// anything, so no request from an opaque origin has to be let through.

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net/http"
	"strings"
	"sync"

	_ "embed"
)

// MermaidFramePath is where the diagram frame is served.
const MermaidFramePath = "/frames/mermaid.html"

//go:embed thirdparty/mermaid/mermaid.min.js
var mermaidJS string

//go:embed frame/mermaid-frame.js
var mermaidFrameJS string

var (
	frameOnce sync.Once
	frameDoc  []byte
	frameCSP  string
	frameETag string
	frameErr  error
)

// scriptSafe: the text can sit inside a <script> element without ending
// it early or changing how the HTML parser reads it.
func scriptSafe(js string) bool {
	l := strings.ToLower(js)
	return !strings.Contains(l, "</script") && !strings.Contains(l, "<script")
}

func cspHash(js string) string {
	sum := sha256.Sum256([]byte(js))
	return "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
}

// buildMermaidFrame assembles the frame document and its policy once.
func buildMermaidFrame() ([]byte, string, string, error) {
	frameOnce.Do(func() {
		if !scriptSafe(mermaidJS) || !scriptSafe(mermaidFrameJS) {
			frameErr = errors.New("a frame script cannot be inlined")
			return
		}
		var b strings.Builder
		b.WriteString("<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\">" +
			"<meta name=\"color-scheme\" content=\"dark light\">" +
			"<meta name=\"referrer\" content=\"no-referrer\"><title>Diagram</title><style>" +
			"html,body{margin:0;padding:0;background:transparent;color:canvastext;overflow:hidden}" +
			"#diagram{display:flex;justify-content:center;padding:16px 8px;box-sizing:border-box;min-height:40px}" +
			"#diagram svg{max-width:100%;height:auto}" +
			"</style></head><body><div id=\"diagram\" role=\"img\" aria-label=\"Diagram\"></div>\n<script>")
		b.WriteString(mermaidJS)
		b.WriteString("</script>\n<script>")
		b.WriteString(mermaidFrameJS)
		b.WriteString("</script>\n</body></html>\n")
		frameDoc = []byte(b.String())
		frameCSP = "default-src 'none'; script-src " + cspHash(mermaidJS) + " " + cspHash(mermaidFrameJS) + "; " +
			"style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; " +
			"base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts"
		sum := sha256.Sum256(frameDoc)
		frameETag = `"` + hex.EncodeToString(sum[:8]) + `"`
	})
	return frameDoc, frameCSP, frameETag, frameErr
}

func (s *Service) handleMermaidFrame(w http.ResponseWriter, r *http.Request) {
	doc, csp, etag, err := buildMermaidFrame()
	if err != nil {
		http.Error(w, "the diagram frame is not available", http.StatusInternalServerError)
		return
	}
	h := w.Header()
	h.Set("Content-Security-Policy", csp)
	h.Set("X-Frame-Options", "SAMEORIGIN")
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Cache-Control", "no-cache")
	h.Set("ETag", etag)
	if match := r.Header.Get("If-None-Match"); match != "" && match == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	if r.Method == http.MethodHead {
		return
	}
	w.Write(doc)
}
