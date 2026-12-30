package web

import (
	"io/fs"
	"maps"
	"path"
	"regexp"
	"slices"
	"strings"
	"testing"
)

var (
	htmlNote  = regexp.MustCompile(`(?s)<!--.*?-->`)
	moduleTag = regexp.MustCompile(`<script type="module" src="([^"]+)"`)
	preload   = regexp.MustCompile(`<link rel="modulepreload" href="([^"]+)"`)
	// The modules app/theme-boot.js writes into a page that starts in Slimes.
	lateList = regexp.MustCompile(`(?m)^\s*modules: \[([^\]]*)\]`)
	quoted   = regexp.MustCompile(`'([^']+)'`)
	// The static imports of a module; import() is not one of them.
	staticImport = regexp.MustCompile(`(?m)^\s*(?:import\s+(?:[^'";()=]+?\sfrom\s+)?|export\s+(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s+from\s+)['"](\.{0,2}/[^'"]+)['"]`)
)

func named(re *regexp.Regexp, text string) (names []string) {
	for _, m := range re.FindAllStringSubmatch(text, -1) {
		names = append(names, m[1])
	}
	return names
}

// pageModules are the modules the page's module scripts need before they run:
// their own and, however deep, those imported statically.
func pageModules(t *testing.T, scripts []string) map[string]bool {
	t.Helper()
	seen := map[string]bool{}
	queue := slices.Clone(scripts)
	for len(queue) > 0 {
		name := queue[0]
		queue = queue[1:]
		if seen[name] {
			continue
		}
		seen[name] = true
		source, err := fs.ReadFile(FS(), name)
		if err != nil {
			t.Fatalf("%q: %v", name, err)
		}
		for _, spec := range named(staticImport, string(source)) {
			queue = append(queue, path.Join(path.Dir(name), spec))
		}
	}
	return seen
}

// The page names every module of its first view, so that none is asked for only
// when the module that imports it has arrived.
func TestThePageNamesEveryModuleOfItsStart(t *testing.T) {
	page, err := fs.ReadFile(FS(), "index.html")
	if err != nil {
		t.Fatal(err)
	}
	text := htmlNote.ReplaceAllString(string(page), "")
	scripts, preloads := named(moduleTag, text), named(preload, text)
	needed := pageModules(t, scripts)
	for name := range needed {
		if !slices.Contains(scripts, name) && !slices.Contains(preloads, name) {
			t.Errorf(`not named: <link rel="modulepreload" href="%s">`, name)
		}
	}
	for _, name := range preloads {
		if !needed[name] {
			t.Errorf("preloaded but not imported at the start: %s", name)
		}
	}
	// The slimes' engine is for theme-boot.js to write: a page in the
	// Professional look asks for none of it.
	for _, name := range append(slices.Collect(maps.Keys(needed)), preloads...) {
		if strings.HasPrefix(name, "slimes/engine/") {
			t.Errorf("the page names a file of the slimes' engine: %s", name)
		}
	}
}

// A start in Slimes asks for every module it draws with at once: what
// app/slimes-start.js imports is named by the page or by theme-boot.js.
func TestTheSlimesStartNamesEveryModuleOfIts(t *testing.T) {
	page, err := fs.ReadFile(FS(), "index.html")
	if err != nil {
		t.Fatal(err)
	}
	boot, err := fs.ReadFile(FS(), "app/theme-boot.js")
	if err != nil {
		t.Fatal(err)
	}
	lists := named(lateList, string(boot))
	if len(lists) != 1 {
		t.Fatalf("theme-boot.js has %d lists of modules, want 1", len(lists))
	}
	late := named(quoted, lists[0])
	const start = "app/slimes-start.js"
	if len(late) == 0 || late[len(late)-1] != start {
		t.Fatalf("the list must end in %s, which is run: %q", start, late)
	}
	preloads := named(preload, htmlNote.ReplaceAllString(string(page), ""))
	needed := pageModules(t, []string{start})
	for name := range needed {
		if !slices.Contains(late, name) && !slices.Contains(preloads, name) {
			t.Errorf("not named: add %s to the modules of theme-boot.js", name)
		}
	}
	for _, name := range late {
		if !needed[name] {
			t.Errorf("listed in theme-boot.js but not imported by %s: %s", start, name)
		}
	}
}
