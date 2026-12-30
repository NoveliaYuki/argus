package theme

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"path/filepath"
	"strings"
	"testing"
)

func sheetPNG(t *testing.T, w, h int) string {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for i := range img.Pix {
		img.Pix[i] = uint8(i)
	}
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.String()
}

// writeSheet encodes img into buf and writes it as a sheet.
func writeSheet(t *testing.T, path string, buf *bytes.Buffer, img image.Image) {
	t.Helper()
	if err := png.Encode(buf, img); err != nil {
		t.Fatal(err)
	}
	writeFile(t, path, buf.String())
}

// pictureItem is an invented roaming item made of pictures: frames of
// 20x10 pixels, sheets of 2x1, 3x1 and 3x1 frames.
func pictureItem() map[string]any {
	clip := func(sheet string, n int, extra map[string]any) map[string]any {
		c := map[string]any{"sheet": sheet, "frames": n}
		for k, v := range extra {
			c[k] = v
		}
		return c
	}
	return map[string]any{
		"kind": "independent",
		"parts": []any{map[string]any{"layer": "back", "roams": true, "pictures": map[string]any{
			"frame": []any{20, 10}, "size": []any{20, 10}, "at": []any{20, 90}, "fps": 8,
			"clips": map[string]any{
				"sleep": clip("pics/sleep.png", 2, map[string]any{"loop": true, "pose": "curled"}),
				"wake":  clip("pics/wake.png", 3, map[string]any{"from": "curled", "to": "open"}),
				"fly":   clip("pics/fly.png", 3, map[string]any{"loop": true, "pose": "open"}),
				"land":  clip("pics/wake.png", 3, map[string]any{"reverse": true, "from": "open", "to": "curled"}),
			},
		}}},
		"roam": map[string]any{"center": []any{20, 90}, "radius": 12, "zone": map[string]any{"left": 0.9, "right": 6, "above": 0.8, "below": 0}},
	}
}

func picturePack(t *testing.T, mutate func(files map[string]string, th map[string]any)) string {
	t.Helper()
	th := baseTheme()
	th["items"].(map[string]any)["bird"] = pictureItem()
	files := packFiles(th)
	files["pics/sleep.png"] = sheetPNG(t, 40, 10)
	files["pics/wake.png"] = sheetPNG(t, 60, 10)
	files["pics/fly.png"] = sheetPNG(t, 60, 10)
	if mutate != nil {
		mutate(files, th)
		b, _ := json.MarshalIndent(th, "", "  ")
		files["theme.json"] = string(b)
	}
	return writePack(t, files)
}

func TestPictureItemLoadsAndIsServed(t *testing.T) {
	p, refs, err := LoadDir(picturePack(t, nil))
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Warnings) != 0 || p.Theme.Items["bird"].Disabled != "" {
		t.Fatalf("warnings %v, disabled %q", p.Warnings, p.Theme.Items["bird"].Disabled)
	}
	for _, name := range []string{"pics/sleep.png", "pics/wake.png", "pics/fly.png"} {
		f := p.Pics[name]
		if f == nil || f.Type != "image/png" {
			t.Errorf("%s not held: %+v", name, f)
		}
		found := false
		for _, r := range refs {
			found = found || r == name
		}
		if !found {
			t.Errorf("%s is not among the files a watcher looks at", name)
		}
	}
	// The bundle carries the item's pictures as written, and no pixels.
	var b struct {
		Items map[string]struct {
			Parts []struct {
				Pictures struct {
					Frame []int `json:"frame"`
					Clips map[string]struct {
						Sheet   string `json:"sheet"`
						Reverse bool   `json:"reverse"`
					} `json:"clips"`
				} `json:"pictures"`
			} `json:"parts"`
		} `json:"items"`
	}
	if err := json.Unmarshal(p.Bundle(), &b); err != nil {
		t.Fatal(err)
	}
	pic := b.Items["bird"].Parts[0].Pictures
	if pic.Frame[0] != 20 || !pic.Clips["land"].Reverse || pic.Clips["land"].Sheet != "pics/wake.png" {
		t.Errorf("bundle %+v", pic)
	}
	// Changing a sheet changes the pack's version.
	dir := picturePack(t, nil)
	a, _, _ := LoadDir(dir)
	img := image.NewNRGBA(image.Rect(0, 0, 60, 10))
	img.Pix[0] = 99
	var buf bytes.Buffer
	writeSheet(t, filepath.Join(dir, "pics/fly.png"), &buf, img)
	b2, _, _ := LoadDir(dir)
	if a.ID == b2.ID {
		t.Error("the pack's id did not change with a sheet")
	}
}

func TestBadPictureDisablesOnlyItsItem(t *testing.T) {
	cases := map[string]struct {
		mutate func(files map[string]string, th map[string]any)
		want   string
	}{
		"not a picture":  {func(f map[string]string, _ map[string]any) { f["pics/fly.png"] = "<svg/>" }, "not a PNG or WebP"},
		"missing":        {func(f map[string]string, _ map[string]any) { delete(f, "pics/wake.png") }, "is not in the pack"},
		"wrong size":     {func(f map[string]string, _ map[string]any) { f["pics/sleep.png"] = sheetPNG(t, 50, 10) }, "make a sheet of 40x10"},
		"a gif":          {func(f map[string]string, _ map[string]any) { f["pics/fly.png"] = "GIF89a....." }, "only an input of the pack tool"},
		"truncated":      {func(f map[string]string, _ map[string]any) { f["pics/fly.png"] = f["pics/fly.png"][:40] }, "cut short"},
		"too big a file": {func(f map[string]string, _ map[string]any) { f["pics/fly.png"] = strings.Repeat("x", 9<<20) }, "at most"},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			p, _, err := LoadDir(picturePack(t, c.mutate))
			if err != nil {
				t.Fatalf("a bad picture must not refuse the pack: %v", err)
			}
			it := p.Theme.Items["bird"]
			if it.Disabled == "" || !strings.Contains(it.Disabled, c.want) {
				t.Errorf("disabled %q, want it to say %q", it.Disabled, c.want)
			}
			if len(p.Warnings) == 0 || !strings.Contains(p.Warnings.Error(), c.want) {
				t.Errorf("warnings %v", p.Warnings)
			}
			if len(p.Pics) != 0 {
				t.Errorf("pictures of a disabled item are served: %v", p.Pics)
			}
			// The rest of the pack is in use, and the item is a known name.
			if p.Theme.Items["hat"] == nil || p.Drawings["items/hat.svg"] == "" {
				t.Error("the other items are gone")
			}
		})
	}
}

func TestWrongPictureKindName(t *testing.T) {
	p, _, err := LoadDir(picturePack(t, func(f map[string]string, _ map[string]any) {
		// A WebP file under a .png name.
		f["pics/fly.png"] = "RIFF\x16\x00\x00\x00WEBPVP8L\x0a\x00\x00\x00\x2f\x09\x40\x00\x00\x00\x00\x00\x00\x00"
	}))
	if err != nil {
		t.Fatal(err)
	}
	if d := p.Theme.Items["bird"].Disabled; !strings.Contains(d, "named .png but holds a WEBP picture") {
		t.Errorf("disabled %q", d)
	}
}

func TestPictureFieldsAreChecked(t *testing.T) {
	bad := map[string]struct {
		mutate func(th map[string]any)
		want   string
	}{
		"no way back": {func(th map[string]any) {
			c := th["items"].(map[string]any)["bird"].(map[string]any)["parts"].([]any)[0].(map[string]any)["pictures"].(map[string]any)["clips"].(map[string]any)
			delete(c, "land")
		}, "no clip that plays once leads from the pose \"open\" to \"curled\""},
		"frames": {func(th map[string]any) {
			c := th["items"].(map[string]any)["bird"].(map[string]any)["parts"].([]any)[0].(map[string]any)["pictures"].(map[string]any)["clips"].(map[string]any)
			c["fly"].(map[string]any)["frames"] = 121
		}, "a clip has 1 to 120 frames"},
		"unknown field": {func(th map[string]any) {
			th["items"].(map[string]any)["bird"].(map[string]any)["parts"].([]any)[0].(map[string]any)["pictures"].(map[string]any)["speed"] = 3
		}, "speed"},
		"drawing too": {func(th map[string]any) {
			th["items"].(map[string]any)["bird"].(map[string]any)["parts"].([]any)[0].(map[string]any)["drawing"] = "logo.svg"
		}, "has pictures and also a drawing"},
		"outside the pack": {func(th map[string]any) {
			c := th["items"].(map[string]any)["bird"].(map[string]any)["parts"].([]any)[0].(map[string]any)["pictures"].(map[string]any)["clips"].(map[string]any)
			c["fly"].(map[string]any)["sheet"] = "../fly.png"
		}, "must not use \"..\""},
		"not roaming but flies": {func(th map[string]any) {
			delete(th["items"].(map[string]any)["bird"].(map[string]any), "roam")
			th["items"].(map[string]any)["bird"].(map[string]any)["parts"].([]any)[0].(map[string]any)["roams"] = false
			c := th["items"].(map[string]any)["bird"].(map[string]any)["parts"].([]any)[0].(map[string]any)["pictures"].(map[string]any)["clips"].(map[string]any)
			c["sleep"].(map[string]any)["sheet"] = "pics/sleep.svg"
		}, "must end in .png"},
	}
	for name, c := range bad {
		t.Run(name, func(t *testing.T) {
			_, _, err := LoadDir(picturePack(t, func(_ map[string]string, th map[string]any) { c.mutate(th) }))
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Errorf("error %v, want one with %q", err, c.want)
			}
		})
	}
}

func TestExamplePackHasNoPictureItems(t *testing.T) {
	p, err := LoadBuiltin(BuiltinExample)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Pics) != 0 {
		t.Errorf("built-in example must ship no pictures, got %d", len(p.Pics))
	}
}

func TestPackExtendingSyntheticBaseInheritsItsPictures(t *testing.T) {
	// Load a synthetic picture pack as the base via builtinPack hook.
	baseDir := picturePack(t, func(map[string]string, map[string]any) {})
	basePack, _, err := LoadDir(baseDir)
	if err != nil {
		t.Fatal(err)
	}
	basePack.Builtin = "example"
	basePack.Dir = ""
	old := builtinPack
	builtinPack = func(name string) (*Pack, error) {
		if name == "example" {
			return basePack, nil
		}
		return LoadBuiltin(name)
	}
	t.Cleanup(func() { builtinPack = old })
	th := map[string]any{
		"format": Format, "name": "Child", "extends": "example",
		"items": map[string]any{
			"mine": map[string]any{"kind": "worn", "parts": []any{map[string]any{"drawing": "logo.svg"}}},
			// An item of its own that names an inherited sheet.
			"cousin": map[string]any{"kind": "independent", "parts": []any{map[string]any{"roams": true, "pictures": map[string]any{
				"frame": []any{20, 10}, "size": []any{20, 10}, "at": []any{4, 96}, "fps": 8,
				"clips": map[string]any{
					"sleep": map[string]any{"sheet": "@example/pics/sleep.png", "frames": 2, "loop": true, "pose": "curled"},
					"wake":  map[string]any{"sheet": "@example/pics/wake.png", "frames": 3, "from": "curled", "to": "open"},
					"fly":   map[string]any{"sheet": "@example/pics/fly.png", "frames": 3, "loop": true, "pose": "open"},
					"land":  map[string]any{"sheet": "@example/pics/wake.png", "frames": 3, "reverse": true, "from": "open", "to": "curled"},
				},
			}}}, "roam": map[string]any{"center": []any{4, 96}, "radius": 20, "zone": map[string]any{"left": 0.9, "right": 0.9, "above": 0.8, "below": 0}}},
		},
		"logo": map[string]any{"item": "mine"},
	}
	files := packFiles(th)
	p, _, err := LoadDir(writePack(t, files))
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Warnings) != 0 {
		t.Fatalf("warnings %v", p.Warnings)
	}
	g := p.Theme.Items["bird"]
	if g == nil || g.Disabled != "" {
		t.Fatalf("bird not inherited: %+v", g)
	}
	sheet := g.Parts[0].Pictures.Clips["sleep"].Sheet
	if sheet != "@example/pics/sleep.png" || p.Pics[sheet] == nil {
		t.Errorf("inherited sheet %q, held: %v", sheet, p.Pics[sheet] != nil)
	}
	if p.Pics["@example/pics/fly.png"] == nil || p.Pics["@example/pics/wake.png"] == nil {
		t.Errorf("held: %v", len(p.Pics))
	}
	// A name the base does not have is refused.
	th["items"].(map[string]any)["cousin"].(map[string]any)["parts"].([]any)[0].(map[string]any)["pictures"].(map[string]any)["clips"].(map[string]any)["fly"].(map[string]any)["sheet"] = "@example/pics/none.png"
	_, _, err = LoadDir(writePack(t, packFiles(th)))
	if err == nil || !strings.Contains(err.Error(), "not a picture of the built-in pack") {
		t.Errorf("error %v", err)
	}
}
