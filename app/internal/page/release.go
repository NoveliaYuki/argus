package page

// What the app's updater needs of the monitor: the releases it serves, and
// word of when it is there again.

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"runtime"
)

// Releases gives MyGo's updater (mygo.UpdateSource) the releases that the
// monitor serves from its updates.dir, over the loopback. MyGo checks each
// file against the app's public key, wherever it came from.
type Releases struct{ Handler *Handler }

// ErrUnreleased says that the monitor can serve releases and has no manifest
// (204): nothing was released yet. A monitor that cannot serve them answers
// otherwise.
var ErrUnreleased = errors.New("nothing was released to the monitor")

// Manifest returns the manifest of this Mac's kind.
func (s Releases) Manifest(ctx context.Context, _ bool) (io.ReadCloser, error) {
	return s.Handler.release(ctx, "update-"+runtime.GOOS+"-"+runtime.GOARCH+".json")
}

// Open returns a file the manifest names. Only the file's name is taken
// from its address: every release comes from the monitor.
func (s Releases) Open(ctx context.Context, address string) (io.ReadCloser, error) {
	return s.Handler.release(ctx, path.Base(address))
}

func (h *Handler) release(ctx context.Context, name string) (io.ReadCloser, error) {
	if h.badPort() {
		return nil, errors.New("the port setting cannot be used")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, h.upstream.Load().String()+"/updates/"+url.PathEscape(name), nil)
	if err != nil {
		return nil, err
	}
	res, err := h.long.Do(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		if res.StatusCode == http.StatusNoContent {
			return nil, fmt.Errorf("%s: %w", name, ErrUnreleased)
		}
		return nil, fmt.Errorf("%s: the monitor answers %s", name, res.Status)
	}
	return res.Body, nil
}

// stream is the path of the monitor's live stream.
const stream = "/api/stream"

// answered watches the live stream: when it opens for the first time, or
// again after it or a request broke off, Back is told.
func (h *Handler) answered(res *http.Response) error {
	if res.Request.URL.Path != stream || res.StatusCode != http.StatusOK {
		return nil
	}
	if !h.heard.Swap(true) && h.Back != nil {
		go h.Back()
	}
	res.Body = &watched{ReadCloser: res.Body, broke: func() {
		// A stream the page let go of has not broken.
		if res.Request.Context().Err() == nil {
			h.heard.Store(false)
		}
	}}
	return nil
}

// watched is a body that tells when its sender ends it.
type watched struct {
	io.ReadCloser
	broke func()
}

func (w *watched) Read(p []byte) (int, error) {
	n, err := w.ReadCloser.Read(p)
	if err != nil {
		w.broke()
	}
	return n, err
}
