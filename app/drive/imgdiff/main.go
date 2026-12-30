// Imgdiff compares the pairs of pictures of a comparison run, slime by slime.
//
//	imgdiff <log of the run> <folder of its pictures> <folder for the sheets>
//
// For every "BOXES <tag> <json>" line of the log it reads <tag>-canvas.png and
// <tag>-drawings.png, prints how many pixels of each box differ, and writes a
// sheet of the boxes that differ: canvas, drawing, and the drawing with the
// differing pixels marked.
package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type slime struct {
	Name string `json:"name"`
	Box  [4]int `json:"box"`
	Size int    `json:"size"`
}

func load(path string) (*image.RGBA, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }() // only read
	img, err := png.Decode(f)
	if err != nil {
		return nil, err
	}
	out := image.NewRGBA(img.Bounds())
	draw.Draw(out, out.Bounds(), img, img.Bounds().Min, draw.Src)
	return out, nil
}

// delta is the largest difference of a channel between the two pixels.
func delta(a, b color.RGBA) int {
	d := 0
	for _, v := range [3]int{int(a.R) - int(b.R), int(a.G) - int(b.G), int(a.B) - int(b.B)} {
		d = max(d, v, -v)
	}
	return d
}

func main() { os.Exit(run(os.Args[1:], os.Stdout, os.Stderr)) }

// run compares as the command's arguments say and returns its exit status.
func run(args []string, out, errs io.Writer) int {
	if len(args) != 3 {
		fmt.Fprintln(errs, "imgdiff <log> <pictures> <sheets>")
		return 2
	}
	if err := compare(args[0], args[1], args[2], out); err != nil {
		fmt.Fprintln(errs, "imgdiff:", err)
		return 1
	}
	return 0
}

// compare reads the run's log at logPath, prints to out what differs between
// the pictures it names and writes their sheets.
func compare(logPath, pictures, sheets string, out io.Writer) error {
	log, err := os.Open(logPath)
	if err != nil {
		return err
	}
	defer func() { _ = log.Close() }() // only read
	lines := bufio.NewScanner(log)
	lines.Buffer(make([]byte, 1<<20), 1<<20)
	for lines.Scan() {
		_, rest, ok := strings.Cut(lines.Text(), "BOXES ")
		if !ok {
			continue
		}
		tag, slimes, ok := readBoxes(rest)
		if !ok {
			fmt.Fprintln(out, "unreadable line:", lines.Text())
			continue
		}
		rows := comparePair(pictures, tag, slimes, out)
		if len(rows) == 0 {
			continue
		}
		if err := writeSheet(sheets, tag, rows); err != nil {
			return err
		}
	}
	// A line too long, or a failed read, would end the comparison in silence.
	if err := lines.Err(); err != nil {
		return fmt.Errorf("the log is only partly read: %w", err)
	}
	return nil
}

// readBoxes reads what follows "BOXES ": the pair's tag and its slimes.
func readBoxes(rest string) (tag string, slimes []slime, ok bool) {
	// The line holds the value as a quoted string.
	if s, err := strconv.Unquote(`"BOXES ` + rest); err == nil {
		rest = strings.TrimPrefix(s, "BOXES ")
	}
	rest = strings.TrimSuffix(rest, `"`)
	tag, list, ok := strings.Cut(rest, " ")
	if !ok || json.Unmarshal([]byte(list), &slimes) != nil {
		return "", nil, false
	}
	return tag, slimes, true
}

// comparePair prints what differs in each box of a pair of pictures and
// returns the sheet's rows of those that do.
func comparePair(pictures, tag string, slimes []slime, out io.Writer) (rows []*image.RGBA) {
	a, errA := load(filepath.Join(pictures, tag+"-canvas.png"))
	b, errB := load(filepath.Join(pictures, tag+"-drawings.png"))
	if errA != nil || errB != nil {
		fmt.Fprintln(out, tag, "pictures missing:", errA, errB)
		return nil
	}
	for _, s := range slimes {
		r := image.Rect(s.Box[0], s.Box[1], s.Box[2], s.Box[3]).Intersect(a.Bounds())
		// Less than half of it in the picture: nothing to judge by.
		if 2*r.Dx()*r.Dy() < (s.Box[2]-s.Box[0])*(s.Box[3]-s.Box[1]) {
			continue
		}
		row, faint, clear := compareBox(a, b, r)
		area := r.Dx() * r.Dy()
		fmt.Fprintf(out, "%-14s %-44s %4d pt  differ clearly %6d (%.2f%%)  faintly %6d (%.2f%%)\n", tag, s.Name, s.Size, clear, 100*float64(clear)/float64(area), faint, 100*float64(faint)/float64(area))
		if clear+faint > 0 {
			rows = append(rows, row)
		}
	}
	return rows
}

// compareBox draws a box's row (canvas, drawing, and the drawing with the
// differing pixels marked) and counts those that differ faintly and clearly.
func compareBox(a, b *image.RGBA, r image.Rectangle) (row *image.RGBA, faint, clear int) {
	row = image.NewRGBA(image.Rect(0, 0, 3*r.Dx()+16, r.Dy()))
	draw.Draw(row, image.Rect(0, 0, r.Dx(), r.Dy()), a, r.Min, draw.Src)
	draw.Draw(row, image.Rect(r.Dx()+8, 0, 2*r.Dx()+8, r.Dy()), b, r.Min, draw.Src)
	draw.Draw(row, image.Rect(2*r.Dx()+16, 0, 3*r.Dx()+16, r.Dy()), b, r.Min, draw.Src)
	for y := r.Min.Y; y < r.Max.Y; y++ {
		for x := r.Min.X; x < r.Max.X; x++ {
			switch d := delta(a.RGBAAt(x, y), b.RGBAAt(x, y)); {
			case d > 40:
				clear++
				row.SetRGBA(2*r.Dx()+16+x-r.Min.X, y-r.Min.Y, color.RGBA{255, 0, 0, 255})
			case d > 8:
				faint++
				row.SetRGBA(2*r.Dx()+16+x-r.Min.X, y-r.Min.Y, color.RGBA{255, 160, 0, 255})
			}
		}
	}
	return row, faint, clear
}

// writeSheet stacks the rows on grey, 8 pixels apart, into <tag>.png of the
// folder sheets.
func writeSheet(sheets, tag string, rows []*image.RGBA) error {
	w, h := 0, 0
	for _, row := range rows {
		w = max(w, row.Bounds().Dx())
		h += row.Bounds().Dy() + 8
	}
	sheet := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.Draw(sheet, sheet.Bounds(), image.NewUniform(color.RGBA{128, 128, 128, 255}), image.Point{}, draw.Src)
	y := 0
	for _, row := range rows {
		draw.Draw(sheet, row.Bounds().Add(image.Pt(0, y)), row, image.Point{}, draw.Src)
		y += row.Bounds().Dy() + 8
	}
	f, err := os.Create(filepath.Join(sheets, tag+".png"))
	if err != nil {
		return err
	}
	if err := save(f, sheet); err != nil {
		return fmt.Errorf("the sheet of %s is not written whole: %w", tag, err)
	}
	return nil
}

// save writes the sheet to f and closes it.
func save(f io.WriteCloser, sheet image.Image) error {
	return errors.Join(png.Encode(f, sheet), f.Close())
}
