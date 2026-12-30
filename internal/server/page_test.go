package server

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/config"
	"agentmonitor/internal/source/demo"
	"agentmonitor/internal/theme"
)

// bootServer serves a page with the boot marker, a synthetic pictured pack
// and the demo team, after one reading so that the picture holds bots.
func bootServer(t *testing.T) *Server {
	t.Helper()
	cfg, _ := config.Example("studio")
	cfg.Theme = config.ThemeSetting{Dir: picturedPack(t)}
	m := theme.NewManager(cfg.ThemeSource(), theme.ManagerOptions{MinInterval: time.Nanosecond})
	coll := collector.New(collector.Options{Source: demo.New(1, time.Now()), Config: cfg, Theme: m, Version: "test"})
	coll.Snapshot(context.Background())
	web := fstest.MapFS{
		"index.html": {Data: []byte(`<!doctype html><html lang="en" data-veil><head><title>t</title>` + bootMarker + `</head><body>` + strings.Repeat("x", 400) + `</body></html>`)},
		"app.js":     {Data: []byte(strings.Repeat("console.log(1);\n", 40))},
	}
	s, err := New(Options{Web: web, Collector: coll, Theme: m})
	if err != nil {
		t.Fatal(err)
	}
	shutdownLater(t, s)
	return s
}

var bootBlock = regexp.MustCompile(`(?s)<script type="application/json" id="am-boot">(.*?)</script>`)

// checkBlockIsOnlyData holds the policy as it was, and the data block free of
// anything that could end it.
func checkBlockIsOnlyData(t *testing.T, csp, block string) {
	t.Helper()
	if !strings.Contains(csp, "script-src 'self';") || strings.Contains(csp, "script-src 'self' 'unsafe") {
		t.Errorf("the policy changed: %s", csp)
	}
	// Inside a data block nothing can end the block.
	if strings.Contains(strings.ToLower(block), "</script") || strings.Contains(block, "<!--") {
		t.Error("the data block holds markup")
	}
}

// The page carries the picture and the pack, as data that is
// never run, so that the first render needs no round trip; the policy is as
// strict as ever.
func TestPageCarriesTheFirstFramesData(t *testing.T) {
	s := bootServer(t)
	w := req(s, "GET", "/", nil)
	if w.Code != 200 || w.Header().Get("Content-Type") != "text/html; charset=utf-8" {
		t.Fatalf("page: %d %q", w.Code, w.Header().Get("Content-Type"))
	}
	page := w.Body.String()
	if strings.Contains(page, bootMarker) {
		t.Error("the marker is still in the page")
	}
	m := bootBlock.FindStringSubmatch(page)
	if m == nil {
		t.Fatalf("no data block in the page: %.300s", page)
	}
	var boot struct {
		Snapshot struct {
			Bots []struct {
				ID string `json:"id"`
			} `json:"bots"`
			App struct {
				Build string `json:"build"`
			} `json:"app"`
		} `json:"snapshot"`
		Theme struct {
			ID    string         `json:"id"`
			Items map[string]any `json:"items"`
		} `json:"theme"`
		ThemeID string `json:"themeId"`
	}
	if err := json.Unmarshal([]byte(m[1]), &boot); err != nil {
		t.Fatalf("the data block is not JSON: %v", err)
	}
	if len(boot.Snapshot.Bots) == 0 || boot.Theme.ID == "" || boot.Theme.ID != boot.ThemeID || len(boot.Theme.Items) == 0 {
		t.Errorf("boot data: %d bots, theme %q (%q), %d items", len(boot.Snapshot.Bots), boot.Theme.ID, boot.ThemeID, len(boot.Theme.Items))
	}
	if !strings.Contains(page, `<template id="am-pictures"><link rel="preload" as="image" href="/theme/pics/`) {
		t.Error("no preload hint for the picture item's first sheet")
	}
	// What the data block holds is what the stream's first message carries.
	snap := s.opts.Collector.Peek()
	if len(snap.Bots) != len(boot.Snapshot.Bots) {
		t.Errorf("%d bots in the page, %d in the picture", len(boot.Snapshot.Bots), len(snap.Bots))
	}
	checkBlockIsOnlyData(t, w.Header().Get("Content-Security-Policy"), m[1])
}

func TestHTMLSafeJSON(t *testing.T) {
	in := []byte(`{"a":"</script><script>alert(1)</script><!-- x"}`)
	out := htmlSafe(in)
	if bytes.Contains(out, []byte("<")) || !json.Valid(out) {
		t.Fatalf("not safe: %s", out)
	}
	var v map[string]string
	if err := json.Unmarshal(out, &v); err != nil || v["a"] != string(in[6:len(in)-2]) {
		t.Errorf("the value changed: %v %v", v, err)
	}
}

func TestPageWithoutMarkerIsServedAsItIs(t *testing.T) {
	w := req(newServerOnly(t), "GET", "/", nil)
	if w.Code != 200 || strings.Contains(w.Body.String(), "am-boot") {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
}

func newServerOnly(t *testing.T) *Server {
	t.Helper()
	s, _, cancel := newServer(t)
	t.Cleanup(cancel)
	return s
}

// checkCompressed asks for one path plain and compressed.
func checkCompressed(t *testing.T, s *Server, path string) {
	t.Helper()
	plain := req(s, "GET", path, nil)
	if plain.Header().Get("Content-Encoding") != "" {
		t.Fatalf("%s: encoded without being asked", path)
	}
	gz := req(s, "GET", path, map[string]string{"Accept-Encoding": "gzip, br"})
	if gz.Header().Get("Content-Encoding") != "gzip" || !strings.Contains(gz.Header().Get("Vary"), "Accept-Encoding") {
		t.Fatalf("%s: headers %v", path, gz.Header())
	}
	zr, err := gzip.NewReader(gz.Body)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(zr)
	if path == "/app.js" && string(body) != plain.Body.String() {
		t.Errorf("%s: the compressed form differs", path)
	}
	if path == "/" && !strings.Contains(string(body), "am-boot") {
		t.Errorf("%s: the compressed page lacks its data", path)
	}
	if gz.Header().Get("ETag") == plain.Header().Get("ETag") || gz.Header().Get("ETag") == "" {
		t.Errorf("%s: etags %q %q", path, gz.Header().Get("ETag"), plain.Header().Get("ETag"))
	}
	if w := req(s, "GET", path, map[string]string{"Accept-Encoding": "gzip", "If-None-Match": gz.Header().Get("ETag")}); path == "/app.js" && w.Code != http.StatusNotModified {
		t.Errorf("%s: revalidation answered %d", path, w.Code)
	}
	if w := req(s, "GET", path, map[string]string{"Accept-Encoding": "gzip;q=0"}); w.Header().Get("Content-Encoding") != "" {
		t.Errorf("%s: gzip;q=0 was taken as a yes", path)
	}
}

// Text answers are compressed when the browser accepts it, each
// form has its own ETag, and a range is answered whole.
func TestTextAnswersAreCompressed(t *testing.T) {
	s := bootServer(t)
	for _, path := range []string{"/app.js", "/"} {
		checkCompressed(t, s, path)
	}
	if w := req(s, "GET", "/app.js", map[string]string{"Accept-Encoding": "gzip", "Range": "bytes=0-9"}); w.Header().Get("Content-Encoding") != "" || w.Code != http.StatusPartialContent {
		t.Errorf("a range: %d %q", w.Code, w.Header().Get("Content-Encoding"))
	}
}

// The page is answered fast, whatever the pack and the picture.
// A time limit fails on a busy machine, so this counts work instead: the
// page is built once, and an answer is the stored bytes written out, which
// costs about as many allocations as any small static answer. Building the
// page per request (the slow way) costs hundreds of times more. (The
// browser check holds the 20 ms on a quiet machine.)
func TestPageIsAnsweredQuickly(t *testing.T) {
	s := bootServer(t)
	hdr := map[string]string{"Accept-Encoding": "gzip"}
	if w := req(s, "GET", "/", hdr); w.Code != 200 {
		t.Fatal(w.Code)
	}
	page := testing.AllocsPerRun(20, func() { req(s, "GET", "/", hdr) })
	small := testing.AllocsPerRun(20, func() { req(s, "GET", "/favicon.svg", hdr) })
	t.Logf("allocations per answer: page %.0f, a small static file %.0f", page, small)
	if page > 12*small+100 {
		t.Errorf("the page costs %.0f allocations per answer against %.0f for a small static file: it is built per request", page, small)
	}
}

// A page that comes while nobody watched gets the old picture marked as
// resuming (it says "Updating..." until a reading is in).
func TestResumingIsMarkedUntilAReadingIsIn(t *testing.T) {
	cfg, _ := config.Example("studio")
	coll := collector.New(collector.Options{Source: demo.New(1, time.Now()), Config: cfg, Version: "test"})
	resuming := func(sub *collector.Subscription) bool {
		var snap struct {
			State struct {
				Resuming bool `json:"resuming"`
			} `json:"state"`
		}
		if err := json.Unmarshal(sub.Snapshot.Data, &snap); err != nil {
			t.Fatal(err)
		}
		return snap.State.Resuming
	}
	a, err := coll.Subscribe()
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	if !resuming(a) {
		t.Error("the first page after a pause is not marked as resuming")
	}
	collect(t, coll)
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		c, _ := coll.Subscribe()
		r := resuming(c)
		c.Close()
		if !r {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Error("still resuming 10 s after a reading was asked")
}

// The page is made per request and its ETag is that of its bytes: the hints of
// one pack must stand in one order, or no reload is answered 304.
func TestPictureHintsKeepTheirOrder(t *testing.T) {
	var items []string
	for _, n := range []string{"ivy", "elm", "oak", "ash", "fir", "yew"} {
		items = append(items, `"`+n+`":{"parts":[{"pictures":{"clips":{"sleep":{"sheet":"pics/`+n+`.png"}}}}]}`)
	}
	bundle := []byte(`{"items":{` + strings.Join(items, ",") + `}}`)
	has := func(string) bool { return true }
	first := string(pictureHints(bundle, "v1", has))
	if strings.Count(first, "preload") != len(items) || strings.Index(first, "ash") > strings.Index(first, "yew") {
		t.Fatalf("one hint each, in the items' order: %q", first)
	}
	for range 50 {
		if again := string(pictureHints(bundle, "v1", has)); again != first {
			t.Fatalf("the hints change from one page to the next:\n%s\n%s", first, again)
		}
	}
}
