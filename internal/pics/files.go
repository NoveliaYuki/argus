package pics

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
)

// File is a picture file that passed the checks: what is in it is a still
// PNG or WebP of the size given, and Data is the file with its metadata
// removed, the bytes to serve.
type File struct {
	Type   string // "image/png" or "image/webp"
	Width  int
	Height int
	Data   []byte
}

// Inspect checks a picture file from its container, without decoding the
// pixels into memory, and returns it stripped of metadata. It refuses what
// is not a real PNG or WebP (by signature, not by name), a GIF (accepted
// only as an input of the pack tool), an animated file (turn it into a
// sprite sheet with the pack tool), a damaged file, and a size beyond the
// bounds of a sheet. The text of an error is plain words about the file.
func Inspect(data []byte) (*File, error) {
	switch {
	case bytes.HasPrefix(data, pngSig):
		return inspectPNG(data)
	case len(data) >= 12 && string(data[0:4]) == "RIFF" && string(data[8:12]) == "WEBP":
		return inspectWebP(data)
	case bytes.HasPrefix(data, []byte("GIF8")):
		return nil, errors.New("is a GIF; GIF files are only an input of the pack tool (themetool frames), which makes PNG sprite sheets of them")
	}
	return nil, errors.New("is not a PNG or WebP picture (its first bytes are not a PNG or WebP signature)")
}

var pngSig = []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}

// checkSize applies the bounds of one sheet.
func checkSize(w, h int) error {
	switch {
	case w < 1 || h < 1:
		return errors.New("has no size")
	case w > MaxSheetSide || h > MaxSheetSide:
		return fmt.Errorf("is %dx%d pixels; at most %d on a side are allowed", w, h, MaxSheetSide)
	case int64(w)*int64(h) > MaxSheetArea:
		return fmt.Errorf("is %dx%d pixels; at most %d million pixels are allowed", w, h, MaxSheetArea>>20)
	}
	return nil
}

// pngPicture is a PNG read chunk by chunk.
type pngPicture struct {
	w, h, depth, ctype          int
	seenIHDR, seenIEND, hasPLTE bool
	idat                        bytes.Buffer
}

func inspectPNG(data []byte) (*File, error) {
	var out bytes.Buffer
	out.Write(pngSig)
	var p pngPicture
	pos := len(pngSig)
	for chunks := 0; pos < len(data) && !p.seenIEND; chunks++ {
		if chunks > 1<<16 {
			return nil, errors.New("has too many chunks to be a picture")
		}
		whole, kind, err := pngChunk(data, pos)
		if err != nil {
			return nil, err
		}
		if chunks == 0 && kind != "IHDR" {
			return nil, errors.New("does not start with an IHDR chunk")
		}
		keep, err := p.chunk(kind, whole[8:len(whole)-4])
		if err != nil {
			return nil, err
		}
		if keep {
			out.Write(whole)
		}
		pos += len(whole)
	}
	if err := p.complete(); err != nil {
		return nil, err
	}
	return &File{Type: "image/png", Width: p.w, Height: p.h, Data: out.Bytes()}, nil
}

// pngChunk returns the chunk at pos whole (length, kind, body, checksum) and
// its kind.
func pngChunk(data []byte, pos int) (whole []byte, kind string, err error) {
	if pos+12 > len(data) {
		return nil, "", errors.New("is cut short (a chunk does not end)")
	}
	n := int(binary.BigEndian.Uint32(data[pos:]))
	kind = string(data[pos+4 : pos+8])
	if n < 0 || n > len(data) || pos+12+n > len(data) {
		return nil, "", errors.New("is cut short (a chunk is longer than the file)")
	}
	if crc32.ChecksumIEEE(data[pos+4:pos+8+n]) != binary.BigEndian.Uint32(data[pos+8+n:]) {
		return nil, "", fmt.Errorf("is damaged (the checksum of its %s chunk is wrong)", kind)
	}
	return data[pos : pos+12+n], kind, nil
}

// chunk takes in one chunk and says whether it is part of the picture, which
// metadata is not.
func (p *pngPicture) chunk(kind string, body []byte) (keep bool, err error) {
	switch kind {
	case "IHDR":
		return true, p.header(body)
	case "acTL", "fcTL", "fdAT":
		return false, errors.New("is an animated PNG; turn it into a sprite sheet with the pack tool (themetool frames)")
	case "PLTE":
		p.hasPLTE = true
	case "tRNS":
	case "IDAT":
		p.idat.Write(body)
	case "IEND":
		p.seenIEND = true
	default:
		if kind[0]&0x20 == 0 {
			return false, fmt.Errorf("needs a PNG chunk (%s) this program does not know", kind)
		}
		return false, nil
	}
	return true, nil
}

func (p *pngPicture) header(body []byte) error {
	if len(body) != 13 || p.seenIHDR {
		return errors.New("has a bad IHDR chunk")
	}
	p.seenIHDR = true
	p.w = int(binary.BigEndian.Uint32(body[0:]))
	p.h = int(binary.BigEndian.Uint32(body[4:]))
	p.depth, p.ctype = int(body[8]), int(body[9])
	if err := checkSize(p.w, p.h); err != nil {
		return err
	}
	if body[10] != 0 || body[11] != 0 {
		return errors.New("uses an unknown PNG method")
	}
	if body[12] != 0 {
		return errors.New("is interlaced; save it without interlacing")
	}
	if _, ok := channels(p.ctype); !ok || p.depth < 1 || p.depth > 16 {
		return errors.New("has an unknown colour type or bit depth")
	}
	return nil
}

// complete checks what only the whole file can show.
func (p *pngPicture) complete() error {
	if !p.seenIHDR || !p.seenIEND || p.idat.Len() == 0 {
		return errors.New("is incomplete (no image data or no end)")
	}
	if p.ctype == 3 && !p.hasPLTE {
		return errors.New("has no palette")
	}
	// The image data must inflate to exactly the size the header says, so
	// the browser decodes the picture it is told about (checked without
	// building the picture in memory).
	ch, _ := channels(p.ctype)
	row := (p.w*ch*p.depth + 7) / 8
	want := int64(p.h) * int64(row+1)
	zr, err := zlib.NewReader(&p.idat)
	if err != nil {
		return errors.New("is damaged (its image data does not start right)")
	}
	got, err := io.Copy(io.Discard, io.LimitReader(zr, want+1))
	if err != nil {
		return errors.New("is damaged (its image data cannot be read)")
	}
	if got != want {
		return fmt.Errorf("is damaged (its image data has %d bytes; %d are expected for %dx%d pixels)", got, want, p.w, p.h)
	}
	return nil
}

func channels(ctype int) (int, bool) {
	switch ctype {
	case 0, 3:
		return 1, true
	case 2:
		return 3, true
	case 4:
		return 2, true
	case 6:
		return 4, true
	}
	return 0, false
}

// webpPicture is a WebP read chunk by chunk.
type webpPicture struct {
	w, h        int
	imageChunks int
	extFlags    byte
	hasVP8X     bool
	body        bytes.Buffer // the image chunks, as they are written again
}

func inspectWebP(data []byte) (*File, error) {
	riff := int(binary.LittleEndian.Uint32(data[4:]))
	if riff+8 > len(data) || riff < 12 {
		return nil, errors.New("is cut short (the WebP header says more than the file holds)")
	}
	data = data[:riff+8]
	var p webpPicture
	for pos := 12; pos < len(data); {
		if pos+8 > len(data) {
			return nil, errors.New("is cut short (a chunk does not end)")
		}
		kind := string(data[pos : pos+4])
		n := int(binary.LittleEndian.Uint32(data[pos+4:]))
		if n < 0 || pos+8+n > len(data) {
			return nil, errors.New("is cut short (a chunk is longer than the file)")
		}
		next := pos + 8 + n + n&1
		if err := p.chunk(kind, data[pos+8:pos+8+n], pos == 12); err != nil {
			return nil, err
		}
		if kind == "VP8 " || kind == "VP8L" || kind == "ALPH" {
			p.keep(data[pos:min(next, len(data))])
		}
		pos = next
	}
	if p.imageChunks != 1 {
		return nil, errors.New("has no single still image (a WebP picture holds one image)")
	}
	if err := checkSize(p.w, p.h); err != nil {
		return nil, err
	}
	return &File{Type: "image/webp", Width: p.w, Height: p.h, Data: p.write()}, nil
}

// chunk takes in one chunk; first says it is the one after the header.
// Metadata and unknown chunks are passed over, and so dropped.
func (p *webpPicture) chunk(kind string, c []byte, first bool) error {
	switch kind {
	case "VP8X":
		return p.extended(c, first)
	case "ANIM", "ANMF":
		return errors.New("is an animated WebP; turn it into a sprite sheet with the pack tool (it needs PNG frames)")
	case "VP8 ":
		if len(c) < 10 || c[3] != 0x9d || c[4] != 0x01 || c[5] != 0x2a {
			return errors.New("has a damaged lossy image (no VP8 start code)")
		}
		return p.image(int(binary.LittleEndian.Uint16(c[6:]))&0x3fff, int(binary.LittleEndian.Uint16(c[8:]))&0x3fff)
	case "VP8L":
		if len(c) < 5 || c[0] != 0x2f {
			return errors.New("has a damaged lossless image (no VP8L signature)")
		}
		bits := binary.LittleEndian.Uint32(c[1:])
		return p.image(int(bits&0x3fff)+1, int(bits>>14&0x3fff)+1)
	}
	return nil
}

// keep takes an image chunk as it is written again. The last chunk of a file
// may lack its padding byte: a zero is written for it.
func (p *webpPicture) keep(chunk []byte) {
	p.body.Write(chunk)
	if len(chunk)&1 == 1 {
		p.body.WriteByte(0)
	}
}

// extended reads the VP8X chunk; it is written anew at the end, with its
// metadata flags cleared.
func (p *webpPicture) extended(c []byte, first bool) error {
	if len(c) < 10 || p.hasVP8X || !first {
		return errors.New("has a bad VP8X chunk")
	}
	p.hasVP8X = true
	p.extFlags = c[0]
	if p.extFlags&0x02 != 0 {
		return errors.New("is an animated WebP; turn it into a sprite sheet with the pack tool (it needs PNG frames)")
	}
	p.w = 1 + (int(c[4]) | int(c[5])<<8 | int(c[6])<<16)
	p.h = 1 + (int(c[7]) | int(c[8])<<8 | int(c[9])<<16)
	return nil
}

// image takes one image of the size iw by ih.
func (p *webpPicture) image(iw, ih int) error {
	if !p.hasVP8X {
		p.w, p.h = iw, ih
	} else if iw != p.w || ih != p.h {
		return errors.New("has an image whose size differs from the canvas it declares")
	}
	p.imageChunks++
	return nil
}

// write makes the file again: RIFF header, a VP8X (when there was one)
// without the metadata flags, then the image chunks.
func (p *webpPicture) write() []byte {
	var head []byte
	if p.hasVP8X {
		var x [18]byte
		copy(x[:4], "VP8X")
		binary.LittleEndian.PutUint32(x[4:], 10)
		x[8] = p.extFlags &^ (0x20 | 0x08 | 0x04) // no ICC profile, Exif or XMP
		// Both sides less one, in 24 bits: checkSize holds them far under that.
		x[12], x[13], x[14] = byte(p.w-1), byte((p.w-1)>>8), byte((p.w-1)>>16) //nolint:gosec // one byte of it each
		x[15], x[16], x[17] = byte(p.h-1), byte((p.h-1)>>8), byte((p.h-1)>>16) //nolint:gosec // one byte of it each
		head = x[:]
	}
	var out bytes.Buffer
	out.WriteString("RIFF")
	var sz [4]byte
	binary.LittleEndian.PutUint32(sz[:], uint32(4+len(head)+p.body.Len())) //nolint:gosec // the chunks of a file already read whole, under its size limit
	out.Write(sz[:])
	out.WriteString("WEBP")
	out.Write(head)
	out.Write(p.body.Bytes())
	return out.Bytes()
}
