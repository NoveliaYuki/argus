package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

var grey = color.RGBA{100, 100, 100, 255}

// picture writes a grey picture of 40 by 20 pixels with the marked ones.
func picture(t *testing.T, path string, marked map[image.Point]color.RGBA) {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 40, 20))
	draw.Draw(img, img.Bounds(), image.NewUniform(grey), image.Point{}, draw.Src)
	for p, c := range marked {
		img.SetRGBA(p.X, p.Y, c)
	}
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { must(t, f.Close()) }()
	if err := png.Encode(f, img); err != nil {
		t.Fatal(err)
	}
}

// boxes is the line a run logs for the slimes of a pair of pictures.
func boxes(t *testing.T, tag string, slimes ...slime) string {
	t.Helper()
	data, err := json.Marshal(slimes)
	if err != nil {
		t.Fatal(err)
	}
	return "BOXES " + tag + " " + string(data)
}

// compared compares the pictures in dir as the log's lines name them, and
// returns what was printed and the folder of the sheets.
func compared(t *testing.T, dir string, lines ...string) (string, string) {
	t.Helper()
	log := filepath.Join(dir, "run.log")
	if err := os.WriteFile(log, []byte(strings.Join(lines, "\n")+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	sheets := t.TempDir()
	var out strings.Builder
	if err := compare(log, dir, sheets, &out); err != nil {
		t.Fatal(err)
	}
	return out.String(), sheets
}

func at(t *testing.T, img *image.RGBA, x, y int, want color.RGBA) {
	t.Helper()
	if got := img.RGBAAt(x, y); got != want {
		t.Errorf("at %d,%d: %v, want %v", x, y, got, want)
	}
}

// A channel that differs by more than 8 counts as faint, by more than 40 as
// clear, and the sheet marks both beside the two pictures.
func TestDifferingPixelsAreCountedAndMarked(t *testing.T) {
	dir := t.TempDir()
	var (
		same   = color.RGBA{108, 100, 100, 255}
		faint  = color.RGBA{100, 109, 100, 255}
		faint2 = color.RGBA{100, 100, 60, 255}
		clear  = color.RGBA{141, 100, 100, 255}
	)
	picture(t, filepath.Join(dir, "dark-canvas.png"), nil)
	picture(t, filepath.Join(dir, "dark-drawings.png"), map[image.Point]color.RGBA{
		{1, 1}: same, {2, 1}: faint, {3, 1}: faint2, {4, 1}: clear,
	})
	line := boxes(t, "dark", slime{Name: "scout", Box: [4]int{0, 0, 10, 10}, Size: 24},
		slime{Name: "keeper", Box: [4]int{20, 0, 30, 10}, Size: 24})
	// A run logs the value of a script as a quoted string.
	for form, line := range map[string]string{"plain": line, "quoted": "  1.20 js: " + strconv.Quote(line)} {
		out, sheets := compared(t, dir, "  0.10 ok shown", line)
		rows := strings.Split(strings.TrimSpace(out), "\n")
		if len(rows) != 2 {
			t.Fatalf("%s: %q", form, out)
		}
		for i, want := range []string{
			"dark scout 24 pt differ clearly 1 (1.00%) faintly 2 (2.00%)",
			"dark keeper 24 pt differ clearly 0 (0.00%) faintly 0 (0.00%)",
		} {
			if got := strings.Join(strings.Fields(rows[i]), " "); got != want {
				t.Errorf("%s: %q, want %q", form, got, want)
			}
		}
		// Only the box that differs is on the sheet: canvas, drawing, marks.
		sheet, err := load(filepath.Join(sheets, "dark.png"))
		if err != nil {
			t.Fatal(err)
		}
		if got := sheet.Bounds().Size(); got != image.Pt(3*10+16, 10+8) {
			t.Fatalf("%s: a sheet of %v", form, got)
		}
		at(t, sheet, 4, 1, grey)
		at(t, sheet, 10+8+4, 1, clear)
		at(t, sheet, 2*10+16+1, 1, same) // too little to mark
		at(t, sheet, 2*10+16+2, 1, color.RGBA{255, 160, 0, 255})
		at(t, sheet, 2*10+16+3, 1, color.RGBA{255, 160, 0, 255})
		at(t, sheet, 2*10+16+4, 1, color.RGBA{255, 0, 0, 255})
	}
}

// A slime mostly outside the picture is not judged, and pictures that do not
// differ make no sheet.
func TestNoSheetWithoutADifference(t *testing.T) {
	dir := t.TempDir()
	picture(t, filepath.Join(dir, "light-canvas.png"), nil)
	picture(t, filepath.Join(dir, "light-drawings.png"), nil)
	out, sheets := compared(t, dir, boxes(t, "light",
		slime{Name: "inside", Box: [4]int{0, 0, 10, 10}},
		slime{Name: "half", Box: [4]int{35, 0, 45, 10}},
		slime{Name: "mostly-out", Box: [4]int{36, 0, 46, 10}}))
	for name, judged := range map[string]bool{"inside": true, "half": true, "mostly-out": false} {
		if strings.Contains(out, name) != judged {
			t.Errorf("%s: judged %v, want %v: %q", name, !judged, judged, out)
		}
	}
	if _, err := os.Stat(filepath.Join(sheets, "light.png")); err == nil {
		t.Error("a sheet of nothing")
	}
}

// What cannot be compared is said, and the lines after it are still read.
func TestWhatCannotBeComparedIsSaid(t *testing.T) {
	dir := t.TempDir()
	picture(t, filepath.Join(dir, "light-canvas.png"), nil)
	picture(t, filepath.Join(dir, "light-drawings.png"), nil)
	out, _ := compared(t, dir, "BOXES alone", "BOXES light [{", boxes(t, "absent"),
		boxes(t, "light", slime{Name: "scout", Box: [4]int{0, 0, 10, 10}}))
	for _, want := range []string{"unreadable line: BOXES alone\n", "unreadable line: BOXES light [{\n", "absent pictures missing: ", "scout"} {
		if !strings.Contains(out, want) {
			t.Errorf("%q is not said: %q", want, out)
		}
	}
}

func TestAMissingLogOrFolderIsAnError(t *testing.T) {
	dir := t.TempDir()
	if err := compare(filepath.Join(dir, "none.log"), dir, dir, nil); err == nil {
		t.Error("a log that is not there was compared")
	}
	picture(t, filepath.Join(dir, "dark-canvas.png"), nil)
	picture(t, filepath.Join(dir, "dark-drawings.png"), map[image.Point]color.RGBA{{1, 1}: {200, 100, 100, 255}})
	log := filepath.Join(dir, "run.log")
	line := boxes(t, "dark", slime{Name: "scout", Box: [4]int{0, 0, 10, 10}})
	if err := os.WriteFile(log, []byte(line+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	var out strings.Builder
	if err := compare(log, dir, filepath.Join(dir, "no", "sheets"), &out); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("a sheet with no folder: %v", err)
	}
}

func TestTheCommandSaysWhyItFailed(t *testing.T) {
	dir := t.TempDir()
	log := filepath.Join(dir, "run.log")
	if err := os.WriteFile(log, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		args []string
		code int
		said string
	}{
		{nil, 2, "imgdiff <log>"},
		{[]string{filepath.Join(dir, "none.log"), dir, dir}, 1, "imgdiff: open "},
		{[]string{log, dir, dir}, 0, ""},
	} {
		var out, errs strings.Builder
		if code := run(c.args, &out, &errs); code != c.code || !strings.HasPrefix(errs.String(), c.said) || (c.said == "") != (errs.Len() == 0) {
			t.Errorf("%q: exit %d, %q", c.args, code, errs.String())
		}
	}
}

// broken fails where a file on a full disk does: in a write or in the close.
type broken struct{ write, close error }

func (b broken) Write(p []byte) (int, error) { return len(p), b.write }
func (b broken) Close() error                { return b.close }

func TestASheetNotWrittenWholeIsAnError(t *testing.T) {
	full := errors.New("no space left")
	sheet := image.NewRGBA(image.Rect(0, 0, 4, 4))
	for name, f := range map[string]broken{"a write": {write: full}, "the close": {close: full}} {
		if err := save(f, sheet); !errors.Is(err, full) {
			t.Errorf("%s that fails: %v", name, err)
		}
	}
	if err := save(broken{}, sheet); err != nil {
		t.Errorf("a whole sheet: %v", err)
	}
}

func TestALogOnlyPartlyReadIsAnError(t *testing.T) {
	dir := t.TempDir()
	log := filepath.Join(dir, "run.log")
	if err := os.WriteFile(log, []byte(boxes(t, "first")+"\n"+strings.Repeat("x", 1<<20+1)+"\n"+boxes(t, "last")+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	var out strings.Builder
	if err := compare(log, dir, dir, &out); !errors.Is(err, bufio.ErrTooLong) {
		t.Errorf("%v", err)
	}
	if !strings.Contains(out.String(), "first") || strings.Contains(out.String(), "last") {
		t.Errorf("read: %q", out.String())
	}
}
