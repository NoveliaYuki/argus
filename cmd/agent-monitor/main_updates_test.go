package main

import (
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The program serves the releases of the folder updates.dir names, "~" being
// the home folder, and none without it.
func TestTheAppsReleasesAreServed(t *testing.T) {
	const manifest = "update-darwin-arm64.json"
	for name, c := range map[string]struct {
		updates string
		want    int
	}{
		"set":     {`, "updates": {"dir": "~/releases"}`, http.StatusOK},
		"not set": {"", http.StatusNotFound},
	} {
		home := isolate(t)
		must(t, os.MkdirAll(filepath.Join(home, "releases"), 0o700))
		must(t, os.WriteFile(filepath.Join(home, "releases", manifest), []byte("invented"), 0o600))
		file := filepath.Join(home, "config.json")
		must(t, os.WriteFile(file, []byte(`{"version": 1, "source": {"kind": "demo"}, "bots": [{"id": "scout", "name": "Scout"}]`+c.updates+`}`), 0o600))
		url, stop := startServe(t, "-config", file)
		res, err := http.Get(strings.TrimSuffix(url, "/") + "/updates/" + manifest)
		must(t, err)
		body, err := io.ReadAll(res.Body)
		must(t, err)
		must(t, res.Body.Close())
		if res.StatusCode != c.want || (c.want == http.StatusOK && string(body) != "invented") {
			t.Errorf("%s: %d %q", name, res.StatusCode, body)
		}
		http.DefaultClient.CloseIdleConnections()
		stop()
	}
}
