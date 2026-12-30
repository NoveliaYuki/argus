//go:build dragonfly || freebsd || netbsd || openbsd

package filewatch

import "syscall"

// openEvent: the BSDs have no notifications-only mode, so the descriptor
// is opened read-only; nothing is ever read from it.
const openEvent = syscall.O_RDONLY
