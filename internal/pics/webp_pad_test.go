package pics

import (
	"bytes"
	"encoding/binary"
	"testing"
)

// A last chunk of odd length is followed by a padding byte that some writers
// leave out. Such a file is read as if the byte were there, and nothing past
// its end is read.
func TestInspectWebPWithoutTheLastPaddingByte(t *testing.T) {
	padded := webp(vp8l(30, 20))
	short := bytes.Clone(padded[:len(padded)-1])
	binary.LittleEndian.PutUint32(short[4:], binary.LittleEndian.Uint32(short[4:])-1)
	for name, data := range map[string][]byte{
		"ends with the file": short[:len(short):len(short)],
		"more bytes behind":  append(short[:len(short):len(short)], 'x', 'y'),
	} {
		f, err := Inspect(data)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if !bytes.Equal(f.Data, padded) {
			t.Errorf("%s: wrote %q, want %q", name, f.Data, padded)
		}
	}
}
