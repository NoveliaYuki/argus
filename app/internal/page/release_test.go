package page

import (
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"runtime"
	"strconv"
	"testing"
	"time"
)

func upstreamPortOf(t *testing.T, s *httptest.Server) int {
	t.Helper()
	u, err := url.Parse(s.URL)
	must(t, err)
	port, err := strconv.Atoi(u.Port())
	must(t, err)
	return port
}

func TestReleasesComeFromTheMonitorAlone(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/updates/gone" {
			http.NotFound(w, r)
			return
		}
		_, _ = io.WriteString(w, r.URL.Path)
	}))
	defer up.Close()
	source := Releases{New(upstreamPortOf(t, up), true)}
	read := func(body io.ReadCloser, err error) string {
		t.Helper()
		must(t, err)
		defer body.Close()
		b, err := io.ReadAll(body)
		must(t, err)
		return string(b)
	}
	if got, want := read(source.Manifest(t.Context(), false)), "/updates/update-"+runtime.GOOS+"-"+runtime.GOARCH+".json"; got != want {
		t.Errorf("manifest from %s, want %s", got, want)
	}
	// Another host, scheme or folder in the manifest changes nothing.
	if got := read(source.Open(t.Context(), "https://example.invalid/elsewhere/argus-0.2.0.tar.gz")); got != "/updates/argus-0.2.0.tar.gz" {
		t.Errorf("file from %s", got)
	}
	if _, err := source.Open(t.Context(), "gone"); err == nil {
		t.Error("a file that is not there was opened")
	}
	if _, err := (Releases{New(0, true)}).Manifest(t.Context(), false); err == nil {
		t.Error("a manifest was opened with no port")
	}
}

// Only a 204 says that nothing was released: a 404, another answer or none
// does not.
func TestOnlyA204SaysNothingWasReleased(t *testing.T) {
	status := http.StatusNoContent
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
	}))
	defer up.Close()
	source := Releases{New(upstreamPortOf(t, up), true)}
	asked := func() error {
		t.Helper()
		body, err := source.Manifest(t.Context(), false)
		if err == nil {
			body.Close()
			t.Fatal("a manifest was opened")
		}
		return err
	}
	if err := asked(); !errors.Is(err, ErrUnreleased) {
		t.Errorf("204: %v", err)
	}
	for _, other := range []int{http.StatusNotFound, http.StatusInternalServerError} {
		status = other
		if err := asked(); errors.Is(err, ErrUnreleased) {
			t.Errorf("%d: %v", other, err)
		}
	}
	up.Close()
	if err := asked(); errors.Is(err, ErrUnreleased) {
		t.Errorf("no answer: %v", err)
	}
}

func TestBackIsToldWhenTheStreamOpensAgain(t *testing.T) {
	end := make(chan struct{})
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "data: 1\n\n")
		w.(http.Flusher).Flush()
		select {
		case <-end:
		case <-r.Context().Done():
		}
	}))
	defer up.Close()
	h := New(upstreamPortOf(t, up), true)
	told := make(chan struct{}, 10)
	h.Back = func() { told <- struct{}{} }
	window := httptest.NewServer(h)
	defer window.Close()

	open := func() *http.Response {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, window.URL+"/api/stream", nil)
		must(t, err)
		req.Host = Host
		res, err := http.DefaultClient.Do(req)
		must(t, err)
		_, err = res.Body.Read(make([]byte, 1))
		must(t, err)
		return res
	}
	heard := func(want bool, when string) {
		t.Helper()
		wait := 2 * time.Second
		if !want {
			wait = 100 * time.Millisecond
		}
		select {
		case <-told:
			if !want {
				t.Errorf("%s: told", when)
			}
		case <-time.After(wait):
			if want {
				t.Errorf("%s: not told", when)
			}
		}
	}
	first := open()
	heard(true, "the first stream")
	// The page lets its stream go, and opens one: nothing broke.
	first.Body.Close()
	second := open()
	heard(false, "after the page let go")
	// The monitor ends the stream.
	end <- struct{}{}
	_, _ = io.ReadAll(second.Body)
	second.Body.Close()
	third := open()
	defer third.Body.Close()
	heard(true, "after the stream broke")
	end <- struct{}{}
}
