package config

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"
)

// RosterSchemaVersion is the roster format this program reads: a JSON file
// whose top level holds "schema_version": 1 and a list "bots". A team's
// tooling may write such a file next to the configuration; the program
// reads its bot list (and nothing else) each time it starts and whenever the
// file changes, and merges the bots the configuration does not list into
// the setup. The roster is only read: the program never writes it, and
// never writes the configuration with it.
const RosterSchemaVersion = 1

// RosterSetting is the configuration's `roster` section.
type RosterSetting struct {
	// File is the roster file, a full path. Empty: the file named
	// config.json in the configuration file's own folder, when that is not
	// the configuration file itself.
	File string `json:"file,omitempty"`
	// Enabled switches reading the roster on or off. Default on. It applies
	// at once on a reload.
	Enabled *bool `json:"enabled,omitempty"`
}

// RosterOn reports whether a roster file is looked for (roster.enabled).
func (c *Config) RosterOn() bool {
	return c.Roster.Enabled == nil || *c.Roster.Enabled
}

// DefaultRosterName is the file looked for beside a configuration file that
// has no roster.file.
const DefaultRosterName = "config.json"

// RosterPath is the roster file of a configuration read from configPath
// ("" when none is looked for: a built-in example, the roster switched off,
// or the default name being the configuration file itself). explicit is
// true when roster.file names it.
func RosterPath(c *Config, configPath string) (path string, explicit bool) {
	if configPath == "" || !c.RosterOn() {
		return "", false
	}
	if c.Roster.File != "" {
		return ExpandHome(c.Roster.File), true
	}
	p := filepath.Join(filepath.Dir(configPath), DefaultRosterName)
	if sameFile(p, configPath) {
		return "", false
	}
	return p, false
}

func sameFile(a, b string) bool {
	if filepath.Clean(a) == filepath.Clean(b) {
		return true
	}
	sa, err1 := os.Stat(a)
	sb, err2 := os.Stat(b)
	return err1 == nil && err2 == nil && os.SameFile(sa, sb)
}

// RosterInfo says what the roster added to a loaded configuration.
type RosterInfo struct {
	// Path of the roster file looked at, "" when none is.
	Path string
	// Added is how many bots the roster added.
	Added int
	// Note is a sentence about a problem with the roster ("" for none).
	Note string
}

// rosterBot is one bot of the roster file as far as the program reads it.
type rosterBot struct {
	id, name, parent, role, description, model, side, folder, group, project, part string
}

// rosterData is the bot list of a roster file.
type rosterData struct {
	bots []rosterBot
	// cut is how many bots past the limit were left out.
	cut int
}

// rosterLoad is the outcome of reading a roster file once.
type rosterLoad struct {
	data    *rosterData
	sum     [32]byte
	absent  bool  // there is no such file
	foreign bool  // a JSON file without schema_version: not a roster
	err     error // not readable, not JSON, or another schema version
}

func str1(m map[string]any, k string) string {
	s, _ := m[k].(string)
	return s
}

// loadRosterFile reads and decodes a roster file leniently: keys it does not
// know are ignored, a value of the wrong kind reads as left out.
func loadRosterFile(path string) rosterLoad {
	f, err := os.Open(path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return rosterLoad{absent: true}
		}
		return rosterLoad{err: errors.New("it cannot be opened")}
	}
	defer func() { _ = f.Close() }() // only read
	if st, err := f.Stat(); err != nil || st.IsDir() {
		return rosterLoad{err: errors.New("it is not a file")}
	}
	data, err := io.ReadAll(io.LimitReader(f, MaxFileSize+1))
	if err != nil {
		return rosterLoad{err: errors.New("it cannot be read")}
	}
	l := rosterLoad{sum: sha256.Sum256(data)}
	if len(data) > MaxFileSize {
		l.err = errors.New("it is larger than 1 MiB")
		return l
	}
	var raw map[string]any
	if err := json.Unmarshal(data, &raw); err != nil {
		l.err = errors.New("it is not a JSON object")
		return l
	}
	v, ok := raw["schema_version"]
	if !ok {
		l.foreign = true
		return l
	}
	if n, _ := v.(float64); n != RosterSchemaVersion {
		l.err = fmt.Errorf("its schema_version is not %d", RosterSchemaVersion)
		return l
	}
	rd := &rosterData{}
	list, _ := raw["bots"].([]any)
	for _, e := range list {
		m, ok := e.(map[string]any)
		if !ok {
			continue
		}
		if len(rd.bots) >= maxBots {
			rd.cut++
			continue
		}
		rd.bots = append(rd.bots, rosterBot{
			id: str1(m, "id"), name: str1(m, "name"), parent: str1(m, "parent"), role: str1(m, "role"),
			description: str1(m, "description"), model: str1(m, "model"), side: str1(m, "side"), folder: str1(m, "folder"),
			group: str1(m, "group"), project: str1(m, "project"), part: str1(m, "part"),
		})
	}
	l.data = rd
	return l
}

// oneLine makes roster text fit a setting of the configuration: one line of
// at most n characters, valid UTF-8.
func oneLine(s string, n int) string {
	if !utf8.ValidString(s) {
		s = strings.ToValidUTF8(s, "")
	}
	s = strings.Join(strings.Fields(strings.Map(func(r rune) rune {
		if r < ' ' || r == 0x7f {
			return ' '
		}
		return r
	}, s)), " ")
	return cutRunes(s, n)
}

func partFits(p Project, part string) bool {
	if len(p.Parts) == 0 {
		return part == ""
	}
	for _, x := range p.Parts {
		if x.Key == part {
			return true
		}
	}
	return false
}

func validRosterFolder(f string) bool {
	switch {
	case strings.ContainsAny(f, "\x00\n\r"):
		return false
	case isFullPath(f):
		return true
	}
	return !strings.ContainsAny(f, `/\`) && f != "." && f != ".."
}

// rosterWatch follows one roster file cheaply: size and modification time
// first, the content only when they change (and a hash so that a save
// without changes is nothing). The last good bot list stays in use when the
// file goes away or has a problem.
type rosterWatch struct {
	path     string
	explicit bool
	data     *rosterData
	note     string
	missing  bool
	size     int64
	mod      time.Time
	sum      [32]byte
}

// point follows another file (or none: ""); the same file is left as it is.
func (r *rosterWatch) point(path string, explicit bool) {
	if path == r.path && explicit == r.explicit {
		return
	}
	*r = rosterWatch{path: path, explicit: explicit, missing: true}
	if path != "" {
		r.check()
	}
}

// check looks at the file and reports whether the bot list or the note
// changed.
func (r *rosterWatch) check() bool {
	if r.path == "" {
		return false
	}
	st, err := os.Stat(r.path)
	if err != nil {
		return r.gone(err)
	}
	if !r.missing && st.Size() == r.size && st.ModTime().Equal(r.mod) {
		return false
	}
	r.missing = false
	r.size, r.mod = st.Size(), st.ModTime()
	l := loadRosterFile(r.path)
	if l.absent {
		r.missing = true
		return false
	}
	if l.sum == r.sum && l.sum != ([32]byte{}) {
		return false
	}
	r.sum = l.sum
	return r.take(l)
}

// gone takes in that the file cannot be looked at; the last good bots stay.
func (r *rosterWatch) gone(err error) bool {
	if !errors.Is(err, fs.ErrNotExist) {
		return false
	}
	if !r.missing {
		r.missing = true
		return false
	}
	if r.explicit && r.note == "" && r.data == nil {
		r.note = "the roster file " + r.path + " does not exist, so no roster bots are added"
		return true
	}
	return false
}

// take takes in a new content of the file.
func (r *rosterWatch) take(l rosterLoad) bool {
	switch {
	case l.err != nil || (l.foreign && r.explicit):
		prev := r.note
		r.note = r.problemNote(l.err)
		return r.note != prev
	case l.foreign:
		r.note = ""
		r.data = nil
		return true
	}
	r.note = ""
	r.data = l.data
	return true
}

// problemNote words a problem of the file (nil: it is no roster).
func (r *rosterWatch) problemNote(err error) string {
	why := "it is not a roster (it has no schema_version)"
	if err != nil {
		why = err.Error()
	}
	note := "the roster file " + r.path + " has a problem (" + why + "), so "
	if r.data != nil {
		return note + "the bots of its last good version stay"
	}
	return note + "its bots are left out"
}

// apply merges the roster into c.
func (r *rosterWatch) apply(c *Config) (*Config, RosterInfo) {
	m, info := applyRoster(c, r.data)
	info.Path = r.path
	if info.Note == "" {
		info.Note = r.note
	}
	return m, info
}

// WithRoster merges the roster file of the configuration c (read from
// configPath) into it: see RosterPath and applyRoster. A problem with the
// roster never fails the load; it is told in the returned info.
func WithRoster(c *Config, configPath string) (*Config, RosterInfo) {
	path, explicit := RosterPath(c, configPath)
	if path == "" {
		return c, RosterInfo{}
	}
	var r rosterWatch
	r.point(path, explicit)
	return r.apply(c)
}

// parentsFirst orders roster bots so that a bot comes after the roster bots
// it hangs under or belongs to (its parent and its group), keeping the
// roster's order otherwise. A loop is left in the roster's order.
func parentsFirst(in []rosterBot) []rosterBot {
	ids := map[string]bool{}
	for _, rb := range in {
		ids[strings.ToLower(rb.id)] = true
	}
	placed := map[string]bool{}
	waits := func(rb rosterBot) bool {
		for _, d := range []string{rb.parent, rb.group} {
			k := strings.ToLower(d)
			if d != "" && k != strings.ToLower(rb.id) && ids[k] && !placed[k] {
				return true
			}
		}
		return false
	}
	var out []rosterBot
	pending := in
	for len(pending) > 0 {
		var rest []rosterBot
		for _, rb := range pending {
			if waits(rb) {
				rest = append(rest, rb)
				continue
			}
			placed[strings.ToLower(rb.id)] = true
			out = append(out, rb)
		}
		if len(rest) == len(pending) {
			return append(out, rest...)
		}
		pending = rest
	}
	return out
}
