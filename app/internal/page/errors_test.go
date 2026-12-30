package page

import (
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/egoist/mygo"
)

// stopped is a handler whose server does not answer: every connection is closed
// at once. The port is held until the test ends, so no other server gets it.
func stopped(t *testing.T) *Handler {
	t.Helper()
	gone, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { must(t, gone.Close()) })
	go func() {
		for {
			c, err := gone.Accept()
			if err != nil {
				return
			}
			// Off the test's goroutine, where nothing may end the test.
			if err := c.Close(); err != nil {
				t.Error(err)
			}
		}
	}()
	return New(gone.Addr().(*net.TCPAddr).Port, false)
}

// A server that stops is said to the page as a bad gateway, and nothing of the
// connection's own error reaches it.
func TestAServerThatDoesNotAnswer(t *testing.T) {
	s := httptest.NewServer(stopped(t))
	t.Cleanup(s.Close)
	for _, path := range []string{"/api/snapshot", "/theme/x.css"} {
		res, body := ask(t, "GET", s.URL+path, nil)
		if res.StatusCode != http.StatusBadGateway || body != "the monitor does not answer\n" {
			t.Errorf("%s: %d %q", path, res.StatusCode, body)
		}
	}
	res, body := ask(t, "GET", s.URL+"/", nil)
	if res.StatusCode != http.StatusOK || !strings.Contains(body, "Not connected") {
		t.Errorf("the page: %d %q", res.StatusCode, body)
	}
	if res, _ := ask(t, "GET", s.URL+"/shell/ready", nil); res.StatusCode != http.StatusBadGateway {
		t.Errorf("ready: %d", res.StatusCode)
	}
}

// The server's own refusals and failures reach the page as they are.
func TestTheServersErrorsArePassedOn(t *testing.T) {
	s := front(t, false, func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "no such work", http.StatusConflict)
	})
	res, body := ask(t, "GET", s.URL+"/api/work/x", nil)
	if res.StatusCode != http.StatusConflict || body != "no such work\n" {
		t.Errorf("%d %q", res.StatusCode, body)
	}
}

// What answers on the port without being a monitor is not one to connect to,
// and its theme is taken by nobody.
func TestAnAnswerThatIsNotAMonitors(t *testing.T) {
	for name, answer := range map[string]struct {
		status int
		body   string
	}{
		"a failure":      {http.StatusInternalServerError, `{"app":{"name":"agent-monitor"}}`},
		"not JSON":       {http.StatusOK, `<html>hello</html>`},
		"another's JSON": {http.StatusOK, `{"status":"ok"}`},
		"cut short":      {http.StatusOK, `{"app":{"name":"agent-`},
	} {
		up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(answer.status)
			fmt.Fprint(w, answer.body)
		}))
		u, err := url.Parse(up.URL)
		if err != nil {
			t.Fatal(err)
		}
		h := New(1, false)
		h.upstream.Store(u)
		var themed []string
		h.Themed = func(theme string) { themed = append(themed, theme) }
		if theme, ok := h.Theme(t.Context()); ok || theme != "" || len(themed) != 0 {
			t.Errorf("%s: %q %v, told %q", name, theme, ok, themed)
		}
		up.Close()
	}
}

// The window is told the theme of each answer, also one the server names none
// in.
func TestEachAnsweredThemeIsTold(t *testing.T) {
	answer := `{"app":{"name":"agent-monitor","ui":{"theme":"dark"}}}`
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, answer)
	}))
	t.Cleanup(up.Close)
	u, err := url.Parse(up.URL)
	if err != nil {
		t.Fatal(err)
	}
	h := New(1, false)
	h.upstream.Store(u)
	var themed []string
	h.Themed = func(theme string) { themed = append(themed, theme) }
	h.Theme(t.Context())
	answer = `{"app":{"name":"agent-monitor"}}`
	h.Theme(t.Context())
	if !slices.Equal(themed, []string{"dark", ""}) {
		t.Errorf("told %q", themed)
	}
}

// The app's own files are only read: a change to one is refused, and HEAD asks
// for no body.
func TestTheAppsFilesAreOnlyRead(t *testing.T) {
	s := front(t, false, func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"app":{"name":"agent-monitor"}}`)
	})
	for _, method := range changing {
		for _, path := range []string{"/", "/app/main.js", "/shell/fill.js"} {
			if res, _ := ask(t, method, s.URL+path, nil); res.StatusCode != http.StatusMethodNotAllowed {
				t.Errorf("%s %s: %d", method, path, res.StatusCode)
			}
		}
	}
	got, body := ask(t, "GET", s.URL+"/app/main.js", nil)
	head, none := ask(t, "HEAD", s.URL+"/app/main.js", nil)
	if head.StatusCode != http.StatusOK || none != "" || body == "" || head.ContentLength != int64(len(body)) || head.Header.Get("Content-Type") != got.Header.Get("Content-Type") {
		t.Errorf("HEAD: %d, %d bytes of %d, %s", head.StatusCode, head.ContentLength, len(body), head.Header.Get("Content-Type"))
	}
}

// A page without the place a part goes in is served as it is.
func TestAPageWithoutTheMarkIsUnchanged(t *testing.T) {
	const page = `<p>plain</p>`
	if got := string(stampTheme([]byte(page), "dark")); got != page {
		t.Errorf("stamped: %s", got)
	}
}

// A build whose own port is no port asks no server.
func TestABadBuiltPortIsRefused(t *testing.T) {
	for _, built := range []string{"", "x", "0", "70000"} {
		if n, err := choosePort("", nil, built); err == nil || n != 0 {
			t.Errorf("%q: %d %v", built, n, err)
		}
	}
}

// A very long ending is no ending worth keeping: the name is cut like any.
func TestALongEndingIsCutWithTheName(t *testing.T) {
	name := "web." + strings.Repeat("x", 300)
	if got := safeName(name); got != name[:maxName] {
		t.Errorf("%q", got)
	}
}

// A download from a server that does not answer leaves no file, and the window
// says so.
func TestADownloadWithoutAServerIsNotSaved(t *testing.T) {
	h := stopped(t)
	var said []string
	h.Say = func(text string) { said = append(said, text) }
	dir := t.TempDir()
	t.Cleanup(func() { mygo.App.SetPath(mygo.PathDownloads, "") })
	mygo.App.SetPath(mygo.PathDownloads, dir)
	(&Downloads{Handler: h}).Save(Origin + "/api/web.log")
	if !slices.Equal(said, []string{NotSaved}) {
		t.Errorf("said %q", said)
	}
	if list := names(t, dir); len(list) != 0 {
		t.Errorf("left %q", list)
	}
}

// Where no name can be taken, the download is given up with the reason, and
// what was there stays.
func TestAWholeFileWithNoNameToTake(t *testing.T) {
	t.Cleanup(func() { link = os.Link })
	dir := t.TempDir()
	part := filepath.Join(dir, ".argus-1.part")
	if err := os.WriteFile(part, []byte("new"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Every name is taken, however far the numbers go.
	tried := 0
	link = func(string, string) error { tried++; return fs.ErrExist }
	if got, err := keep(part, dir, "web.log"); err == nil || tried > 1000 {
		t.Errorf("%q %v after %d names", got, err, tried)
	}
	// No hard links, and no file can be made in the folder.
	link = func(string, string) error { return errors.ErrUnsupported }
	if got, err := keep(part, filepath.Join(dir, "gone"), "web.log"); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("%q %v", got, err)
	}
	if data, _ := os.ReadFile(part); string(data) != "new" {
		t.Errorf("the whole file holds %q", data)
	}
}
