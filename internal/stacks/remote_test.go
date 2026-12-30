package stacks

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"

	"agentmonitor/internal/collector"
	"agentmonitor/internal/config"
	"agentmonitor/internal/server"
	"agentmonitor/internal/source/demo"
)

// The folder's full path holds the home folder's name: a remote request does
// not get it.
func TestRemoteListLeavesTheFolderOut(t *testing.T) {
	const login, host = "owner@example.test", "studio.example-tailnet.ts.net"
	cfg, _ := config.Example("studio")
	coll := collector.New(collector.Options{Source: demo.New(1, New(Options{}).opts.Now()), Config: cfg, Version: "test"})
	srv, err := server.New(server.Options{Web: fstest.MapFS{"index.html": {}}, Collector: coll,
		Remote: &server.Remote{Tailnet: &server.Tailnet{Logins: []string{login}, Host: host}}})
	must(t, err)
	t.Cleanup(func() { _ = srv.Shutdown(context.Background()) })
	dir := t.TempDir()
	New(Options{Enabled: true, Dir: dir}).Register(srv)
	list := func(h http.Handler, host string, header map[string]string) string {
		r := httptest.NewRequest("GET", "/api/stacks", nil)
		r.Host = host
		for k, v := range header {
			r.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != 200 {
			t.Fatalf("GET /api/stacks on %s: %d %s", host, w.Code, w.Body)
		}
		return w.Body.String()
	}
	remote := list(srv.RemoteHandler(), host, map[string]string{server.IdentityHeader: login, "Sec-Fetch-Site": "same-origin"})
	if strings.Contains(remote, dir) || strings.Contains(remote, `"dir"`) || !strings.Contains(remote, `"stacks":[]`) {
		t.Errorf("the remote list: %s", remote)
	}
	if local := list(srv.Handler(), "127.0.0.1:"+strconv.Itoa(srv.Port()), nil); !strings.Contains(local, `"dir":"`+dir+`"`) {
		t.Errorf("the local list: %s", local)
	}
}
