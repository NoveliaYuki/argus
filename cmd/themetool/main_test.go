package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"agentmonitor/internal/theme"
)

// makeTestFrames writes tiny synthetic green-screen frames (plain rectangle on
// #00ff00) into t.TempDir() so tests never depend on shipped art assets.
func makeTestFrames(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	key := color.NRGBA{0, 255, 0, 255}
	fg := color.NRGBA{80, 100, 160, 255}
	for clip, n := range map[string]int{"sleep": 2, "wake": 2, "fly": 2} {
		dir := filepath.Join(root, clip)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		for i := range n {
			img := image.NewNRGBA(image.Rect(0, 0, 16, 16))
			for y := range 16 {
				for x := range 16 {
					c := key
					if x >= 4 && x < 12-i && y >= 4 && y < 12 {
						c = fg
					}
					img.SetNRGBA(x, y, c)
				}
			}
			f, err := os.Create(filepath.Join(dir, fmt.Sprintf("%02d.png", i)))
			if err != nil {
				t.Fatal(err)
			}
			if err := png.Encode(f, img); err != nil {
				_ = f.Close()
				t.Fatal(err)
			}
			_ = f.Close()
		}
	}
	return root
}

// The tool, run on synthetic frames, writes a pack the program
// accepts, with the item merged into its theme.json.
func TestFramesWritesAUsablePack(t *testing.T) {
	frames := makeTestFrames(t)
	pack := t.TempDir()
	base := `{"format":"agent-monitor-theme/1","name":"Tool test","items":{"hat":{"kind":"worn","parts":[{"drawing":"hat.svg"}]}},"logo":{"item":"hat"}}`
	svg := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><circle cx="60" cy="14" r="5" fill="#c9d1d9"/></svg>`
	for name, text := range map[string]string{"theme.json": base, "hat.svg": svg} {
		if err := os.WriteFile(filepath.Join(pack, name), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	var out, errb bytes.Buffer
	code := run([]string{"frames", "-name", "pet", "-out", pack, "-width", "30", "-at", "20,90", "-merge", "-label", "Pet",
		"sleep=" + filepath.Join(frames, "sleep"), "wake=" + filepath.Join(frames, "wake"),
		"fly=" + filepath.Join(frames, "fly"), "land=@wake"}, &out, &errb)
	if code != 0 {
		t.Fatalf("exit %d: %s", code, errb.String())
	}
	for _, f := range []string{"pics/pet-sleep.png", "pics/pet-wake.png", "pics/pet-fly.png", "pet.item.json"} {
		if _, err := os.Stat(filepath.Join(pack, f)); err != nil {
			t.Errorf("%s not written", f)
		}
	}
	p, _, err := theme.LoadDir(pack)
	if err != nil {
		t.Fatalf("the written pack is refused: %v", err)
	}
	if len(p.Warnings) != 0 || p.Theme.Items["pet"] == nil || p.Theme.Items["pet"].Disabled != "" {
		t.Fatalf("pet: %+v, warnings %v", p.Theme.Items["pet"], p.Warnings)
	}
	set := p.Theme.Items["pet"].Parts[0].Pictures
	if set.Frame[0] != 60 || set.Clips["land"].Sheet != set.Clips["wake"].Sheet || !set.Clips["land"].Reverse {
		t.Errorf("set %+v", set)
	}
	// The fragment is the entry for "items".
	frag, _ := os.ReadFile(filepath.Join(pack, "pet.item.json"))
	var m map[string]any
	if err := json.Unmarshal(frag, &m); err != nil || m["pet"] == nil {
		t.Errorf("fragment %s: %v", frag, err)
	}
}

func TestFramesMistakes(t *testing.T) {
	for name, c := range map[string]struct {
		args []string
		want string
	}{
		"no name":      {[]string{"frames", "-out", "x", "a=b"}, "-name"},
		"no out":       {[]string{"frames", "-name", "pet", "a=b"}, "-out"},
		"no clips":     {[]string{"frames", "-name", "pet", "-out", "x"}, "name at least one clip"},
		"bad clip":     {[]string{"frames", "-name", "pet", "-out", "x", "nonsense"}, "must look like"},
		"bad setting":  {[]string{"frames", "-name", "pet", "-out", "x", "a=b,wobble"}, "is not a setting"},
		"bad key":      {[]string{"frames", "-name", "pet", "-out", "x", "-key", "green", "a=b"}, "-key"},
		"no folder":    {[]string{"frames", "-name", "pet", "-out", t.TempDir(), "sleep=/no/such/folder,loop"}, "clip sleep"},
		"bad name":     {[]string{"frames", "-name", "Pet!", "-out", "x", "a=b"}, "-name"},
		"path as name": {[]string{"frames", "-name", "../../pet", "-out", "x", "a=b"}, "-name"},
		"bad command":  {[]string{"wobble"}, "not a command"},
		"reverse none": {[]string{"frames", "-name", "pet", "-out", t.TempDir(), "land=@wake"}, "reverse of"},
	} {
		var out, errb bytes.Buffer
		code := run(c.args, &out, &errb)
		if code == 0 || !strings.Contains(errb.String(), c.want) {
			t.Errorf("%s: exit %d, stderr %q, want one with %q", name, code, errb.String(), c.want)
		}
	}
}

// A clip's name goes into its sheet's file name, so it may not be a path.
func TestFramesRefusesAClipNameThatIsAPath(t *testing.T) {
	frames := filepath.Join(makeTestFrames(t), "wake")
	root := t.TempDir()
	pack := filepath.Join(root, "pack")
	for _, name := range []string{"/../../../escaped", "a/b", `a\b`, "..", "Wake", "1a", strings.Repeat("a", 25)} {
		var out, errb bytes.Buffer
		code := run([]string{"frames", "-name", "pet", "-out", pack, name + "=" + frames}, &out, &errb)
		if code == 0 || !strings.Contains(errb.String(), "is not a clip name") {
			t.Errorf("%q: exit %d, stderr %q", name, code, errb.String())
		}
	}
	if found, _ := os.ReadDir(root); len(found) != 0 {
		t.Errorf("written before the refusal: %v", found)
	}
}

// -merge never drops what a theme.json holds, nor crashes on it.
func TestFramesRefusesAThemeFileItCannotMergeInto(t *testing.T) {
	frames := filepath.Join(makeTestFrames(t), "wake")
	for name, c := range map[string]struct{ file, want string }{
		"missing":      {"", "-merge needs"},
		"not JSON":     {"{", "is not valid JSON"},
		"null":         {"null", "is not a JSON object"},
		"a list":       {"[]", "is not a JSON object"},
		"a text":       {`"hat"`, "is not a JSON object"},
		"items a list": {`{"items":[1]}`, `"items" is not a JSON object`},
		"items a text": {`{"items":"hat"}`, `"items" is not a JSON object`},
	} {
		pack := t.TempDir()
		file := filepath.Join(pack, "theme.json")
		if c.file != "" {
			if err := os.WriteFile(file, []byte(c.file), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		var out, errb bytes.Buffer
		code := run([]string{"frames", "-name", "pet", "-out", pack, "-merge", "wake=" + frames}, &out, &errb)
		if code != 1 || !strings.Contains(errb.String(), c.want) {
			t.Errorf("%s: exit %d, stderr %q, want one with %q", name, code, errb.String(), c.want)
		}
		if got, _ := os.ReadFile(file); string(got) != c.file {
			t.Errorf("%s: theme.json became %q", name, got)
		}
		// Nothing else is written either.
		found, err := os.ReadDir(pack)
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range found {
			if e.Name() != "theme.json" {
				t.Errorf("%s: %s written before the refusal", name, e.Name())
			}
		}
	}
}

// What the reader of packs would refuse, or a value the builder would have
// replaced, is refused before anything is written.
func TestFramesRefusesWhatThePackReaderRefuses(t *testing.T) {
	frames := makeTestFrames(t)
	wake := "wake=" + filepath.Join(frames, "wake")
	both := []string{"sleep=" + filepath.Join(frames, "sleep"), wake, "fly=" + filepath.Join(frames, "fly"), "land=@wake"}
	for name, c := range map[string]struct {
		args []string
		want string
	}{
		"fast":          {[]string{"-no-roam", "-fps", "1000", wake}, "fps: is 1000; it must be from 1 to 60"},
		"no rate":       {[]string{"-no-roam", "-fps", "0", wake}, "-fps"},
		"no width":      {[]string{"-no-roam", "-width", "-3", wake}, "-width"},
		"no scale":      {[]string{"-no-roam", "-scale", "0", wake}, "-scale"},
		"no columns":    {[]string{"-no-roam", "-cols", "-1", wake}, "-cols"},
		"far away":      {[]string{"-no-roam", "-at", "5000,0", wake}, "at[0]: is 5000"},
		"anchor far":    {[]string{"-no-roam", "-anchor", "9,0", wake}, "anchor[0]: is 9"},
		"clip rate":     {[]string{"-no-roam", wake + ",fps=0"}, "clips.wake.fps: is 0"},
		"exit":          {[]string{"-no-roam", "spin=" + filepath.Join(frames, "wake") + ",loop,pose=open,exit=99"}, "clips.spin.exit[0]: is 99"},
		"pose":          {[]string{"-no-roam", wake + ",loop,pose=A B"}, "pose: is missing or not a name"},
		"long label":    {[]string{"-no-roam", "-label", strings.Repeat("a", 61), wake}, "-label: is 61 characters long"},
		"label lines":   {[]string{"-no-roam", "-label", "a\nb", wake}, "-label: must be one line"},
		"cannot fly":    {[]string{wake}, "a roaming item needs a loop clip"},
		"one pose only": {[]string{both[0], both[2] + ",pose=curled"}, "hold the same pose"},
	} {
		pack := t.TempDir()
		var out, errb bytes.Buffer
		code := run(append([]string{"frames", "-name", "pet", "-out", pack}, c.args...), &out, &errb)
		if code != 1 || !strings.Contains(errb.String(), c.want) {
			t.Errorf("%s: exit %d, stderr %q, want one with %q", name, code, errb.String(), c.want)
		}
		if found, _ := os.ReadDir(pack); len(found) != 0 {
			t.Errorf("%s: written: %v", name, found)
		}
	}
}

// Numbers that are no numbers, and frames that are no pictures, are refused
// and leave no entry behind.
func TestFramesRefusesBadNumbersAndFrames(t *testing.T) {
	wake := "wake=" + filepath.Join(makeTestFrames(t), "wake")
	frame := func(data string) string {
		dir := t.TempDir()
		if err := os.WriteFile(filepath.Join(dir, "1.png"), []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
		return "sleep=" + dir + ",loop"
	}
	// The header of a PNG of 100000 by 100000 pixels, and nothing else.
	const huge = "\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR\x00\x01\x86\xa0\x00\x01\x86\xa0\x08\x06\x00\x00\x00\xa8\x52\x0b\xc8"
	for name, c := range map[string]struct {
		args []string
		want string
	}{
		"at":            {[]string{"-at", "60", wake}, "-at"},
		"at no number":  {[]string{"-at", "NaN,70", wake}, "-at"},
		"anchor":        {[]string{"-anchor", "a,b", wake}, "-anchor"},
		"anchor no end": {[]string{"-anchor", "0.5,Inf", wake}, "-anchor"},
		"fps":           {[]string{"-fps", "NaN", wake}, "-fps"},
		"scale":         {[]string{"-scale", "+Inf", wake}, "-scale"},
		"width":         {[]string{"-width", "NaN", wake}, "-width"},
		"tolerance":     {[]string{"-tolerance", "NaN", wake}, "-tolerance"},
		"softness":      {[]string{"-softness", "-Inf", wake}, "-softness"},
		"tolerance low": {[]string{"-tolerance", "-0.1", wake}, "-tolerance -0.1"},
		"softness low":  {[]string{"-softness", "-0.1", wake}, "-softness -0.1"},
		"softness high": {[]string{"-softness", "1.1", wake}, "-softness 1.1"},
		"no key edge":   {[]string{"-tolerance", "0", "-softness", "0", wake}, "not both 0"},
		"clip fps":      {[]string{wake + ",fps=x"}, "is not a number"},
		"clip fps NaN":  {[]string{wake + ",fps=NaN"}, "is not a number"},
		"clip exit":     {[]string{wake + ",exit=0;x"}, "must be frame numbers"},
		"not a picture": {[]string{frame("not a picture")}, "clip sleep"},
		"huge picture":  {[]string{frame(huge)}, "at most 4096x4096"},
	} {
		pack := t.TempDir()
		var out, errb bytes.Buffer
		code := run(append([]string{"frames", "-name", "pet", "-out", pack}, c.args...), &out, &errb)
		if code != 1 || !strings.Contains(errb.String(), c.want) {
			t.Errorf("%s: exit %d, stderr %q, want one with %q", name, code, errb.String(), c.want)
		}
		if found, _ := os.ReadDir(pack); len(found) != 0 {
			t.Errorf("%s: written: %v", name, found)
		}
	}
}

func TestFramesTakesOneZeroKeyEdge(t *testing.T) {
	wake := "wake=" + filepath.Join(makeTestFrames(t), "wake")
	for _, flag := range []string{"-tolerance", "-softness"} {
		var out, errb bytes.Buffer
		if code := run([]string{"frames", "-name", "pet", "-out", t.TempDir(), "-no-roam", flag, "0", wake}, &out, &errb); code != 0 {
			t.Errorf("%s 0: exit %d, stderr %q", flag, code, errb.String())
		}
	}
}
