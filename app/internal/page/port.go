package page

// The port of the server on this computer. The first that says one wins: the
// environment (ARGUS_UPSTREAM_PORT), the app's settings file, the build.

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"strconv"
)

// portEnv names the environment variable that names the port at start.
const portEnv = "ARGUS_UPSTREAM_PORT"

// choosePort returns the port from the environment's value, else from the
// settings file's contents ({"port": 7850}), else the build's.
func choosePort(env string, settings []byte, built string) (int, error) {
	valid := func(n int) bool { return n > 0 && n <= 65535 }
	if env != "" {
		n, err := strconv.Atoi(env)
		if err != nil || !valid(n) {
			return 0, fmt.Errorf("%s: %q is not a port", portEnv, env)
		}
		return n, nil
	}
	if len(settings) != 0 {
		var s struct {
			Port *int `json:"port"`
		}
		if err := json.Unmarshal(settings, &s); err != nil {
			return 0, fmt.Errorf("settings.json: %w", err)
		}
		if s.Port != nil {
			if !valid(*s.Port) {
				return 0, fmt.Errorf("settings.json: %d is not a port", *s.Port)
			}
			return *s.Port, nil
		}
	}
	n, err := strconv.Atoi(built)
	if err != nil || !valid(n) {
		return 0, fmt.Errorf("%q is not a port", built)
	}
	return n, nil
}

// portFrom is choosePort with the settings file at path. A file that is there
// but cannot be read is as bad as one that names no port, unless the
// environment names one.
func portFrom(env, path, built string) (int, error) {
	var settings []byte
	if path != "" && env == "" {
		var err error
		settings, err = os.ReadFile(path)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return 0, fmt.Errorf("settings.json was not read: %w", err)
		}
	}
	return choosePort(env, settings, built)
}

// UpstreamPort is the server's port: the environment's, else the settings
// file's, else built, the build's own. It returns 0 for a port setting that
// cannot be used: the window then says so and asks no server, since asking
// another one would mislead.
func UpstreamPort(built string) int {
	path := ""
	if dir, err := os.UserConfigDir(); err == nil {
		path = filepath.Join(dir, "Argus", "settings.json")
	}
	n, err := portFrom(os.Getenv(portEnv), path, built)
	if err != nil {
		log.Print(err)
		return 0
	}
	return n
}
