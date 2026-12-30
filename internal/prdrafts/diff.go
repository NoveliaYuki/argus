package prdrafts

import (
	"strconv"
	"strings"
	"unicode/utf8"

	"agentmonitor/internal/redact"
)

// Limits of the Files-changed view. Counts (additions, deletions) cover the
// whole diff; only the lines shown are capped.
const (
	MaxDiffFiles     = 1000
	MaxDiffLines     = 20000 // lines shown over all files
	MaxDiffLineRunes = 2000  // longer lines are cut with "…"
)

// Diff is a parsed unified diff, ready for the page. All text is redacted.
type Diff struct {
	Files     []DiffFile `json:"files"`
	Additions int        `json:"additions"`
	Deletions int        `json:"deletions"`
	// Truncated: some files or lines are not shown (see the limits).
	Truncated bool `json:"truncated"`
	// MoreFiles counts files beyond MaxDiffFiles.
	MoreFiles int `json:"moreFiles"`
}

// DiffFile is one file of a diff.
type DiffFile struct {
	Path    string `json:"path"`
	OldPath string `json:"oldPath"` // set when renamed or copied
	// Status: "added", "deleted", "renamed", "copied" or "modified".
	Status    string     `json:"status"`
	Binary    bool       `json:"binary"`
	Mode      string     `json:"mode"` // "100644 → 100755" when only the mode changed
	Additions int        `json:"additions"`
	Deletions int        `json:"deletions"`
	Hunks     []DiffHunk `json:"hunks"`
	Truncated bool       `json:"truncated"`
	// Secret: the file's name looks like it holds secrets, so its lines
	// are not shown (diffs read from a clone, see git.go).
	Secret bool `json:"secret,omitempty"`
}

// DiffHunk is one "@@ -a,b +c,d @@" block.
type DiffHunk struct {
	Header string     `json:"header"`
	Lines  []DiffLine `json:"lines"`
}

// DiffLine is one line of a hunk. Kind is " " (context), "+" (added), "-"
// (removed) or "\\" (a note such as "No newline at end of file"). Old and
// New are line numbers (0 when the line has none on that side).
type DiffLine struct {
	Kind string `json:"kind"`
	Old  int    `json:"old"`
	New  int    `json:"new"`
	Text string `json:"text"`
}

type diffParser struct {
	d       Diff
	cur     *DiffFile
	shown   int
	skipBin bool // inside a "GIT binary patch" block
}

// ParseDiff parses a unified diff (as written by git diff, with or without
// "diff --git" headers). It never fails: lines it does not understand are
// skipped, and a hunk cut short ends where its lines end.
func ParseDiff(src string) Diff {
	p := &diffParser{}
	if !utf8.ValidString(src) {
		src = strings.ToValidUTF8(src, "�")
	}
	lines := strings.Split(src, "\n")
	if n := len(lines); n > 0 && lines[n-1] == "" {
		lines = lines[:n-1]
	}
	for i := range lines {
		lines[i] = strings.TrimSuffix(lines[i], "\r")
	}
	for i := 0; i < len(lines); {
		i = p.line(lines, i)
	}
	p.finish()
	if p.d.Files == nil {
		p.d.Files = []DiffFile{}
	}
	return p.d
}

func (p *diffParser) finish() {
	if p.cur == nil {
		return
	}
	f := p.cur
	p.cur = nil
	if f.Path == "" {
		f.Path = f.OldPath
	}
	if f.Status == "" {
		f.Status = "modified"
	}
	if f.Status != "renamed" && f.Status != "copied" {
		f.OldPath = ""
	}
	f.Path = redact.String(f.Path)
	f.OldPath = redact.String(f.OldPath)
	if f.Hunks == nil {
		f.Hunks = []DiffHunk{}
	}
	p.d.Additions += f.Additions
	p.d.Deletions += f.Deletions
	if len(p.d.Files) >= MaxDiffFiles {
		p.d.MoreFiles++
		p.d.Truncated = true
		return
	}
	p.d.Files = append(p.d.Files, *f)
}

func (p *diffParser) start(path, old string) {
	p.finish()
	p.cur = &DiffFile{Path: path, OldPath: old}
	p.skipBin = false
}

// line handles the line at i and returns the index of the next one.
func (p *diffParser) line(lines []string, i int) int {
	l := lines[i]
	switch {
	case strings.HasPrefix(l, "diff --git "):
		a, b := gitHeaderPaths(l[len("diff --git "):])
		p.start(b, a)
		return i + 1
	case p.skipBin:
		return i + 1
	case strings.HasPrefix(l, "--- ") && i+1 < len(lines) && strings.HasPrefix(lines[i+1], "+++ "):
		p.fileNames(headerPath(l[4:]), headerPath(lines[i+1][4:]))
		return i + 2
	case strings.HasPrefix(l, "@@ "):
		if p.cur == nil {
			p.start("", "")
		}
		return p.hunk(lines, i)
	}
	if p.cur != nil { // else text before the first file (a commit message, ...)
		p.extendedHeader(l)
	}
	return i + 1
}

// fileNames takes the paths of a "---" and "+++" pair, "" for /dev/null. A
// pair after hunks starts the next file: the diff has no "diff --git" lines.
func (p *diffParser) fileNames(old, nw string) {
	if p.cur == nil || len(p.cur.Hunks) > 0 {
		p.start("", "")
	}
	f := p.cur
	switch {
	case old == "" && nw != "":
		f.Status = "added"
	case nw == "" && old != "":
		f.Status = "deleted"
	}
	if nw != "" {
		f.Path = nw
	}
	if old != "" && f.OldPath == "" {
		f.OldPath = old
	}
	if f.Path == "" {
		f.Path = old
	}
}

// extendedHeader reads one of git's lines about the current file.
func (p *diffParser) extendedHeader(l string) {
	f := p.cur
	switch {
	case strings.HasPrefix(l, "new file mode "):
		f.Status = "added"
	case strings.HasPrefix(l, "deleted file mode "):
		f.Status = "deleted"
	case strings.HasPrefix(l, "rename from "):
		f.Status, f.OldPath = "renamed", unquote(l[len("rename from "):])
	case strings.HasPrefix(l, "rename to "):
		f.Status, f.Path = "renamed", unquote(l[len("rename to "):])
	case strings.HasPrefix(l, "copy from "):
		f.Status, f.OldPath = "copied", unquote(l[len("copy from "):])
	case strings.HasPrefix(l, "copy to "):
		f.Status, f.Path = "copied", unquote(l[len("copy to "):])
	case strings.HasPrefix(l, "old mode "):
		f.Mode = strings.TrimSpace(l[len("old mode "):])
	case strings.HasPrefix(l, "new mode "):
		f.Mode = strings.TrimSpace(f.Mode + " → " + strings.TrimSpace(l[len("new mode "):]))
	case strings.HasPrefix(l, "Binary files ") && strings.HasSuffix(l, " differ"):
		f.Binary = true
	case l == "GIT binary patch":
		f.Binary = true
		p.skipBin = true
	}
}

// hunkReader reads the body of one hunk: the next line numbers of both sides
// and how many lines each still has, by the header.
type hunkReader struct {
	p                  *diffParser
	h                  DiffHunk
	oldN, newN         int
	oldCount, newCount int
}

// hunk reads one hunk starting at its "@@" line. Its body is taken by the
// counts in the header, so a removed line that starts with "-- " is never
// mistaken for a file header.
func (p *diffParser) hunk(lines []string, i int) int {
	oldStart, oldCount, newStart, newCount, ok := parseHunkHeader(lines[i])
	if !ok {
		return i + 1
	}
	r := &hunkReader{p: p, oldN: oldStart, newN: newStart, oldCount: oldCount, newCount: newCount}
	r.h = DiffHunk{Header: redact.String(cutRunes(lines[i], MaxDiffLineRunes)), Lines: []DiffLine{}}
	show := p.shown < MaxDiffLines
	if show {
		p.shown++ // the header row
	}
	i = r.body(lines, i+1)
	if show || len(r.h.Lines) > 0 {
		p.cur.Hunks = append(p.cur.Hunks, r.h)
	} else {
		p.cur.Truncated = true
		p.d.Truncated = true
	}
	return i
}

// body reads the hunk's lines from i and returns the line after them. A line
// that does not fit the counts cuts the hunk short.
func (r *hunkReader) body(lines []string, i int) int {
	for i < len(lines) && (r.oldCount > 0 || r.newCount > 0) {
		if !r.line(lines[i]) {
			return i
		}
		i++
	}
	// "\ No newline at end of file" after the last line.
	for i < len(lines) && strings.HasPrefix(lines[i], "\\") {
		r.add("\\", 0, 0, strings.TrimSpace(lines[i][1:]))
		i++
	}
	return i
}

// line takes one line of the body; false when the hunk has no room for it.
func (r *hunkReader) line(l string) bool {
	switch {
	case l == "" || l[0] == ' ':
		return r.context(l)
	case l[0] == '-':
		return r.removed(l[1:])
	case l[0] == '+':
		return r.added(l[1:])
	case l[0] == '\\':
		r.add("\\", 0, 0, strings.TrimSpace(l[1:]))
		return true
	}
	return false
}

// context takes an unchanged line, which must exist on both sides.
func (r *hunkReader) context(l string) bool {
	if r.oldCount == 0 || r.newCount == 0 {
		return false
	}
	text := ""
	if l != "" {
		text = l[1:]
	}
	r.add(" ", r.oldN, r.newN, text)
	r.oldN++
	r.newN++
	r.oldCount--
	r.newCount--
	return true
}

func (r *hunkReader) removed(text string) bool {
	if r.oldCount == 0 {
		return false
	}
	r.add("-", r.oldN, 0, text)
	r.p.cur.Deletions++
	r.oldN++
	r.oldCount--
	return true
}

func (r *hunkReader) added(text string) bool {
	if r.newCount == 0 {
		return false
	}
	r.add("+", 0, r.newN, text)
	r.p.cur.Additions++
	r.newN++
	r.newCount--
	return true
}

// add shows a line, unless the diff has shown as many as it may.
func (r *hunkReader) add(kind string, o, n int, text string) {
	p := r.p
	if p.shown >= MaxDiffLines {
		p.cur.Truncated = true
		p.d.Truncated = true
		return
	}
	p.shown++
	r.h.Lines = append(r.h.Lines, DiffLine{Kind: kind, Old: o, New: n, Text: redact.String(cutRunes(text, MaxDiffLineRunes))})
}

// parseHunkHeader reads "@@ -a[,b] +c[,d] @@ ...".
func parseHunkHeader(l string) (oldStart, oldCount, newStart, newCount int, ok bool) {
	rest := strings.TrimPrefix(l, "@@ ")
	end := strings.Index(rest, " @@")
	if end < 0 {
		return 0, 0, 0, 0, false
	}
	parts := strings.Fields(rest[:end])
	if len(parts) != 2 || !strings.HasPrefix(parts[0], "-") || !strings.HasPrefix(parts[1], "+") {
		return 0, 0, 0, 0, false
	}
	var ok1, ok2 bool
	oldStart, oldCount, ok1 = rangeOf(parts[0][1:])
	newStart, newCount, ok2 = rangeOf(parts[1][1:])
	return oldStart, oldCount, newStart, newCount, ok1 && ok2
}

func rangeOf(s string) (start, count int, ok bool) {
	count = 1
	if i := strings.IndexByte(s, ','); i >= 0 {
		c, err := strconv.Atoi(s[i+1:])
		if err != nil || c < 0 || c > 1e8 {
			return 0, 0, false
		}
		count = c
		s = s[:i]
	}
	st, err := strconv.Atoi(s)
	if err != nil || st < 0 || st > 1e9 {
		return 0, 0, false
	}
	return st, count, true
}

// headerPath reads the path of a "---"/"+++" line: "a/x", "b/x",
// "/dev/null" (returned as ""), possibly quoted, possibly followed by a tab
// and a time stamp.
func headerPath(s string) string {
	if i := strings.IndexByte(s, '\t'); i >= 0 {
		s = s[:i]
	}
	s = unquote(strings.TrimRight(s, " "))
	if s == "/dev/null" {
		return ""
	}
	return stripPrefix(s)
}

func stripPrefix(s string) string {
	if len(s) > 2 && (s[0] == 'a' || s[0] == 'b' || s[0] == 'i' || s[0] == 'w' || s[0] == 'c' || s[0] == 'o') && s[1] == '/' {
		return s[2:]
	}
	return s
}

// gitHeaderPaths reads the two paths of a "diff --git a/x b/y" line. With
// unquoted paths that contain spaces the split is ambiguous; the usual case
// of an unchanged name ("a/p q b/p q") is resolved, the "---"/"+++" or
// rename lines that follow correct the rest.
func gitHeaderPaths(s string) (string, string) {
	if strings.HasPrefix(s, `"`) {
		a, rest := quotedPrefix(s)
		rest = strings.TrimLeft(rest, " ")
		return stripPrefix(a), stripPrefix(unquote(rest))
	}
	if n := len(s); n%2 == 1 {
		half := (n - 1) / 2
		a, b := s[:half], s[half+1:]
		if s[half] == ' ' && stripPrefix(a) == stripPrefix(b) {
			return stripPrefix(a), stripPrefix(b)
		}
	}
	if i := strings.LastIndex(s, " b/"); i >= 0 {
		return stripPrefix(s[:i]), stripPrefix(unquote(s[i+1:]))
	}
	if i := strings.LastIndex(s, ` "b/`); i >= 0 {
		return stripPrefix(s[:i]), stripPrefix(unquote(s[i+1:]))
	}
	return stripPrefix(s), stripPrefix(s)
}

// quotedPrefix splits a C-quoted string at its closing quote.
func quotedPrefix(s string) (string, string) {
	for i := 1; i < len(s); i++ {
		switch s[i] {
		case '\\':
			i++
		case '"':
			return unquote(s[:i+1]), s[i+1:]
		}
	}
	return unquote(s), ""
}

// unquote undoes git's C-style quoting of unusual file names.
func unquote(s string) string {
	if len(s) < 2 || s[0] != '"' || s[len(s)-1] != '"' {
		return s
	}
	in := s[1 : len(s)-1]
	var b strings.Builder
	for i := 0; i < len(in); i++ {
		c := in[i]
		if c != '\\' || i+1 >= len(in) {
			b.WriteByte(c)
			continue
		}
		i++
		switch e := in[i]; e {
		case 'n':
			b.WriteByte('\n')
		case 't':
			b.WriteByte('\t')
		case '"', '\\':
			b.WriteByte(e)
		case 'a', 'b', 'f', 'r', 'v':
			b.WriteByte(' ')
		default:
			if e >= '0' && e <= '7' && i+2 < len(in) {
				if v, err := strconv.ParseUint(in[i:i+3], 8, 8); err == nil {
					b.WriteByte(byte(v))
					i += 2
					continue
				}
			}
			b.WriteByte(e)
		}
	}
	return strings.ToValidUTF8(b.String(), "�")
}

func cutRunes(s string, n int) string {
	if len(s) <= n || utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return string(r[:n-1]) + "…"
}
