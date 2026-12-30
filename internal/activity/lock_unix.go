//go:build darwin || linux || freebsd || netbsd || openbsd || dragonfly

package activity

import (
	"errors"
	"io"
	"os"
	"syscall"
)

// lockFile takes an exclusive lock of the operating system on path (made
// if missing). The system releases it when the process ends, also on a
// crash. errLocked: another process holds it.
func lockFile(path string) (io.Closer, error) {
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = f.Close() // the lock's error is the one to report
		if errors.Is(err, syscall.EWOULDBLOCK) || errors.Is(err, syscall.EAGAIN) {
			return nil, errLocked
		}
		return nil, err
	}
	return f, nil
}
