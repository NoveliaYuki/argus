package main

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// serveFor starts the monitor with args and returns its address and a stop
// function that checks a clean exit.
func serveFor(t *testing.T, args ...string) (string, func()) {
	t.Helper()
	ready := make(chan string, 1)
	onReady = func(u string) { ready <- u }
	ctx, cancel := context.WithCancel(context.Background())
	var out, errb syncBuffer
	done := make(chan int, 1)
	go func() { done <- run(ctx, append(args, "-port", "0"), &out, &errb) }()
	var url string
	select {
	case url = <-ready:
	case code := <-done:
		t.Fatalf("serve exited early with %d: %s", code, errb.String())
	case <-time.After(5 * time.Second):
		t.Fatal("serve did not start")
	}
	return url, func() {
		cancel()
		onReady = func(string) {}
		select {
		case code := <-done:
			if code != 0 {
				t.Errorf("exit code %d: %s", code, errb.String())
			}
		case <-time.After(5 * time.Second):
			t.Fatal("serve did not stop")
		}
	}
}

// TestConfiguredSocketWinsOverTheInventedComputer: with the containers' root
// set, a configured socket outside it is still the one that is asked.
func TestConfiguredSocketWinsOverTheInventedComputer(t *testing.T) {
	dir := isolate(t)
	t.Setenv("AGENT_MONITOR_CONTAINERS_ROOT", filepath.Join(dir, "containers"))
	// A short folder of its own: a socket's path is limited to about 104 bytes.
	outside, err := os.MkdirTemp("", "cs")
	must(t, err)
	t.Cleanup(func() { _ = os.RemoveAll(outside) })
	sock := filepath.Join(outside, "s")
	ln, err := net.Listen("unix", sock)
	must(t, err)
	t.Cleanup(func() { _ = ln.Close() })
	asked := make(chan struct{}, 1)
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
			select {
			case asked <- struct{}{}:
			default:
			}
		}
	}()
	cfg := filepath.Join(dir, "on.json")
	must(t, os.WriteFile(cfg, []byte(`{"version":1,"source":{"kind":"demo"},"containers":{"socket":"`+filepath.ToSlash(sock)+`"},"bots":[{"id":"a","name":"A"}]}`), 0o600))

	url, stop := serveFor(t, "-config", cfg)
	defer stop()
	resp, err := http.Get(url + "api/containers")
	must(t, err)
	_ = resp.Body.Close()
	select {
	case <-asked:
	case <-time.After(5 * time.Second):
		t.Error("the configured socket was never asked")
	}
}

// TestContainersSwitch: the section's endpoints exist only while it is on.
// The configured socket does not exist, so no real runtime is ever asked.
func TestContainersSwitch(t *testing.T) {
	dir := isolate(t)
	sock := filepath.ToSlash(filepath.Join(dir, "no-runtime.sock"))
	on := filepath.Join(dir, "on.json")
	off := filepath.Join(dir, "off.json")
	must(t, os.WriteFile(on, []byte(`{"version":1,"source":{"kind":"demo"},"containers":{"socket":"`+sock+`"},"bots":[{"id":"a","name":"A"}]}`), 0o600))
	must(t, os.WriteFile(off, []byte(`{"version":1,"source":{"kind":"demo"},"containers":{"enabled":false},"bots":[{"id":"a","name":"A"}]}`), 0o600))

	get := func(url string) (int, map[string]any) {
		resp, err := http.Get(url)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var v map[string]any
		// A section that is off answers in plain text.
		if err := json.NewDecoder(resp.Body).Decode(&v); err != nil && resp.StatusCode == 200 {
			t.Fatalf("GET %s: %v", url, err)
		}
		return resp.StatusCode, v
	}

	url, stop := serveFor(t, "-config", on)
	code, v := get(url + "api/containers")
	advice, _ := v["advice"].(map[string]any)
	if code != 200 || v["status"] != "down" || advice == nil || !strings.Contains(advice["text"].(string), "containers.socket") {
		t.Errorf("on, no runtime: %d %v", code, v)
	}
	stop()

	for _, args := range [][]string{{"-config", off}, {"-config", on, "-no-containers"}} {
		url, stop := serveFor(t, args...)
		if code, _ := get(url + "api/containers"); code != 404 {
			t.Errorf("%v: containers endpoint answers %d", args, code)
		}
		_, snap := get(url + "api/snapshot")
		if f := snap["app"].(map[string]any)["features"].(map[string]any); f["containers"] != false {
			t.Errorf("%v: features = %v", args, f)
		}
		stop()
	}
}

// TestContainersTellRedactedProjectsApart: the list of containers is given the
// keys of the repositories' projects, so two names that read alike once
// redacted stay two, also with adding from a repository off.
func TestContainersTellRedactedProjectsApart(t *testing.T) {
	dir := isolate(t)
	// A short folder of its own: a socket's path is limited to about 104 bytes.
	short, err := os.MkdirTemp("", "cp")
	must(t, err)
	t.Cleanup(func() { _ = os.RemoveAll(short) })
	sock := filepath.Join(short, "s")
	ln, err := net.Listen("unix", sock)
	must(t, err)
	var list []map[string]any
	for _, n := range []string{"1", "2"} {
		list = append(list, map[string]any{
			"Id": strings.Repeat(n, 64), "Names": []string{"/web-" + n}, "Image": "invented/web",
			"State": "exited", "Status": "Exited (0) 2 hours ago", "Created": 1,
			"Labels": map[string]string{"com.docker.compose.project": "550e8400-e29b-41d4-a716-44665544000" + n},
		})
	}
	runtime := &http.Server{ReadHeaderTimeout: time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/_ping"):
		case strings.HasSuffix(r.URL.Path, "/containers/json"):
			_ = json.NewEncoder(w).Encode(list)
		default:
			http.NotFound(w, r)
		}
	})}
	go func() { _ = runtime.Serve(ln) }()
	t.Cleanup(func() { _ = runtime.Close() })
	cfg := filepath.Join(dir, "on.json")
	must(t, os.WriteFile(cfg, []byte(`{"version":1,"source":{"kind":"demo"},"containers":{"socket":"`+filepath.ToSlash(sock)+
		`","stacks":{"dir":"`+filepath.ToSlash(filepath.Join(dir, "stacks"))+`"}},"bots":[{"id":"a","name":"A"}]}`), 0o600))

	url, stop := serveFor(t, "-config", cfg)
	defer stop()
	var view struct {
		Containers []struct{ Project, ProjectKey string }
	}
	for limit := time.Now().Add(5 * time.Second); len(view.Containers) < 2 && time.Now().Before(limit); time.Sleep(10 * time.Millisecond) {
		resp, err := http.Get(url + "api/containers")
		must(t, err)
		err = json.NewDecoder(resp.Body).Decode(&view)
		_ = resp.Body.Close()
		must(t, err)
	}
	if c := view.Containers; len(c) != 2 || c[0].Project != c[1].Project || !strings.Contains(c[0].Project, "[redacted]") ||
		c[0].ProjectKey == "" || c[1].ProjectKey == "" || c[0].ProjectKey == c[1].ProjectKey {
		t.Errorf("told %+v", c)
	}
}
