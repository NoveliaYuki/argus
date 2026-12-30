//go:build unix

package prdrafts

import (
	"os"
	"syscall"
)

// openNoFollow opens a file for reading without following a final
// symbolic link and without blocking on a pipe that replaced the file.
func openNoFollow(p string) (*os.File, error) {
	return os.OpenFile(p, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
}
