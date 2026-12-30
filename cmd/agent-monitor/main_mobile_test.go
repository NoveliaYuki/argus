package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"io/fs"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// The page is an installable phone app (docs/v2/MOBILE.md). These tests read
// the files the program serves: the manifest, its icons, the install meta of
// the page, the colours the phone's bars take, and that nothing caches data.

type manifest struct {
	Name, ShortName, Display, StartURL, Scope, ThemeColor, BackgroundColor string
	Icons                                                                  []struct{ Src, Sizes, Type, Purpose string }
}

func readManifest(t *testing.T) (manifest, []byte) {
	t.Helper()
	raw, err := fs.ReadFile(webFS(), "manifest.webmanifest")
	if err != nil {
		t.Fatal(err)
	}
	var j struct {
		Name            string `json:"name"`
		ShortName       string `json:"short_name"`
		Display         string `json:"display"`
		StartURL        string `json:"start_url"`
		Scope           string `json:"scope"`
		ThemeColor      string `json:"theme_color"`
		BackgroundColor string `json:"background_color"`
		Icons           []struct {
			Src     string `json:"src"`
			Sizes   string `json:"sizes"`
			Type    string `json:"type"`
			Purpose string `json:"purpose"`
		} `json:"icons"`
	}
	if err := json.Unmarshal(raw, &j); err != nil {
		t.Fatalf("the manifest is not JSON: %v", err)
	}
	m := manifest{Name: j.Name, ShortName: j.ShortName, Display: j.Display, StartURL: j.StartURL, Scope: j.Scope, ThemeColor: j.ThemeColor, BackgroundColor: j.BackgroundColor}
	for _, i := range j.Icons {
		m.Icons = append(m.Icons, struct{ Src, Sizes, Type, Purpose string }{i.Src, i.Sizes, i.Type, i.Purpose})
	}
	return m, raw
}

// token reads a colour token of one theme from tokens.css.
func token(t *testing.T, theme, name string) string {
	t.Helper()
	css, err := fs.ReadFile(webFS(), "app/tokens.css")
	if err != nil {
		t.Fatal(err)
	}
	head := ":root,\n[data-theme=\"dark\"] {"
	if theme == "light" {
		head = `[data-theme="light"] {`
	}
	i := bytes.Index(css, []byte(head))
	if i < 0 {
		t.Fatalf("no %s token block", theme)
	}
	block := css[i:]
	if j := bytes.Index(block[1:], []byte("\n}")); j >= 0 {
		block = block[:j+1]
	}
	m := regexp.MustCompile(`(?m)^\s*` + regexp.QuoteMeta(name) + `:\s*(#[0-9a-fA-F]{6})\s*;`).FindSubmatch(block)
	if m == nil {
		t.Fatalf("token %s not found in the %s block", name, theme)
	}
	return strings.ToLower(string(m[1]))
}

func TestManifestIsAnInstallableApp(t *testing.T) {
	m, _ := readManifest(t)
	if m.Name != "Argus" || m.ShortName != "Argus" || len(m.ShortName) > 12 {
		t.Errorf("name %q short name %q (the short name must fit under a home-screen icon)", m.Name, m.ShortName)
	}
	if m.Display != "standalone" {
		t.Errorf("display %q, want standalone (full screen, no browser bars)", m.Display)
	}
	// Relative to the manifest, so the app works at any path `tailscale serve`
	// puts it under, and it starts on the landing page, not on a section.
	if u, err := url.Parse(m.StartURL); err != nil || u.IsAbs() || strings.HasPrefix(m.StartURL, "/") || u.Fragment != "" || u.Path != "./" {
		t.Errorf("start_url %q must be the page itself, relative (\"./\")", m.StartURL)
	}
	if m.Scope != "./" {
		t.Errorf("scope %q", m.Scope)
	}
	// The phone's splash and bars: the page's own colours.
	if got, want := strings.ToLower(m.BackgroundColor), token(t, "dark", "--bg"); got != want {
		t.Errorf("background_color %s is not the dark page colour --bg %s", got, want)
	}
	if got, want := strings.ToLower(m.ThemeColor), token(t, "dark", "--bar"); got != want {
		t.Errorf("theme_color %s is not the dark top bar colour --bar %s", got, want)
	}
}

func TestManifestIcons(t *testing.T) {
	m, _ := readManifest(t)
	var any192, any512, maskable bool
	for _, i := range m.Icons {
		w, purpose, ok := checkManifestIcon(t, i.Src, i.Sizes, i.Type, i.Purpose)
		if !ok {
			continue
		}
		any192 = any192 || (w == 192 && purpose == "any")
		any512 = any512 || (w == 512 && purpose == "any")
		maskable = maskable || (w >= 512 && purpose == "maskable")
	}
	if !any192 || !any512 || !maskable {
		t.Errorf("icons: need 192 and 512 px \"any\" and a maskable one (192 %v, 512 %v, maskable %v)", any192, any512, maskable)
	}
	checkTouchIcon(t)
}

// checkManifestIcon checks one icon of the manifest against its file and
// returns its width and purpose; false when the file could not be read.
func checkManifestIcon(t *testing.T, src, sizes, kind, purpose string) (int, string, bool) {
	t.Helper()
	data, err := fs.ReadFile(webFS(), src)
	if err != nil {
		t.Errorf("manifest icon %s: %v", src, err)
		return 0, "", false
	}
	w, h, ok := pngSize(data)
	if !ok {
		t.Errorf("%s is not a PNG", src)
		return 0, "", false
	}
	if want := strconv.Itoa(w) + "x" + strconv.Itoa(h); want != sizes || w != h {
		t.Errorf("%s says %s but is %s", src, sizes, want)
	}
	if kind != "image/png" {
		t.Errorf("%s type %q", src, kind)
	}
	if purpose == "" {
		purpose = "any"
	}
	return w, purpose, true
}

func checkTouchIcon(t *testing.T) {
	t.Helper()
	data, err := fs.ReadFile(webFS(), "icons/apple-touch-icon.png")
	if err != nil {
		t.Fatal(err)
	}
	if w, h, ok := pngSize(data); !ok || w != 180 || h != 180 {
		t.Errorf("the touch icon is %dx%d (ok %v), want 180x180", w, h, ok)
	}
	// An icon with an alpha channel would show black corners on iOS.
	if len(data) > 25 && (data[25] == 4 || data[25] == 6) {
		t.Errorf("the touch icon has an alpha channel (colour type %d); iOS needs it opaque", data[25])
	}
}

func pngSize(b []byte) (w, h int, ok bool) {
	if len(b) < 24 || !bytes.Equal(b[:8], []byte("\x89PNG\r\n\x1a\n")) {
		return 0, 0, false
	}
	return int(binary.BigEndian.Uint32(b[16:20])), int(binary.BigEndian.Uint32(b[20:24])), true
}

func TestPageInstallMeta(t *testing.T) {
	page, err := fs.ReadFile(webFS(), "index.html")
	if err != nil {
		t.Fatal(err)
	}
	html := string(page)
	for _, want := range []string{
		`<link rel="manifest" href="manifest.webmanifest">`,
		`<link rel="apple-touch-icon" href="icons/apple-touch-icon.png">`,
		`<meta name="apple-mobile-web-app-capable" content="yes">`,
		`<meta name="mobile-web-app-capable" content="yes">`,
		`<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">`,
		`<meta name="apple-mobile-web-app-title" content="Argus">`,
		`viewport-fit=cover`,
		`<link rel="stylesheet" href="app/mobile.css">`,
	} {
		if !strings.Contains(html, want) {
			t.Errorf("index.html lacks %s", want)
		}
	}
	// The two static theme colours serve until app/appearance.js sets the
	// one that follows the page's own theme; they are the top bar's colours.
	for theme, scheme := range map[string]string{"dark": "dark", "light": "light"} {
		want := `<meta name="theme-color" content="` + token(t, theme, "--bar") + `" media="(prefers-color-scheme: ` + scheme + `)">`
		if !strings.Contains(html, want) {
			t.Errorf("index.html lacks %s", want)
		}
	}
	// ... and the status strip behind an installed iPhone app's status bar is dark in both themes.
	for _, theme := range []string{"dark", "light"} {
		if got := token(t, theme, "--status-strip"); got != "#0a0a0a" {
			t.Errorf("--status-strip in %s is %s: iOS draws white status text there", theme, got)
		}
	}
}

// The data must always be live: nothing in the page may register a service
// worker, and no file may be one.
func TestNoServiceWorker(t *testing.T) {
	err := fs.WalkDir(webFS(), ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || strings.HasPrefix(p, "vendor/") {
			return err
		}
		if strings.HasSuffix(p, ".png") || strings.HasSuffix(p, ".woff2") {
			return nil
		}
		if regexp.MustCompile(`(?i)(^|/)(sw|service-?worker)[^/]*\.js$`).MatchString(p) {
			t.Errorf("%s looks like a service worker", p)
		}
		data, err := fs.ReadFile(webFS(), p)
		if err != nil {
			return err
		}
		if regexp.MustCompile(`serviceWorker\s*\.\s*register|navigator\.serviceWorker|caches\.open|importScripts\(`).Match(data) {
			t.Errorf("%s registers a service worker or opens a cache", p)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
