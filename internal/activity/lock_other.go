//go:build !darwin && !linux && !freebsd && !netbsd && !openbsd && !dragonfly && !windows

package activity

import (
	"io"
	"os"
)

// lockFile: systems without the locks used elsewhere keep only the lock
// file; one program per record is then up to the user.
func lockFile(path string) (io.Closer, error) {
	return os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0o600)
}
