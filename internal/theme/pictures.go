package theme

import (
	"fmt"
	"path"
	"sort"
	"strings"

	"agentmonitor/internal/pics"
)

// Picture items: a part of an item may be pictures (sprite
// sheets of clips) instead of a drawing. The fields of the part are checked
// with the theme file like everything else (a mistake there refuses the
// pack); the picture files are checked when the pack is loaded, and a bad
// file disables only the item that uses it, with its reason in
// Pack.Warnings (agent-monitor check prints them) and in the item's
// "disabled" field.

// picName checks the name of a picture sheet: a relative path ending in
// .png or .webp, or a picture of the built-in pack this one extends.
func (c *checker) picName(name string) string {
	if strings.HasPrefix(name, "@") {
		if _, ok := c.inheritedPics[name]; !ok {
			return "is not a picture of the built-in pack this one extends"
		}
		return ""
	}
	ext := path.Ext(name)
	if ext != ".webp" {
		ext = ".png"
	}
	return checkFileName(name, ext)
}

// pictures checks a part's pictures and notes the sheets it names.
func (c *checker) pictures(where string, s *pics.Set, flight bool) {
	if c.picWhere == nil {
		c.picWhere = map[string]string{}
	}
	s.Check(where, flight, func(name string) string {
		msg := c.picName(name)
		if msg == "" {
			if _, seen := c.picWhere[name]; !seen {
				c.picWhere[name] = where
				c.picRefs = append(c.picRefs, name)
			}
		}
		return msg
	}, c.add)
}

// inheritPics names a built-in pack's pictures the way a pack that extends
// it does ("@example/pics/x.png").
func inheritPics(base *Pack) map[string]*pics.File {
	out := make(map[string]*pics.File, len(base.Pics))
	prefix := inheritPrefix(base.Builtin)
	for name, f := range base.Pics {
		if !strings.HasPrefix(name, "@") {
			out[prefix+name] = f
		}
	}
	return out
}

// pictureTypes is what a picture file holds by the ending of its name.
var pictureTypes = map[string]string{".png": "image/png", ".webp": "image/webp"}

// loadPictures reads and checks every picture file the pack names, and
// disables each item whose pictures are bad. It returns the files to serve
// (those of the items that stay) and what disabled the others.
func (l *loader) loadPictures(t *Theme, c *checker) (map[string]*pics.File, Problems) {
	served := map[string]*pics.File{}
	if len(c.picRefs) == 0 {
		return served, nil
	}
	files, bad := l.readPictures(c)
	var warnings Problems
	for _, name := range sortedNames(t.Items) {
		it := t.Items[name]
		reasons := pictureFaults(name, it, files, bad)
		if len(reasons) == 0 {
			serve(served, it, files)
			continue
		}
		it.Disabled = "a picture file is bad (" + reasons[0].Message + "); the item is not drawn"
		for _, r := range reasons {
			r.Message += "; the item " + name + " is not drawn"
			warnings = append(warnings, r)
		}
	}
	return served, warnings
}

// readPictures reads the sheets the pack names, in a fixed order. It returns
// the good ones and why each of the others is bad.
func (l *loader) readPictures(c *checker) (files map[string]*pics.File, bad map[string]string) {
	files, bad = map[string]*pics.File{}, map[string]string{}
	names := append([]string(nil), c.picRefs...)
	sort.Strings(names)
	// The pictures have a budget of their own.
	saved := l.total
	l.total = 0
	defer func() { l.total = saved }()
	for _, name := range names {
		if strings.HasPrefix(name, "@") {
			files[name] = c.inheritedPics[name]
			continue
		}
		f, msg := l.readPicture(name)
		if msg != "" {
			bad[name] = msg
			continue
		}
		files[name] = f
	}
	return files, bad
}

// readPicture reads one sheet and checks that it is what its name says.
func (l *loader) readPicture(name string) (*pics.File, string) {
	data, msg := l.read(name, pics.MaxBytes)
	if msg != "" {
		return nil, msg
	}
	l.hashFile(name, data)
	f, err := pics.Inspect(data)
	if err != nil {
		return nil, err.Error()
	}
	if pictureTypes[path.Ext(name)] != f.Type {
		return nil, "is named " + path.Ext(name) + " but holds a " + strings.ToUpper(strings.TrimPrefix(f.Type, "image/")) + " picture; name it after what it is"
	}
	return f, ""
}

// pictureFaults lists what is wrong with the sheets of an item's clips.
func pictureFaults(name string, it *Item, files map[string]*pics.File, bad map[string]string) []Problem {
	var faults []Problem
	for i, p := range it.Parts {
		if p == nil || p.Pictures == nil {
			continue
		}
		set := p.Pictures
		for _, cn := range set.ClipNames() {
			cl := set.Clips[cn]
			msg := bad[cl.Sheet]
			if f := files[cl.Sheet]; msg == "" && f != nil {
				msg = sizeFault(set, cl, f)
			}
			if msg != "" {
				where := fmt.Sprintf("items.%s.parts[%d].pictures.clips.%s.sheet", name, i, cn)
				faults = append(faults, Problem{File: cl.Sheet, Where: where, Message: msg})
			}
		}
	}
	return faults
}

// sizeFault says why a sheet does not have the size its frames make.
func sizeFault(set *pics.Set, cl *pics.Clip, f *pics.File) string {
	w, h := cl.SheetSize(set.Frame)
	if f.Width == w && f.Height == h {
		return ""
	}
	return fmt.Sprintf("is %dx%d pixels, but %d frames of %dx%d in rows of %d make a sheet of %dx%d", f.Width, f.Height, cl.Frames, set.Frame[0], set.Frame[1], cl.ColCount(), w, h)
}

// serve adds the sheets of an item to what is served.
func serve(served map[string]*pics.File, it *Item, files map[string]*pics.File) {
	for _, p := range it.Parts {
		if p != nil && p.Pictures != nil {
			for _, s := range p.Pictures.Sheets() {
				served[s] = files[s]
			}
		}
	}
}
