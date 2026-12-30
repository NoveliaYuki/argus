package usagesys

// A worker runs in a folder of its own below the work system's work folder. By
// folder each would count as a bot of its own, so the pages show them as one.

import (
	"path/filepath"
	"slices"
	"strings"
)

// The one row the workers are summed into. A bot may have the same name: the
// kind tells them apart.
const (
	kindWorkers = "workers"
	workersName = "Workers"
)

// crew is what a saved week is read with: the bots as they are known now and
// the work folder. The zero value knows neither.
type crew struct {
	known []Known
	work  workFolder
}

// workFolder is the work folder as a ledger name starts below it: as the home
// is configured and, where that differs, behind its links. Empty where no home
// is configured: then nothing is a worker. The name alone does not tell a folder
// beside it like "work-old" from "work/", so that counts as below it.
type workFolder []string

func newWorkFolder(home string) workFolder {
	if home == "" {
		return nil
	}
	abs, err := filepath.Abs(home)
	if err != nil {
		return nil
	}
	homes := []string{abs}
	if real, err := filepath.EvalSymlinks(abs); err == nil && real != abs {
		homes = append(homes, real)
	}
	var out workFolder
	for _, h := range homes {
		out = append(out, encodePath(filepath.Join(h, "work"))+"-")
	}
	return out
}

// holds tells whether a ledger name is that of a folder below the work folder.
// Such a name arrives in full, starting with "-": the ledger leaves off only
// the prefix of the bots' folder.
func (w workFolder) holds(raw string) bool {
	return slices.ContainsFunc(w, func(p string) bool { return strings.HasPrefix(raw, p) })
}

// spelled gives each bot the other names the ledger may give its folder: the run
// may have seen it behind the folder's links, or through those of the home.
func (w workFolder) spelled(known []Known) []Known {
	out := slices.Clone(known)
	for i, k := range out {
		if k.Folder == "" {
			continue
		}
		names := []string{encodePath(k.Folder)}
		if real, err := filepath.EvalSymlinks(k.Folder); err == nil && real != k.Folder {
			names = append(names, encodePath(real))
		}
		for _, name := range names {
			out[i].also = append(out[i].also, name)
			for _, p := range w {
				if rest, ok := strings.CutPrefix(name, p); ok {
					for _, other := range w {
						out[i].also = append(out[i].also, other+rest)
					}
				}
			}
		}
	}
	return out
}
