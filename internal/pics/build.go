package pics

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"image"
	"image/draw"
	"image/gif"
	"image/png"
	"io"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// ClipInput is one clip as the pack tool receives it: its frames (already
// decoded) and what the theme file will say about it. A clip with
// ReverseOf plays the sheet of another clip backwards and has no frames of
// its own.
type ClipInput struct {
	Name      string
	Frames    []image.Image
	Loop      bool
	Pose      string
	From, To  string
	ReverseOf string
	Fps       *float64
	Exit      []int
}

// BuildOptions are the pack tool's settings for one item.
type BuildOptions struct {
	// Key is the key colour to remove; NoKey keeps the frames' own alpha.
	Key   Key
	NoKey bool
	// Width is the width the picture is drawn at, in the box's units.
	Width float64
	// Scale is the pixels of the sheets for one box unit (default 2, for
	// sharp displays).
	Scale float64
	// Anchor is the anchor point as fractions of the cropped frame
	// (default [0.5, 0.5]); At is where it lands in the box.
	Anchor []float64
	At     []float64
	// Fps is the set's frame rate (default 12).
	Fps float64
	// MaxCols caps the frames in a row of a sheet (default: as many as
	// fit 4096 pixels).
	MaxCols int
	// Dir and Prefix place the sheets: the file of a clip is
	// Dir + Prefix + clip name + ".png" (Dir like "pics/").
	Dir, Prefix string
}

// Built is the tool's result: the set for theme.json and the sheets by
// file name.
type Built struct {
	Set    *Set
	Sheets map[string][]byte
	// Crop is the box (in the source frames' pixels) every frame was cut to.
	Crop image.Rectangle
}

// Build removes the key colour from every frame of every clip, cuts all of
// them to one common box (so no clip jumps against another), scales them
// to the size to draw them at (Scale pixels to a unit), lays each clip out
// as a sprite sheet and returns the set that describes them. All frames of
// all clips must have the same size.
func Build(clips []ClipInput, o BuildOptions) (*Built, error) {
	if len(clips) == 0 {
		return nil, errors.New("there are no clips")
	}
	o = o.filled()
	if err := checkReverses(clips); err != nil {
		return nil, err
	}
	keyed, box, err := keyClips(clips, o)
	if err != nil {
		return nil, err
	}
	pw := int(math.Round(o.Width * o.Scale))
	ph := int(math.Round(float64(box.Dy()) * float64(pw) / float64(box.Dx())))
	if pw < 1 || ph < 1 || pw > MaxFrameSide || ph > MaxFrameSide {
		return nil, fmt.Errorf("the frames would be %dx%d pixels after scaling; each side must be from 1 to %d (lower the width)", pw, ph, MaxFrameSide)
	}
	set := &Set{
		Frame:  []int{pw, ph},
		Size:   []float64{o.Width, round2(float64(ph) / o.Scale)},
		At:     o.At,
		Anchor: o.Anchor,
		Fps:    o.Fps,
		Clips:  map[string]*Clip{},
	}
	out := &Built{Set: set, Sheets: map[string][]byte{}, Crop: box}
	total := 0
	for _, c := range clips {
		if c.ReverseOf != "" {
			continue
		}
		n, err := out.addSheet(c, keyed[c.Name], o)
		if err != nil {
			return nil, err
		}
		total += n
	}
	if err := set.addReverses(clips); err != nil {
		return nil, err
	}
	if total > MaxBytes {
		return nil, fmt.Errorf("the sheets are %d KiB; a pack's pictures may hold at most %d MiB (use fewer frames, a smaller width or a lower scale)", total>>10, MaxBytes>>20)
	}
	return out, nil
}

// filled returns the options with the defaults filled in.
func (o BuildOptions) filled() BuildOptions {
	if o.Width <= 0 {
		o.Width = 40
	}
	if o.Scale <= 0 {
		o.Scale = 2
	}
	if o.Fps <= 0 {
		o.Fps = 12
	}
	if o.Anchor == nil {
		o.Anchor = []float64{0.5, 0.5}
	}
	if o.At == nil {
		o.At = []float64{60, 70}
	}
	if o.Key.Tolerance <= 0 && o.Key.Softness <= 0 {
		k := DefaultKey()
		if o.Key.Color.A != 0 {
			k.Color = o.Key.Color
		}
		o.Key = k
	}
	if o.Dir != "" && !strings.HasSuffix(o.Dir, "/") {
		o.Dir += "/"
	}
	return o
}

// checkReverses refuses a clip that plays one backwards which has no frames.
func checkReverses(clips []ClipInput) error {
	have := map[string]bool{}
	for _, c := range clips {
		if c.ReverseOf == "" {
			have[c.Name] = true
		}
	}
	for _, c := range clips {
		if c.ReverseOf != "" && !have[c.ReverseOf] {
			return noSuchClip(c)
		}
	}
	return nil
}

func noSuchClip(c ClipInput) error {
	return fmt.Errorf("clip %q is the reverse of %q, which is not a clip with frames", c.Name, c.ReverseOf)
}

// keyClips removes the key colour from every clip's frames and finds the box
// that holds what is left of all of them.
func keyClips(clips []ClipInput, o BuildOptions) (map[string][]*image.NRGBA, image.Rectangle, error) {
	keyed := map[string][]*image.NRGBA{}
	var size image.Point
	box := image.Rectangle{}
	for _, c := range clips {
		if c.ReverseOf != "" {
			continue
		}
		if len(c.Frames) == 0 {
			return nil, box, fmt.Errorf("clip %q has no frames", c.Name)
		}
		if len(c.Frames) > MaxFrames {
			return nil, box, fmt.Errorf("clip %q has %d frames; at most %d are allowed", c.Name, len(c.Frames), MaxFrames)
		}
		for i, f := range c.Frames {
			b := f.Bounds()
			if size == (image.Point{}) {
				size = b.Size()
			} else if b.Size() != size {
				return nil, box, fmt.Errorf("clip %q frame %d is %dx%d; every frame must be %dx%d like the first", c.Name, i+1, b.Dx(), b.Dy(), size.X, size.Y)
			}
			n := toNRGBA(f)
			if !o.NoKey {
				n = RemoveKey(n, o.Key)
			}
			keyed[c.Name] = append(keyed[c.Name], n)
			if r, ok := Bounds(n, 8); ok {
				box = Union(box, r)
			}
		}
	}
	if box.Empty() {
		return nil, box, errors.New("nothing is left of the pictures after the key colour was removed (is the key colour right?)")
	}
	// A little margin keeps the soft edge.
	return keyed, box.Inset(-1).Intersect(image.Rect(0, 0, size.X, size.Y)), nil
}

// addSheet lays the frames of c out as its sheet, adds the clip to the set and
// returns the sheet's bytes.
func (b *Built) addSheet(c ClipInput, frames []*image.NRGBA, o BuildOptions) (int, error) {
	pw, ph := b.Set.Frame[0], b.Set.Frame[1]
	cols := o.MaxCols
	if cols <= 0 {
		cols = max(1, 4096/pw)
	}
	cols = min(cols, len(frames))
	rows := (len(frames) + cols - 1) / cols
	sheet := image.NewNRGBA(image.Rect(0, 0, cols*pw, rows*ph))
	for i, f := range frames {
		cell := Resize(f, b.Crop, pw, ph)
		x, y := (i%cols)*pw, (i/cols)*ph
		draw.Draw(sheet, image.Rect(x, y, x+pw, y+ph), cell, image.Point{}, draw.Src)
	}
	var buf bytes.Buffer
	enc := png.Encoder{CompressionLevel: png.BestCompression}
	if err := enc.Encode(&buf, sheet); err != nil {
		return 0, err
	}
	name := o.Dir + o.Prefix + c.Name + ".png"
	b.Sheets[name] = buf.Bytes()
	cl := &Clip{Sheet: name, Frames: len(frames), Fps: c.Fps, Loop: c.Loop, Pose: c.Pose, From: c.From, To: c.To, Exit: c.Exit}
	if cols != len(frames) {
		cl.Cols = cols
	}
	b.Set.Clips[c.Name] = cl
	return buf.Len(), nil
}

// addReverses adds the clips that play the sheet of another one backwards.
func (s *Set) addReverses(clips []ClipInput) error {
	for _, c := range clips {
		if c.ReverseOf == "" {
			continue
		}
		base := s.Clips[c.ReverseOf]
		if base == nil {
			return noSuchClip(c)
		}
		s.Clips[c.Name] = &Clip{Sheet: base.Sheet, Frames: base.Frames, Cols: base.Cols, Fps: c.Fps, Reverse: true, From: c.From, To: c.To}
	}
	return nil
}

func round2(v float64) float64 { return math.Round(v*100) / 100 }

func toNRGBA(img image.Image) *image.NRGBA {
	b := img.Bounds()
	out := image.NewNRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	draw.Draw(out, out.Bounds(), img, b.Min, draw.Src)
	return out
}

// maxClipPixels bounds the pixels of the frames read for one clip, each
// composed whole: 4 bytes a pixel in memory, and Build holds a second copy.
const maxClipPixels = 1 << 28

// room is what the frames of a clip may still take.
type room struct{ frames, pixels int }

// ReadFrames reads the frames of a clip from a folder: its .png files and
// .gif files (every frame of a GIF, laid over the ones before as the GIF
// says), in the order of their names with numbers compared as numbers
// (frame2 before frame10). A GIF is only ever an input here: nothing the
// program serves is a GIF.
func ReadFrames(dir string) ([]image.Image, error) {
	names, err := frameFiles(dir)
	if err != nil {
		return nil, err
	}
	var out []image.Image
	left := room{MaxFrames, maxClipPixels}
	for _, n := range names {
		frames, err := readFrameFile(dir, n, &left)
		if err != nil {
			return nil, err
		}
		out = append(out, frames...)
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("%s has no .png or .gif files", dir)
	}
	return out, nil
}

// frameFiles are the names of the frame files of dir, in the order they play.
func frameFiles(dir string) ([]string, error) {
	ents, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var names []string
	for _, e := range ents {
		n := strings.ToLower(e.Name())
		if !e.IsDir() && !strings.HasPrefix(n, ".") && (strings.HasSuffix(n, ".png") || strings.HasSuffix(n, ".gif")) {
			names = append(names, e.Name())
		}
	}
	sort.Slice(names, func(i, j int) bool { return naturalLess(names[i], names[j]) })
	return names, nil
}

// readFrameFile reads the frames of one file of dir: all of a GIF, or the one
// picture of a PNG.
func readFrameFile(dir, n string, left *room) ([]image.Image, error) {
	f, err := os.Open(filepath.Join(dir, n))
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	isGIF := strings.HasSuffix(strings.ToLower(n), ".gif")
	if err := admitFrames(f, dir, n, isGIF, left); err != nil {
		return nil, err
	}
	if isGIF {
		g, err := gif.DecodeAll(f)
		if err != nil {
			return nil, fmt.Errorf("%s: %v", n, err)
		}
		return gifFrames(g), nil
	}
	img, err := png.Decode(f)
	if err != nil {
		return nil, fmt.Errorf("%s: %v", n, err)
	}
	return []image.Image{img}, nil
}

// admitFrames judges a frame file before any of it is decoded, since a few
// bytes can declare frames that would fill the memory: it takes what the file
// would become out of left and leaves f at its start.
func admitFrames(f io.ReadSeeker, dir, n string, isGIF bool, left *room) error {
	// A file without a readable header takes no room: decoding it fails.
	cfg, _, cerr := image.DecodeConfig(f)
	if cerr == nil && (cfg.Width > 4096 || cfg.Height > 4096) {
		return fmt.Errorf("%s is %dx%d pixels; frames of at most 4096x4096 are read", n, cfg.Width, cfg.Height)
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return fmt.Errorf("%s: %v", n, err)
	}
	count := 1
	if isGIF {
		count = countGIFFrames(f, left.frames+1)
		if _, err := f.Seek(0, io.SeekStart); err != nil {
			return fmt.Errorf("%s: %v", n, err)
		}
	}
	if count > left.frames {
		return fmt.Errorf("%s holds more than %d frames", dir, MaxFrames)
	}
	pixels := count * cfg.Width * cfg.Height
	if pixels > left.pixels {
		return fmt.Errorf("the frames of %s come to more than %d million pixels; use smaller or fewer frames", dir, maxClipPixels/1_000_000)
	}
	left.frames -= count
	left.pixels -= pixels
	return nil
}

// countGIFFrames counts the images of a GIF, up to limit, without decoding
// any. It steps over the blocks exactly as image/gif reads them, so that no
// file holds more frames for the decoder than are counted here; where the data
// is broken it stops, and the decoder says what is wrong.
func countGIFFrames(r io.Reader, limit int) int {
	br := bufio.NewReader(r)
	var head [13]byte // signature and screen descriptor
	if _, err := io.ReadFull(br, head[:]); err != nil || !skipColorTable(br, head[10]) {
		return 0
	}
	n := 0
	for n < limit {
		switch c, _ := br.ReadByte(); c {
		case 0x21: // an extension
			if !skipGIFExtension(br) {
				return n
			}
		case 0x2C: // an image
			n++
			if !skipGIFImage(br) {
				return n
			}
		default: // the trailer, the end, or nothing a GIF holds
			return n
		}
	}
	return n
}

func skip(br *bufio.Reader, n int) bool {
	_, err := br.Discard(n)
	return err == nil
}

// skipColorTable steps over the colour table that flags announces, if any.
func skipColorTable(br *bufio.Reader, flags byte) bool {
	return flags&0x80 == 0 || skip(br, 3<<(1+flags&7))
}

// skipSubBlocks steps over sub-blocks to the empty one that ends them.
func skipSubBlocks(br *bufio.Reader) bool {
	for {
		n, err := br.ReadByte()
		if err != nil || n == 0 {
			return err == nil
		}
		if !skip(br, int(n)) {
			return false
		}
	}
}

func skipGIFExtension(br *bufio.Reader) bool {
	label, err := br.ReadByte()
	if err != nil {
		return false
	}
	switch label {
	case 0x01: // plain text: 13 bytes whatever it says, then sub-blocks
		return skip(br, 13) && skipSubBlocks(br)
	case 0xF9: // graphic control: 6 bytes and nothing more
		return skip(br, 6)
	case 0xFE: // comment
		return skipSubBlocks(br)
	case 0xFF: // application: a named length, then sub-blocks
		size, err := br.ReadByte()
		return err == nil && skip(br, int(size)) && skipSubBlocks(br)
	}
	return false
}

// skipGIFImage steps over an image's descriptor, colour table and data.
func skipGIFImage(br *bufio.Reader) bool {
	var d [9]byte
	if _, err := io.ReadFull(br, d[:]); err != nil || !skipColorTable(br, d[8]) {
		return false
	}
	return skip(br, 1) && skipSubBlocks(br) // the code size, then the data
}

// gifFrames composes the frames of a GIF into whole pictures.
func gifFrames(g *gif.GIF) []image.Image {
	w, h := g.Config.Width, g.Config.Height
	if w == 0 || h == 0 {
		b := g.Image[0].Bounds()
		w, h = b.Max.X, b.Max.Y
	}
	canvas := image.NewNRGBA(image.Rect(0, 0, w, h))
	var out []image.Image
	for i, fr := range g.Image {
		var prev *image.NRGBA
		if i < len(g.Disposal) && g.Disposal[i] == gif.DisposalPrevious {
			prev = image.NewNRGBA(canvas.Bounds())
			copy(prev.Pix, canvas.Pix)
		}
		draw.Draw(canvas, fr.Bounds(), fr, fr.Bounds().Min, draw.Over)
		shot := image.NewNRGBA(canvas.Bounds())
		copy(shot.Pix, canvas.Pix)
		out = append(out, shot)
		if i < len(g.Disposal) {
			switch g.Disposal[i] {
			case gif.DisposalBackground:
				draw.Draw(canvas, fr.Bounds(), image.Transparent, image.Point{}, draw.Src)
			case gif.DisposalPrevious:
				copy(canvas.Pix, prev.Pix)
			}
		}
	}
	return out
}

// naturalLess compares names with the numbers in them as numbers.
func naturalLess(a, b string) bool {
	for a != "" && b != "" {
		if isDigit(a[0]) && isDigit(b[0]) {
			i, j := 0, 0
			for i < len(a) && isDigit(a[i]) {
				i++
			}
			for j < len(b) && isDigit(b[j]) {
				j++
			}
			na, nb := strings.TrimLeft(a[:i], "0"), strings.TrimLeft(b[:j], "0")
			if len(na) != len(nb) {
				return len(na) < len(nb)
			}
			if na != nb {
				return na < nb
			}
			a, b = a[i:], b[j:]
			continue
		}
		if a[0] != b[0] {
			return a[0] < b[0]
		}
		a, b = a[1:], b[1:]
	}
	return len(a) < len(b)
}

func isDigit(c byte) bool { return c >= '0' && c <= '9' }
