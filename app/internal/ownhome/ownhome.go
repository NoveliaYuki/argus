// Package ownhome is the test build's guard: it runs only with a home that is
// not the person's. No other build imports it.
package ownhome

import (
	"errors"
	"os"
	"path/filepath"
)

// Check says whether a run may use home, with env as HOME and person as the
// home of who runs it. It refuses the person's home and every folder above
// it, compared as files, so another spelling or a link is the same folder. A
// folder inside the person's home is allowed.
func Check(home, env, person string) error {
	if home == "" || env != home || !filepath.IsAbs(home) {
		return errors.New("HOME and CFFIXED_USER_HOME are not one folder")
	}
	run, err := os.Stat(home)
	if err != nil || !run.IsDir() {
		return errors.New("no such folder")
	}
	// The names above the person's home, and above what its links lead to.
	real, err := filepath.EvalSymlinks(person)
	if err != nil {
		return err
	}
	for _, at := range []string{filepath.Clean(person), real} {
		for {
			above, err := os.Stat(at)
			if err != nil {
				return err
			}
			if os.SameFile(run, above) {
				return errors.New("the person's home or a folder above it")
			}
			if at == filepath.Dir(at) {
				break
			}
			at = filepath.Dir(at)
		}
	}
	return nil
}
