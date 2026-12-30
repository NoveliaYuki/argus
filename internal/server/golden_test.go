package server

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"flag"
	"fmt"
	"image"
	"image/png"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/config"
)

// updateGolden writes the golden file anew. It pins what this package answers:
// write it again only for a change of behaviour that is meant.
var updateGolden = flag.Bool("update-golden", false, "write the golden file anew")

// headersTold writes a response's status and headers, by name.
func headersTold(out *bytes.Buffer, status int, h http.Header) {
	fmt.Fprintf(out, "%d\n", status)
	for _, k := range slices.Sorted(maps.Keys(h)) {
		fmt.Fprintf(out, "  %s: %q\n", k, h[k])
	}
}

func routesTold(t *testing.T, out *bytes.Buffer) {
	t.Helper()
	_, coll, _ := newSteadyServer(t)
	for i, o := range []Options{{Web: webFS}, {Web: webFS, LiveReload: true}, {NoWeb: true, LiveReload: true}} {
		o.Collector = coll
		s, err := New(o)
		if err != nil {
			t.Fatal(err)
		}
		s.Handle("GET /frames/mermaid.html", http.NotFoundHandler())
		s.HandleAction("POST /api/test/poke", http.NotFoundHandler())
		fmt.Fprintf(out, "routes %d: %q\n", i, s.Routes())
		if err := s.Shutdown(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	for _, o := range []Options{
		{Collector: coll}, {Web: webFS}, {Web: webFS, Collector: coll, Port: -1}, {Web: webFS, Collector: coll, Port: 70000},
		{Web: webFS, Collector: coll, Remote: &Remote{Port: 70000}}, {Web: webFS, Collector: coll, Remote: &Remote{Port: -1}},
	} {
		_, err := New(o)
		fmt.Fprintf(out, "new: %v\n", err)
	}
}

// guardRequest is one combination of what the request checks look at.
func guardRequest(method, path, host, origin, site, mode string, forwardedBy map[string]string) *http.Request {
	r := httptest.NewRequest(method, path, nil)
	r.Host = host
	for k, v := range map[string]string{"Origin": origin, "Sec-Fetch-Site": site, "Sec-Fetch-Mode": mode} {
		if v != "" {
			r.Header.Set(k, v)
		}
	}
	for k, v := range forwardedBy {
		r.Header.Set(k, v)
	}
	return r
}

// guardTold writes every answer of the request checks as one hash for each
// guard, and counts them by answer.
func guardTold(out *bytes.Buffer) {
	for _, g := range []struct {
		name string
		g    guard
	}{
		{"local", guard{port: 7000}},
		{"tailnet", guard{port: 7000, tailnet: tailnetOn(), remote: true}},
		{"tailnet on the main listener", guard{port: 7000, tailnet: tailnetOn()}},
		{"remote without tailnet", guard{port: 7000, remote: true}},
	} {
		all := sha256.New()
		count := map[string]int{}
		guardCases(func(name string, r *http.Request) {
			code, why := g.g.check(r)
			fmt.Fprintf(all, "%s: %d %s\n", name, code, why)
			count[fmt.Sprintf("%d %s", code, why)]++
		})
		fmt.Fprintf(out, "guard %s: %x\n", g.name, all.Sum(nil))
		for _, k := range slices.Sorted(maps.Keys(count)) {
			fmt.Fprintf(out, "  %d × %s\n", count[k], k)
		}
	}
}

// guardCases runs every combination of the invented values through ask.
func guardCases(ask func(name string, r *http.Request)) {
	id := map[string]string{IdentityHeader: testLogin}
	forwards := []map[string]string{
		nil, id, {IdentityHeader: "else@example.com"}, {"X-Real-Ip": "100.64.0.7"}, {"Forwarded": "for=x"},
		{IdentityHeader: testLogin, "X-Forwarded-Host": testHost}, {IdentityHeader: " ", "X-Forwarded-Host": "evil.example"},
	}
	for i, f := range forwards {
		for _, host := range []string{"127.0.0.1:7000", "LOCALHOST:7000", "127.0.0.1:1", testHost, "evil.example"} {
			for _, origin := range []string{"", "http://127.0.0.1:7000", "https://" + testHost, "null"} {
				for _, how := range fetches() {
					ask(fmt.Sprint(i, host, origin, how), guardRequest(how[0], how[1], host, origin, how[2], how[3], f))
				}
			}
		}
	}
}

// fetches are the methods, paths and fetch metadata tried.
func fetches() (out [][4]string) {
	for _, method := range []string{"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "TRACE"} {
		for _, path := range []string{"/", "/api/snapshot"} {
			for _, site := range []string{"", "same-origin", "none", "cross-site", "same-site"} {
				for _, mode := range []string{"", "navigate"} {
					out = append(out, [4]string{method, path, site, mode})
				}
			}
		}
	}
	return out
}

// picturedPack writes a theme of one item made of pictures, so that the boot's
// preload hint is pinned by a pack that no design change touches.
func picturedPack(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	const clip = `{"sheet":"%s.png","frames":2,"loop":true,"pose":"%s"}`
	const turn = `{"sheet":"sleep.png","frames":2,"from":"%s","to":"%s"}`
	clips := fmt.Sprintf(`{"sleep":`+clip+`,"fly":`+clip+`,"wake":`+turn+`,"land":`+turn+`}`,
		"sleep", "curled", "fly", "open", "curled", "open", "open", "curled")
	files := map[string][]byte{"theme.json": []byte(`{"format":"agent-monitor-theme/1","name":"Pictured",
	  "items":{"bird":{"kind":"independent","parts":[{"layer":"back","roams":true,"pictures":
	    {"frame":[20,10],"size":[20,10],"at":[20,90],"fps":8,"clips":` + clips + `}}],
	    "roam":{"center":[20,90],"radius":12,"zone":{"left":0.9,"right":6,"above":0.8,"below":0}}}},
	  "logo":{"item":"bird"}}`)}
	// Stored without compression, so that its hash does not follow the encoder.
	var sheet bytes.Buffer
	img := image.NewNRGBA(image.Rect(0, 0, 40, 10))
	img.Pix[3] = 255
	if err := (&png.Encoder{CompressionLevel: png.NoCompression}).Encode(&sheet, img); err != nil {
		t.Fatal(err)
	}
	files["sleep.png"], files["fly.png"] = sheet.Bytes(), sheet.Bytes()
	for name, data := range files {
		if err := os.WriteFile(filepath.Join(dir, name), data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

// bootTold writes what the first frame takes from a pack: the hints, the
// pack in the data block and the stylesheet, for two packs of the test's own
// and for the built-in example and default ones, whose lines change with their
// files. The picture changes with the clock and is left out.
func bootTold(t *testing.T, out *bytes.Buffer) {
	t.Helper()
	settings := []config.ThemeSetting{{Dir: writeThemePack(t)}, {Dir: picturedPack(t)}, {Builtin: "example"}, {}}
	for i, setting := range settings {
		s, _ := themeServer(t, setting)
		early, late := s.bootHTML()
		hints, block, _ := bytes.Cut(early, []byte(`<script type="application/json" id="am-boot">`))
		var bd bootData
		if err := json.Unmarshal(bytes.TrimSuffix(block, []byte("</script>\n")), &bd); err != nil {
			t.Fatal(err)
		}
		fmt.Fprintf(out, "boot %d: hints %q, theme %q %d %x, sheet %d %x\n", i, hints, bd.ThemeID, len(bd.Theme), sha256.Sum256(bd.Theme), len(late), sha256.Sum256(late))
		page := s.withBoot([]byte("<head>" + bootMarker + "<title></title></head><body></body>"))
		fmt.Fprintf(out, "  stylesheet ends the head %v\n", bytes.Contains(page, append(bytes.Clone(late), "</head>"...)))
	}
}

// streamTold writes the headers of the stream and the lines it opens with,
// and what every answer carries.
func streamTold(t *testing.T, out *bytes.Buffer) {
	t.Helper()
	s, _, _ := newSteadyServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	go func() { _ = s.Serve() }()
	for _, path := range []string{"api/stream", "api/stream?entities=1", "api/state?since=x", "api/nothing", "data.bin"} {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.URL()+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		fmt.Fprintf(out, "## %s\n", path)
		resp.Header.Del("Date")
		headersTold(out, resp.StatusCode, resp.Header)
		if strings.HasPrefix(path, "api/stream") {
			opening(t, out, bufio.NewReader(resp.Body))
		}
		if err := resp.Body.Close(); err != nil {
			t.Fatal(err)
		}
	}
}

// opening writes a stream's first six lines, without what a run makes anew.
func opening(t *testing.T, out *bytes.Buffer, r *bufio.Reader) {
	t.Helper()
	for range 6 {
		line, err := r.ReadString('\n')
		if err != nil {
			t.Fatal(err)
		}
		if strings.HasPrefix(line, "data: ") {
			line = fmt.Sprintf("data: an object %v\n", strings.HasPrefix(line, `data: {`))
		}
		out.WriteString(line)
	}
}

func TestServerAnswersTheSame(t *testing.T) {
	var out bytes.Buffer
	routesTold(t, &out)
	guardTold(&out)
	bootTold(t, &out)
	streamTold(t, &out)
	path := filepath.Join("testdata", "server.golden")
	if *updateGolden {
		if err := os.MkdirAll("testdata", 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, out.Bytes(), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(out.Bytes(), want) {
		t.Errorf("server.golden differs:\n%s", out.Bytes())
	}
}
