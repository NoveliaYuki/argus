package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"agentmonitor/internal/config"
)

func configPath(t *testing.T) string {
	t.Helper()
	p, err := config.DefaultPath()
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func TestInitWritesAGenericConfigurationWhenOrcaIsFound(t *testing.T) {
	home := isolate(t)
	h, _ := testHost()
	h.lookPath = func(string) (string, error) { return filepath.Join(home, ".local", "bin", "orca"), nil }
	if err := os.MkdirAll(filepath.Join(home, ".orca", "bots"), 0o755); err != nil {
		t.Fatal(err)
	}

	code, out, errb := setup(t, h, "init")
	if code != 0 || errb != "" {
		t.Fatalf("init: code %d, stderr %q", code, errb)
	}
	path := configPath(t)
	if !strings.Contains(out, "Orca found") || !strings.Contains(out, "Wrote "+path) {
		t.Errorf("output should say what was found and written:\n%s", out)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := config.Parse(data)
	if err != nil {
		t.Fatalf("the program does not accept what init wrote: %v\n%s", err, data)
	}
	if cfg.SourceKind() != config.SourceOrca || cfg.Source.OrcaCommand != "~/.local/bin/orca" {
		t.Errorf("source: %+v", cfg.Source)
	}
	if strings.Contains(string(data), home) {
		t.Errorf("the file holds the home folder path:\n%s", data)
	}
}

func TestInitFallsBackToTheDemoSourceAndReportsTheMissingOrca(t *testing.T) {
	isolate(t)
	h, _ := testHost()
	h.lookPath = notFound

	code, out, errb := setup(t, h, "init")
	if code != 1 {
		t.Errorf("exit code = %d, want 1 (Orca not found)", code)
	}
	if !strings.Contains(errb, `Orca was not found: there is no "orca" command on the PATH.`) ||
		!strings.Contains(errb, "Fix: install Orca and its command line tool") {
		t.Errorf("the message should say what is wrong and the fix:\n%s", errb)
	}
	if !strings.Contains(out, "demo source") {
		t.Errorf("output should say the demo source is used:\n%s", out)
	}
	cfg, err := config.Load(configPath(t))
	if err != nil {
		t.Fatalf("the fallback file is not valid: %v", err)
	}
	if cfg.SourceKind() != config.SourceDemo {
		t.Errorf("source kind = %q, want demo", cfg.SourceKind())
	}
}

func TestInitRunAgainChangesNothingAndSaysSo(t *testing.T) {
	isolate(t)
	h, _ := testHost()
	if code, _, _ := setup(t, h, "init"); code != 0 {
		t.Fatal("first init failed")
	}
	path := configPath(t)
	first, _ := os.ReadFile(path)
	// A hand edit must survive a second run.
	edited := append([]byte(nil), first...)
	edited = append(edited, []byte("\n")...)
	if err := os.WriteFile(path, edited, 0o644); err != nil {
		t.Fatal(err)
	}

	code, out, errb := setup(t, h, "init")
	if code != 0 || errb != "" {
		t.Errorf("second init: code %d, stderr %q", code, errb)
	}
	if !strings.Contains(out, "already, so nothing was changed") || !strings.Contains(out, "--force") {
		t.Errorf("output should say nothing changed and name --force:\n%s", out)
	}
	if got, _ := os.ReadFile(path); string(got) != string(edited) {
		t.Error("the existing file was changed")
	}
	if _, err := os.Stat(path + ".bak"); err == nil {
		t.Error("a backup was made without --force")
	}
}

func TestInitRunAgainWithoutOrcaStillSucceeds(t *testing.T) {
	isolate(t)
	h, _ := testHost()
	setup(t, h, "init")
	h.lookPath = notFound
	if code, _, _ := setup(t, h, "init"); code != 0 {
		t.Errorf("a second run changes nothing and should not fail, code %d", code)
	}
}

func TestInitForceKeepsTheOldFileBesideTheNewOne(t *testing.T) {
	isolate(t)
	h, _ := testHost()
	path := configPath(t)
	writeFile(t, path, "my own settings\n")

	code, out, _ := setup(t, h, "init", "--force")
	if code != 0 {
		t.Fatalf("code %d", code)
	}
	if !strings.Contains(out, path+".bak") {
		t.Errorf("output should name the backup:\n%s", out)
	}
	if old, _ := os.ReadFile(path + ".bak"); string(old) != "my own settings\n" {
		t.Errorf("backup holds %q", old)
	}
	if _, err := config.Load(path); err != nil {
		t.Errorf("the new file is not valid: %v", err)
	}

	// Forcing again keeps the first backup and makes a second one.
	if code, _, _ := setup(t, h, "init", "-force"); code != 0 {
		t.Fatal("second force failed")
	}
	if old, _ := os.ReadFile(path + ".bak"); string(old) != "my own settings\n" {
		t.Error("the first backup was replaced")
	}
	if _, err := os.Stat(path + ".bak.1"); err != nil {
		t.Errorf("second backup missing: %v", err)
	}
}

func TestInitDryRunPrintsWhatItWouldWriteAndWritesNothing(t *testing.T) {
	isolate(t)
	h, _ := testHost()
	path := configPath(t)

	code, out, _ := setup(t, h, "init", "--dry-run")
	if code != 0 {
		t.Fatalf("code %d", code)
	}
	if !strings.Contains(out, "Dry run: nothing is written. Would write "+path) || !strings.Contains(out, `"version": 1`) {
		t.Errorf("output:\n%s", out)
	}
	if _, err := os.Stat(filepath.Dir(path)); err == nil {
		t.Error("the dry run made the folder")
	}

	writeFile(t, path, "mine\n")
	_, out, _ = setup(t, h, "init", "--dry-run", "--force")
	if !strings.Contains(out, "would be kept as "+path+".bak") {
		t.Errorf("a forced dry run should mention the backup:\n%s", out)
	}
	if got, _ := os.ReadFile(path); string(got) != "mine\n" {
		t.Error("the dry run changed the file")
	}
	if _, err := os.Stat(path + ".bak"); err == nil {
		t.Error("the dry run made a backup")
	}
}

func TestInitDryRunWithAnExistingFileChangesNothing(t *testing.T) {
	isolate(t)
	h, _ := testHost()
	path := configPath(t)
	writeFile(t, path, "mine\n")
	_, out, _ := setup(t, h, "init", "--dry-run")
	if !strings.Contains(out, "nothing was changed") {
		t.Errorf("output:\n%s", out)
	}
}

func TestInitSaysWhenOrcaHasNoBotsFolderYet(t *testing.T) {
	home := isolate(t)
	h, _ := testHost()
	_, out, _ := setup(t, h, "init", "--dry-run")
	want := filepath.Join(home, ".orca", "bots")
	if !strings.Contains(out, "bots folder "+want+" cannot be read yet (it does not exist)") {
		t.Errorf("output:\n%s", out)
	}
}

func TestInitRefusesWhatItCannotDo(t *testing.T) {
	isolate(t)
	h, _ := testHost()
	path := configPath(t)
	// A file where the folder should be: the configuration cannot exist
	// there, and looking at it fails.
	writeFile(t, filepath.Dir(path), "in the way")
	code, _, errb := setup(t, h, "init")
	if code != 1 || !strings.Contains(errb, "cannot look at "+path) {
		t.Errorf("code %d, stderr %q", code, errb)
	}
}

func TestInitCannotMakeItsFolderInAReadOnlyPlace(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root can write anywhere")
	}
	isolate(t)
	h, _ := testHost()
	path := configPath(t)
	parent := filepath.Dir(filepath.Dir(path))
	if err := os.MkdirAll(parent, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(parent, 0o555); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { must(t, os.Chmod(parent, 0o755)) })
	code, _, errb := setup(t, h, "init")
	if code != 1 || !strings.Contains(errb, "cannot make the folder") {
		t.Errorf("code %d, stderr %q", code, errb)
	}
}

func TestInitCannotWriteIntoAReadOnlyFolder(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root can write anywhere")
	}
	isolate(t)
	h, _ := testHost()
	path := configPath(t)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(filepath.Dir(path), 0o555); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { must(t, os.Chmod(filepath.Dir(path), 0o755)) })
	code, _, errb := setup(t, h, "init")
	if code != 1 || !strings.Contains(errb, "cannot write "+path) {
		t.Errorf("code %d, stderr %q", code, errb)
	}
}

func TestInitForceCannotKeepTheOldFileInAReadOnlyFolder(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root can write anywhere")
	}
	isolate(t)
	h, _ := testHost()
	path := configPath(t)
	writeFile(t, path, "mine\n")
	if err := os.Chmod(filepath.Dir(path), 0o555); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { must(t, os.Chmod(filepath.Dir(path), 0o755)) })
	code, _, errb := setup(t, h, "init", "--force")
	if code != 1 || !strings.Contains(errb, "cannot keep the old file") {
		t.Errorf("code %d, stderr %q", code, errb)
	}
	if got, _ := os.ReadFile(path); string(got) != "mine\n" {
		t.Error("the old file was lost")
	}
}

func TestInitArgumentsAreChecked(t *testing.T) {
	isolate(t)
	h, _ := testHost()
	if code, _, _ := setup(t, h, "init", "--no-such-flag"); code != 2 {
		t.Errorf("unknown flag: code %d, want 2", code)
	}
	if code, _, _ := setup(t, h, "init", "extra"); code != 2 {
		t.Errorf("extra argument: code %d, want 2", code)
	}
	if code, _, _ := setup(t, h, "init", "-h"); code != 0 {
		t.Errorf("-h: code %d, want 0", code)
	}
	if _, err := os.Stat(configPath(t)); err == nil {
		t.Error("a refused command wrote the file")
	}
}

func TestStarterConfigurationIsValidForBothSources(t *testing.T) {
	for name, orcaPath := range map[string]string{"live": "/usr/local/bin/orca", "demo": ""} {
		if _, err := starterFor(orcaPath).render(); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
	bad := starterFor("")
	bad.Bots = nil
	if _, err := bad.render(); err == nil {
		t.Error("a configuration without bots should not render")
	}
}

func TestBackupNameFindsTheFirstFreeName(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "config.json")
	if got := backupName(p); got != p+".bak" {
		t.Errorf("got %s", got)
	}
	writeFile(t, p+".bak", "")
	writeFile(t, p+".bak.1", "")
	if got := backupName(p); got != p+".bak.2" {
		t.Errorf("got %s", got)
	}
}
