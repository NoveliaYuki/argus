package push

import (
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"agentmonitor/internal/filewatch"
)

// seen is what counts of the followed files: which of them exist, and the size
// and the time of the last change of content of each. A reader changes none of
// that: not by setting a file's mode, not by opening it, and not by the files a
// database has while it is open (its -shm, and an empty -wal, which counts as
// absent).
type seen struct {
	files map[string]string // by path; a followed folder ends in a slash
	subs  map[string]string // the folders inside a followed folder
}

// notice is what the system named as changed: a name in a folder, or with ""
// the folder itself.
type notice struct{ dir, name string }

// file looks at one path and reports whether it is there, and as a folder.
func (s seen) file(p string) (there, dir bool) {
	if strings.HasSuffix(p, "-shm") {
		return false, false
	}
	st, err := os.Stat(p)
	if err != nil || st.Size() == 0 && strings.HasSuffix(p, "-wal") {
		delete(s.files, p)
		return false, false
	}
	s.files[p] = strconv.FormatInt(st.ModTime().UnixNano(), 10) + " " + strconv.FormatInt(st.Size(), 10)
	return true, st.IsDir()
}

// entries lists a followed folder: the names that count and its folders.
func entries(dir string) (names []string, subs string, err error) {
	ents, err := os.ReadDir(dir)
	for _, e := range ents {
		if inFolder(e) {
			names = append(names, e.Name())
		} else if e.IsDir() {
			subs += e.Name() + "/"
		}
	}
	return names, subs, err
}

// lookAt looks at everything the folders stand for.
func lookAt(folders []filewatch.Folder) seen {
	s := seen{files: map[string]string{}, subs: map[string]string{}}
	for _, f := range folders {
		names := f.Names
		if f.All { // a name that came since counts too
			var err error
			names, s.subs[f.Dir], err = entries(f.Dir)
			if err == nil { // the folder is a name itself, also while empty
				s.files[f.Dir+"/"] = ""
			}
		}
		for _, n := range names {
			s.file(filepath.Join(f.Dir, n))
		}
	}
	return s
}

func (s seen) equal(o seen) bool { return maps.Equal(s.files, o.files) }

func (s seen) clone() seen { return seen{maps.Clone(s.files), maps.Clone(s.subs)} }

// update looks again at what the notices name, and at nothing else. relist
// says that the list of what is followed may be another now, all that the
// notices do not tell enough and everything has to be looked at.
func (s seen) update(folders []filewatch.Folder, said map[notice]bool) (relist, all bool) {
	for n := range said {
		i := slices.IndexFunc(folders, func(f filewatch.Folder) bool { return f.Dir == n.dir })
		if i < 0 {
			return true, true
		}
		f := folders[i]
		if n.name != "" {
			if s.named(f, n.name) {
				relist = true
			}
			continue
		}
		other, ok := s.whole(f)
		if !ok {
			return true, true
		}
		relist = relist || other
	}
	return relist, false
}

// named looks again at one name of a followed folder and tells whether the
// list of what is followed may be another now: a new name, one that went, a
// folder under a followed name or a link that may point elsewhere.
func (s seen) named(f filewatch.Folder, name string) (relist bool) {
	p := filepath.Join(f.Dir, name)
	listed := slices.Contains(f.Names, name)
	if f.All && !listed && strings.HasPrefix(name, ".") {
		return false
	}
	there, dir := s.file(p)
	_, link := filewatch.Target(p)
	return link || dir || f.All && there != listed
}

// whole looks again at a folder the system named as changed. ok is false when
// that tells too little: the folder is gone or cannot be read.
func (s seen) whole(f filewatch.Folder) (relist, ok bool) {
	if !f.All { // the folder is gone
		return false, false
	}
	names, subs, err := entries(f.Dir)
	if err != nil {
		return false, false
	}
	if subs != s.subs[f.Dir] {
		s.subs[f.Dir], relist = subs, true
	}
	have := make(map[string]bool, len(names))
	for _, name := range names {
		have[name] = true
	}
	for j, name := range f.Names {
		p := filepath.Join(f.Dir, name)
		switch {
		case !have[name]:
			delete(s.files, p)
			relist = true
		case j >= maxFiles: // no notice of its own: the folder's is all there is
			s.file(p)
		}
		delete(have, name)
	}
	for name := range have {
		s.file(filepath.Join(f.Dir, name))
		relist = true
	}
	return relist, true
}
