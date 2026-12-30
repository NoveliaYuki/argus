package server

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
)

var (
	routeLit   = regexp.MustCompile(`\b(?:Handle|HandleAction|route)\(\s*"((?:GET|POST|PUT|PATCH|DELETE|HEAD) [^"]+)"`)
	routeConst = regexp.MustCompile(`\b(?:Handle|HandleAction|route)\(\s*"((?:GET|POST|PUT|PATCH|DELETE|HEAD)) "\s*\+\s*(?:\w+\.)?(\w+)`)
	pathConst  = regexp.MustCompile(`(?m)^\s*(?:const\s+)?(\w+)\s*=\s*"(/[^"]*)"`)
)

// sourcePatterns finds every route pattern registered anywhere in the
// program's own (non-test) Go files: literal patterns, and "GET "+Name
// where Name is a constant holding a path.
func sourcePatterns(t *testing.T) map[string]string {
	t.Helper()
	root := filepath.Join("..", "..")
	var files []string
	for _, d := range []string{"internal", "cmd"} {
		must(t, filepath.WalkDir(filepath.Join(root, d), func(p string, e fs.DirEntry, err error) error {
			if err == nil && !e.IsDir() && strings.HasSuffix(p, ".go") && !strings.HasSuffix(p, "_test.go") {
				files = append(files, p)
			}
			return nil
		}))
	}
	consts := map[string]string{}
	src := map[string]string{}
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		src[f] = string(b)
		for _, m := range pathConst.FindAllStringSubmatch(string(b), -1) {
			consts[m[1]] = m[2]
		}
	}
	out := map[string]string{}
	for f, s := range src {
		for _, m := range routeLit.FindAllStringSubmatch(s, -1) {
			out[m[1]] = f
		}
		for _, m := range routeConst.FindAllStringSubmatch(s, -1) {
			v, ok := consts[m[2]]
			if !ok {
				t.Errorf("%s: cannot tell the path of constant %s in a route; register routes with a literal pattern or a path constant", f, m[2])
				continue
			}
			out[m[1]+" "+v] = f
		}
	}
	return out
}

// TestEveryRouteHasARemoteRule fails when a route is registered in the
// source with no rule in remoteRules, or a rule names a route that no
// longer exists. The rules and the document list the same routes.
func TestEveryRouteHasARemoteRule(t *testing.T) {
	found := sourcePatterns(t)
	if len(found) < 30 {
		t.Fatalf("found only %d routes in the source; the scan is broken", len(found))
	}
	var names []string
	for p := range found {
		names = append(names, p)
	}
	sort.Strings(names)
	for _, p := range names {
		if p == "POST /api/test/poke" {
			continue
		}
		if _, known := RemoteRule(p); !known {
			t.Errorf("route %q (%s) has no remote rule: add it to remoteRules and docs/REMOTE.md", p, found[p])
		}
	}
	for _, p := range RemotePatterns() {
		if _, ok := found[p]; !ok {
			t.Errorf("remote rule %q names a route that is not registered anywhere", p)
		}
	}
}

// TestRemoteRulesAreInTheDocument checks docs/REMOTE.md: every route has a
// table row with its rule ("allowed" or "refused").
func TestRemoteRulesAreInTheDocument(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "docs", "REMOTE.md"))
	if err != nil {
		t.Fatal(err)
	}
	rows := map[string]string{}
	for _, l := range strings.Split(string(b), "\n") {
		cells := strings.Split(strings.Trim(strings.TrimSpace(l), "|"), "|")
		if len(cells) >= 2 && strings.HasPrefix(strings.TrimSpace(cells[0]), "`") {
			rows[strings.Trim(strings.TrimSpace(cells[0]), "`")] = strings.TrimSpace(cells[1])
		}
	}
	for _, p := range RemotePatterns() {
		got, ok := rows[p]
		if !ok {
			t.Errorf("docs/REMOTE.md has no row for %q", p)
			continue
		}
		want := "refused"
		if a, _ := RemoteRule(p); a {
			want = "allowed"
		}
		if got != want {
			t.Errorf("docs/REMOTE.md says %q for %q, the rule is %q", got, p, want)
		}
	}
	for p := range rows {
		if _, known := RemoteRule(p); !known {
			t.Errorf("docs/REMOTE.md lists %q, which has no rule", p)
		}
	}
}
