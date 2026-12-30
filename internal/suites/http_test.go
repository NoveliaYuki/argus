package suites

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// limitedMux stands in for the server in one thing: an action's body ends at
// 64 KiB.
type limitedMux struct{ *http.ServeMux }

func (m limitedMux) Handle(p string, h http.Handler) { m.ServeMux.Handle(p, h) }

func (m limitedMux) HandleAction(p string, h http.Handler) {
	m.ServeMux.HandleFunc(p, func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
		h.ServeHTTP(w, r)
	})
}

// served is a service with a queue, a log and a tool that writes down its
// calls, behind its own handlers. calls reads what ran.
func served(t *testing.T) (url string, calls func() string) {
	t.Helper()
	set, dir := setup(t, queueJSON())
	must(t, os.WriteFile(filepath.Join(dir, "r1.log"), []byte("a line\n"), 0o644))
	set.Command = fakeTool(t, t.TempDir(), `
printf '%s\n' "$*" >> "$PWD/calls.txt"
echo '{"ok":true,"mode":"saver","effective":"saver"}'
`)
	s := New(nil, nil, nil)
	s.Configure(set)
	s.scanNow(false)
	mux := limitedMux{http.NewServeMux()}
	s.Register(mux)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv.URL, func() string {
		b, _ := os.ReadFile(filepath.Join(dir, "calls.txt"))
		return string(b)
	}
}

// statusOf is the status of a request; a body makes it a POST.
func statusOf(t *testing.T, url, body string) int {
	t.Helper()
	var resp *http.Response
	var err error
	if body == "" {
		resp, err = http.Get(url)
	} else {
		resp, err = http.Post(url, "application/json", strings.NewReader(body))
	}
	must(t, err)
	_, err = io.Copy(io.Discard, resp.Body)
	must(t, err)
	must(t, resp.Body.Close())
	return resp.StatusCode
}

func TestLogHandlerChecksTheID(t *testing.T) {
	url, _ := served(t)
	for query, want := range map[string]int{
		"id=r1": 200, "id=nobody": 404, "": 400, "id=": 400, "id=..%2Fr1.log": 400,
		"id=r1%00": 400, "id=r1+x": 400, "id=--help": 404, "id=" + strings.Repeat("a", 400): 400,
	} {
		if got := statusOf(t, url+"/api/suites/log?"+query, ""); got != want {
			t.Errorf("%.40q: %d, want %d", query, got, want)
		}
	}
}

func TestActionHandlersRefuseHostileBodies(t *testing.T) {
	url, calls := served(t)
	long := strings.Repeat("y", 70<<10)
	for _, c := range []struct {
		path, body string
		want       int
	}{
		{"action", "not json", 400},
		{"action", `{"action":"cancel","id":"w1","force":true}`, 400},
		{"action", `{"action":"cancel","id":7}`, 400},
		{"action", `{"action":"cancel","id":"w1; id"}`, 400},
		{"action", `{"action":"cancel","id":"` + long + `"}`, 413},
		{"mode", "not json", 400},
		{"mode", `{"mode":"saver","force":true}`, 400},
		{"mode", `{"mode":["saver"]}`, 400},
		{"mode", `{"mode":"saver; id"}`, 400},
		{"mode", `{"mode":"` + long + `"}`, 400},
	} {
		if got := statusOf(t, url+"/api/suites/"+c.path, c.body); got != c.want {
			t.Errorf("%s %.40q: %d, want %d", c.path, c.body, got, c.want)
		}
	}
	if got := calls(); got != "" {
		t.Errorf("a refused request ran the tool: %q", got)
	}
	for path, body := range map[string]string{"action": `{"action":"cancel","id":"w1"}`, "mode": `{"mode":"saver"}`} {
		if got := statusOf(t, url+"/api/suites/"+path, body); got != 200 {
			t.Errorf("%s: %d", path, got)
		}
	}
	if got := calls(); !strings.Contains(got, "cancel w1") || !strings.Contains(got, "mode saver") {
		t.Errorf("the accepted requests ran: %q", got)
	}
}
