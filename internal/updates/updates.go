// Package updates serves the files the app updates itself from: what
// `mygo build` writes into the folder that updates.dir names.
package updates

import (
	"errors"
	"io/fs"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"
)

// RoutePath is the path Handler is registered at, for GET.
const RoutePath = "/updates/{name...}"

const (
	target  = `(darwin|linux|windows)-(arm64|amd64|universal)`
	version = `[0-9]+\.[0-9]+\.[0-9]+`
	slug    = `[a-z][a-z0-9]*(-[a-z][a-z0-9]*)*`
)

// served are the names `mygo build` gives a manifest, an archive and a delta.
var served = regexp.MustCompile(`^(update-` + target + `\.json|` +
	slug + `-` + version + `-` + target + `\.tar\.gz|` +
	slug + `-` + version + `-to-` + version + `-` + target + `\.delta)$`)

// Handler serves the plain files of dir that have such a name, and nothing
// else: no listing, no folder and no link. Without a dir there is nothing to
// serve. While dir can be read and holds no manifest, the manifest's name is
// answered with 204: nothing was released, which the app tells from releases
// that cannot be served. Every refusal is a plain 404.
func Handler(dir string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := r.PathValue("name")
		if dir == "" || !served.MatchString(name) {
			http.NotFound(w, r)
			return
		}
		root, err := os.OpenRoot(dir)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer func() { _ = root.Close() }() // only read
		manifest := strings.HasSuffix(name, ".json")
		before, err := root.Lstat(name)
		if manifest && errors.Is(err, fs.ErrNotExist) {
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if err != nil || !before.Mode().IsRegular() {
			http.NotFound(w, r)
			return
		}
		f, size, ok := open(root, name, before)
		if !ok {
			http.NotFound(w, r)
			return
		}
		defer func() { _ = f.Close() }() // only read
		h := w.Header()
		h.Set("Cache-Control", "no-store")
		h.Set("Content-Type", "application/octet-stream")
		if manifest {
			h.Set("Content-Type", "application/json")
		}
		if size == 0 {
			h.Set("Content-Length", "0")
			return
		}
		http.ServeContent(w, r, name, time.Time{}, f)
	})
}

// open opens the plain file of that name in root, so that nothing outside
// the folder is read, whatever is put in the file's place after the look
// (before).
func open(root *os.Root, name string, before fs.FileInfo) (*os.File, int64, bool) {
	f, err := root.Open(name)
	if err != nil {
		return nil, 0, false
	}
	after, err := f.Stat()
	if err != nil || !os.SameFile(before, after) {
		_ = f.Close() // nothing was written
		return nil, 0, false
	}
	return f, after.Size(), true
}
