package board

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"agentmonitor/internal/redact"
)

// A parsed card file: the front matter's fields and the sections.
type parsed struct {
	fields   map[string]field
	sections map[string][]string // by normalised heading ("words", "summary", ...), the lines under it
}

// field is one front-matter value: a text or a list.
type field struct {
	text   string
	list   []string
	isList bool
}

var (
	keyRe   = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_-]*$`)
	idRe    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
	stageRe = regexp.MustCompile(`^[a-z][a-z-]*$`)
	critRe  = regexp.MustCompile(`^-\s*\[(.)\]\s*(.*)$`)
	critID  = regexp.MustCompile(`^([A-Za-z][A-Za-z0-9._-]{0,15})\s*(?:\(rev\s*(\d+)\))?\s*:\s*(.*)$`)
	wordsRe = regexp.MustCompile(`^###\s*(\S+)?\s*(?:\|\s*(?:sha256:)?([0-9a-fA-F]{4,64}))?\s*(?:\.\.\.)?\s*$`)
)

// errNotCard is the reason of a file that has no front matter.
var errNotCard = errors.New("it does not start with a front matter block (a line of three dashes, the fields, a line of three dashes)")

// parseCard splits a card file into its front matter and its sections.
func parseCard(text string) (*parsed, error) {
	text = strings.TrimPrefix(text, "\xef\xbb\xbf")
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.ReplaceAll(text, "\r", "\n")
	lines := strings.Split(text, "\n")
	if len(lines) == 0 || strings.TrimSpace(lines[0]) != "---" {
		return nil, errNotCard
	}
	end := slices.IndexFunc(lines[1:], func(l string) bool { return strings.TrimSpace(l) == "---" }) + 1
	if end < 1 {
		return nil, errors.New("the front matter block is never closed (no second line of three dashes)")
	}
	p := &parsed{fields: map[string]field{}, sections: map[string][]string{}}
	front := frontMatter{p: p}
	for i := 1; i < end; i++ {
		if err := front.line(i, lines[i]); err != nil {
			return nil, err
		}
	}
	p.readSections(lines[end+1:])
	return p, nil
}

// frontMatter reads the fields of a card line by line.
type frontMatter struct {
	p   *parsed
	key string // the field a list item would belong to
}

func (m *frontMatter) line(i int, raw string) error {
	t := strings.TrimSpace(raw)
	switch {
	case t == "" || strings.HasPrefix(t, "#"):
		return nil
	case strings.HasPrefix(t, "- ") || t == "-":
		return m.item(i, t)
	}
	return m.field(i, raw)
}

// item takes a block list item under the key before it.
func (m *frontMatter) item(i int, t string) error {
	if m.key == "" {
		return fmt.Errorf("front matter line %d is a list item with no field before it", i)
	}
	f := m.p.fields[m.key]
	if !f.isList {
		if f.text != "" {
			return fmt.Errorf("front matter field %q has a value and also list items", m.key)
		}
		f.isList = true
	}
	if item := unquote(stripComment(strings.TrimSpace(strings.TrimPrefix(t, "-")))); item != "" {
		f.list = append(f.list, item)
	}
	m.p.fields[m.key] = f
	return nil
}

// field takes a "field: value" line.
func (m *frontMatter) field(i int, raw string) error {
	c := strings.Index(raw, ":")
	if c <= 0 || raw[0] == ' ' || raw[0] == '\t' {
		return fmt.Errorf("front matter line %d is not \"field: value\"", i)
	}
	k := strings.ToLower(strings.TrimSpace(raw[:c]))
	if !keyRe.MatchString(k) {
		return fmt.Errorf("front matter line %d has a field name that is not a plain word", i)
	}
	m.key = k
	val := strings.TrimSpace(stripComment(strings.TrimSpace(raw[c+1:])))
	if !strings.HasPrefix(val, "[") {
		m.p.fields[k] = field{text: unquote(val)}
		return nil
	}
	list, err := inlineList(val)
	if err != nil {
		return fmt.Errorf("front matter field %q: %v", k, err)
	}
	m.p.fields[k] = field{list: list, isList: true}
	return nil
}

// readSections splits the body at its "## Heading" lines.
func (p *parsed) readSections(body []string) {
	section := ""
	for _, l := range body {
		if strings.HasPrefix(l, "## ") {
			section = normHeading(l[3:])
			continue
		}
		if section != "" {
			p.sections[section] = append(p.sections[section], l)
		}
	}
}

// normHeading turns a section heading into the key the reader uses.
func normHeading(h string) string {
	h = strings.ToLower(strings.TrimSpace(h))
	switch {
	case strings.HasPrefix(h, "owner"):
		return "words"
	case strings.HasPrefix(h, "what it means"), strings.HasPrefix(h, "summary"):
		return "summary"
	case strings.HasPrefix(h, "acceptance"), strings.HasPrefix(h, "criteria"):
		return "criteria"
	case strings.HasPrefix(h, "out of scope"):
		return "scope"
	case strings.HasPrefix(h, "notes"):
		return "notes"
	case strings.HasPrefix(h, "proof"):
		return "proof"
	case strings.HasPrefix(h, "review"):
		return "review"
	case strings.HasPrefix(h, "history"):
		return "history"
	case strings.HasPrefix(h, "first step"):
		return "firststep"
	case strings.HasPrefix(h, "where it ran"):
		return "whereran"
	case strings.HasPrefix(h, "failures"):
		return "failures"
	case strings.HasPrefix(h, "commits since"):
		return "commits"
	case strings.HasPrefix(h, "log excerpt"):
		return "log"
	case strings.HasPrefix(h, "context"):
		return "context"
	}
	return "other:" + h
}

// stripComment removes a trailing "# comment" (a hash after a space,
// outside quotes) from a front-matter value.
func stripComment(s string) string {
	var q rune
	for i, r := range s {
		switch {
		case q != 0:
			if r == q {
				q = 0
			}
		case r == '"' || r == '\'':
			q = r
		case r == '#' && (i == 0 || s[i-1] == ' ' || s[i-1] == '\t'):
			return strings.TrimSpace(s[:i])
		}
	}
	return s
}

// unquote removes one pair of matching quotes.
func unquote(s string) string {
	s = strings.TrimSpace(s)
	if len(s) >= 2 && (s[0] == '"' && s[len(s)-1] == '"' || s[0] == '\'' && s[len(s)-1] == '\'') {
		inner := s[1 : len(s)-1]
		if s[0] == '"' {
			if u, err := strconv.Unquote(s); err == nil {
				return u
			}
		}
		return inner
	}
	return s
}

// inlineList reads "[a, \"b c\", d]".
func inlineList(s string) ([]string, error) {
	if !strings.HasSuffix(s, "]") {
		return nil, errors.New("a list that starts with [ must end with ]")
	}
	s = s[1 : len(s)-1]
	var out []string
	var cur strings.Builder
	var q rune
	flush := func() {
		if v := unquote(strings.TrimSpace(cur.String())); v != "" {
			out = append(out, v)
		}
		cur.Reset()
	}
	for _, r := range s {
		switch {
		case q != 0:
			cur.WriteRune(r)
			if r == q {
				q = 0
			}
		case r == '"' || r == '\'':
			q = r
			cur.WriteRune(r)
		case r == ',':
			flush()
		default:
			cur.WriteRune(r)
		}
	}
	if q != 0 {
		return nil, errors.New("a quote in the list is never closed")
	}
	flush()
	return out, nil
}

func (p *parsed) text(k string) string { return p.fields[k].text }

// list is a field as a list (a text field is a list of one).
func (p *parsed) list(k string) []string {
	f := p.fields[k]
	if f.isList {
		return f.list
	}
	if f.text != "" {
		return []string{f.text}
	}
	return nil
}

// parseTime reads an RFC 3339 time; a bad or empty text is the zero time.
func parseTime(s string) time.Time {
	s = strings.TrimSpace(s)
	if s == "" {
		return time.Time{}
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05", "2006-01-02 15:04:05", "2006-01-02"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC()
		}
	}
	return time.Time{}
}

func tptr(t time.Time) *time.Time {
	if t.IsZero() {
		return nil
	}
	t = t.UTC()
	return &t
}

// clean redacts a text and bounds it to one line.
func clean(s string, max int) string { return redact.Line(s, max) }

// cleanBlock redacts a text, keeps its line breaks, and bounds it.
func cleanBlock(s string, max int) string {
	s = redact.String(strings.ToValidUTF8(s, "�"))
	s = strings.Map(func(r rune) rune {
		if r == '\n' || r == '\t' {
			return r
		}
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, s)
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) > max {
		s = strings.TrimRight(string([]rune(s)[:max-1]), " \n") + "…"
	}
	return s
}

func cleanList(list []string, itemMax, count int) []string {
	out := make([]string, 0, len(list))
	for _, s := range list {
		if len(out) >= count {
			break
		}
		if c := clean(s, itemMax); c != "" {
			out = append(out, c)
		}
	}
	return out
}

func (p *parsed) summary() string {
	var keep []string
	for _, l := range p.sections["summary"] {
		keep = append(keep, strings.TrimRight(l, " \t"))
	}
	return cleanBlock(strings.Join(keep, "\n"), MaxTextRunes)
}

// words reads the owner's words: "### <time> | sha256:<hash>" headings
// each followed by the quoted text.
func (p *parsed) words() []Words {
	var out []Words
	var cur *Words
	var quote []string
	flush := func() {
		if cur != nil {
			cur.Text = cleanBlock(strings.Join(quote, "\n"), MaxTextRunes)
			if cur.Text != "" || cur.Time != nil {
				out = append(out, *cur)
			}
		}
		cur, quote = nil, nil
	}
	for _, l := range p.sections["words"] {
		t := strings.TrimRight(l, " \t")
		if strings.HasPrefix(t, "###") {
			flush()
			w := Words{}
			if m := wordsRe.FindStringSubmatch(strings.TrimSpace(t)); m != nil {
				w.Time = tptr(parseTime(m[1]))
				if len(m[2]) > 12 {
					m[2] = m[2][:12]
				}
				w.Hash = strings.ToLower(m[2])
			}
			cur = &w
			continue
		}
		if strings.HasPrefix(t, ">") {
			if cur == nil {
				cur = &Words{}
			}
			quote = append(quote, strings.TrimPrefix(strings.TrimPrefix(t, ">"), " "))
			continue
		}
		if cur != nil && strings.TrimSpace(t) != "" && len(quote) > 0 {
			quote = append(quote, t) // a lazy continuation of a quote
		}
		if len(out) >= MaxListItems {
			break
		}
	}
	flush()
	return out
}

// The optional fixed sections of a card between the summary and the
// criteria, in their order.
var optionalSections = []struct{ Key, ID, Title string }{
	{"firststep", "first-step", "First step"},
	{"whereran", "where-it-ran", "Where it ran"},
	{"failures", "failures", "Failures"},
	{"commits", "commits", "Commits since last green"},
	{"log", "log", "Log excerpt"},
	{"context", "context", "Context"},
}

// optional returns the optional sections that have text, as blocks (line
// breaks kept, redacted, bounded).
func (p *parsed) optional() []Section {
	out := []Section{}
	for _, o := range optionalSections {
		lines := p.sections[o.Key]
		var keep []string
		for _, l := range lines {
			keep = append(keep, strings.TrimRight(l, " \t"))
		}
		text := cleanBlock(strings.Join(keep, "\n"), MaxSectionRunes)
		if text == "" || (strings.HasPrefix(text, "(") && strings.HasSuffix(text, ")") && !strings.Contains(text, "\n")) {
			continue
		}
		out = append(out, Section{ID: o.ID, Title: o.Title, Text: text})
	}
	return out
}

var notOwnerRe = regexp.MustCompile(`(?i)^\(?\s*not (?:from|requested by) the owner\s*[:,;.-]?\s*(?:raised|created|opened|filed) by\s+(.+?)\s*\)?\.?$`)

// legacyRaisedBy finds the old "not from the owner: raised by X" line in
// the owner's-words section.
func (p *parsed) legacyRaisedBy() string {
	for _, l := range p.sections["words"] {
		t := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(l), ">"))
		t = strings.Trim(t, "*_ ")
		if m := notOwnerRe.FindStringSubmatch(t); m != nil {
			return strings.Trim(strings.TrimSpace(m[1]), "*_`")
		}
	}
	return ""
}

// criteria reads "- [ ] C1 (rev 1): text" lines.
func (p *parsed) criteria() []Criterion {
	var out []Criterion
	for _, l := range p.sections["criteria"] {
		t := strings.TrimSpace(l)
		m := critRe.FindStringSubmatch(t)
		if m == nil {
			if len(out) > 0 && t != "" && !strings.HasPrefix(t, "-") {
				out[len(out)-1].Text = clean(out[len(out)-1].Text+" "+t, MaxTextRunes)
			}
			continue
		}
		c := Criterion{State: "open"}
		switch m[1] {
		case "x", "X":
			c.State = "pass"
		case "~", "-":
			c.State = "replaced"
		case "!", "f", "F":
			c.State = "fail"
		}
		rest := m[2]
		if im := critID.FindStringSubmatch(rest); im != nil {
			c.ID = im[1]
			c.Rev, _ = strconv.Atoi(im[2])
			rest = im[3]
		}
		c.Text = clean(rest, MaxTextRunes)
		c.ID = clean(c.ID, 16)
		if len(out) >= MaxListItems {
			break
		}
		out = append(out, c)
	}
	return out
}

// items reads a list section: each "- " line is an item, indented lines
// continue it. Placeholders written as "(...)" are left out.
func (p *parsed) items(section string) []string {
	var out []string
	var cur []string
	flush := func() {
		if len(cur) > 0 {
			s := strings.Join(cur, " ")
			if !(strings.HasPrefix(s, "(") && strings.HasSuffix(s, ")")) {
				if c := clean(s, MaxTextRunes); c != "" && len(out) < MaxListItems {
					out = append(out, c)
				}
			}
		}
		cur = nil
	}
	for _, l := range p.sections[section] {
		t := strings.TrimSpace(l)
		switch {
		case t == "":
		case strings.HasPrefix(t, "- ") || strings.HasPrefix(t, "* "):
			flush()
			cur = []string{strings.TrimSpace(t[2:])}
		case len(cur) > 0:
			cur = append(cur, t)
		default:
			cur = []string{t}
		}
	}
	flush()
	return out
}
