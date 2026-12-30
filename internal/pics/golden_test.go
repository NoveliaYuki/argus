package pics

import (
	"bytes"
	"compress/zlib"
	"crypto/sha256"
	"encoding/binary"
	"flag"
	"fmt"
	"image"
	"image/color"
	"image/gif"
	"image/png"
	"math"
	"math/rand/v2"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

var updateGolden = flag.Bool("update", false, "write the golden answers anew")

func outcome(data []byte) string {
	f, err := Inspect(data)
	if err != nil {
		return err.Error()
	}
	return fmt.Sprintf("%s %dx%d %x", f.Type, f.Width, f.Height, sha256.Sum256(f.Data))
}

func pick[T any](r *rand.Rand, v ...T) T { return v[r.IntN(len(v))] }

// randomPNG strings valid and invalid chunks together, so that files have
// several faults at once and the first one told is held.
func randomPNG(r *rand.Rand) []byte {
	out := append([]byte(nil), pngSig...)
	w, h := pick(r, 1, 3, 8, 0, 20000), pick(r, 1, 2, 9000)
	depth, ctype := pick[byte](r, 8, 8, 8, 1, 0, 17), pick[byte](r, 6, 2, 0, 3, 4, 5)
	ihdr := binary.BigEndian.AppendUint32(binary.BigEndian.AppendUint32(nil, uint32(w&0xffff)), uint32(h&0xffff))
	ihdr = append(ihdr, depth, ctype, pick[byte](r, 0, 0, 0, 0, 1), pick[byte](r, 0, 0, 0, 0, 1), pick[byte](r, 0, 0, 0, 0, 1))
	if r.IntN(12) == 0 {
		ihdr = ihdr[:pick(r, 0, 5, 12)]
	}
	if r.IntN(10) != 0 {
		out = append(out, chunk("IHDR", ihdr)...)
	}
	ch, _ := channels(int(ctype))
	want := 0
	if w > 0 && w < 100 && h < 100 {
		want = h * ((w*ch*int(depth)+7)/8 + 1)
	}
	var z bytes.Buffer
	zw, _ := zlib.NewWriterLevel(&z, zlib.NoCompression) // the same bytes from any compressor
	_, _ = zw.Write(make([]byte, max(0, want+pick(r, 0, 0, 0, 0, -1, 1))))
	_ = zw.Close()
	data := z.Bytes()
	switch r.IntN(10) {
	case 0:
		data = []byte{1, 2, 3}
	case 1:
		data = data[:len(data)-5]
	}
	for range r.IntN(5) {
		kind := pick(r, "IDAT", "IDAT", "IDAT", "PLTE", "tRNS", "tEXt", "acTL", "ABCD", "IHDR", "IEND")
		body := data
		if kind != "IDAT" {
			body = []byte{1, 2, 3}
		}
		if kind == "IHDR" {
			body = ihdr
		}
		c := chunk(kind, body)
		if r.IntN(15) == 0 {
			c[len(c)-1] ^= 1
		}
		out = append(out, c...)
	}
	if r.IntN(4) != 0 {
		out = append(out, chunk("IEND", nil)...)
	}
	if r.IntN(8) == 0 {
		out = out[:len(out)-r.IntN(min(len(out)-7, 20))]
	}
	return out
}

func randomWebP(r *rand.Rand) []byte {
	var chunks [][]byte
	side := func() int { return pick(r, 1, 30, 30, 20, 16384) }
	w, h := side(), side()
	if r.IntN(2) == 0 {
		x := []byte{pick[byte](r, 0, 0x10, 0x2c, 0x02, 0xff), 0, 0, 0, byte((w - 1) & 0xff), byte((w - 1) >> 8 & 0xff), 0, byte((h - 1) & 0xff), byte((h - 1) >> 8 & 0xff), 0}
		if r.IntN(10) == 0 {
			x = x[:4]
		}
		chunks = append(chunks, riff("VP8X", x))
	}
	for range r.IntN(4) {
		switch r.IntN(9) {
		case 0, 1:
			chunks = append(chunks, vp8l(pick(r, w, w, w, 5), h))
		case 2:
			b := []byte{0, 0, 0, 0x9d, 0x01, pick[byte](r, 0x2a, 0x2a, 0x2a, 0), byte(w & 0xff), byte(w >> 8 & 0xff), byte(h & 0xff), byte(h >> 8 & 0xff)}
			chunks = append(chunks, riff("VP8 ", b[:pick(r, 10, 10, 10, 9)]))
		case 3:
			chunks = append(chunks, riff("ALPH", []byte{1, 2, 3}))
		case 4:
			chunks = append(chunks, riff(pick(r, "EXIF", "ICCP", "XMP ", "ZZZZ"), []byte("meta")))
		case 5:
			chunks = append(chunks, riff(pick(r, "ANIM", "ANMF", "VP8X"), make([]byte, 10)))
		case 6:
			chunks = append(chunks, riff("VP8L", []byte{pick[byte](r, 0x2f, 0), 0, 0}[:pick(r, 1, 3)]))
		default:
			chunks = append(chunks, vp8l(w, h))
		}
	}
	out := webp(chunks...)
	switch r.IntN(12) {
	case 0:
		out = out[:max(12, len(out)-r.IntN(9))]
	case 1:
		binary.LittleEndian.PutUint32(out[4:], uint32(r.IntN(len(out)+20)&0xffff))
	}
	return out
}

func inspectAnswers() string {
	r := rand.New(rand.NewPCG(1, 2))
	var out strings.Builder
	for i := range 1500 {
		fmt.Fprintf(&out, "png %d %s\n", i, outcome(randomPNG(r)))
	}
	for i := range 1500 {
		fmt.Fprintf(&out, "webp %d %s\n", i, outcome(randomWebP(r)))
	}
	return out.String()
}

// randomSet draws a set whose fields are each right or wrong.
func randomSet(r *rand.Rand) *Set {
	nums := func(good []float64) []float64 {
		return pick(r, good, good, good, good, nil, []float64{1}, []float64{-2000, math.NaN()}, []float64{500, 2.5}, []float64{1e12, -3})
	}
	s := &Set{
		Frame:  pick(r, []int{40, 30}, []int{40, 30}, []int{40, 30}, nil, []int{0, 30}, []int{1025, 1024}, []int{1024, 1024}, []int{5}),
		Size:   nums([]float64{20, 15}),
		At:     nums([]float64{20, 90}),
		Anchor: nums([]float64{0.5, 0.5}),
		Fps:    pick(r, 10.0, 12, 0, 61, math.Inf(1)),
		Clips:  map[string]*Clip{},
	}
	names := []string{"sleep", "fly", "wake", "land", "idle", "Bad Name", strings.Repeat("x", 50), "9a", "a-1", "b", "c", "d", "e", "f"}
	n := pick(r, 0, 1, 2, 3, 4, 4, 5, 13)
	for i := range n {
		name := names[i]
		if r.IntN(3) == 0 {
			name = pick(r, names...)
		}
		fps := pick(r, 0.0, 5, 99)
		c := &Clip{
			Sheet:  pick(r, "a.png", "a.png", "a.png", "", "bad", strings.Repeat("y", 60)),
			Frames: pick(r, 2, 4, 120, 121, 0, 3),
			Cols:   pick(r, 0, 0, 2, -1, 500),
			Loop:   r.IntN(2) == 0,
			Pose:   pick(r, "", "curled", "open", "third", "Bad"),
			From:   pick(r, "", "curled", "open", "third", "Bad"),
			To:     pick(r, "curled", "open", "third", ""),
			Exit:   pick(r, nil, []int{0}, []int{1, 9, -1}),
		}
		if fps > 0 {
			c.Fps = &fps
		}
		s.Clips[name] = c
	}
	return s
}

func checkAnswers() string {
	r := rand.New(rand.NewPCG(3, 4))
	name := func(n string) string {
		if n == "a.png" {
			return ""
		}
		return "is not a sheet"
	}
	var out strings.Builder
	for i := range 3000 {
		var said []string
		randomSet(r).Check("p", r.IntN(2) == 0, name, func(w, m string) { said = append(said, w+": "+m) })
		fmt.Fprintf(&out, "check %d %d %x\n", i, len(said), sha256.Sum256([]byte(strings.Join(said, "\n"))))
	}
	return out.String()
}

// keyFrame is a picture of green with soft edges, spill and a darker body.
func keyFrame(seed uint64, w, h int) *image.NRGBA {
	r := rand.New(rand.NewPCG(seed, 9))
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			c := color.NRGBA{0, 255, 0, 255}
			switch {
			case x > w/4 && x < 3*w/4 && y > h/4 && y < 3*h/4:
				c = color.NRGBA{uint8(r.IntN(256) & 0xff), uint8(r.IntN(256) & 0xff), uint8(r.IntN(256) & 0xff), pick[uint8](r, 255, 255, 128, 0)}
			case r.IntN(5) == 0:
				c = color.NRGBA{uint8(r.IntN(90) & 0xff), uint8((180 + r.IntN(76)) & 0xff), uint8(r.IntN(90) & 0xff), 255}
			}
			img.SetNRGBA(x, y, c)
		}
	}
	return img
}

// pixelsOf decodes a sheet into straight-alpha pixels.
func pixelsOf(t *testing.T, data []byte) *image.NRGBA {
	t.Helper()
	img, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	if n, ok := img.(*image.NRGBA); ok {
		return n
	}
	return toNRGBA(img)
}

// off reports whether two pixels differ by more than the rounding of a float:
// one step a channel. A pixel that cannot be seen has no colour to compare.
func off(a, b []uint8) bool {
	far := func(i int) bool { return max(a[i], b[i])-min(a[i], b[i]) > 1 }
	return far(3) || a[3] > 0 && b[3] > 0 && (far(0) || far(1) || far(2))
}

// checkSheet holds the pixels of a sheet to the golden one and returns its
// size. Keying and scaling round floats, which not every processor does alike,
// so they are compared and not hashed; how the file is compressed is free.
func checkSheet(t *testing.T, path string, data []byte) image.Point {
	t.Helper()
	if *updateGolden {
		if err := os.WriteFile(path, data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	golden, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	got, want := pixelsOf(t, data), pixelsOf(t, golden)
	if got.Rect != want.Rect {
		t.Errorf("%s: the sheet is %v, want %v", path, got.Rect, want.Rect)
		return got.Rect.Size()
	}
	for i := 0; i < len(got.Pix); i += 4 {
		if off(got.Pix[i:i+4], want.Pix[i:i+4]) {
			t.Errorf("%s: pixel %d is %v, want %v", path, i/4, got.Pix[i:i+4], want.Pix[i:i+4])
			break
		}
	}
	return got.Rect.Size()
}

func buildAnswers(t *testing.T) string {
	var out strings.Builder
	say := func(name string, clips []ClipInput, o BuildOptions) {
		b, err := Build(clips, o)
		if err != nil {
			fmt.Fprintf(&out, "%s error %s\n", name, err)
			return
		}
		fmt.Fprintf(&out, "%s crop %v frame %v size %v at %v anchor %v fps %v\n", name, b.Crop, b.Set.Frame, b.Set.Size, b.Set.At, b.Set.Anchor, b.Set.Fps)
		for _, n := range b.Set.ClipNames() {
			c := b.Set.Clips[n]
			said := *c
			rate := "-"
			if said.Fps != nil {
				rate, said.Fps = fmt.Sprint(*said.Fps), nil
			}
			size := checkSheet(t, filepath.Join("testdata", "sheets", name+"-"+filepath.Base(c.Sheet)), b.Sheets[c.Sheet])
			fmt.Fprintf(&out, "%s clip %s %+v rate %s sheet %v\n", name, n, said, rate, size)
		}
	}
	frames := func(n, w, h int) []image.Image {
		var f []image.Image
		for i := range n {
			f = append(f, keyFrame(uint64(i+1), w, h))
		}
		return f
	}
	fps := 7.0
	good := []ClipInput{
		{Name: "sleep", Loop: true, Pose: "curled", Frames: frames(2, 32, 24)},
		{Name: "fly", Loop: true, Pose: "open", Frames: frames(5, 32, 24), Fps: &fps, Exit: []int{2}},
		{Name: "wake", From: "curled", To: "open", Frames: frames(3, 32, 24)},
		{Name: "land", ReverseOf: "wake", From: "open", To: "curled"},
	}
	say("plain", good, BuildOptions{})
	say("cols", good, BuildOptions{Width: 10, Scale: 3, Fps: 5, MaxCols: 2, Dir: "pics", Prefix: "x-", Anchor: []float64{0, 1}, At: []float64{1, 2}})
	say("nokey", good, BuildOptions{NoKey: true, Dir: "d/", Width: 8})
	say("colour", good, BuildOptions{Key: Key{Color: color.NRGBA{10, 250, 10, 255}}, Width: 8})
	say("edge", good, BuildOptions{Key: Key{Color: color.NRGBA{0, 255, 0, 255}, Tolerance: 0.4}, Width: 8})
	green := image.NewNRGBA(image.Rect(0, 0, 4, 4))
	say("none", nil, BuildOptions{})
	say("orphan first", []ClipInput{{Name: "a"}, {Name: "b", ReverseOf: "z"}}, BuildOptions{})
	say("reverse of reverse", []ClipInput{{Name: "a", ReverseOf: "b"}, {Name: "b", ReverseOf: "a"}}, BuildOptions{})
	say("no frames", []ClipInput{{Name: "a"}}, BuildOptions{})
	say("too many", []ClipInput{{Name: "a", Frames: make([]image.Image, MaxFrames+1)}}, BuildOptions{})
	say("sizes", []ClipInput{{Name: "a", Frames: []image.Image{green, keyFrame(1, 5, 4)}}, {Name: "b"}}, BuildOptions{})
	say("empty", []ClipInput{{Name: "a", Frames: []image.Image{green}}}, BuildOptions{})
	say("wide", good, BuildOptions{Width: 600})
	say("thin", good, BuildOptions{Width: 0.1})
	say("only reversed", []ClipInput{{Name: "a", ReverseOf: "a"}}, BuildOptions{})
	return out.String()
}

func readAnswers(t *testing.T) string {
	var out strings.Builder
	say := func(name string, files map[string][]byte) {
		dir := t.TempDir()
		for n, b := range files {
			if b == nil {
				if err := os.Mkdir(filepath.Join(dir, n), 0o755); err != nil {
					t.Fatal(err)
				}
			} else if err := os.WriteFile(filepath.Join(dir, n), b, 0o644); err != nil {
				t.Fatal(err)
			}
		}
		got, err := ReadFrames(dir)
		if err != nil {
			fmt.Fprintf(&out, "%s error %s\n", name, strings.ReplaceAll(err.Error(), dir, "DIR"))
			return
		}
		h := sha256.New()
		for _, img := range got {
			fmt.Fprint(h, img.Bounds())
			h.Write(toNRGBA(img).Pix)
		}
		fmt.Fprintf(&out, "%s %d %x\n", name, len(got), h.Sum(nil))
	}
	enc := func(img image.Image) []byte {
		var b bytes.Buffer
		if err := png.Encode(&b, img); err != nil {
			t.Fatal(err)
		}
		return b.Bytes()
	}
	anim := func(n int) []byte {
		g := &gif.GIF{}
		pal := color.Palette{color.Transparent, color.Black, color.White}
		for i := range n {
			p := image.NewPaletted(image.Rect(i%3, 0, i%3+2, 2), pal)
			p.Pix[0], p.Pix[3] = 1, 2
			g.Image = append(g.Image, p)
			g.Delay = append(g.Delay, 1)
			g.Disposal = append(g.Disposal, []byte{gif.DisposalNone, gif.DisposalBackground, gif.DisposalPrevious}[i%3])
		}
		g.Config = image.Config{Width: 6, Height: 3, ColorModel: pal}
		var b bytes.Buffer
		if err := gif.EncodeAll(&b, g); err != nil {
			t.Fatal(err)
		}
		return b.Bytes()
	}
	one := enc(keyFrame(1, 4, 4))
	say("mixed", map[string][]byte{"f10.png": enc(keyFrame(3, 4, 4)), "f2.PNG": one, "a.gif": anim(7), ".hidden.png": []byte("x"), "note.txt": []byte("x"), "sub.png": nil})
	say("empty", map[string][]byte{"note.txt": []byte("x")})
	say("bad png", map[string][]byte{"a.png": []byte("no"), "b.gif": []byte("no")})
	say("bad gif", map[string][]byte{"a.gif": []byte("no"), "b.png": []byte("no")})
	say("large", map[string][]byte{"a.png": enc(image.NewGray(image.Rect(0, 0, 4097, 1)))})
	say("many", map[string][]byte{"a.gif": anim(121), "b.png": one})
	say("many later", map[string][]byte{"a.gif": anim(120), "b.png": one, "c.png": []byte("no")})
	if _, err := ReadFrames(filepath.Join(t.TempDir(), "gone")); err == nil {
		t.Error("a folder that is not there was read")
	}
	return out.String()
}

func checkGolden(t *testing.T, path, got string) {
	t.Helper()
	if *updateGolden {
		if err := os.WriteFile(path, []byte(got), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	g, w := strings.Split(got, "\n"), strings.Split(string(want), "\n")
	if len(g) != len(w) {
		t.Errorf("%d lines, the golden file has %d", len(g), len(w))
	}
	for i := range min(len(g), len(w)) {
		if g[i] != w[i] {
			t.Fatalf("line %d: got %q, want %q", i+1, g[i], w[i])
		}
	}
}

// Answers of thousands of cases are held as one hash and a few of each kind,
// so that the file stays small and a difference still names its case.
func digest(all string) string {
	var out strings.Builder
	seen := map[string]int{}
	for line := range strings.Lines(all) {
		f := strings.SplitN(line, " ", 3)
		if seen[f[0]+f[2]]++; seen[f[0]+f[2]] == 1 && !strings.HasPrefix(f[0], "check") && !strings.HasPrefix(f[2], "image/") {
			out.WriteString(line)
		}
	}
	fmt.Fprintf(&out, "all %x\n", sha256.Sum256([]byte(all)))
	return out.String()
}

func TestPictureAnswersGolden(t *testing.T) {
	checkGolden(t, "testdata/inspect.golden", digest(inspectAnswers()))
	checkGolden(t, "testdata/check.golden", digest(checkAnswers()))
	checkGolden(t, "testdata/build.golden", buildAnswers(t))
	checkGolden(t, "testdata/frames.golden", readAnswers(t))
}

func BenchmarkInspectPNG(b *testing.B) {
	var buf bytes.Buffer
	if err := png.Encode(&buf, keyFrame(1, 512, 512)); err != nil {
		b.Fatal(err)
	}
	for b.Loop() {
		if _, err := Inspect(buf.Bytes()); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkInspectWebP(b *testing.B) {
	data := webp(vp8l(30, 20), riff("EXIF", make([]byte, 4096)))
	for b.Loop() {
		if _, err := Inspect(data); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkCheck(b *testing.B) {
	s := &Set{Frame: []int{40, 30}, Size: []float64{20, 15}, At: []float64{20, 90}, Fps: 10, Clips: map[string]*Clip{
		"sleep": {Sheet: "a.png", Frames: 2, Loop: true, Pose: "curled"},
		"fly":   {Sheet: "b.png", Frames: 4, Loop: true, Pose: "open"},
		"wake":  {Sheet: "c.png", Frames: 3, From: "curled", To: "open"},
		"land":  {Sheet: "c.png", Frames: 3, Reverse: true, From: "open", To: "curled"},
	}}
	for b.Loop() {
		s.Check("p", true, func(string) string { return "" }, func(string, string) { b.Fatal("a fault") })
	}
}

func BenchmarkRemoveKey(b *testing.B) {
	img := keyFrame(1, 256, 256)
	for b.Loop() {
		RemoveKey(img, DefaultKey())
	}
}
