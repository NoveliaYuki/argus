package orca

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"agentmonitor/internal/model"
	"agentmonitor/internal/redact"
)

// The only files this source ever looks at in a bot's folder.
const (
	fileBot          = "bot.json"
	fileDigest       = "digest.md"
	fileTasks        = "tasks.md"
	fileBugs         = "bugs.md"
	fileInstructions = "SOUL.md"
)

// readable are the files whose content may be read. tasks.md, bugs.md and
// SOUL.md are only ever looked at with a stat (size and time).
var readable = map[string]bool{fileBot: true, fileDigest: true}

// statable are the files whose size and time may be looked at.
var statable = map[string]bool{fileBot: true, fileDigest: true, fileTasks: true, fileBugs: true, fileInstructions: true}

// Limits for reading.
const (
	maxBotJSON   = 64 << 10  // bytes
	maxAppend    = 256 << 10 // bytes of new work notes read at once
	maxTail      = 32 << 10  // bytes read from the end of digest.md at the first look
	maxNotes     = 3
	maxDeletions = 5  // per reading and bot
	maxNewNotes  = 20 // note happenings per reading and bot
)

// statFile looks at one allowed file. It refuses other names, names that
// look like secrets, and anything that is not a regular file (links
// included).
func statFile(dir, name string) (os.FileInfo, error) {
	if !statable[name] || redact.IsSecretFile(name) {
		return nil, fmt.Errorf("refused to look at %q", name)
	}
	fi, err := os.Lstat(filepath.Join(dir, name))
	if err != nil {
		return nil, err
	}
	if !fi.Mode().IsRegular() {
		return nil, fmt.Errorf("%s is not a regular file", name)
	}
	return fi, nil
}

// openFile opens one of the readable files. Every read in this package goes
// through here.
func openFile(dir, name string) (*os.File, os.FileInfo, error) {
	if !readable[name] || redact.IsSecretFile(name) {
		return nil, nil, fmt.Errorf("refused to open %q", name)
	}
	fi, err := statFile(dir, name)
	if err != nil {
		return nil, nil, err
	}
	f, err := os.Open(filepath.Join(dir, name))
	if err != nil {
		return nil, nil, err
	}
	return f, fi, nil
}

// stamp is a cheap fingerprint of a file.
type stamp struct {
	exists bool
	size   int64
	mod    time.Time
}

func stampOf(dir, name string) stamp {
	fi, err := statFile(dir, name)
	if err != nil {
		return stamp{}
	}
	return stamp{exists: true, size: fi.Size(), mod: fi.ModTime()}
}

func (a stamp) same(b stamp) bool {
	return a.exists == b.exists && a.size == b.size && a.mod.Equal(b.mod)
}

// identity is what a bot's bot.json says.
type identity struct {
	Name string
	ID   string
}

// readBotJSON reads a bot's bot.json (name and id only).
func readBotJSON(dir string) (identity, stamp, error) {
	f, fi, err := openFile(dir, fileBot)
	if err != nil {
		return identity{}, stamp{}, err
	}
	defer func() { _ = f.Close() }() // only read
	st := stamp{exists: true, size: fi.Size(), mod: fi.ModTime()}
	data, err := io.ReadAll(io.LimitReader(f, maxBotJSON+1))
	if err != nil {
		return identity{}, st, err
	}
	if len(data) > maxBotJSON {
		return identity{}, st, errors.New("bot.json is too large")
	}
	var v struct {
		Name string `json:"name"`
		ID   string `json:"id"`
	}
	if err := json.Unmarshal(data, &v); err != nil {
		return identity{}, st, fmt.Errorf("bot.json: %w", err)
	}
	return identity{Name: strings.TrimSpace(v.Name), ID: strings.TrimSpace(v.ID)}, st, nil
}

// folderWatch follows one bot's folder between readings.
type folderWatch struct {
	dir string

	ident   identity
	identSt stamp

	primed bool
	seeded bool // the first look at digest.md is done
	digest stamp
	offset int64 // digest.md bytes consumed (always at a line start)
	notes  []string
	open   bool // the newest entry has only a date as heading and no body line yet

	tasks, bugs, soul stamp
}

// botIdentity returns the bot.json identity, re-reading it only when the
// file changed.
func (w *folderWatch) botIdentity() (identity, bool) {
	st := stampOf(w.dir, fileBot)
	if !st.exists {
		w.ident, w.identSt = identity{}, stamp{}
		return identity{}, false
	}
	if st.same(w.identSt) {
		return w.ident, w.ident.Name != "" || w.ident.ID != ""
	}
	id, rst, err := readBotJSON(w.dir)
	if err != nil {
		w.ident, w.identSt = identity{}, stamp{}
		return identity{}, false
	}
	w.ident, w.identSt = id, rst
	return id, id.Name != "" || id.ID != ""
}

// scan looks at the folder and returns what happened since the previous
// scan. The first scan only takes a baseline.
func (w *folderWatch) scan(bot string) []model.Happening {
	var out []model.Happening
	changed := func(prev *stamp, name, kind string) {
		cur := stampOf(w.dir, name)
		if w.primed && cur.exists && !cur.same(*prev) {
			out = append(out, model.Happening{Time: cur.mod.UTC(), Bot: bot, Kind: kind})
		}
		*prev = cur
	}
	changed(&w.tasks, fileTasks, model.HappenTasks)
	changed(&w.bugs, fileBugs, model.HappenBugs)
	changed(&w.soul, fileInstructions, model.HappenInstructions)
	out = append(out, w.scanDigest(bot)...)
	w.primed = true
	return out
}

// pending reports, from sizes and times only, whether the next scan would
// find something new: a changed task list, bug list, instructions or work
// notes. It reads nothing and changes nothing.
func (w *folderWatch) pending() bool {
	if !w.primed {
		return false
	}
	for _, f := range [...]struct {
		st   stamp
		name string
	}{{w.tasks, fileTasks}, {w.bugs, fileBugs}, {w.soul, fileInstructions}, {w.digest, fileDigest}} {
		if !stampOf(w.dir, f.name).same(f.st) {
			return true
		}
	}
	return false
}

// scanDigest reads only the bytes appended to digest.md since the previous
// scan, and only up to the last complete line. The first look (and the look
// after the file shrank or was rewritten in place) reads only the tail of
// the file to fill the latest notes, without reporting anything.
func (w *folderWatch) scanDigest(bot string) []model.Happening {
	cur := stampOf(w.dir, fileDigest)
	prev := w.digest
	w.digest = cur
	if !w.appended(cur, prev) {
		return nil
	}
	chunk, next, cut, err := readLines(w.dir, w.offset, cur.size, maxAppend)
	if err != nil {
		w.digest = prev // try again next time
		return nil
	}
	w.offset = next
	if len(chunk) == 0 {
		return nil
	}
	entries, cont := parseEntries(string(chunk))
	if !cut && len(cont) > 0 && w.open {
		// The body of an entry headed only by a date: its first line is
		// the note.
		if line := firstBodyLine(cont); line != "" {
			w.pushText(line)
		}
	}
	return w.report(noted{when: cur.mod.UTC(), bot: bot}, entries, cont)
}

// appended moves the watch on from prev to cur and reports whether there
// are new bytes to read.
func (w *folderWatch) appended(cur, prev stamp) bool {
	switch {
	case !cur.exists:
		w.offset, w.notes, w.open = 0, nil, false
		w.seeded = true
		return false
	case !w.seeded || cur.size < w.offset || rewritten(prev, cur):
		// First sight, or a file that shrank or was rewritten in place.
		w.reseed(cur, prev)
		return false
	case !prev.exists:
		// The file appeared after the first look: all of it is new.
		w.offset, w.notes, w.open = 0, nil, false
	}
	// Nothing new (a line still being written is read again only once the
	// file changes).
	return cur.size != w.offset && !cur.same(prev)
}

// rewritten: the file that was there shrank, or changed without growing.
func rewritten(prev, cur stamp) bool {
	return prev.exists && (cur.size < prev.size || (cur.size == prev.size && !cur.mod.Equal(prev.mod)))
}

// reseed takes a first look again.
func (w *folderWatch) reseed(cur, prev stamp) {
	switch {
	case w.seed(cur):
	case w.seeded:
		w.offset, w.notes, w.open = cur.size, nil, false
	default:
		w.digest = prev // try the first look again next time
	}
}

// noted collects the happenings of one reading of a bot's work notes.
type noted struct {
	when      time.Time
	bot       string
	out       []model.Happening
	deletions int
}

// deleted reports what a line says was deleted, at most maxDeletions in a
// reading.
func (n *noted) deleted(line string) {
	for _, name := range deletedNames(line) {
		if n.deletions < maxDeletions {
			n.out = append(n.out, model.Happening{Time: n.when, Bot: n.bot, Kind: model.HappenDeleted, Name: name})
			n.deletions++
		}
	}
}

// report keeps the new entries as notes and returns what happened: cont are
// the lines that continue an earlier entry.
func (w *folderWatch) report(n noted, entries []entry, cont []string) []model.Happening {
	for _, line := range cont {
		n.deleted(line)
	}
	for i, e := range entries {
		if i < maxNewNotes {
			n.out = append(n.out, model.Happening{Time: n.when, Bot: n.bot, Kind: model.HappenNote})
		}
		w.pushNote(e)
		n.deleted(e.heading)
		for _, line := range e.body {
			n.deleted(line)
		}
	}
	return n.out
}

// seed takes the first look at digest.md: it reads at most maxTail bytes
// from the end, takes the newest entries found there as the latest notes
// (an entry whose heading lies before the tail is left out) and continues
// after the last complete line. Nothing is reported: these notes were
// written before the monitor looked. It returns false when the file could
// not be read.
func (w *folderWatch) seed(cur stamp) bool {
	chunk, next, _, err := readLines(w.dir, 0, cur.size, maxTail)
	if err != nil {
		return false
	}
	w.offset, w.notes, w.open = next, nil, false
	w.seeded = true
	entries, _ := parseEntries(string(chunk))
	for _, e := range entries {
		w.pushNote(e)
	}
	return true
}

// pushNote makes an entry the newest note. An entry headed only by a date
// whose body has not arrived yet stays open until its first body line does.
func (w *folderWatch) pushNote(e entry) {
	n := excerpt(e.heading, firstBodyLine(e.body))
	if n == "" {
		w.open = true
		return
	}
	w.pushText(n)
}

func (w *folderWatch) pushText(n string) {
	w.notes = append([]string{n}, w.notes...)
	if len(w.notes) > maxNotes {
		w.notes = w.notes[:maxNotes]
	}
	w.open = false
}

// readLines reads the complete lines of digest.md between from (a line
// start) and size, at most limit bytes from the end. When more is there,
// the beginning is skipped up to the next line start and cut is true. next
// is where the following read continues: after the last complete line, so a
// line still being written is read once it is complete. A window without
// any line start is skipped entirely.
func readLines(dir string, from, size, limit int64) (chunk []byte, next int64, cut bool, err error) {
	if size <= from {
		return nil, from, false, nil
	}
	start := from
	if size-from > limit+1 {
		// Read one byte before the window to see whether it starts a line
		// (from itself always does, so one byte more than limit is read
		// without cutting).
		start, cut = size-limit-1, true
	}
	chunk, err = readRange(dir, start, size-start)
	if err != nil {
		return nil, from, cut, err
	}
	if cut {
		i := bytes.IndexByte(chunk, '\n')
		if i < 0 {
			return nil, size, cut, nil
		}
		start += int64(i + 1)
		chunk = chunk[i+1:]
	}
	end := bytes.LastIndexByte(chunk, '\n')
	if end < 0 {
		// No complete line yet; read it next time.
		return nil, start, cut, nil
	}
	return chunk[:end+1], start + int64(end+1), cut, nil
}

// readRange reads n bytes of digest.md from off.
func readRange(dir string, off, n int64) ([]byte, error) {
	f, _, err := openFile(dir, fileDigest)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }() // only read
	if _, err := f.Seek(off, io.SeekStart); err != nil {
		return nil, err
	}
	buf := make([]byte, n)
	m, err := io.ReadFull(f, buf)
	if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) && !errors.Is(err, io.EOF) {
		return nil, err
	}
	return buf[:m], nil
}

// entry is one work note: a "## " heading and the lines under it.
type entry struct {
	heading string
	body    []string
}

// parseEntries splits text into lines that continue an earlier entry and
// new entries (each starting with a "## " heading line).
func parseEntries(s string) (entries []entry, cont []string) {
	for _, line := range strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n") {
		if strings.HasPrefix(line, "## ") {
			entries = append(entries, entry{heading: strings.TrimSpace(line[3:])})
			continue
		}
		if len(entries) == 0 {
			cont = append(cont, line)
			continue
		}
		e := &entries[len(entries)-1]
		e.body = append(e.body, line)
	}
	return entries, cont
}

var (
	// datePrefixRe matches a leading date or time in a heading.
	datePrefixRe = regexp.MustCompile(`^[\[(]?\d{4}-\d{2}-\d{2}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)?[\])]?\s*(?:[-–—:·|]\s*)?|^[\[(]?\d{1,2}:\d{2}[\])]?\s*(?:[-–—:·|]\s*)?`)
	listMarkRe   = regexp.MustCompile(`^(?:[-*+]|\d+[.)])\s+`)
)

// firstBodyLine returns the first meaningful line of a note body.
func firstBodyLine(lines []string) string {
	for _, l := range lines {
		l = strings.TrimSpace(l)
		if l == "" || strings.HasPrefix(l, "#") || strings.HasPrefix(l, "```") || strings.Trim(l, "-*_= ") == "" {
			continue
		}
		return strings.TrimSpace(listMarkRe.ReplaceAllString(l, ""))
	}
	return ""
}

// excerpt makes a bot's short note: the heading
// without a leading date, or the first body line when the heading is only a
// date.
func excerpt(heading, body string) string {
	h := strings.TrimSpace(datePrefixRe.ReplaceAllString(strings.TrimSpace(heading), ""))
	if h != "" {
		return h
	}
	return body
}

var (
	// deletedRe finds "deleted X" / "removed X" in a note. X is a quoted
	// name, or a bare word that looks like an identifier.
	deletedRe   = regexp.MustCompile("(?i)\\b(?:deleted|removed)\\s+(?:the\\s+)?(?:(?:old|stale|unused|merged|empty|obsolete|leftover)\\s+)*(?:(?:branch|branches|file|files|folder|directory|worktree|workspace|tag|draft|container|image|tab|note|entry|job|automation)\\s+)?(?:`([^`\\n]{1,120})`|\"([^\"\\n]{1,120})\"|'([^'\\n]{1,120})'|([A-Za-z0-9/~.\\\\][A-Za-z0-9._/\\\\-]{0,120}))")
	identLikeRe = regexp.MustCompile(`[0-9._/\\-]`)
)

// deletedNames returns what a note line says was deleted or removed: only
// the last path element of each name, never a path.
func deletedNames(line string) []string {
	var out []string
	for _, m := range deletedRe.FindAllStringSubmatch(line, -1) {
		name := ""
		switch {
		case m[1] != "":
			name = m[1]
		case m[2] != "":
			name = m[2]
		case m[3] != "":
			name = m[3]
		default:
			// Bare words only when they look like a name (my-branch,
			// notes.txt), never plain words ("removed it.").
			if bare := strings.TrimRight(m[4], `.,;:`); identLikeRe.MatchString(bare) {
				name = bare
			}
		}
		name = strings.TrimSpace(name)
		name = strings.TrimRight(name, `/\.,;:`)
		if i := strings.LastIndexAny(name, `/\`); i >= 0 {
			name = name[i+1:]
		}
		if name == "" || name == "." || name == ".." {
			continue
		}
		out = append(out, name)
	}
	return out
}
