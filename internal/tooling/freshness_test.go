package tooling

import (
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestFreshnessNamesTheCommit(t *testing.T) {
	if _, err := exec.LookPath("make"); err != nil {
		t.Skip("no make")
	}
	cmd := exec.Command("make", "-n", "freshness")
	cmd.Dir = filepath.Join("..", "..")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	if !strings.Contains(string(out), "AGENT_MONITOR_FRESHNESS_COMMIT=") {
		t.Errorf("make freshness names no commit:\n%s", out)
	}
}
