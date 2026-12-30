//go:build darwin || dragonfly || freebsd || netbsd || openbsd

package filewatch

import (
	"errors"
	"path/filepath"
	"syscall"
)

// kqueue: every watched file has a descriptor opened for event
// notifications only (openEvent), registered with EVFILT_VNODE. A
// descriptor follows its file (the inode), not the name, so every folder
// is watched too: a write to a folder means that names in it were added,
// removed or renamed, and then each of its names is looked up again
// (lstat) and a file that is new under its name is opened afresh; a name
// that stands for a folder is only noted (device and inode). A pipe wakes
// the goroutine for Close.

// What a file's descriptor reports. NOTE_ATTRIB covers a change of times
// alone; NOTE_DELETE, NOTE_RENAME and NOTE_REVOKE mean the name may now
// stand for another file (or none).
const (
	fileNotes = syscall.NOTE_WRITE | syscall.NOTE_EXTEND | syscall.NOTE_ATTRIB |
		syscall.NOTE_DELETE | syscall.NOTE_RENAME | syscall.NOTE_REVOKE
	dirNotes = syscall.NOTE_WRITE | syscall.NOTE_DELETE | syscall.NOTE_RENAME | syscall.NOTE_REVOKE
	gone     = syscall.NOTE_DELETE | syscall.NOTE_RENAME | syscall.NOTE_REVOKE
)

type kqWatch struct {
	o    options
	kq   int
	wake [2]int // pipe: a byte (or its closing) ends the loop

	// Owned by the loop goroutine (and by openImpl before it starts).
	folders map[int]*kqFolder // by the folder's descriptor
	byFd    map[int]fileRef   // a followed file's descriptor

	done chan struct{}
}

// kqFolder is one followed folder.
type kqFolder struct {
	dir   string
	names map[string]bool
	all   bool
	fd    int
	files map[string]watched // names that are regular files, followed
	dirs  map[string]watched // names that are folders or links: noted (fd -1)
}

type fileRef struct {
	f    *kqFolder
	name string
}

// watched is a file being followed: its descriptor and which file it is.
type watched struct {
	fd       int
	dev, ino uint64
}

func openImpl(specs []spec, o options) (closer, map[string]error, error) {
	w := &kqWatch{o: o, kq: -1, wake: [2]int{-1, -1},
		folders: map[int]*kqFolder{}, byFd: map[int]fileRef{}, done: make(chan struct{})}
	skipped, err := w.setup(specs)
	if err != nil {
		w.release()
		w.closePipe()
		return nil, nil, err
	}
	active.Add(1)
	go w.loop()
	return w, skipped, nil
}

func (w *kqWatch) setup(specs []spec) (map[string]error, error) {
	kq, err := syscall.Kqueue()
	if err != nil {
		return nil, err
	}
	w.kq = kq
	syscall.CloseOnExec(kq)
	if err := syscall.Pipe(w.wake[:]); err != nil {
		return nil, err
	}
	syscall.CloseOnExec(w.wake[0])
	syscall.CloseOnExec(w.wake[1])
	if err := w.register(w.wake[0], syscall.EVFILT_READ, 0); err != nil {
		return nil, err
	}
	skipped := map[string]error{}
	for _, s := range specs {
		if err := w.addFolder(s); err != nil {
			if w.o.strict {
				return nil, err
			}
			skipped[s.dir] = err
		}
	}
	return skipped, nil
}

// addFolder starts following one folder and its names.
func (w *kqWatch) addFolder(s spec) error {
	dfd, err := syscall.Open(s.dir, openEvent|syscall.O_DIRECTORY|syscall.O_CLOEXEC, 0)
	if err != nil {
		return err
	}
	if err := w.register(dfd, syscall.EVFILT_VNODE, dirNotes); err != nil {
		_ = syscall.Close(dfd)
		return err
	}
	f := &kqFolder{dir: s.dir, names: s.names, all: s.all, fd: dfd, files: map[string]watched{}, dirs: map[string]watched{}}
	w.folders[dfd] = f
	for name := range f.names {
		if !w.follow(f, name) {
			if st, ok := notedAt(filepath.Join(f.dir, name)); ok {
				f.dirs[name] = st
			}
		}
	}
	return nil
}

func (w *kqWatch) register(fd, filter int, notes uint32) error {
	var ev syscall.Kevent_t
	syscall.SetKevent(&ev, fd, filter, syscall.EV_ADD|syscall.EV_CLEAR)
	ev.Fflags = notes
	_, err := syscall.Kevent(w.kq, []syscall.Kevent_t{ev}, nil, nil)
	return err
}

// devOf is the device of a file as watched keeps it.
func devOf(st *syscall.Stat_t) uint64 {
	return uint64(st.Dev) //nolint:gosec // an identity, only compared with one made the same way
}

// notedAt says whether path is a folder or a link (never followed) and which:
// what is noted, so that another one under the same name is reported.
func notedAt(path string) (watched, bool) {
	var st syscall.Stat_t
	if err := syscall.Lstat(path, &st); err != nil || st.Mode&syscall.S_IFMT != syscall.S_IFDIR && st.Mode&syscall.S_IFMT != syscall.S_IFLNK {
		return watched{}, false
	}
	return watched{fd: -1, dev: devOf(&st), ino: uint64(st.Ino)}, true
}

// follow opens the file under name for notifications when it is a regular
// file (never through a link, never blocking on anything else) and reports
// whether it now follows one.
func (w *kqWatch) follow(f *kqFolder, name string) bool {
	path := filepath.Join(f.dir, name)
	var st syscall.Stat_t
	if err := syscall.Lstat(path, &st); err != nil || st.Mode&syscall.S_IFMT != syscall.S_IFREG {
		return false
	}
	fd, err := syscall.Open(path, openEvent|syscall.O_NOFOLLOW|syscall.O_NONBLOCK|syscall.O_CLOEXEC, 0)
	if err != nil {
		return false
	}
	// The file may have been replaced between the two looks: what counts
	// is the one opened.
	if err := syscall.Fstat(fd, &st); err != nil || st.Mode&syscall.S_IFMT != syscall.S_IFREG {
		_ = syscall.Close(fd)
		return false
	}
	if err := w.register(fd, syscall.EVFILT_VNODE, fileNotes); err != nil {
		_ = syscall.Close(fd)
		return false
	}
	f.files[name] = watched{fd: fd, dev: devOf(&st), ino: uint64(st.Ino)}
	w.byFd[fd] = fileRef{f: f, name: name}
	return true
}

// drop stops following the file under name (closing a descriptor also
// removes its registration).
func (w *kqWatch) drop(f *kqFolder, name string) {
	if fw, ok := f.files[name]; ok {
		_ = syscall.Close(fw.fd)
		delete(w.byFd, fw.fd)
		delete(f.files, name)
	}
}

// dropFolder stops following a folder and its files.
func (w *kqWatch) dropFolder(f *kqFolder) {
	for name := range f.files {
		w.drop(f, name)
	}
	if f.fd >= 0 {
		_ = syscall.Close(f.fd)
		delete(w.folders, f.fd)
		f.fd = -1
	}
}

// rescan looks every name of a folder up again after the folder changed:
// a file that appeared, disappeared or was replaced under its name is
// followed anew and reported, and so is a folder under a name that
// appeared, disappeared or was replaced.
func (w *kqWatch) rescan(f *kqFolder) {
	for name := range f.names {
		path := filepath.Join(f.dir, name)
		had, isFile := w.rescanFile(f, name, path)
		if !isFile {
			w.rescanDir(f, name, path, had)
		}
	}
}

// rescanFile follows a file under name anew when another one stands there,
// and drops one that is gone. had says a file was followed, isFile that one
// stands there now.
func (w *kqWatch) rescanFile(f *kqFolder, name, path string) (had, isFile bool) {
	var st syscall.Stat_t
	err := syscall.Lstat(path, &st)
	cur, had := f.files[name]
	isFile = err == nil && st.Mode&syscall.S_IFMT == syscall.S_IFREG
	switch {
	case isFile && (!had || cur.dev != devOf(&st) || cur.ino != uint64(st.Ino)):
		w.drop(f, name)
		w.follow(f, name)
		delete(f.dirs, name)
		w.o.changed(f.dir, name)
	case isFile:
	case had:
		w.drop(f, name)
		w.o.changed(f.dir, name)
	}
	return had, isFile
}

// rescanDir notes a folder under name that appeared, disappeared or was
// replaced; had says the name was a file's, whose end is reported already.
func (w *kqWatch) rescanDir(f *kqFolder, name, path string, had bool) {
	prev, wasDir := f.dirs[name]
	now, isDir := notedAt(path)
	switch {
	case isDir && (!wasDir || prev != now):
		f.dirs[name] = now
	case !isDir && wasDir:
		delete(f.dirs, name)
	default:
		return
	}
	if !had {
		w.o.changed(f.dir, name)
	}
}

func (w *kqWatch) loop() {
	defer close(w.done)
	defer active.Add(-1)
	defer w.release()
	events := make([]syscall.Kevent_t, 64)
	for {
		n, err := syscall.Kevent(w.kq, nil, events, nil)
		if err != nil {
			if errors.Is(err, syscall.EINTR) {
				continue
			}
			w.o.lost(err)
			return
		}
		rescan := map[*kqFolder]bool{}
		for _, ev := range events[:n] {
			fd := int(ev.Ident) //nolint:gosec // a descriptor this watcher registered from an int
			if fd == w.wake[0] {
				return
			}
			if f, ok := w.folders[fd]; ok {
				if ev.Fflags&gone != 0 {
					if w.o.strict {
						w.o.lost(errFolderGone)
						return
					}
					w.dropFolder(f)
					delete(rescan, f)
					w.o.changed(f.dir, "")
					continue
				}
				rescan[f] = true
				continue
			}
			ref, ok := w.byFd[fd]
			if !ok || ref.f.fd < 0 {
				continue
			}
			w.o.changed(ref.f.dir, ref.name)
			if ev.Fflags&gone != 0 {
				// The name may already stand for another file (one
				// renamed over it) or come back later: look again.
				w.drop(ref.f, ref.name)
				rescan[ref.f] = true
			}
		}
		for f := range rescan {
			if f.fd >= 0 {
				w.rescan(f)
				if f.all {
					w.o.changed(f.dir, "")
				}
			}
		}
	}
}

// release closes the descriptors the loop uses (all but the pipe, which
// belongs to close).
func (w *kqWatch) release() {
	for _, f := range w.folders {
		w.dropFolder(f)
	}
	if w.kq >= 0 {
		_ = syscall.Close(w.kq)
		w.kq = -1
	}
}

func (w *kqWatch) closePipe() {
	for i, fd := range w.wake {
		if fd >= 0 {
			_ = syscall.Close(fd)
			w.wake[i] = -1
		}
	}
}

// close ends the loop with a byte on the pipe (both ends stay open until
// the loop has ended, so the write never meets a closed reader) and waits
// for it. After lost the loop has ended already and only the pipe is left.
func (w *kqWatch) close() error {
	_, _ = syscall.Write(w.wake[1], []byte{0})
	<-w.done
	w.closePipe()
	return nil
}
