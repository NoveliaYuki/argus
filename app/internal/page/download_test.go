package page

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

func TestASavedNameStaysInItsFolder(t *testing.T) {
	for given, want := range map[string]string{
		"web-20260101-120000.log":         "web-20260101-120000.log",
		"../../etc/hosts":                 "etc-hosts",
		"/tmp/a":                          "tmp-a",
		`..\a`:                            "a",
		".profile":                        "profile",
		"a\x00b\nc\u202egol.sh":           "abcgol.sh",
		"a:b":                             "a-b",
		"":                                "download",
		" .. ":                            "download",
		strings.Repeat("é", 300):          strings.Repeat("é", 100),
		strings.Repeat("a", 300) + ".log": strings.Repeat("a", 196) + ".log",
	} {
		if got := safeName(given); got != want {
			t.Errorf("%q: %q, want %q", given, got, want)
		}
	}
}

func TestADownloadNeverReplacesAFile(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/containers/a/log.txt":
			if r.URL.RawQuery != "tail=5" {
				t.Errorf("query %q", r.URL.RawQuery)
			}
			w.Header().Set("Content-Disposition", `attachment; filename="../web.log"`)
			fmt.Fprint(w, "new")
		case "/api/moved":
			http.Redirect(w, r, "/api/containers/a/log.txt", http.StatusFound)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(up.Close)
	u, _ := url.Parse(up.URL)
	h := New(1, true) // saving only reads
	h.upstream.Store(u)

	dir := t.TempDir()
	must(t, os.WriteFile(filepath.Join(dir, "web.log"), []byte("old"), 0o600))
	for _, want := range []string{"web (2).log", "web (3).log"} {
		got, err := h.save(context.Background(), Origin+"/api/containers/a/log.txt?tail=5", dir)
		if err != nil || got != filepath.Join(dir, want) {
			t.Fatalf("%q %v, want %s", got, err, want)
		}
		if data, _ := os.ReadFile(got); string(data) != "new" {
			t.Errorf("%s holds %q", want, data)
		}
	}
	if data, _ := os.ReadFile(filepath.Join(dir, "web.log")); string(data) != "old" {
		t.Errorf("the old file holds %q", data)
	}
	for _, address := range []string{
		Origin + "/api/missing",
		Origin + "/api/moved",
		Origin + "/app/main.js",
		Origin + "/api/../app/main.js",
		"http://example.invalid/api/x",
	} {
		if got, err := h.save(context.Background(), address, dir); err == nil {
			t.Errorf("%s was saved as %s", address, got)
		}
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 3 {
		t.Errorf("%d files", len(entries))
	}
}

func TestASaveAndAFailureAreSaid(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/web.log" {
			http.NotFound(w, r)
			return
		}
		fmt.Fprint(w, "new")
	}))
	t.Cleanup(up.Close)
	h := New(1, false)
	u, err := url.Parse(up.URL)
	if err != nil {
		t.Fatal(err)
	}
	h.upstream.Store(u)
	var said []string
	h.Say = func(text string) { said = append(said, text) }

	downloads := &Downloads{Handler: h}
	t.Cleanup(func() { mygo.App.SetPath(mygo.PathDownloads, "") })
	mygo.App.SetPath(mygo.PathDownloads, filepath.Join(t.TempDir(), "Downloads"))
	downloads.Save(Origin + "/api/web.log") // the folder is not there
	dir := filepath.Join(t.TempDir(), "Downloads")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	mygo.App.SetPath(mygo.PathDownloads, dir)
	downloads.Save(Origin + "/api/web.log")
	downloads.Save(Origin + "/api/missing")

	want := []string{NotSaved, "Saved web.log to Downloads", NotSaved}
	if !slices.Equal(said, want) {
		t.Errorf("said %q, want %q", said, want)
	}
}

// halfSent is a handler whose server sends the start of a download and then
// nothing more, until the request is given up.
func halfSent(t *testing.T) *Handler {
	t.Helper()
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "the first half")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}))
	t.Cleanup(up.Close)
	u, err := url.Parse(up.URL)
	if err != nil {
		t.Fatal(err)
	}
	h := New(1, false)
	h.upstream.Store(u)
	return h
}

func names(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var list []string
	for _, e := range entries {
		list = append(list, e.Name())
	}
	return list
}

// underWay waits until the download in dir has begun to be written.
func underWay(t *testing.T, dir string) string {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		if list := names(t, dir); len(list) > 0 {
			if data, _ := os.ReadFile(filepath.Join(dir, list[0])); len(data) > 0 {
				return list[0]
			}
		}
	}
	t.Fatal("nothing was written")
	return ""
}

// A run that is killed in the middle of a download leaves what was written, so
// that is never under the download's name, nor taken for one later.
func TestADownloadUnderWayDoesNotHaveItsName(t *testing.T) {
	h := halfSent(t)
	dir := t.TempDir()
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() {
		_, err := h.save(ctx, Origin+"/api/web.log", dir)
		done <- err
	}()
	part := underWay(t, dir)
	if !strings.HasPrefix(part, ".") || part == "web.log" {
		t.Errorf("written as %q", part)
	}
	cancel()
	if err := <-done; err == nil {
		t.Error("half a download was saved")
	}
	if list := names(t, dir); len(list) != 0 {
		t.Errorf("left %q", list)
	}
}

func TestADownloadEndsWithTheApp(t *testing.T) {
	h := halfSent(t)
	dir := t.TempDir()
	done := make(chan error, 1)
	go func() {
		// Given up with the test too, so that a failure does not hold it.
		_, err := h.save(t.Context(), Origin+"/api/web.log", dir)
		done <- err
	}()
	underWay(t, dir)
	ended := make(chan struct{})
	go func() {
		h.End()
		close(ended)
	}()
	// Well before the download's own time limit: End is what gives it up.
	select {
	case <-ended:
	case <-time.After(5 * time.Second):
		t.Fatal("End waits for the download instead of giving it up")
	}
	// What was written is gone by the time End returns: the process may then.
	if list := names(t, dir); len(list) != 0 {
		t.Errorf("left %q", list)
	}
	if err := <-done; err == nil {
		t.Error("half a download was saved")
	}
	if got, err := h.save(context.Background(), Origin+"/api/web.log", dir); err == nil || len(names(t, dir)) != 0 {
		t.Errorf("saved %q after the end: %v", got, err)
	}
}

// Downloads that end together each keep their own file, also where there are no
// hard links to take a name with.
func TestDownloadsThatEndTogetherReplaceNothing(t *testing.T) {
	t.Cleanup(func() { link = os.Link })
	link = func(string, string) error { return errors.ErrUnsupported }
	const together = 16
	for range 20 {
		dir := t.TempDir()
		var parts []string
		for i := range together {
			part := filepath.Join(dir, fmt.Sprintf(".%d.part", i))
			if err := os.WriteFile(part, []byte(strconv.Itoa(i)), 0o600); err != nil {
				t.Fatal(err)
			}
			parts = append(parts, part)
		}
		kept := make([]string, together)
		start := make(chan struct{})
		var wg sync.WaitGroup
		for i, part := range parts {
			wg.Go(func() {
				<-start
				got, err := keep(part, dir, "web.log")
				if err != nil {
					t.Error(err)
				}
				kept[i] = got
			})
		}
		close(start)
		wg.Wait()
		for i, got := range kept {
			if data, err := os.ReadFile(got); err != nil || string(data) != strconv.Itoa(i) {
				t.Fatalf("download %d, kept as %s, holds %q: %v", i, filepath.Base(got), data, err)
			}
		}
		if list := names(t, dir); len(list) != together {
			t.Fatalf("left %q", list)
		}
	}
}

// What a killed run left is not a download's: the next one takes the name. A
// folder without hard links still loses no file.
func TestAWholeFileTakesAFreeName(t *testing.T) {
	t.Cleanup(func() { link = os.Link })
	for name, with := range map[string]func(string, string) error{
		"links":    os.Link,
		"no links": func(string, string) error { return errors.ErrUnsupported },
	} {
		link = with
		dir := t.TempDir()
		for file, text := range map[string]string{"web.log": "old", ".argus-1.part": "cut"} {
			if err := os.WriteFile(filepath.Join(dir, file), []byte(text), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		for _, want := range []string{"web (2).log", "web (3).log"} {
			part := filepath.Join(dir, ".argus-2.part")
			if err := os.WriteFile(part, []byte("new"), 0o600); err != nil {
				t.Fatal(err)
			}
			got, err := keep(part, dir, "web.log")
			if err != nil || got != filepath.Join(dir, want) {
				t.Fatalf("%s: %q %v, want %s", name, got, err, want)
			}
			// Without hard links the file was moved, not copied.
			if err := os.Remove(part); err != nil && !errors.Is(err, fs.ErrNotExist) {
				t.Fatal(err)
			}
		}
		if data, _ := os.ReadFile(filepath.Join(dir, "web.log")); string(data) != "old" {
			t.Errorf("%s: the old file holds %q", name, data)
		}
		if got, err := keep(filepath.Join(dir, "none"), dir, "other.log"); err == nil {
			t.Errorf("%s: a file that is not there was kept as %q", name, got)
		}
		if _, err := os.Lstat(filepath.Join(dir, "other.log")); err == nil {
			t.Errorf("%s: the name of a file that is not there is left taken", name)
		}
	}
}

// Where the person chooses the place: they are asked with the whole file, which
// is gone afterwards, and choosing nowhere is no failure.
func TestASaveAsAsksWithTheWholeFile(t *testing.T) {
	h := handlerOf(t, androidSystem(), func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Disposition", `attachment; filename="web.log"`)
		_, _ = io.WriteString(w, "the log")
	})
	address := "https://mygo.localhost/api/containers/a/log.txt"
	root := t.TempDir()
	for _, c := range []struct {
		to, want string
		err      error
	}{{"content://chosen", "web.log", nil}, {"", "", nil}, {"", "", errors.New("no picker")}} {
		var got []byte
		name, err := h.saveAs(t.Context(), address, root, func(path, name string) (string, error) {
			got, _ = os.ReadFile(path)
			if name != "web.log" {
				t.Errorf("offered %q", name)
			}
			return c.to, c.err
		})
		if name != c.want || err != c.err || string(got) != "the log" {
			t.Errorf("%q, %v, %q", name, err, got)
		}
		if left, _ := os.ReadDir(root); len(left) != 0 {
			t.Errorf("left %v", left)
		}
	}
	never := func(string, string) (string, error) { t.Error("asked"); return "", nil }
	if _, err := h.saveAs(t.Context(), "mygo://localhost/api/x", root, never); err == nil {
		t.Error("another origin's address was saved")
	}
	if _, err := h.saveAs(t.Context(), address, filepath.Join(root, "none"), never); err == nil {
		t.Error("saved with nowhere to write")
	}
}
