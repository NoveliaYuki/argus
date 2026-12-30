package avatar

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func pngBytes(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	img.Set(0, 0, color.RGBA{200, 10, 10, 255})
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func serve(t *testing.T, h http.HandlerFunc) (*httptest.Server, *int) {
	t.Helper()
	n := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n++
		h(w, r)
	}))
	t.Cleanup(srv.Close)
	return srv, &n
}

func TestGoodPictureIsReencodedAndCached(t *testing.T) {
	img := pngBytes(t, 80, 80)
	srv, n := serve(t, func(w http.ResponseWriter, r *http.Request) {
		if (r.URL.Path != "/example-owner.png" && r.URL.Path != "/other-one.png") || r.URL.Query().Get("size") != "80" {
			t.Errorf("unexpected request %s", r.URL)
		}
		w.Header().Set("ETag", `"v1"`)
		w.Write(img)
	})
	dir := t.TempDir()
	now := time.Now()
	s := New(Options{Login: "example-owner", Base: srv.URL, Dir: dir, Now: func() time.Time { return now }})
	b, _, ok := s.Get()
	if !ok {
		t.Fatal("no picture")
	}
	if _, err := png.Decode(bytes.NewReader(b)); err != nil {
		t.Fatal(err)
	}
	// Served again from memory, and by a new service from the state folder.
	s.Get()
	s2 := New(Options{Login: "example-owner", Base: srv.URL, Dir: dir, Now: func() time.Time { return now.Add(time.Hour) }})
	if _, _, ok := s2.Get(); !ok || *n != 1 {
		t.Errorf("cache: ok=%v requests=%d", ok, *n)
	}
	// Another login, with a state folder of its own, fetches for itself.
	s3 := New(Options{Login: "other-one", Base: srv.URL, Dir: t.TempDir(), Now: func() time.Time { return now }})
	s3.Get()
	if *n != 2 {
		t.Errorf("a new login must fetch again, requests=%d", *n)
	}
	// Over a day old: asks again with If-None-Match, 304 keeps the picture.
	srv2, n2 := serve(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("If-None-Match") != `"v1"` {
			t.Errorf("If-None-Match = %q", r.Header.Get("If-None-Match"))
		}
		w.WriteHeader(http.StatusNotModified)
	})
	s4 := New(Options{Login: "example-owner", Base: srv2.URL, Dir: dir, Now: func() time.Time { return now.Add(25 * time.Hour) }})
	if _, _, ok := s4.Get(); !ok || *n2 != 1 {
		t.Errorf("refresh: ok=%v requests=%d", ok, *n2)
	}
	s4.Get()
	if *n2 != 1 {
		t.Errorf("at most one refresh a day, requests=%d", *n2)
	}
}

func TestJPEGIsAccepted(t *testing.T) {
	var jb bytes.Buffer
	if err := jpeg.Encode(&jb, image.NewRGBA(image.Rect(0, 0, 40, 40)), nil); err != nil {
		t.Fatal(err)
	}
	srv, _ := serve(t, func(w http.ResponseWriter, r *http.Request) { w.Write(jb.Bytes()) })
	s := New(Options{Login: "a", Base: srv.URL})
	b, _, ok := s.Get()
	if !ok || !bytes.HasPrefix(b, []byte("\x89PNG")) {
		t.Errorf("ok=%v", ok)
	}
}

func TestBadAnswersGiveNothing(t *testing.T) {
	big := append(pngBytes(t, 10, 10), make([]byte, MaxBytes)...)
	for name, h := range map[string]http.HandlerFunc{
		"too big":    func(w http.ResponseWriter, r *http.Request) { w.Write(big) },
		"wrong type": func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("<html>not a picture</html>")) },
		"webp":       func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("RIFF\x00\x00\x00\x00WEBPVP8 ")) },
		"404":        func(w http.ResponseWriter, r *http.Request) { http.NotFound(w, r) },
		"huge":       func(w http.ResponseWriter, r *http.Request) { w.Write(pngBytes(t, MaxSide+1, 1)) },
	} {
		srv, n := serve(t, h)
		now := time.Now()
		s := New(Options{Login: "a", Base: srv.URL, Now: func() time.Time { return now }})
		if _, _, ok := s.Get(); ok {
			t.Errorf("%s: a picture was served", name)
		}
		s.Get() // a failure is not retried at once
		if *n != 1 {
			t.Errorf("%s: requests = %d, want 1", name, *n)
		}
		rec := httptest.NewRecorder()
		s.ServeHTTP(rec, httptest.NewRequest("GET", Path, nil))
		if rec.Code != 404 {
			t.Errorf("%s: status %d", name, rec.Code)
		}
	}
}

func TestSlowAnswerTimesOut(t *testing.T) {
	if testing.Short() {
		t.Skip("waits for the timeout")
	}
	// The server holds the request for a minute (or until the client gives
	// up); the client must give up after Timeout, so an answer before 30 s
	// was the timeout's doing, however busy the machine is.
	srv, _ := serve(t, func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-time.After(time.Minute):
		case <-r.Context().Done():
		}
	})
	s := New(Options{Login: "a", Base: srv.URL})
	start := time.Now()
	if _, _, ok := s.Get(); ok || time.Since(start) > 30*time.Second {
		t.Errorf("ok=%v after %v", ok, time.Since(start))
	}
}

func TestRedirectToAnotherHostIsRefused(t *testing.T) {
	other, _ := serve(t, func(w http.ResponseWriter, r *http.Request) { w.Write(pngBytes(t, 10, 10)) })
	srv, _ := serve(t, func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://localhost:"+other.Listener.Addr().String()[len("127.0.0.1:"):]+"/x.png", http.StatusFound)
	})
	if _, _, ok := New(Options{Login: "a", Base: srv.URL}).Get(); ok {
		t.Error("followed a redirect to another host")
	}
}

func TestLocalFileWinsAndIsChecked(t *testing.T) {
	srv, n := serve(t, func(w http.ResponseWriter, r *http.Request) { w.Write(pngBytes(t, 20, 20)) })
	f := filepath.Join(t.TempDir(), "me.png")
	if err := os.WriteFile(f, pngBytes(t, 30, 30), 0o600); err != nil {
		t.Fatal(err)
	}
	s := New(Options{Login: "a", File: f, Base: srv.URL})
	b, _, ok := s.Get()
	if cfg, err := png.DecodeConfig(bytes.NewReader(b)); !ok || err != nil || cfg.Width != 30 || *n != 0 {
		t.Errorf("ok=%v err=%v requests=%d", ok, err, *n)
	}
	if err := os.WriteFile(f, []byte("not a picture"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(f, time.Now().Add(time.Minute), time.Now().Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if _, _, ok := s.Get(); ok {
		t.Error("a bad file was served")
	}
	if err := os.Remove(f); err != nil {
		t.Fatal(err)
	}
	if _, _, ok := s.Get(); ok || *n != 0 {
		t.Errorf("a missing file must not fall back to the network (requests=%d)", *n)
	}
}

func TestNothingConfigured(t *testing.T) {
	if New(Options{}) != nil {
		t.Error("a service without login or file")
	}
}
