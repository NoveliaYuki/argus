package filewatch

import "syscall"

// openEvent opens a file or folder for event notifications only: the
// descriptor can neither read nor write, and it does not keep the volume
// from being unmounted.
const openEvent = syscall.O_EVTONLY
