package updates

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func write(t *testing.T, name, content string) {
	t.Helper()
	if err := os.WriteFile(name, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

func get(dir, path string) *httptest.ResponseRecorder {
	mux := http.NewServeMux()
	mux.Handle("GET "+RoutePath, Handler(dir))
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
	return w
}

func TestServesWhatTheBuildWrites(t *testing.T) {
	dir := t.TempDir()
	for name, kind := range map[string]string{
		"update-darwin-arm64.json":                        "application/json",
		"argus-0.2.0-darwin-arm64.tar.gz":                 "application/octet-stream",
		"argus-test-0.2.1-darwin-universal.tar.gz":        "application/octet-stream",
		"argus-0.1.0-to-0.2.0-darwin-arm64.delta":         "application/octet-stream",
		"argus-test-10.20.30-to-11.0.0-linux-amd64.delta": "application/octet-stream",
	} {
		write(t, filepath.Join(dir, name), "the file "+name)
		w := get(dir, "/updates/"+name)
		if w.Code != http.StatusOK || w.Body.String() != "the file "+name || w.Header().Get("Content-Type") != kind {
			t.Errorf("%s: %d %q %q", name, w.Code, w.Header().Get("Content-Type"), w.Body.String())
		}
	}
}

func TestAnEmptyFile(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, "update-darwin-arm64.json"), "")
	if w := get(dir, "/updates/update-darwin-arm64.json"); w.Code != http.StatusOK || w.Body.Len() != 0 {
		t.Errorf("%d %q", w.Code, w.Body.String())
	}
}

func TestServesNothingElse(t *testing.T) {
	outside, dir := t.TempDir(), t.TempDir()
	secret := filepath.Join(outside, "secret")
	write(t, secret, "not for anyone")
	for _, name := range []string{"notes.txt", "SHA256SUMS", "install.sh", ".update-darwin-arm64.json", "argus-0.2.0-darwin-arm64.dmg", "mygo-update.key"} {
		write(t, filepath.Join(dir, name), "not for anyone")
	}
	if err := os.Symlink(secret, filepath.Join(dir, "argus-0.3.0-darwin-arm64.tar.gz")); err != nil {
		t.Fatal(err)
	}
	// A link that stays in the folder is a link all the same.
	if err := os.Symlink("notes.txt", filepath.Join(dir, "argus-0.4.0-darwin-arm64.tar.gz")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(dir, "argus-0.5.0-darwin-arm64.tar.gz"), 0o700); err != nil {
		t.Fatal(err)
	}
	// A manifest that is a link or a folder is there, and is not served.
	if err := os.Symlink(secret, filepath.Join(dir, "update-darwin-arm64.json")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(dir, "update-darwin-amd64.json"), 0o700); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{
		"/updates/", "/updates/update-darwin-arm64.json", "/updates/update-darwin-amd64.json",
		"/updates/argus-0.1.0-to-0.2.0-darwin-arm64.delta", "/updates/notes.txt", "/updates/SHA256SUMS", "/updates/install.sh",
		"/updates/.update-darwin-arm64.json", "/updates/argus-0.2.0-darwin-arm64.dmg", "/updates/mygo-update.key",
		"/updates/argus-0.3.0-darwin-arm64.tar.gz", "/updates/argus-0.4.0-darwin-arm64.tar.gz",
		"/updates/argus-0.5.0-darwin-arm64.tar.gz", "/updates/argus-0.6.0-darwin-arm64.tar.gz",
		"/updates/sub/update-darwin-arm64.json", "/updates/..%2Fsecret", "/updates/%2Fetc%2Fhosts",
	} {
		if w := get(dir, path); w.Code != http.StatusNotFound {
			t.Errorf("%s: %d %q", path, w.Code, w.Body.String())
		}
	}
}

// Nothing released yet has an answer of its own: the folder can be read and
// has no manifest.
func TestAFolderWithoutAManifest(t *testing.T) {
	dir := t.TempDir()
	// A release of another kind of system is not this one's.
	write(t, filepath.Join(dir, "update-linux-amd64.json"), "{}")
	w := get(dir, "/updates/update-darwin-arm64.json")
	if w.Code != http.StatusNoContent || w.Body.Len() != 0 || w.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("%d %q %q", w.Code, w.Body.String(), w.Header().Get("Cache-Control"))
	}
}

func TestWithoutAFolder(t *testing.T) {
	// A file of the name in the working folder is not served either.
	t.Chdir(t.TempDir())
	write(t, "update-darwin-arm64.json", "{}")
	file := filepath.Join(t.TempDir(), "a-file")
	write(t, file, "not a folder")
	for _, dir := range []string{"", filepath.Join(t.TempDir(), "gone"), file} {
		if w := get(dir, "/updates/update-darwin-arm64.json"); w.Code != http.StatusNotFound {
			t.Errorf("dir %q: %d", dir, w.Code)
		}
	}
}

// A folder that cannot be listed, or looked into, is not one without a
// release.
func TestAFolderThatCannotBeRead(t *testing.T) {
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("the folder's mode keeps nobody out here")
	}
	dir := filepath.Join(t.TempDir(), "releases")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o700) }) // to be removed
	for _, mode := range []os.FileMode{0o000, 0o100, 0o400} {
		if err := os.Chmod(dir, mode); err != nil {
			t.Fatal(err)
		}
		if w := get(dir, "/updates/update-darwin-arm64.json"); w.Code != http.StatusNotFound {
			t.Errorf("mode %o: %d", mode, w.Code)
		}
	}
}
