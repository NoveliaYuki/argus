package main

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"io/fs"
	"os"
)

// maxBinaryHash bounds how much of the program's own file is hashed.
const maxBinaryHash = 512 << 20

// buildID identifies this build of the program: a digest of its own
// executable file (so any rebuilt binary differs), and of the version and
// the embedded web files when the executable cannot be read. An open page
// compares it with the one it started with and reloads itself once when
// the program was replaced by a different build.
func buildID(web fs.FS) string {
	h := sha256.New()
	// A hash takes every write, so none of the errors below can happen.
	_, _ = io.WriteString(h, version+"\x00")
	if exe, err := os.Executable(); err == nil {
		if f, err := os.Open(exe); err == nil {
			_, err = io.Copy(h, io.LimitReader(f, maxBinaryHash))
			_ = f.Close() // only read
			if err == nil {
				return hex.EncodeToString(h.Sum(nil))[:16]
			}
		}
	}
	// Fallback: the version and the web files.
	h.Reset()
	_, _ = io.WriteString(h, version+"\x00web\x00")
	// A file that cannot be read is left out: the walk itself never fails.
	_ = fs.WalkDir(web, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if b, err := fs.ReadFile(web, p); err == nil {
			_, _ = io.WriteString(h, p+"\x00")
			h.Write(b)
		}
		return nil
	})
	return hex.EncodeToString(h.Sum(nil))[:16]
}
