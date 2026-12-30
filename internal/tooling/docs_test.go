package tooling

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The guides, the list of browser checks and the check of the power choice call
// the panel by the name it has on the page. docs/v2 holds the plans of an
// earlier version and is left as it was written.
func TestTheGuidesCallThePanelSettings(t *testing.T) {
	root := filepath.Join("..", "..")
	guides := []string{
		filepath.Join(root, "README.md"), filepath.Join(root, "CONTRIBUTING.md"),
		filepath.Join(root, "test", "browser", "run.mjs"), filepath.Join(root, "test", "browser", "power.mjs"),
	}
	err := filepath.WalkDir(filepath.Join(root, "docs"), func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() && d.Name() == "v2" {
			return filepath.SkipDir
		}
		if strings.HasSuffix(path, ".md") {
			guides = append(guides, path)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range guides {
		text, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		// The names of files and events stay as the code has them.
		for _, old := range []string{"Preferences", "-and-preferences", "Use the configuration's default"} {
			if strings.Contains(string(text), old) {
				t.Errorf("%s still says %q", path, old)
			}
		}
	}
}
