package main

import (
	"os/exec"
	"path/filepath"
	"testing"
)

// The page's pure logic has Node unit tests in test/unit; go test runs them
// when Node is installed (they are skipped otherwise).
func TestPageUnitTests(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node is not installed")
	}
	root, err := filepath.Abs(filepath.Join("..", ".."))
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(node, "--test", "test/unit")
	cmd.Dir = root
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("node --test test/unit: %v\n%s", err, out)
	}
}
