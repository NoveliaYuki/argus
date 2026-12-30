package filewatch

import (
	"encoding/binary"
	"os"
	"strings"
	"sync/atomic"
	"syscall"
)

// inotify: one watch on each folder reports every change of the entries in
// it by name (writes, times, creation, deletion, renames in and out), so a
// replaced file is followed by name without opening any file. The inotify
// descriptor is non-blocking and wrapped in an os.File, so its reads wait
// in the runtime's poller and Close ends them.

const (
	dirMask = syscall.IN_MODIFY | syscall.IN_ATTRIB | syscall.IN_CLOSE_WRITE |
		syscall.IN_CREATE | syscall.IN_DELETE | syscall.IN_MOVED_FROM | syscall.IN_MOVED_TO |
		syscall.IN_DELETE_SELF | syscall.IN_MOVE_SELF | syscall.IN_ONLYDIR
	// The folder itself went away: its watch is over.
	selfGone = syscall.IN_DELETE_SELF | syscall.IN_MOVE_SELF | syscall.IN_IGNORED | syscall.IN_UNMOUNT
)

type inWatch struct {
	f       *os.File
	o       options
	folders map[int32]spec // by watch descriptor; owned by the loop
	closing atomic.Bool
	done    chan struct{}
}

func openImpl(specs []spec, o options) (closer, map[string]error, error) {
	fd, err := syscall.InotifyInit1(syscall.IN_CLOEXEC | syscall.IN_NONBLOCK)
	if err != nil {
		return nil, nil, err
	}
	folders := map[int32]spec{}
	skipped := map[string]error{}
	for _, s := range specs {
		wd, err := syscall.InotifyAddWatch(fd, s.dir, dirMask)
		if err != nil {
			if o.strict {
				_ = syscall.Close(fd)
				return nil, nil, err
			}
			skipped[s.dir] = err
			continue
		}
		folders[int32(wd)] = s //nolint:gosec // the kernel's watch descriptor is a C int
	}
	w := &inWatch{f: os.NewFile(uintptr(fd), "inotify"), o: o, folders: folders, done: make(chan struct{})}
	active.Add(1)
	go w.loop()
	return w, skipped, nil
}

func (w *inWatch) loop() {
	defer close(w.done)
	defer active.Add(-1)
	const hdr = syscall.SizeofInotifyEvent
	buf := make([]byte, 64*(hdr+syscall.NAME_MAX+1))
	for {
		n, err := w.f.Read(buf)
		if err != nil {
			if !w.closing.Load() {
				w.o.lost(err)
			}
			return
		}
		for off := 0; off+hdr <= n; {
			wd := int32(binary.NativeEndian.Uint32(buf[off:])) //nolint:gosec // the same field read back: the kernel wrote an int32
			mask := binary.NativeEndian.Uint32(buf[off+4:])
			size := int(binary.NativeEndian.Uint32(buf[off+12:]))
			end := off + hdr + size
			if end > n {
				break
			}
			name := strings.TrimRight(string(buf[off+hdr:end]), "\x00")
			off = end
			if mask&syscall.IN_Q_OVERFLOW != 0 {
				// Events were dropped: anything may have changed.
				for _, s := range w.folders {
					for each := range s.names {
						w.o.changed(s.dir, each)
					}
				}
				continue
			}
			s, ok := w.folders[wd]
			if !ok {
				continue
			}
			switch {
			case mask&selfGone != 0:
				if w.o.strict {
					if !w.closing.Load() {
						w.o.lost(errFolderGone)
					}
					return
				}
				delete(w.folders, wd)
				w.o.changed(s.dir, "")
			case s.all || s.names[name]:
				w.o.changed(s.dir, name)
			}
		}
	}
}

func (w *inWatch) close() error {
	w.closing.Store(true)
	err := w.f.Close()
	<-w.done
	return err
}
