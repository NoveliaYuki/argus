package pics

import (
	"bytes"
	"fmt"
	"image"
	"image/color"
	"image/gif"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// A GIF may declare a screen far larger than what it draws: it is refused
// like a PNG of that size, before its frames are composed.
func TestReadFramesRefusesAGIFWithAHugeScreen(t *testing.T) {
	pal := color.Palette{color.Black, color.White}
	g := &gif.GIF{
		Image:  []*image.Paletted{image.NewPaletted(image.Rect(0, 0, 1, 1), pal)},
		Delay:  []int{1},
		Config: image.Config{Width: 4097, Height: 2, ColorModel: pal},
	}
	var b bytes.Buffer
	if err := gif.EncodeAll(&b, g); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "a.gif"), b.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := ReadFrames(dir); err == nil || !strings.Contains(err.Error(), "4097x2 pixels") {
		t.Errorf("a GIF with a huge screen: %v", err)
	}
}

// manyFrames is a GIF of n one-pixel frames on a screen of side x side.
func manyFrames(t *testing.T, side, n int) []byte {
	t.Helper()
	pal := color.Palette{color.Black, color.White}
	g := &gif.GIF{Config: image.Config{Width: side, Height: side, ColorModel: pal}}
	for range n {
		g.Image = append(g.Image, image.NewPaletted(image.Rect(0, 0, 1, 1), pal))
		g.Delay = append(g.Delay, 1)
	}
	var b bytes.Buffer
	if err := gif.EncodeAll(&b, g); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// A small GIF of many frames on a big screen is refused from its blocks,
// before a frame of it is decoded or composed.
func TestReadFramesRefusesManyFramesBeforeComposing(t *testing.T) {
	for _, c := range []struct {
		name  string
		files [][]byte
		want  string
	}{
		{"too many in one file", [][]byte{manyFrames(t, 512, MaxFrames+1)}, "more than 120 frames"},
		{"too many pixels", [][]byte{manyFrames(t, 4096, 17)}, "million pixels"},
	} {
		dir := t.TempDir()
		for i, data := range c.files {
			if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("%d.gif", i)), data, 0o600); err != nil {
				t.Fatal(err)
			}
		}
		var before, after runtime.MemStats
		runtime.ReadMemStats(&before)
		_, err := ReadFrames(dir)
		runtime.ReadMemStats(&after)
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: %v", c.name, err)
		}
		if used := after.TotalAlloc - before.TotalAlloc; used > 8<<20 {
			t.Errorf("%s: %d bytes were allocated to refuse it", c.name, used)
		}
	}
}

// The room of a clip is shared by the files of its folder.
func TestFramesOfAllFilesCountTogether(t *testing.T) {
	left := room{frames: 10, pixels: 1000}
	admit := func(side, n int) error {
		return admitFrames(bytes.NewReader(manyFrames(t, side, n)), "dir", "a.gif", true, &left)
	}
	if err := admit(10, 6); err != nil || left != (room{4, 400}) {
		t.Fatalf("the first file: %v, left %v", err, left)
	}
	if err := admit(1, 5); err == nil || !strings.Contains(err.Error(), "frames") {
		t.Errorf("frames beyond the room: %v", err)
	}
	if err := admit(11, 4); err == nil || !strings.Contains(err.Error(), "pixels") {
		t.Errorf("pixels beyond the room: %v", err)
	}
	if err := admit(10, 4); err != nil || left != (room{}) {
		t.Errorf("the last file that fits: %v, left %v", err, left)
	}
}

// The count never falls short of what image/gif decodes, whatever stands
// between the images.
func FuzzCountGIFFrames(f *testing.F) {
	pal := color.Palette{color.Black, color.White}
	g := &gif.GIF{LoopCount: 2} // an application extension
	for range 3 {
		g.Image = append(g.Image, image.NewPaletted(image.Rect(0, 0, 2, 2), pal))
		g.Delay = append(g.Delay, 1)
		g.Disposal = append(g.Disposal, gif.DisposalBackground)
	}
	g.Image[1].Palette = color.Palette{color.White, color.Black} // its own table
	var b bytes.Buffer
	if err := gif.EncodeAll(&b, g); err != nil {
		f.Fatal(err)
	}
	plain := b.Bytes()
	at := 13 + 3*2 // after the screen and its colour table
	with := func(block string) []byte {
		return append(append(append([]byte{}, plain[:at]...), block...), plain[at:]...)
	}
	f.Add(plain)
	f.Add(with("\x21\xfe\x02hi\x00"))
	// A plain text block that declares no length is read as 13 bytes anyway.
	f.Add(with("\x21\x01\x00............\x00"))
	f.Fuzz(func(t *testing.T, data []byte) {
		cfg, err := gif.DecodeConfig(bytes.NewReader(data))
		if err != nil || cfg.Width*cfg.Height > 1<<12 {
			return
		}
		got, err := gif.DecodeAll(bytes.NewReader(data))
		if n := countGIFFrames(bytes.NewReader(data), 1<<20); err == nil && n < len(got.Image) {
			t.Errorf("counted %d frames of %d", n, len(got.Image))
		}
	})
}
