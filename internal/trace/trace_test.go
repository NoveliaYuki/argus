package trace

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// The stage name of a mark is a constant, so that a mark costs one flag test
// while tracing is off: what varies goes beside it.
func TestNoMarkBuildsAString(t *testing.T) {
	set := token.NewFileSet()
	err := filepath.WalkDir("..", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(p, ".go") {
			return err
		}
		file, err := parser.ParseFile(set, p, nil, 0)
		if err != nil {
			return err
		}
		ast.Inspect(file, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok {
				return true
			}
			sel, ok := call.Fun.(*ast.SelectorExpr)
			if !ok || !strings.HasPrefix(sel.Sel.Name, "Mark") {
				return true
			}
			if x, ok := sel.X.(*ast.Ident); !ok || x.Name != "trace" {
				return true
			}
			if _, constant := call.Args[0].(*ast.BasicLit); !constant {
				t.Errorf("%s: the stage is built at the call", set.Position(call.Pos()))
			}
			return true
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// The switch is read once, at the start, and only "1" turns it on. Each value
// is read by a process of its own.
func TestOnlyOneTurnsTheTraceOn(t *testing.T) {
	const child = "TRACE_TEST_CHILD"
	if os.Getenv(child) != "" {
		Mark("here")
		MarkOf("there", "one")
		return
	}
	for _, value := range []string{"", "0", "true", "yes", " 1", "1 ", "11", "on", "1"} {
		cmd := exec.Command(os.Args[0], "-test.run=^TestOnlyOneTurnsTheTraceOn$")
		cmd.Env = append(os.Environ(), child+"=1", "AGENT_MONITOR_TRACE_STAGES="+value)
		var errs strings.Builder
		cmd.Stderr = &errs
		if err := cmd.Run(); err != nil {
			t.Fatalf("%q: %v\n%s", value, err, errs.String())
		}
		if marked := strings.Contains(errs.String(), "TRACE "); marked != (value == "1") {
			t.Errorf("%q: marks written: %v", value, marked)
		}
	}
}
