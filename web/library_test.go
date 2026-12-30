package web

import (
	"io/fs"
	"os"
	"strings"
	"testing"
)

// The slime designs and animations are a library in slimes/: the engine and
// the library page are served, a README says what is where, and nothing of
// the old tree, board, Activity or Tests panels is left in the page.
func TestSlimesAreALibrary(t *testing.T) {
	served := FS()
	for _, p := range []string{
		"slimes/engine/mascot-art.js", "slimes/engine/mascot-pack.js", "slimes/engine/mascot-markup.js", "slimes/engine/mascot-motion.js", "slimes/engine/mascot-pointer.js", "slimes/engine/mascot-jump.js", "slimes/engine/mascot-click.js", "slimes/engine/mascot-drink.js", "slimes/engine/mascots.js", "slimes/engine/mascots.css", "slimes/engine/pictures.js", "slimes/engine/gl-sample.js", "slimes/engine/gl-parts.js", "slimes/engine/gl-read.js", "slimes/engine/gl-paint.js", "slimes/engine/gl-shaders.js", "slimes/engine/gl-compose.js", "slimes/engine/gl-draw.js", "slimes/engine/gl-canvas.js", "slimes/engine/gl-take.js", "slimes/engine/gl.js",
		"slimes/engine/outfit-pack.js", "slimes/engine/outfit-dress.js", "slimes/engine/outfit-props.js", "slimes/engine/outfit-play.js", "slimes/engine/outfits.js", "slimes/engine/outfits.css",
		"slimes/catalogue/index.js", "slimes/catalogue/catalogue.css",
	} {
		if _, err := fs.Stat(served, p); err != nil {
			t.Errorf("the library file %s is not served: %v", p, err)
		}
	}
	readme, err := os.ReadFile("slimes/README.md")
	if err != nil {
		t.Fatalf("the library has no README: %v", err)
	}
	for _, want := range []string{"engine/mascots.js", "index.js, catalogue.css", "library"} {
		if !strings.Contains(string(readme), want) {
			t.Errorf("slimes/README.md does not mention %q", want)
		}
	}
	for _, p := range []string{
		"slimes/view", "app/board.js", "app/board.css", "app/board-sheet.js", "app/activity.js",
		"app/suites.js", "app/suites.css", "app/agent-feed.js", "app/cardid.js", "app/cardtitle.js", "app/boardrules.js",
	} {
		if _, err := fs.Stat(served, p); err == nil {
			t.Errorf("%s is served: the old board, tree, Activity and Tests code is removed", p)
		}
	}
	index, err := fs.ReadFile(served, "index.html")
	if err != nil {
		t.Fatal(err)
	}
	// (The clipboard helper's name holds the word "board".)
	page := strings.ReplaceAll(strings.ToLower(string(index)), "clipboard", "")
	for _, bad := range []string{"board", "suites", "activity", "slimes/view", "agent-feed", "counters", "slimes-archive", "slimes-catalogue"} {
		if strings.Contains(page, bad) {
			t.Errorf("index.html mentions %q", bad)
		}
	}
}

// A prop's tooltip is its tip up to the first colon, the whole tip its
// accessible name: the pack format says so where it says what tip is.
func TestAPropsTipIsDocumentedAsShown(t *testing.T) {
	engine, err := fs.ReadFile(FS(), "slimes/engine/outfit-dress.js")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(engine), "text.split(':')[0]") {
		t.Fatal("outfit-dress.js no longer cuts a prop's tip at its colon: say in docs/THEMES.md what it shows now")
	}
	doc, err := os.ReadFile("../docs/THEMES.md")
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range strings.Split(string(doc), "\n") {
		if !strings.HasPrefix(line, "| `tip` |") {
			continue
		}
		for _, want := range []string{"accessible name", "before the first colon"} {
			if !strings.Contains(line, want) {
				t.Errorf("THEMES.md does not say %q of a prop's tip: %s", want, line)
			}
		}
		return
	}
	t.Error("THEMES.md has no row for a prop's tip")
}
