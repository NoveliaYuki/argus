package updating

import (
	"errors"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"strings"
)

// Mark is the file that keeps, over a restart, the version an install was
// begun for (App.Begin and App.Begun). An empty path keeps nothing.
type Mark string

// Keep writes version down.
func (m Mark) Keep(version string) {
	if m == "" {
		return
	}
	err := os.MkdirAll(filepath.Dir(string(m)), 0o700)
	if err == nil {
		err = os.WriteFile(string(m), []byte(version+"\n"), 0o600)
	}
	if err != nil {
		log.Printf("the update was not noted: %v", err)
	}
}

// Take returns the version written down, and forgets it.
func (m Mark) Take() string {
	if m == "" {
		return ""
	}
	data, err := os.ReadFile(string(m))
	if errors.Is(err, fs.ErrNotExist) {
		return ""
	}
	if err == nil {
		err = os.Remove(string(m))
	}
	if err != nil {
		log.Printf("the noted update was not read: %v", err)
		return ""
	}
	return strings.TrimSpace(string(data))
}
