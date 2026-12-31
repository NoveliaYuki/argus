package page

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"testing"
	"time"

	"agentmonitor/internal/server"
)

func TestTheMonitorsAddressIsThisDevicesOwn(t *testing.T) {
	const built = "127.0.0.1:7850"
	for _, c := range []struct{ settings, want string }{
		{"", "http://" + built},
		{"{}", "http://" + built},
		{`{"port": 9}`, "http://" + built},
		{`{"monitor": "127.0.0.1:9000"}`, "http://127.0.0.1:9000"},
		{`{"monitor": "localhost:9000"}`, "http://localhost:9000"},
		{`{"monitor": "[::1]:9000"}`, "http://[::1]:9000"},
		{`{"monitor": "10.0.2.2:9000"}`, "http://10.0.2.2:9000"},
		{`{"monitor": "https://example.ts.net:7850"}`, "https://example.ts.net:7850"},
		{`{"monitor": "https://example.ts.net"}`, "https://example.ts.net"},
		{`{"monitor": "192.168.1.2:7850"}`, ""},
		{`{"monitor": "example.invalid:7850"}`, ""},
		{`{"monitor": "http://example.ts.net:7850"}`, ""},
		{`{"monitor": "127.0.0.1"}`, ""},
		{`{"monitor": "127.0.0.1:0"}`, ""},
		{`{"monitor": "127.0.0.1:70000"}`, ""},
		{`{"monitor": ""}`, ""},
		{`nonsense`, ""},
	} {
		u, err := chooseURL([]byte(c.settings), built)
		got := ""
		if u != nil {
			got = u.String()
		}
		if got != c.want || (err == nil) != (c.want != "") {
			t.Errorf("%q: %q, %v", c.settings, got, err)
		}
	}
}

func TestParseServerURL(t *testing.T) {
	valid := map[string]string{
		"https://example.ts.net":           "https://example.ts.net",
		"https://example.ts.net:7850":      "https://example.ts.net:7850",
		"https://example.ts.net:7850/":     "https://example.ts.net:7850",
		"  HTTPS://example.ts.net:7850/  ": "https://example.ts.net:7850",
		"https://127.0.0.1:7850":           "https://127.0.0.1:7850",
		"http://127.0.0.1:7850":            "http://127.0.0.1:7850",
		"http://127.0.0.1:7850/":           "http://127.0.0.1:7850",
		"http://localhost:7850":            "http://localhost:7850",
		"http://[::1]:7850":                "http://[::1]:7850",
		"http://10.0.2.2:7850":             "http://10.0.2.2:7850",
	}
	for raw, want := range valid {
		got, err := ParseServerURL(raw)
		if err != nil || got.String() != want {
			t.Errorf("ParseServerURL(%q) = %v, %v; want %q", raw, got, err, want)
		}
	}
	invalid := []string{
		"",
		"   ",
		"example.ts.net:7850",
		"http://example.ts.net:7850",
		"http://example.invalid:7850",
		"http://192.168.1.10:7850",
		"http://10.0.0.5:7850",
		"http://127.0.0.1",
		"http://localhost",
		"http://10.0.2.2",
		"http://127.0.0.1:0",
		"http://127.0.0.1:080",
		"http://127.0.0.1:65536",
		"http://127.0.0.1:abc",
		"https://example.ts.net:0",
		"https://example.ts.net:70000",
		"https://example.ts.net:",
		"https://example.ts.net:/",
		"http://127.0.0.1:",
		"http://[::1]:",
		"https://:7850",
		"https://user:pass@example.ts.net:7850",
		"https://user@example.ts.net",
		"https://example.ts.net:7850/api",
		"https://example.ts.net/sub/path",
		"https://example.ts.net:7850?token=1",
		"https://example.ts.net:7850?",
		"https://example.ts.net:7850#top",
		"https://example.ts.net:7850#",
		"ftp://example.ts.net:21",
		"ws://127.0.0.1:7850",
		"javascript:alert(1)",
		"mailto:test@example.invalid",
		"https://%zz",
	}
	for _, raw := range invalid {
		if got, err := ParseServerURL(raw); err == nil {
			t.Errorf("ParseServerURL(%q) succeeded with %q, want error", raw, got)
		}
	}
}

func TestTheAddressComesFromTheSettingsFile(t *testing.T) {
	const built = "http://127.0.0.1:7850"
	path := filepath.Join(t.TempDir(), "settings.json")
	if u := UpstreamURL(path, built); u.String() != built {
		t.Errorf("with no file: %q", u)
	}
	if err := os.MkdirAll(path, 0o700); err != nil { // a folder cannot be read
		t.Fatal(err)
	}
	if u := UpstreamURL(path, built); u.Port() != "0" {
		t.Errorf("UpstreamURL unreadable: %v", u)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(`{"monitor":"127.0.0.1:1234"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if u := UpstreamURL(path, built); u.String() != "http://127.0.0.1:1234" {
		t.Errorf("with a file: %q", u)
	}
	if err := os.WriteFile(path, []byte(`{"monitor":"https://example.ts.net:7850"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if u := UpstreamURL(path, built); u.String() != "https://example.ts.net:7850" {
		t.Errorf("UpstreamURL https: %v", u)
	}
}

func waitSignal(t *testing.T, c <-chan struct{}, what string) {
	t.Helper()
	select {
	case <-c:
	case <-time.After(10 * time.Second):
		t.Fatal(what)
	}
}

func readJSONMap(t *testing.T, path string) map[string]any {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	return doc
}

func openNamedStream(t *testing.T, ctx context.Context, frontURL, name string) string {
	t.Helper()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, frontURL+"/api/stream?"+streamParam+"="+name, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Host = Host
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = res.Body.Close() })
	line, err := bufio.NewReader(res.Body).ReadString('\n')
	if err != nil {
		t.Fatalf("stream %s first line: %v", name, err)
	}
	return line
}

func sseServer(t *testing.T, label string, arrived, ended chan struct{}, origin *string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/stream" {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "data: "+label+"\n\n")
			w.(http.Flusher).Flush()
			if arrived != nil {
				close(arrived)
			}
			<-r.Context().Done()
			if ended != nil {
				close(ended)
			}
			return
		}
		if origin != nil {
			*origin = r.Header.Get("Origin")
		}
		_, _ = io.WriteString(w, label)
	}))
	t.Cleanup(srv.Close)
	return srv
}

func checkPostToSecond(t *testing.T, h *Handler, secondURL string, seenOrigin *string) {
	t.Helper()
	post := httptest.NewRequest(http.MethodPost, "/api/answer", nil)
	post.Host = Host
	post.Header.Set(server.TokenHeader, "tok")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, post)
	if rec.Code != http.StatusOK || rec.Body.String() != "second" || *seenOrigin != secondURL {
		t.Fatalf("POST after switch: code=%d body=%q origin=%q", rec.Code, rec.Body.String(), *seenOrigin)
	}
}

func checkResetToDefault(t *testing.T, svc *Server, path, want string) {
	t.Helper()
	reset, err := svc.Set("")
	if err != nil || reset != want || svc.Get() != want {
		t.Fatalf("reset: %q, %v (get=%q)", reset, err, svc.Get())
	}
	if doc := readJSONMap(t, path); doc["monitor"] != nil || doc["keep"] != true {
		t.Fatalf("settings.json after reset = %v", doc)
	}
}

func TestServerServicePersistsAndSwitchesLive(t *testing.T) {
	arrived, ended := make(chan struct{}), make(chan struct{})
	first := sseServer(t, "first", arrived, ended, nil)
	secondArrived := make(chan struct{})
	var secondOrigin string
	second := sseServer(t, "second", secondArrived, nil, &secondOrigin)

	path := filepath.Join(t.TempDir(), "settings.json")
	if err := os.WriteFile(path, []byte(`{"keep":true}`), 0o600); err != nil {
		t.Fatal(err)
	}
	h := NewPhone(0, false)
	h.SetURL(UpstreamURL(path, first.URL))
	front := httptest.NewServer(h)
	t.Cleanup(front.Close)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)

	var changed string
	svc := &Server{Handler: h, Path: path, Default: first.URL, Changed: func(u string) { changed = u }}
	if got := svc.Get(); got != first.URL {
		t.Fatalf("Get() = %q, want %q", got, first.URL)
	}

	if line := openNamedStream(t, ctx, front.URL, "200-1"); line != "data: first\n" {
		t.Fatalf("first stream line = %q", line)
	}
	waitSignal(t, arrived, "stream did not reach first server")

	if _, err := svc.Set("http://example.ts.net:7850"); err == nil {
		t.Fatal("plain http remote URL was accepted")
	}
	if svc.Get() != first.URL || changed != "" {
		t.Fatalf("invalid Set mutated state: get=%q changed=%q", svc.Get(), changed)
	}

	got, err := svc.Set(second.URL + "/")
	if err != nil || got != second.URL || changed != second.URL {
		t.Fatalf("Set(second) = %q, %v (changed=%q)", got, err, changed)
	}
	waitSignal(t, ended, "stream on first server did not close after live switch")

	// The same active page (200) must be able to reconnect immediately after SetURL.
	if line := openNamedStream(t, ctx, front.URL, "200-2"); line != "data: second\n" {
		t.Fatalf("reconnected stream line = %q, want %q", line, "data: second\n")
	}
	waitSignal(t, secondArrived, "reconnected stream did not reach second server")

	if doc := readJSONMap(t, path); doc["keep"] != true || doc["monitor"] != second.URL {
		t.Fatalf("settings.json = %v", doc)
	}
	checkPostToSecond(t, h, second.URL, &secondOrigin)
	checkResetToDefault(t, svc, path, first.URL)
}

func TestSaveMonitorURLHandlesJSONNull(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	if err := os.WriteFile(path, []byte("null"), 0o600); err != nil {
		t.Fatal(err)
	}
	const want = "https://example.ts.net:7850"
	if err := saveMonitorURL(path, want); err != nil {
		t.Fatalf("saveMonitorURL on null settings.json: %v", err)
	}
	if doc := readJSONMap(t, path); doc["monitor"] != want {
		t.Fatalf("settings.json = %v, want monitor=%q", doc, want)
	}
	if err := os.WriteFile(path, []byte("null"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := saveMonitorURL(path, ""); err != nil {
		t.Fatalf("saveMonitorURL clear on null settings.json: %v", err)
	}
	if doc := readJSONMap(t, path); len(doc) != 0 {
		t.Fatalf("settings.json after clear = %v, want empty object", doc)
	}
}

func TestServerServiceRefusesSwitchWhenSaveFails(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "settings.json")
	if err := os.MkdirAll(path, 0o700); err != nil { // directory cannot be read/replaced
		t.Fatal(err)
	}
	h := NewPhone(0, false)
	u, _ := url.Parse("http://127.0.0.1:7850")
	h.SetURL(u)
	svc := &Server{Handler: h, Path: path, Default: "http://127.0.0.1:7850"}
	if _, err := svc.Set("https://example.ts.net:7850"); err == nil {
		t.Fatal("expected save failure")
	}
	if svc.Get() != "http://127.0.0.1:7850" {
		t.Fatalf("handler switched despite save failure: %q", svc.Get())
	}
	// Corrupt JSON file is also rejected.
	badPath := filepath.Join(dir, "bad.json")
	if err := os.WriteFile(badPath, []byte("{bad"), 0o600); err != nil {
		t.Fatal(err)
	}
	svc.Path = badPath
	if _, err := svc.Set("https://example.ts.net:7850"); err == nil {
		t.Fatal("expected error on corrupt settings.json")
	}
	// Bad port reports empty string from Get().
	h.SetAddress(noAddress)
	if got := svc.Get(); got != "" {
		t.Fatalf("Get() on bad port = %q, want empty", got)
	}
}

func TestHTTPSUpstreamUsesHTTPSOrigin(t *testing.T) {
	var seenOrigin string
	up := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenOrigin = r.Header.Get("Origin")
		_, _ = io.WriteString(w, "ok")
	}))
	t.Cleanup(up.Close)

	h := NewPhone(0, false)
	h.proxy.Transport = up.Client().Transport
	u, err := ParseServerURL(up.URL)
	if err != nil {
		t.Fatal(err)
	}
	h.SetURL(u)

	req := httptest.NewRequest(http.MethodPost, "/api/answer", nil)
	req.Host = Host
	req.Header.Set("Origin", androidOrigin)
	req.Header.Set(server.TokenHeader, "tok")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Body.String() != "ok" || seenOrigin != up.URL {
		t.Fatalf("HTTPS proxy: code=%d body=%q origin=%q (want %q)", rec.Code, rec.Body.String(), seenOrigin, up.URL)
	}
}
