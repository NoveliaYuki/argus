//go:build !unix

package prdrafts

import "os"

// openNoFollow opens a file for reading. On this system the Lstat check
// before opening and the SameFile check after it guard against links.
func openNoFollow(p string) (*os.File, error) {
	return os.Open(p)
}
