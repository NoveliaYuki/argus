package filewatch

import (
	"os"
	"path/filepath"
)

// Target gives the file a link stands for, also while that file is not there;
// ok is false when path is no link.
func Target(path string) (target string, ok bool) {
	st, err := os.Lstat(path)
	if err != nil || st.Mode()&os.ModeSymlink == 0 {
		return "", false
	}
	if real, err := filepath.EvalSymlinks(path); err == nil {
		return real, true
	}
	to, err := os.Readlink(path)
	if err != nil {
		return "", false
	}
	if !filepath.IsAbs(to) {
		to = filepath.Join(filepath.Dir(path), to)
	}
	return to, true
}

// Linked adds to folders the targets of the names that are links: a write to a
// target does not touch the link's folder.
func Linked(folders []Folder) []Folder {
	out := append([]Folder(nil), folders...)
	at := map[string]int{}
	for i, f := range out {
		at[f.Dir] = i
	}
	for _, f := range folders {
		for _, n := range f.Names {
			to, ok := Target(filepath.Join(f.Dir, n))
			if !ok {
				continue
			}
			dir, name := filepath.Dir(to), filepath.Base(to)
			i, had := at[dir]
			if !had {
				i = len(out)
				at[dir] = i
				out = append(out, Folder{Dir: dir})
			}
			out[i].Names = append(append([]string(nil), out[i].Names...), name)
		}
	}
	return out
}
