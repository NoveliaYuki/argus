package page

import (
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
)

// The page the window loads takes in the window's scripts, the popup about
// versions among them, and each is served.
func TestThePageHasTheWindowsScripts(t *testing.T) {
	h := New(0, true)
	get := func(path string) (int, string) {
		req := httptest.NewRequest(http.MethodGet, Origin+path, nil)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		return w.Code, w.Body.String()
	}
	// Without a monitor "/" is the offline page, which takes them in too.
	_, index := get("/")
	for _, name := range []string{"fill.js", "download.js", "menu.js", "keys.js", "notice.js", "update.js"} {
		if !strings.Contains(index, `<script src="shell/`+name+`"`) {
			t.Errorf("the page is without %s", name)
		}
		if code, body := get("/shell/" + name); code != http.StatusOK || body == "" {
			t.Errorf("%s: %d", name, code)
		}
	}
}

// The window's own scripts are run, with the Node the browser checks use
// (22 or newer; NODE names another program).
func TestTheShellScripts(t *testing.T) {
	node := os.Getenv("NODE")
	if node == "" {
		node = "node"
	}
	if _, err := exec.LookPath(node); err != nil {
		t.Skip("Node is not installed: the window's scripts were not run")
	}
	version, err := exec.Command(node, "--version").Output()
	if err != nil {
		t.Fatal(err)
	}
	major, _, _ := strings.Cut(strings.TrimPrefix(strings.TrimSpace(string(version)), "v"), ".")
	if n, err := strconv.Atoi(major); err != nil || n < 22 {
		t.Fatalf("Node 22 or newer is needed, this is %s", version)
	}
	out, err := exec.Command(node, "testdata/shell-scripts.mjs", ".").CombinedOutput()
	if err != nil || strings.TrimSpace(string(out)) != "ok" {
		t.Fatalf("%v\n%s", err, out)
	}
}
