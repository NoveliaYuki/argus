package page

// A download of the page (the container log) is fetched from the server by the
// app. It never replaces a file, has its name only once it is whole (see keep),
// and nothing is opened. MyGo's web view saves nothing of the app's own scheme,
// so the page asks for it (shell/download.js).

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

// maxName is the longest name a saved file gets, in bytes, before the number
// that keeps it apart from another.
const maxName = 200

// safeName makes a file name of what a server suggests: no folder, no hidden
// file, no control or direction characters.
func safeName(name string) string {
	name = strings.Map(func(r rune) rune {
		switch {
		case r == '/' || r == '\\' || r == ':':
			return '-'
		case unicode.IsControl(r) || unicode.Is(unicode.Cf, r) || r == utf8.RuneError:
			return -1
		}
		return r
	}, name)
	name = strings.TrimLeft(strings.TrimSpace(name), ". -")
	if len(name) > maxName {
		ext := filepath.Ext(name)
		if len(ext) > 20 {
			ext = ""
		}
		name = strings.ToValidUTF8(name[:maxName-len(ext)], "") + ext
	}
	if name == "" {
		return "download"
	}
	return name
}

// partPattern names a file while it is written: hidden, and no download's name,
// as safeName lets none begin with a dot. A killed app leaves it behind.
const partPattern = ".argus-*.part"

// link is os.Link; a test stands in a folder without hard links.
var link = os.Link

// keep gives the whole file part the name in dir, or "name (2)" and so on when
// that is taken, and returns where it is. It never replaces a file. The caller
// removes part, which is still there after a link. Without hard links the name
// is, for the moment of the rename, that of an empty file.
func keep(part, dir, name string) (string, error) {
	ext := filepath.Ext(name)
	stem := strings.TrimSuffix(name, ext)
	for n := 1; n < 1000; n++ {
		if n > 1 {
			name = fmt.Sprintf("%s (%d)%s", stem, n, ext)
		}
		to := filepath.Join(dir, name)
		err := link(part, to)
		if err == nil {
			return to, nil
		}
		if errors.Is(err, fs.ErrExist) {
			continue
		}
		// A folder without hard links: an empty file holds the name, which no
		// one else then gets, and the whole one is renamed over it.
		held, err := os.OpenFile(to, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if errors.Is(err, fs.ErrExist) {
			continue
		}
		if err != nil {
			return "", err
		}
		err = held.Close()
		if err == nil {
			err = os.Rename(part, to)
		}
		if err != nil {
			_ = os.Remove(to) // ours: it held the name; the error told is the move's
			return "", err
		}
		return to, nil
	}
	return "", errors.New("too many files of that name")
}

// downloading are the downloads under way, which end with the app.
type downloading struct {
	mu    sync.Mutex
	ended bool
	// alive is done once the app ends.
	alive context.Context
	end   context.CancelFunc
	under sync.WaitGroup
}

// begin counts a download, unless the app is ending.
func (d *downloading) begin() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.ended {
		return false
	}
	d.under.Add(1)
	return true
}

// End gives up the downloads under way and returns once they have removed
// what they wrote; no further one begins.
func (h *Handler) End() {
	d := &h.downloading
	d.mu.Lock()
	d.ended = true
	d.mu.Unlock()
	d.end()
	d.under.Wait()
}

// save writes what an address of the page answers into dir and returns the
// file. Only the addresses that are passed on to the server can be saved.
func (h *Handler) save(ctx context.Context, address, dir string) (string, error) {
	u, err := url.Parse(address)
	if err != nil || u.Scheme+"://"+u.Host != h.system.origin || !passedOn(path.Clean(u.Path)) || h.badPort() {
		return "", fmt.Errorf("not something to save: %q", address)
	}
	if !h.downloading.begin() {
		return "", errors.New("the app is ending")
	}
	defer h.downloading.under.Done()
	from := *h.upstream.Load()
	from.Path, from.RawPath, from.RawQuery = u.Path, u.RawPath, u.RawQuery
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	defer context.AfterFunc(h.downloading.alive, cancel)()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, from.String(), nil)
	if err != nil {
		return "", err
	}
	res, err := h.long.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return "", fmt.Errorf("the server answered %s", res.Status)
	}
	name := path.Base(u.Path)
	if _, p, err := mime.ParseMediaType(res.Header.Get("Content-Disposition")); err == nil && p["filename"] != "" {
		name = p["filename"]
	}
	f, err := os.CreateTemp(dir, partPattern)
	if err != nil {
		return "", err
	}
	// Ours, and gone already if it was renamed: the removal then fails.
	defer func() { _ = os.Remove(f.Name()) }()
	_, err = io.Copy(f, res.Body)
	if closed := f.Close(); err == nil {
		err = closed
	}
	if err != nil {
		return "", err
	}
	return keep(f.Name(), dir, safeName(name))
}

// saveAs fetches an address into a folder of its own under root and hands the
// file to ask, which lets the person choose where a copy goes and returns ""
// when they chose nowhere. It returns the file's name, or "" then. The folder
// is removed afterwards.
func (h *Handler) saveAs(ctx context.Context, address, root string, ask func(path, name string) (string, error)) (string, error) {
	dir, err := os.MkdirTemp(root, "argus-save-*")
	if err != nil {
		return "", err
	}
	defer func() { _ = os.RemoveAll(dir) }() // ours
	path, err := h.save(ctx, address, dir)
	if err != nil {
		return "", err
	}
	to, err := ask(path, filepath.Base(path))
	if err != nil || to == "" {
		return "", err
	}
	return filepath.Base(path), nil
}

// Downloads is the service the page calls (mygo.Bind): Downloads.Save, which
// each system does its own way (download_darwin.go, download_android.go).
type Downloads struct{ Handler *Handler }
