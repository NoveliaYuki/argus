package pics

import (
	"bytes"
	"encoding/binary"
	"hash/crc32"
	"image"
	"image/color"
	"image/png"
	"strings"
	"testing"
)

func pngBytes(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for i := range img.Pix {
		img.Pix[i] = uint8(i * 7)
	}
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func chunk(kind string, body []byte) []byte {
	out := make([]byte, 8, 12+len(body))
	binary.BigEndian.PutUint32(out, uint32(len(body)&0xffffff))
	copy(out[4:], kind)
	out = append(out, body...)
	crc := crc32.ChecksumIEEE(out[4:])
	return binary.BigEndian.AppendUint32(out, crc)
}

// insertChunk puts a chunk right after the IHDR.
func insertChunk(png []byte, c []byte) []byte {
	at := 8 + 12 + 13
	return append(append(append([]byte(nil), png[:at]...), c...), png[at:]...)
}

func TestInspectPNGStripsMetadata(t *testing.T) {
	src := pngBytes(t, 12, 9)
	withText := insertChunk(src, chunk("tEXt", []byte("Comment\x00made on a laptop in Springfield")))
	withText = insertChunk(withText, chunk("eXIf", []byte("secret location")))
	f, err := Inspect(withText)
	if err != nil {
		t.Fatal(err)
	}
	if f.Type != "image/png" || f.Width != 12 || f.Height != 9 {
		t.Errorf("file %+v", f)
	}
	if bytes.Contains(f.Data, []byte("Springfield")) || bytes.Contains(f.Data, []byte("secret")) || bytes.Contains(f.Data, []byte("tEXt")) {
		t.Error("metadata was kept")
	}
	if _, err := png.Decode(bytes.NewReader(f.Data)); err != nil {
		t.Errorf("stripped file does not decode: %v", err)
	}
}

func TestInspectRefusals(t *testing.T) {
	good := pngBytes(t, 8, 8)
	flip := append([]byte(nil), good...)
	flip[len(flip)-20] ^= 0xff // inside the IDAT data or its checksum
	huge := chunk("IHDR", append(binary.BigEndian.AppendUint32(binary.BigEndian.AppendUint32(nil, 20000), 20000), 8, 6, 0, 0, 0))
	hugePNG := append(append(append([]byte(nil), pngSig...), huge...), chunk("IEND", nil)...)
	anim := insertChunk(good, chunk("acTL", make([]byte, 8)))
	interlaced := append([]byte(nil), good...)
	interlaced[8+8+12] = 1
	binary.BigEndian.PutUint32(interlaced[8+8+13:], crc32.ChecksumIEEE(interlaced[8+4:8+8+13]))
	for name, c := range map[string]struct {
		data []byte
		want string
	}{
		"text":        {[]byte("hello, this is not a picture"), "not a PNG or WebP"},
		"empty":       {nil, "not a PNG or WebP"},
		"gif":         {[]byte("GIF89a\x01\x00\x01\x00"), "GIF"},
		"truncated":   {good[:len(good)/2], "cut short"},
		"damaged":     {flip, "damaged"},
		"too big":     {hugePNG, "at most"},
		"animated":    {anim, "animated PNG"},
		"interlaced":  {interlaced, "interlaced"},
		"jpeg":        {[]byte{0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 'J', 'F', 'I', 'F'}, "not a PNG or WebP"},
		"svg":         {[]byte(`<svg xmlns="http://www.w3.org/2000/svg"/>`), "not a PNG or WebP"},
		"wrong chunk": {append(append([]byte(nil), pngSig...), chunk("IDAT", []byte{1, 2, 3})...), "IHDR"},
	} {
		_, err := Inspect(c.data)
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: error %v, want one with %q", name, err, c.want)
		}
	}
}

func webp(chunks ...[]byte) []byte {
	body := []byte("WEBP")
	for _, c := range chunks {
		body = append(body, c...)
	}
	out := append([]byte("RIFF"), binary.LittleEndian.AppendUint32(nil, uint32(len(body)&0xffffff))...)
	return append(out, body...)
}

func riff(kind string, body []byte) []byte {
	out := append([]byte(kind), binary.LittleEndian.AppendUint32(nil, uint32(len(body)&0xffffff))...)
	out = append(out, body...)
	if len(body)%2 == 1 {
		out = append(out, 0)
	}
	return out
}

func vp8l(w, h int) []byte {
	bits := uint32((w-1)&0x3fff) | uint32((h-1)&0x3fff)<<14
	return riff("VP8L", append([]byte{0x2f}, binary.LittleEndian.AppendUint32(nil, bits)...))
}

func TestInspectWebP(t *testing.T) {
	f, err := Inspect(webp(vp8l(30, 20), riff("EXIF", []byte("secret place")), riff("XMP ", []byte("author"))))
	if err != nil {
		t.Fatal(err)
	}
	if f.Type != "image/webp" || f.Width != 30 || f.Height != 20 {
		t.Errorf("file %+v", f)
	}
	if bytes.Contains(f.Data, []byte("secret")) || bytes.Contains(f.Data, []byte("EXIF")) || bytes.Contains(f.Data, []byte("author")) {
		t.Error("metadata was kept")
	}
	if g, err := Inspect(f.Data); err != nil || g.Width != 30 {
		t.Errorf("the stripped file does not check again: %v", err)
	}
	checkExtendedWebP(t)
	checkRefusedWebPs(t)
}

func checkRefusedWebPs(t *testing.T) {
	t.Helper()
	anim := riff("VP8X", []byte{0x02, 0, 0, 0, 29, 0, 0, 19, 0, 0})
	for name, data := range map[string][]byte{
		"animated":  webp(anim, vp8l(30, 20)),
		"two":       webp(vp8l(3, 3), vp8l(3, 3)),
		"none":      webp(riff("EXIF", []byte("x"))),
		"cut":       webp(vp8l(3, 3))[:20],
		"too big":   webp(vp8l(16384, 16384), nil),
		"bad start": webp(riff("VP8 ", make([]byte, 12))),
	} {
		if _, err := Inspect(data); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func checkExtendedWebP(t *testing.T) {
	t.Helper()
	// With an extended header: flags for metadata cleared, size kept.
	vp8x := riff("VP8X", []byte{0x20 | 0x08 | 0x10, 0, 0, 0, 29, 0, 0, 19, 0, 0})
	f, err := Inspect(webp(vp8x, riff("ICCP", []byte("profile")), vp8l(30, 20)))
	if err != nil {
		t.Fatal(err)
	}
	if f.Width != 30 || f.Height != 20 || bytes.Contains(f.Data, []byte("profile")) {
		t.Errorf("extended file %+v", f)
	}
	if flags := f.Data[20]; flags&(0x20|0x08|0x04) != 0 || flags&0x10 == 0 {
		t.Errorf("flags %#x: metadata flags must go, alpha stay", flags)
	}
}

func TestRemoveKey(t *testing.T) {
	img := image.NewNRGBA(image.Rect(0, 0, 8, 1))
	green := color.NRGBA{0, 255, 0, 255}
	red := color.NRGBA{200, 30, 30, 255}
	for x := 0; x < 8; x++ {
		img.SetNRGBA(x, 0, green)
	}
	img.SetNRGBA(3, 0, red)
	// An edge pixel: half red, half green.
	img.SetNRGBA(4, 0, color.NRGBA{100, 142, 15, 255})
	// A pixel of the picture with green spill (too much green for red).
	img.SetNRGBA(5, 0, color.NRGBA{200, 230, 40, 255})
	out := RemoveKey(img, DefaultKey())
	if a := out.NRGBAAt(0, 0).A; a != 0 {
		t.Errorf("key pixel alpha %d, want 0", a)
	}
	if p := out.NRGBAAt(3, 0); p != red {
		t.Errorf("picture pixel %v changed", p)
	}
	e := out.NRGBAAt(4, 0)
	if e.A == 0 || e.A == 255 {
		t.Errorf("edge pixel alpha %d, want partial", e.A)
	}
	if e.G > e.R {
		t.Errorf("edge pixel %v still green: spill not taken out", e)
	}
	if s := out.NRGBAAt(5, 0); s.A != 0 && s.G > s.R {
		t.Errorf("spill pixel %v keeps more green than red", s)
	}
}

// boxOnGreen is a blue box from x0 to x1 on a green screen.
func boxOnGreen(x0, x1 int) image.Image {
	img := image.NewNRGBA(image.Rect(0, 0, 40, 30))
	for y := 0; y < 30; y++ {
		for x := 0; x < 40; x++ {
			if x >= x0 && x < x1 && y >= 10 && y < 20 {
				img.SetNRGBA(x, y, color.NRGBA{20, 20, 200, 255})
			} else {
				img.SetNRGBA(x, y, color.NRGBA{0, 255, 0, 255})
			}
		}
	}
	return img
}

func TestBuildCommonCropAndSheets(t *testing.T) {
	clips := []ClipInput{
		{Name: "sleep", Loop: true, Pose: "curled", Frames: []image.Image{boxOnGreen(10, 20), boxOnGreen(10, 20)}},
		{Name: "fly", Loop: true, Pose: "open", Frames: []image.Image{boxOnGreen(10, 30), boxOnGreen(12, 28), boxOnGreen(10, 30)}},
		{Name: "wake", From: "curled", To: "open", Frames: []image.Image{boxOnGreen(10, 20), boxOnGreen(10, 30)}},
		{Name: "land", ReverseOf: "wake", From: "open", To: "curled"},
	}
	b, err := Build(clips, BuildOptions{Width: 20, Scale: 2, Dir: "pics", Prefix: "x-", MaxCols: 2})
	if err != nil {
		t.Fatal(err)
	}
	// The crop holds the largest extent of every clip (x 10..30, y 10..20)
	// plus a one pixel margin, the same for all.
	if b.Crop.Dx() != 22 || b.Crop.Dy() != 12 {
		t.Errorf("crop %v", b.Crop)
	}
	if b.Set.Frame[0] != 40 || b.Set.Frame[1] != 22 {
		t.Errorf("frame %v", b.Set.Frame)
	}
	if len(b.Sheets) != 3 {
		t.Errorf("sheets %v", len(b.Sheets))
	}
	checkSheetSizes(t, b)
	if c := b.Set.Clips["land"]; !c.Reverse || c.Sheet != b.Set.Clips["wake"].Sheet || c.From != "open" {
		t.Errorf("land %+v", c)
	}
	if b.Set.Clips["fly"].Cols != 2 || b.Set.Clips["sleep"].Cols != 0 {
		t.Errorf("cols: fly %d sleep %d", b.Set.Clips["fly"].Cols, b.Set.Clips["sleep"].Cols)
	}
	var problems []string
	b.Set.Check("p", true, func(string) string { return "" }, func(w, m string) { problems = append(problems, w+": "+m) })
	if len(problems) > 0 {
		t.Errorf("the built set does not check: %v", problems)
	}
	// The key colour is gone from the sheets, the picture is kept.
	img, _ := png.Decode(bytes.NewReader(b.Sheets["pics/x-sleep.png"]))
	if _, _, _, a := img.At(0, 0).RGBA(); a != 0 {
		t.Errorf("corner of the sheet is not transparent")
	}
	if _, _, _, a := img.At(10, 11).RGBA(); a == 0 {
		t.Errorf("middle of the picture is transparent")
	}
}

func checkSheetSizes(t *testing.T, b *Built) {
	t.Helper()
	for name, data := range b.Sheets {
		f, err := Inspect(data)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		var clip *Clip
		for _, c := range b.Set.Clips {
			if c.Sheet == name {
				clip = c
			}
		}
		if w, h := clip.SheetSize(b.Set.Frame); f.Width != w || f.Height != h {
			t.Errorf("%s is %dx%d, the set says %dx%d", name, f.Width, f.Height, w, h)
		}
	}
}

func TestBuildErrors(t *testing.T) {
	flat := func(w, h int, c color.NRGBA) image.Image {
		img := image.NewNRGBA(image.Rect(0, 0, w, h))
		for i := 0; i < len(img.Pix); i += 4 {
			img.Pix[i], img.Pix[i+1], img.Pix[i+2], img.Pix[i+3] = c.R, c.G, c.B, 255
		}
		return img
	}
	if _, err := Build([]ClipInput{{Name: "a", Frames: []image.Image{flat(10, 10, color.NRGBA{0, 255, 0, 255})}}}, BuildOptions{}); err == nil || !strings.Contains(err.Error(), "nothing is left") {
		t.Errorf("all-key frame: %v", err)
	}
	if _, err := Build([]ClipInput{{Name: "a", Frames: []image.Image{flat(10, 10, color.NRGBA{9, 9, 9, 255}), flat(11, 10, color.NRGBA{9, 9, 9, 255})}}}, BuildOptions{}); err == nil || !strings.Contains(err.Error(), "every frame must be") {
		t.Errorf("sizes differ: %v", err)
	}
	if _, err := Build([]ClipInput{{Name: "a", Frames: []image.Image{flat(10, 10, color.NRGBA{9, 9, 9, 255})}}}, BuildOptions{Width: 600}); err == nil || !strings.Contains(err.Error(), "each side must be") {
		t.Errorf("too wide: %v", err)
	}
	many := make([]image.Image, MaxFrames+1)
	for i := range many {
		many[i] = flat(4, 4, color.NRGBA{9, 9, 9, 255})
	}
	if _, err := Build([]ClipInput{{Name: "a", Frames: many}}, BuildOptions{}); err == nil || !strings.Contains(err.Error(), "at most 120") {
		t.Errorf("too many frames: %v", err)
	}
}

func TestSetCheck(t *testing.T) {
	ok := func(string) string { return "" }
	var set = func() *Set {
		return &Set{Frame: []int{40, 30}, Size: []float64{20, 15}, At: []float64{20, 90}, Fps: 10, Clips: map[string]*Clip{
			"sleep": {Sheet: "a.png", Frames: 2, Loop: true, Pose: "curled"},
			"fly":   {Sheet: "b.png", Frames: 4, Loop: true, Pose: "open"},
			"wake":  {Sheet: "c.png", Frames: 3, From: "curled", To: "open"},
			"land":  {Sheet: "c.png", Frames: 3, Reverse: true, From: "open", To: "curled"},
		}}
	}
	check := func(s *Set, flight bool) string {
		var out []string
		s.Check("p", flight, ok, func(w, m string) { out = append(out, w+": "+m) })
		return strings.Join(out, "\n")
	}
	if got := check(set(), true); got != "" {
		t.Errorf("a good set: %s", got)
	}
	s := set()
	delete(s.Clips, "land")
	if got := check(s, true); !strings.Contains(got, "no clip that plays once leads from the pose \"open\" to \"curled\"") {
		t.Errorf("no way back: %q", got)
	}
	s = set()
	delete(s.Clips, "fly")
	if got := check(s, true); !strings.Contains(got, `needs a loop clip called "fly"`) {
		t.Errorf("no fly: %q", got)
	}
	if got := check(s, false); got != "" {
		t.Errorf("a set that does not roam needs no fly: %q", got)
	}
	s = set()
	s.Clips["sleep"].Frames = 121
	s.Clips["wake"].Cols = 9
	s.Clips["fly"].Pose = ""
	s.Frame = []int{1025, 30}
	s.Fps = 0
	got := check(s, false)
	for _, want := range []string{"a clip has 1 to 120 frames", "number of frames (3)", "a loop holds a pose", "each from 1 to 1024", "p.fps"} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in\n%s", want, got)
		}
	}
	s = set()
	s.Clips["Bad Name"] = &Clip{Sheet: "a.png", Frames: 1, Loop: true, Pose: "x"}
	s.Clips["sleep"].Exit = []int{5}
	got = check(s, false)
	if !strings.Contains(got, "not a clip name") || !strings.Contains(got, "must be a frame of the clip") {
		t.Errorf("names and exits: %s", got)
	}
}

func TestNaturalLess(t *testing.T) {
	if !naturalLess("frame2.png", "frame10.png") || naturalLess("frame10.png", "frame2.png") || !naturalLess("a01.png", "a2.png") {
		t.Error("numbers must compare as numbers")
	}
}
