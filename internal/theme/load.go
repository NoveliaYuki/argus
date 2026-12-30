package theme

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"io/fs"
	"os"
	"reflect"
	"sort"
	"strings"

	"agentmonitor/internal/pics"
	"agentmonitor/themes"
)

// Built-in pack names.
const (
	BuiltinDefault = "default"
	BuiltinExample = "example"
)

// BuiltinNames lists the packs embedded in the program.
func BuiltinNames() []string { return []string{BuiltinDefault, BuiltinExample} }

// IsBuiltin reports whether name is a built-in pack.
func IsBuiltin(name string) bool { return oneOf(name, BuiltinNames()) }

// builtinPack, when set, loads the built-in pack a pack extends instead of
// LoadBuiltin (tests give it packs of their own, so they need not depend
// on the built-in art).
var builtinPack func(name string) (*Pack, error)

func loadBase(name string) (*Pack, error) {
	if builtinPack != nil {
		return builtinPack(name)
	}
	return LoadBuiltin(name)
}

// Pack is a loaded, checked theme pack, ready to serve.
type Pack struct {
	// Theme is the checked theme file.
	Theme *Theme
	// Builtin is the built-in pack's name, "" for a folder.
	Builtin string
	// Dir is the folder the pack was read from, "" for a built-in pack.
	Dir string
	// ID changes with any change of the pack's files.
	ID string
	// Drawings maps each drawing's file name to its checked markup (the
	// inside of its root <svg>).
	Drawings map[string]string
	// CSS is the checked stylesheet, written anew (empty without one); for
	// a pack that extends a built-in pack, the built-in pack's first.
	CSS []byte
	// Pics are the picture files of the pack's items, checked and stripped
	// of metadata, by the name a clip's sheet gives (a pack that extends a
	// built-in pack also holds its pictures under "@name/...").
	Pics map[string]*pics.File
	// Warnings are the problems that disabled an item without refusing the
	// pack (a bad picture file).
	Warnings Problems

	bundle  []byte
	checked map[string]*drawing // the drawings by name, with what they hold
}

// Bundle is the JSON the page receives at /theme/bundle.json: the theme
// file's fields as checked (same names), plus "id", "builtin",
// "stylesheet" (whether there is one) and "drawings".
func (p *Pack) Bundle() []byte { return p.bundle }

// HasSlimes reports whether the pack provides any slime design items
// (anything other than the empty "plain" placeholder) or any logo outfits.
func (p *Pack) HasSlimes() bool {
	if p == nil || p.Theme == nil {
		return false
	}
	for name := range p.Theme.Items {
		if name != "plain" {
			return true
		}
	}
	return p.Theme.Logo != nil && len(p.Theme.Logo.Outfits) > 0
}

// bundleJSON is the shape of Pack.Bundle.
type bundleJSON struct {
	ID           string            `json:"id"`
	Builtin      string            `json:"builtin"`
	Format       string            `json:"format"`
	Name         string            `json:"name"`
	Extends      string            `json:"extends,omitempty"`
	About        string            `json:"about"`
	Stylesheet   bool              `json:"stylesheet"`
	HasSlimes    bool              `json:"hasSlimes"`
	ProjectColor string            `json:"projectColor"`
	Items        map[string]*Item  `json:"items"`
	Aliases      map[string]string `json:"aliases"`
	Looks        *Looks            `json:"looks"`
	Logo         *Logo             `json:"logo"`
	Mascot       *Mascot           `json:"mascot,omitempty"`
	Drawings     map[string]string `json:"drawings"`
}

// LoadBuiltin loads a pack embedded in the program.
func LoadBuiltin(name string) (*Pack, error) {
	if !IsBuiltin(name) {
		return nil, Problems{{Message: fmt.Sprintf("there is no built-in theme called %q; choose one of: %s", name, strings.Join(BuiltinNames(), ", "))}}
	}
	sub, err := fs.Sub(themes.FS, name)
	if err != nil {
		return nil, Problems{{Message: fmt.Sprintf("the built-in theme %q cannot be opened: %v", name, err)}}
	}
	p, _, err := Load(sub, name, "")
	return p, err
}

// LoadDir loads the pack in a folder. The folder is opened with
// os.OpenRoot, so no name and no link can lead out of it. Besides the pack
// (nil on failure) it returns the files theme.json names, for a watcher.
func LoadDir(dir string) (*Pack, []string, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		msg := fmt.Sprintf("the theme folder %s cannot be opened (%s)", dir, plainFSError(err))
		if errors.Is(err, fs.ErrNotExist) {
			msg = fmt.Sprintf("there is no theme folder at %s", dir)
		}
		return nil, []string{FileName}, Problems{{Message: msg}}
	}
	defer func() { _ = root.Close() }() // only read from
	return Load(root.FS(), "", dir)
}

// Load loads and checks a pack from fsys, the one way every pack is read.
// builtin and dir only label the result. Only theme.json and the files it
// names are read. It returns the files theme.json names (theme.json
// first), also when the pack has problems, so a watcher knows what to
// look at.
func Load(fsys fs.FS, builtin, dir string) (*Pack, []string, error) {
	l := &loader{fsys: fsys, sum: sha256.New()}
	refs := []string{FileName}
	t, raw, ps := l.themeFile()
	if t == nil {
		return nil, refs, ps
	}
	d := newDraft(l, t, builtin != "")
	if t.Extends != "" {
		d.extend(raw, builtin)
	}
	d.c.validate(t)
	refs = append(refs, d.c.refs...)
	refs = append(refs, d.c.picRefs...)
	if ownSheet(t) {
		refs = append(refs, t.Stylesheet)
	}
	if n := len(refs); n > MaxFiles {
		d.ps = append(d.ps, Problem{Message: fmt.Sprintf("the pack names %d files; at most %d are allowed", n, MaxFiles)})
		return nil, refs, d.ps
	}
	drawings, markup := d.drawings()
	css := d.stylesheet()
	if len(d.ps) == 0 {
		crossCheck(t, drawings, d.c.add)
	}
	if len(d.ps) > 0 {
		return nil, refs, d.ps
	}
	// The pictures: a bad file disables only its item.
	served, warnings := l.loadPictures(t, d.c)

	fillDefaults(t)
	p := &Pack{
		Theme:    t,
		Builtin:  builtin,
		Dir:      dir,
		ID:       hex.EncodeToString(l.sum.Sum(nil)[:8]),
		Drawings: markup,
		CSS:      css,
		checked:  drawings,
		Pics:     served,
		Warnings: warnings,
	}
	if err := p.encodeBundle(d.base); err != nil {
		return nil, refs, Problems{{Message: "the pack cannot be encoded: " + err.Error()}}
	}
	return p, refs, nil
}

// themeFile reads and decodes theme.json; the theme is nil when it cannot
// be used.
func (l *loader) themeFile() (*Theme, map[string]any, Problems) {
	data, msg := l.read(FileName, MaxThemeFile)
	if msg != "" {
		if strings.HasSuffix(msg, "is not in the pack") {
			msg = "is missing; every pack needs a theme.json at its root"
		}
		return nil, nil, Problems{{File: FileName, Message: msg}}
	}
	l.hashFile(FileName, data)
	return parseTheme(data)
}

// ownSheet reports whether the theme names a stylesheet that may be read.
func ownSheet(t *Theme) bool {
	return t.Stylesheet != "" && checkFileName(t.Stylesheet, ".css") == ""
}

// draft is a pack being loaded: its theme, the built-in pack it extends and
// what is wrong with it.
type draft struct {
	l    *loader
	t    *Theme
	c    *checker
	base *Pack
	ps   Problems
}

func newDraft(l *loader, t *Theme, builtin bool) *draft {
	d := &draft{l: l, t: t, c: &checker{where: map[string]string{}, builtin: builtin}}
	d.c.add = func(where, msg string) {
		if len(d.ps) < maxProblems {
			d.ps = append(d.ps, Problem{File: FileName, Where: where, Message: msg})
		}
	}
	return d
}

// extend merges the built-in pack the theme extends into it.
func (d *draft) extend(raw map[string]any, builtin string) {
	name := d.t.Extends
	switch {
	case builtin != "":
		d.c.add("extends", "a built-in pack cannot extend another")
	case !IsBuiltin(name):
		d.c.add("extends", fmt.Sprintf("%q is not a built-in pack; choose one of: %s", short(name), strings.Join(BuiltinNames(), ", ")))
	default:
		base, err := loadBase(name)
		if err != nil {
			d.c.add("extends", fmt.Sprintf("the built-in pack %q cannot be used: %v", name, err))
			return
		}
		d.base = base
		d.c.inherited = mergeBase(d.t, raw, base)
		d.c.inheritedPics = inheritPics(base)
		fmt.Fprintf(d.l.sum, "extends\x00%s\x00%s\x00", base.Builtin, base.ID)
	}
}

// drawings reads and checks every drawing the theme names, in a fixed
// order, and adds the inherited ones it uses. It returns them and their
// markup.
func (d *draft) drawings() (map[string]*drawing, map[string]string) {
	names := append([]string(nil), d.c.refs...)
	sort.Strings(names)
	drawings := map[string]*drawing{}
	markup := map[string]string{}
	for _, name := range names {
		data, msg := d.l.read(name, MaxDrawing)
		if msg != "" {
			d.c.add(d.c.where[name], fmt.Sprintf("%q %s", name, msg))
			continue
		}
		d.l.hashFile(name, data)
		allowMascot := strings.HasPrefix(d.c.where[name], "mascot.")
		checked, ps := sanitizeSVGFor(name, data, allowMascot)
		if ps != nil {
			if len(d.ps) < maxProblems {
				d.ps = append(d.ps, ps...)
			}
			continue
		}
		drawings[name] = checked
		markup[name] = checked.Markup
	}
	for _, name := range d.c.used {
		drawings[name] = d.c.inherited[name]
		markup[name] = d.c.inherited[name].Markup
	}
	return drawings, markup
}

// stylesheet returns the CSS to serve: the built-in pack's, then the
// theme's own, checked.
func (d *draft) stylesheet() []byte {
	var css []byte
	if d.base != nil {
		css = append(css, d.base.CSS...)
	}
	if !ownSheet(d.t) {
		return css
	}
	name := d.t.Stylesheet
	data, msg := d.l.read(name, MaxStylesheet)
	if msg != "" {
		d.c.add("stylesheet", fmt.Sprintf("%q %s", name, msg))
		return css
	}
	d.l.hashFile(name, data)
	out, ps := sanitizeCSS(name, data)
	d.ps = append(d.ps, ps...)
	return append(css, out...)
}

// encodeBundle fills in the pack's bundle, and an empty stylesheet for a
// pack without one.
func (p *Pack) encodeBundle(base *Pack) error {
	if p.CSS == nil {
		p.CSS = []byte{}
	}
	t := p.Theme
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	err := enc.Encode(bundleJSON{
		ID: p.ID, Builtin: p.Builtin, Format: t.Format, Name: t.Name, Extends: t.Extends, About: t.About,
		Stylesheet:   t.Stylesheet != "" || (base != nil && base.Theme.Stylesheet != ""),
		HasSlimes:    p.HasSlimes(),
		ProjectColor: t.ProjectColor, Items: t.Items,
		Aliases: t.Aliases, Looks: t.Looks, Logo: t.Logo, Mascot: t.Mascot, Drawings: p.Drawings,
	})
	p.bundle = buf.Bytes()
	return err
}

// fillDefaults fills the fields the page always finds in the bundle.
func fillDefaults(t *Theme) {
	if t.ProjectColor == "" {
		t.ProjectColor = DefaultProjectColor
	}
	if t.Aliases == nil {
		t.Aliases = map[string]string{}
	}
	if t.Looks == nil {
		t.Looks = &Looks{}
	}
	if t.Looks.Roles == nil {
		t.Looks.Roles = []*Rule{}
	}
	if t.Looks.Markers == nil {
		t.Looks.Markers = []*Rule{}
	}
	if t.Looks.Emblems == nil {
		t.Looks.Emblems = []string{}
	}
}

// parseTheme decodes theme.json strictly. It also returns the decoded
// object, to tell a field left out from one set empty. On failure the
// theme is nil.
func parseTheme(data []byte) (*Theme, map[string]any, Problems) {
	fail := func(msg string) (*Theme, map[string]any, Problems) {
		return nil, nil, Problems{{File: FileName, Message: msg}}
	}
	data = bytes.TrimPrefix(data, bom)
	if len(bytes.TrimSpace(data)) == 0 {
		return fail("is empty")
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var raw any
	if err := dec.Decode(&raw); err != nil {
		var se *json.SyntaxError
		if errors.As(err, &se) {
			return nil, nil, Problems{{File: FileName, Line: lineAt(data, int(min(se.Offset, int64(len(data))))), Message: "this is not valid JSON (" + strings.TrimPrefix(se.Error(), "json: ") + "); check for a missing comma, quote or bracket"}}
		}
		if errors.Is(err, io.ErrUnexpectedEOF) {
			return fail("ends too early; a closing } or ] is probably missing")
		}
		return fail("this is not valid JSON: " + err.Error())
	}
	if _, err := dec.Token(); err != io.EOF {
		return fail("there is more text after the end of the theme; the file must hold exactly one JSON object")
	}
	var ps Problems
	obj, _ := raw.(map[string]any)
	_, extends := obj["extends"]
	checkShape(raw, reflect.TypeOf(Theme{}), "", func(where, msg string) {
		// A pack that extends a built-in pack may inherit its items and
		// its logo.
		if extends && msg == "is missing" && (where == "items" || where == "logo" || where == "logo.item") {
			return
		}
		if len(ps) < maxProblems {
			ps = append(ps, Problem{File: FileName, Where: where, Message: msg})
		}
	})
	if len(ps) > 0 {
		return nil, nil, ps
	}
	var t Theme
	if err := json.Unmarshal(data, &t); err != nil {
		return fail("cannot be read: " + strings.TrimPrefix(err.Error(), "json: "))
	}
	return &t, obj, nil
}

// loader reads the files of one pack, counting them against the limits
// and hashing them for the pack's id.
type loader struct {
	fsys  fs.FS
	total int64
	sum   hash.Hash
}

func (l *loader) hashFile(name string, data []byte) {
	fmt.Fprintf(l.sum, "%s\x00%d\x00", name, len(data))
	l.sum.Write(data)
}

// read reads one named file of the pack, or says in plain words why not.
func (l *loader) read(name string, limit int64) ([]byte, string) {
	st, err := fs.Stat(l.fsys, name)
	if err != nil {
		return nil, describeOpenError(err)
	}
	switch {
	case st.IsDir():
		return nil, "is a folder, not a file"
	case !st.Mode().IsRegular():
		return nil, "is not a plain file"
	case st.Size() > limit:
		return nil, fmt.Sprintf("is %d KiB; at most %d KiB are allowed", (st.Size()+1023)>>10, limit>>10)
	case l.total+st.Size() > MaxTotal:
		return nil, fmt.Sprintf("brings the pack's files above %d MiB in all", MaxTotal>>20)
	}
	f, err := l.fsys.Open(name)
	if err != nil {
		return nil, describeOpenError(err)
	}
	defer func() { _ = f.Close() }() // only read from
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return nil, "cannot be read (" + plainFSError(err) + ")"
	}
	if int64(len(data)) > limit {
		return nil, fmt.Sprintf("is larger than %d KiB", limit>>10)
	}
	if l.total+int64(len(data)) > MaxTotal {
		return nil, fmt.Sprintf("brings the pack's files above %d MiB in all", MaxTotal>>20)
	}
	l.total += int64(len(data))
	return data, ""
}

func describeOpenError(err error) string {
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return "is not in the pack"
	case strings.Contains(err.Error(), "escapes"):
		return "is a link that leads out of the pack's folder; links may only point inside it"
	case errors.Is(err, fs.ErrPermission):
		return "cannot be read (permission denied)"
	}
	return "cannot be read (" + plainFSError(err) + ")"
}

// plainFSError gives an error's reason without the path it names.
func plainFSError(err error) string {
	var pe *fs.PathError
	if errors.As(err, &pe) {
		return pe.Err.Error()
	}
	return err.Error()
}
