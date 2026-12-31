//go:build windows

package expenses

import (
	"os"
	"path/filepath"
	"sync"
)

var winLock sync.Mutex

// WithLock serializes ledger updates in-process on Windows.
func WithLock(path string, fn func() error) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	winLock.Lock()
	defer winLock.Unlock()
	return fn()
}
