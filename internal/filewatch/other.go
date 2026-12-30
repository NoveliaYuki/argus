//go:build !darwin && !dragonfly && !freebsd && !netbsd && !openbsd && !linux

package filewatch

// Systems without kqueue or inotify (Windows among them): the caller looks
// at the files itself.
func openImpl(specs []spec, o options) (closer, map[string]error, error) {
	return nil, nil, ErrUnsupported
}
