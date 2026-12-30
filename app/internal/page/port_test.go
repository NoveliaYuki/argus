package page

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWhichPortWins(t *testing.T) {
	for name, c := range map[string]struct {
		env, settings, built string
		want                 int // 0: refused
	}{
		"the build's":                {"", "", "7842", 7842},
		"settings over the build":    {"", `{"port":7901}`, "7842", 7901},
		"environment over settings":  {"7902", `{"port":7901}`, "7842", 7902},
		"settings without a port":    {"", `{}`, "7842", 7842},
		"a bad environment":          {"x", `{"port":7901}`, "7842", 0},
		"a port out of range":        {"", `{"port":70000}`, "7842", 0},
		"a settings file cut short":  {"", `{"port":`, "7842", 0},
		"environment over a bad one": {"7902", `{`, "7842", 7902},
	} {
		got, err := choosePort(c.env, []byte(c.settings), c.built)
		if got != c.want || (err != nil) != (c.want == 0) {
			t.Errorf("%s: %d %v", name, got, err)
		}
	}
}

func TestASettingsFileThatCannotBeRead(t *testing.T) {
	dir := t.TempDir() // a folder where the file should be: reading it fails
	if n, err := portFrom("", dir, "7842"); err == nil {
		t.Errorf("unreadable: %d", n)
	}
	if n, err := portFrom("7902", dir, "7842"); err != nil || n != 7902 {
		t.Errorf("the environment names one: %d %v", n, err)
	}
	if n, err := portFrom("", filepath.Join(dir, "settings.json"), "7842"); err != nil || n != 7842 {
		t.Errorf("no file: %d %v", n, err)
	}
	path := filepath.Join(dir, "settings.json")
	must(t, os.WriteFile(path, []byte(`{"port":7901}`), 0o600))
	if n, err := portFrom("", path, "7842"); err != nil || n != 7901 {
		t.Errorf("a file: %d %v", n, err)
	}
}

// The settings file is the one in the user's folder for the app's settings.
func TestUpstreamPortReadsTheEnvironmentAndTheSettings(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("XDG_CONFIG_HOME", "")
	t.Setenv(portEnv, "")
	if n := UpstreamPort("7842"); n != 7842 {
		t.Errorf("nothing says a port: %d", n)
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "Argus"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "Argus", "settings.json"), []byte(`{"port":7901}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if n := UpstreamPort("7842"); n != 7901 {
		t.Errorf("the settings name one: %d", n)
	}
	t.Setenv(portEnv, "7902")
	if n := UpstreamPort("7842"); n != 7902 {
		t.Errorf("the environment names one: %d", n)
	}
	t.Setenv(portEnv, "x")
	if n := UpstreamPort("7842"); n != 0 {
		t.Errorf("a setting that cannot be used: %d", n)
	}
}
