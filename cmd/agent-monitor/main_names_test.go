package main

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// check asks Orca (an invented program here) for the bots' names, prints
// them next to the configured ids and warns about configured names that
// differ from Orca's.
func TestCheckOrcaNames(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the invented orca program is a shell script")
	}
	dir := isolate(t)
	prog := filepath.Join(dir, "orca")
	script := "#!/bin/sh\ncat <<'JSON'\n" +
		`{"ok":true,"result":{"bots":[{"id":"id-a","name":"Alpha Prime"},{"id":"id-b","name":"Beta"}]}}` + "\nJSON\n"
	if err := os.WriteFile(prog, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	bots := filepath.Join(dir, "bots")
	for folder, id := range map[string]string{"a": "id-a", "b": "id-b"} {
		must(t, os.MkdirAll(filepath.Join(bots, folder), 0o755))
		must(t, os.WriteFile(filepath.Join(bots, folder, "bot.json"), []byte(`{"id":"`+id+`","name":"Old `+folder+`"}`), 0o600))
	}
	cfgFile := filepath.Join(dir, "c.json")
	must(t, os.WriteFile(cfgFile, []byte(`{"version":1,"source":{"orcaCommand":"`+prog+`","botsDir":"`+bots+`"},"bots":[{"id":"a","name":"Alpha"},{"id":"b","parent":"a"},{"id":"c","name":"Gamma","parent":"a"}]}`), 0o600))
	code, out, errs := runCmd(t, "check", "-config", cfgFile)
	if code != 0 {
		t.Fatalf("code %d: %s %s", code, out, errs)
	}
	for _, want := range []string{"  a: Alpha Prime", "  b: Beta", `  c: Orca does not list it (the page shows "Gamma")`} {
		if !strings.Contains(out, want) {
			t.Errorf("output lacks %q:\n%s", want, out)
		}
	}
	if !strings.Contains(errs, `warning: bot "a": the configured name "Alpha" differs from Orca's name "Alpha Prime"`) || strings.Contains(errs, `bot "b"`) || strings.Contains(errs, `bot "c"`) {
		t.Errorf("warnings = %q", errs)
	}

	// An orca that cannot be asked is said, never an error.
	must(t, os.WriteFile(cfgFile, []byte(`{"version":1,"source":{"orcaCommand":"`+filepath.Join(dir, "none")+`","botsDir":"`+bots+`"},"bots":[{"id":"a"}]}`), 0o600))
	code, out, _ = runCmd(t, "check", "-config", cfgFile)
	if code != 0 || !strings.Contains(out, "could not be asked") {
		t.Errorf("unreachable orca: %d %q", code, out)
	}
}
