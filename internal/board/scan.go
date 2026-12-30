package board

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

// ActionWake is the action of a line the board writes when it wakes a bot.
const ActionWake = "wake"

// EventsFile is the name of the board's log of moves in the board folder.
const EventsFile = "events.jsonl"

// scanner reads one board folder. It remembers what it read (a card file
// again only when its size or time changed, the log only from where it
// ended) so that a look costs a few directory listings.
type scanner struct {
	dir   string
	cache map[string]cached // by path relative to the folder
	paths map[string]string // "project/ID" -> relative path of its file

	// The log.
	events   []Event
	evOff    int64
	evSize   int64
	evTail   []byte // a last line that has no end yet
	evBad    int
	evFirst  bool // nothing of the log was read yet
	evSeen   bool
	enter    map[string]time.Time // card + "\x00" + status -> the last move into it
	amended  map[string]time.Time // card -> the owner's last amendment
	reviewer map[string]string    // card -> who last reviewed it
	stage    map[string]string    // card -> its stage after the last move
	rev      int64
	sum      [32]byte
	roles    []string // the role words that count as the reviewer
	rd       readsState
}

// isReviewerRole says whether a role text holds one of the reviewer words
// (default "reviewer").
func isReviewerRole(role string, words []string) bool {
	if len(words) == 0 {
		words = []string{"reviewer"}
	}
	role = strings.ToLower(role)
	if role == "" {
		return false
	}
	for _, w := range words {
		if w != "" && strings.Contains(role, strings.ToLower(w)) {
			return true
		}
	}
	return false
}

type cached struct {
	size int64
	mod  time.Time
	card *Card // nil for a malformed file
	err  string
	p    *parsed
}

func newScanner(dir string) *scanner {
	return &scanner{dir: dir, cache: map[string]cached{}, paths: map[string]string{}, evFirst: true,
		enter: map[string]time.Time{}, amended: map[string]time.Time{}, reviewer: map[string]string{}, stage: map[string]string{}}
}

// scan looks at the folder: the view as it is now and the moves that came
// since the last scan (all of the log's newest on the first).
func (s *scanner) scan(bots []BotRef) (View, []Event) {
	v := View{Kind: "folder", Name: filepath.Base(s.dir), Cards: []Card{}, Malformed: []Malformed{}}
	if v.Problem = s.folderProblem(); v.Problem != "" {
		return s.finish(v), nil
	}
	fresh := s.readEvents()
	projects, err := s.projects(&v)
	if err != nil {
		v.Problem = "The board folder cannot be listed: " + clean(reason(err), 160)
		return s.finish(v), nil
	}
	l := &listing{s: s, v: &v, bots: bots, seen: map[string]bool{}, paths: map[string]string{}}
	for _, project := range projects {
		l.project(project)
	}
	for k := range s.cache {
		if !l.seen[k] {
			delete(s.cache, k)
		}
	}
	s.paths = l.paths
	sortCards(v.Cards)
	v.Moves = len(s.events)
	return s.finish(v), fresh
}

// folderProblem says why the board folder cannot be read at all, "" when it
// can.
func (s *scanner) folderProblem() string {
	st, err := os.Stat(s.dir)
	switch {
	case err != nil && errors.Is(err, fs.ErrNotExist):
		return "The board folder was not found. It may not exist yet, or its drive is not mounted; the board fills in by itself once it is there."
	case err != nil:
		return "The board folder cannot be read: " + clean(reason(err), 160)
	case !st.IsDir():
		return "The board path is not a folder."
	}
	return ""
}

// projects lists the project folders that are read, noting on the view when
// there are more than that.
func (s *scanner) projects(v *View) ([]string, error) {
	ents, err := os.ReadDir(s.dir)
	if err != nil {
		return nil, err
	}
	var projects []string
	for _, e := range ents {
		if e.IsDir() && !strings.HasPrefix(e.Name(), ".") && idRe.MatchString(e.Name()) && e.Type()&fs.ModeSymlink == 0 {
			projects = append(projects, e.Name())
		}
	}
	sort.Strings(projects)
	if len(projects) > MaxProjects {
		projects = projects[:MaxProjects]
		v.Notice = fmt.Sprintf("Only the first %d project folders are read.", MaxProjects)
	}
	return projects, nil
}

// listing gathers the cards of the project folders into a view.
type listing struct {
	s     *scanner
	v     *View
	bots  []BotRef
	seen  map[string]bool   // the card files read, by relative path
	paths map[string]string // "project/ID" -> relative path
	total int
}

func (l *listing) malformed(file, why string) {
	l.v.Malformed = addMalformed(l.v.Malformed, file, why)
}

func isCardFile(e fs.DirEntry) bool {
	return !strings.HasPrefix(e.Name(), ".") && strings.HasSuffix(e.Name(), ".md") && e.Type().IsRegular()
}

// project reads the card files of one project folder.
func (l *listing) project(project string) {
	ents, err := os.ReadDir(filepath.Join(l.s.dir, project))
	if err != nil {
		l.malformed(project+"/", "the project folder cannot be listed: "+clean(reason(err), 120))
		return
	}
	var names, ids []string
	for _, e := range ents {
		if !isCardFile(e) {
			continue
		}
		names = append(names, e.Name())
		if id := strings.TrimSuffix(e.Name(), ".md"); idRe.MatchString(id) {
			ids = append(ids, id)
		}
	}
	winners := cardFileWinners(ids)
	for _, name := range names {
		if !l.file(project, name, winners) {
			break
		}
	}
}

// file takes one card file of a project. It returns false once the board
// holds as many cards as are shown. winners names, per card, the file that
// stands for it.
func (l *listing) file(project, name string, winners map[string]string) bool {
	id := strings.TrimSuffix(name, ".md")
	rel := project + "/" + name
	if !idRe.MatchString(id) {
		l.malformed(rel, "the file name is not a card id (letters, digits, dots, dashes and underscores)")
		return true
	}
	if win := winners[cardKey(id)]; win != id {
		l.malformed(rel, "it is the same card as "+win+".md, which is the one shown")
		return true
	}
	if l.total >= MaxCards {
		l.v.Notice = fmt.Sprintf("Only the first %d cards are shown.", MaxCards)
		return false
	}
	l.total++
	l.seen[rel] = true
	c := l.s.read(rel, project, id)
	if c.card == nil {
		l.malformed(rel, c.err)
		return true
	}
	l.paths[project+"/"+cardKey(id)] = rel
	card := *c.card
	l.s.decorate(&card, c.p, l.bots)
	l.v.Cards = append(l.v.Cards, card)
	return true
}

func sortCards(cards []Card) {
	sort.SliceStable(cards, func(i, j int) bool { return cardBefore(cards[i], cards[j]) })
}

// cardBefore orders two cards: by project, column, code red, priority,
// order and id.
func cardBefore(a, b Card) bool {
	switch {
	case a.Project != b.Project:
		return a.Project < b.Project
	case a.Status != b.Status:
		return a.Status < b.Status
	case a.CodeRed != b.CodeRed:
		return a.CodeRed
	case a.Priority != b.Priority:
		return a.Priority < b.Priority
	case a.Order != b.Order:
		return a.Order < b.Order
	}
	if c := compareCardIDs(a.ID, b.ID); c != 0 {
		return c < 0
	}
	return a.ID < b.ID
}

func addMalformed(list []Malformed, file, why string) []Malformed {
	if len(list) >= MaxMalformed {
		return list
	}
	return append(list, Malformed{File: clean(file, 120), Reason: clean(why, 200)})
}

// finish numbers the view: a new revision when anything shown changed.
func (s *scanner) finish(v View) View {
	b, _ := json.Marshal(struct {
		C    []Card
		M    []Malformed
		P, N string
		E    int
	}{v.Cards, v.Malformed, v.Problem, v.Notice, v.Moves})
	sum := sha256.Sum256(b)
	if sum != s.sum {
		s.sum = sum
		s.rev++
	}
	v.Rev = s.rev
	return v
}

func reason(err error) string {
	var pe *fs.PathError
	if errors.As(err, &pe) {
		err = pe.Err
	}
	return err.Error()
}

// read reads one card file, again only when it changed.
func (s *scanner) read(rel, project, id string) cached {
	path := filepath.Join(s.dir, filepath.FromSlash(rel))
	fi, err := os.Lstat(path)
	if err != nil {
		return cached{err: "the file cannot be read: " + reason(err)}
	}
	if !fi.Mode().IsRegular() {
		return cached{err: "it is not a regular file"}
	}
	if c, ok := s.cache[rel]; ok && c.size == fi.Size() && c.mod.Equal(fi.ModTime()) {
		return c
	}
	c := cached{size: fi.Size(), mod: fi.ModTime()}
	if fi.Size() > MaxCardBytes {
		c.err = fmt.Sprintf("the file is larger than %d KiB", MaxCardBytes>>10)
		s.cache[rel] = c
		return c
	}
	data, err := os.ReadFile(path)
	if err != nil {
		c.err = "the file cannot be read: " + reason(err)
		return c // not cached: try again at the next look
	}
	p, err := parseCard(string(data))
	if err != nil {
		c.err = err.Error()
		s.cache[rel] = c
		return c
	}
	card, err := buildCard(p, project, id, fi.ModTime())
	if err != nil {
		c.err = err.Error()
		s.cache[rel] = c
		return c
	}
	c.card, c.p = card, p
	s.cache[rel] = c
	return c
}

func buildCard(p *parsed, project, id string, mod time.Time) (*Card, error) {
	c, err := identify(p, project, id)
	if err != nil {
		return nil, err
	}
	c.settings(p)
	c.people(p)
	c.dates(p, mod)
	for _, k := range p.criteria() {
		if k.State == "replaced" {
			continue
		}
		c.Criteria.Total++
		if k.State == "pass" {
			c.Criteria.Done++
		}
	}
	return c, nil
}

// identify checks what makes a file a card: its id, project, title and
// status.
func identify(p *parsed, project, id string) (*Card, error) {
	if v := p.text("id"); v == "" {
		return nil, errors.New("the front matter has no id")
	} else if !strings.EqualFold(cardKey(v), cardKey(id)) {
		return nil, fmt.Errorf("the id %q does not match the file name %q", clean(v, 40), id)
	}
	if v := p.text("project"); v != "" && !strings.EqualFold(v, project) {
		return nil, fmt.Errorf("the project %q does not match its folder %q", clean(v, 40), project)
	}
	title := clean(p.text("title"), MaxTitleRunes)
	if title == "" {
		return nil, errors.New("the front matter has no title")
	}
	status, err := statusOf(p.text("status"))
	if err != nil {
		return nil, err
	}
	return &Card{ID: id, Project: project, Title: title, Status: status, Priority: 2, Revision: 1,
		Subagents: []string{}, Area: []string{}, DependsOn: []string{}}, nil
}

// statusOf reads a card's status in the spellings people use.
func statusOf(text string) (string, error) {
	status := strings.ToLower(strings.TrimSpace(text))
	status = strings.ReplaceAll(strings.ReplaceAll(status, "_", "-"), " ", "-")
	switch status {
	case "in-progress", "todo", "on-hold", "done", "canceled":
		return status, nil
	case "cancelled":
		return StatusCanceled, nil
	case "inprogress", "doing":
		return StatusInProgress, nil
	case "":
		return "", errors.New("the front matter has no status")
	}
	return "", fmt.Errorf("the status %q is none of todo, in-progress, on-hold, done, canceled", clean(status, 30))
}

// settings reads the stage, numbers and flags; what is out of bounds keeps
// the default.
func (c *Card) settings(p *parsed) {
	field := func(k string) string { return strings.TrimSpace(p.text(k)) }
	if st := strings.ToLower(field("stage")); stageRe.MatchString(st) && len(st) <= MaxStageRunes {
		c.Stage = st
	}
	if n, err := strconv.Atoi(field("priority")); err == nil && n >= 1 && n <= 9 {
		c.Priority = n
	}
	// code_red: only the word true (any case) sets it; absent, false or anything else is no flag.
	c.CodeRed = strings.EqualFold(field("code_red"), "true")
	// backlog: the same, and only a card in To do that is not code red waits in the backlog.
	c.Backlog = c.Status == StatusTodo && !c.CodeRed && strings.EqualFold(field("backlog"), "true")
	if f, err := strconv.ParseFloat(field("order"), 64); err == nil && f == f && f < 1e15 && f > -1e15 {
		c.Order = f
	}
	if n, err := strconv.Atoi(field("revision")); err == nil && n >= 1 && n < 1e6 {
		c.Revision = n
	}
}

// people reads who holds and raised the card and the other names on it.
func (c *Card) people(p *parsed) {
	// The holder: "lead", or "coordinator" in the plan's own wording.
	c.Lead = clean(firstNonEmpty(p.text("lead"), p.text("coordinator")), MaxNameRunes)
	c.Subagents = cleanList(p.list("subagents"), MaxNameRunes, 12)
	c.Area = cleanList(p.list("area"), 120, 24)
	c.DependsOn = cleanList(p.list("depends_on"), 64, 24)
	c.HoldReason = clean(p.text("hold_reason"), MaxHoldRunes)
	c.Origin = clean(p.text("origin"), MaxNameRunes)
	c.RaisedBy = firstNonEmpty(clean(p.text("raised_by"), MaxNameRunes), c.Origin)
	if c.RaisedBy == "" {
		c.RaisedBy = clean(p.legacyRaisedBy(), MaxNameRunes)
	}
}

// dates reads when the card was made and last changed (else the file's own
// time).
func (c *Card) dates(p *parsed, mod time.Time) {
	c.Created = tptr(parseTime(p.text("created")))
	updated := parseTime(p.text("updated"))
	if updated.IsZero() {
		updated = mod
	}
	c.Updated = tptr(updated)
}

// decorate adds what comes from the other cards' moves and the bots: when
// the card came to its column, whether the owner changed it during work,
// the bot that holds it and the one that reviews it.
func (s *scanner) decorate(c *Card, p *parsed, bots []BotRef) {
	c.Bot = resolveBot(c.Lead, bots, c.Project)
	c.RaisedByBot = raisedByBot(c.RaisedBy, bots, c.Project)
	c.Auto, c.OriginKind, c.OriginName = originOf(c.RaisedBy, bots, c.Project)
	if t, ok := s.enter[cardKey(c.ID)+"\x00"+c.Status]; ok && !t.IsZero() {
		c.Entered = tptr(t)
	} else {
		c.Entered = c.Updated
	}
	if c.Status == StatusInProgress && c.Revision > 1 {
		picked := s.enter[cardKey(c.ID)+"\x00"+StatusInProgress]
		if a, ok := s.amended[cardKey(c.ID)]; ok && a.After(picked) {
			c.Changed = true
		}
	}
	if c.Status == StatusInProgress && (c.Stage == StageInReview || c.Stage == "approved" || c.Stage == "changes-requested") {
		c.Reviewer = s.reviewerOf(c, bots)
	}
}

// originOf classifies who raised a card: asked for by the owner (raised_by
// owner, <top-lane> for the owner, or the legacy orchestrator for the owner, or no
// raiser at all: an old card the owner raised) or automated (the test suites,
// a sentinel, a bot). The name is the card's origin: the source (the sentinel
// of "<finder> via <sentinel>", else the bot) by its display name.
func originOf(raised string, bots []BotRef, project string) (auto bool, kind, name string) {
	r := strings.TrimSpace(raised)
	low := strings.ToLower(r)
	switch {
	case r == "" || low == "owner" || strings.HasSuffix(low, " for the owner"):
		return false, "owner", "You"
	case low == "suites" || low == "tests":
		return true, "suites", "Tests"
	}
	src := r
	if i := strings.Index(low, " via "); i > 0 {
		src = strings.TrimSpace(r[i+len(" via "):])
	}
	if id := resolveBot(src, bots, project); id != "" {
		for _, b := range bots {
			if b.ID == id {
				return true, "bot", clean(b.Name, MaxNameRunes)
			}
		}
	}
	name = src
	if name != "" {
		name = strings.ToUpper(name[:1]) + name[1:]
	}
	return true, "bot", clean(name, MaxNameRunes)
}

// raisedByBot names the configured bot a raised_by value stands for: a bot
// itself ("ferret"), or the finder of "<finder> via <sentinel>" ("" for the
// owner, <top-lane>-for-the-owner / legacy orchestrator-for-the-owner, and anything
// that is no bot).
func raisedByBot(raised string, bots []BotRef, project string) string {
	r := strings.TrimSpace(raised)
	low := strings.ToLower(r)
	if r == "" || strings.EqualFold(r, "owner") || strings.EqualFold(r, "suites") || strings.HasSuffix(low, " for the owner") {
		return ""
	}
	if i := strings.Index(strings.ToLower(r), " via "); i > 0 {
		r = strings.TrimSpace(r[:i])
	}
	return resolveBot(r, bots, project)
}

// reviewerOf names the bot that reviews a card: the one that last
// reviewed it; else a bot of the card's project whose role says reviewer
// (board.reviewerRoles); else the only other bot of the project besides its holder.
func (s *scanner) reviewerOf(c *Card, bots []BotRef) string {
	if who := s.reviewer[cardKey(c.ID)]; who != "" {
		if id := resolveBot(who, bots, c.Project); id != "" && id != c.Bot {
			return id
		}
	}
	var others []string
	for _, b := range bots {
		if !strings.EqualFold(b.Project, c.Project) || b.ID == c.Bot {
			continue
		}
		others = append(others, b.ID)
		if isReviewerRole(b.Role, s.roles) {
			return b.ID
		}
	}
	if len(others) == 1 {
		return others[0]
	}
	return ""
}

// norm makes names comparable: lower case letters and digits only.
func norm(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// resolveBot finds the configured bot a card or move names: by id, by the
// folder, then by display name; among equal matches the one in the card's
// project. "" when nothing matches (never a guess).
func resolveBot(name string, bots []BotRef, project string) string {
	n := norm(name)
	if n == "" {
		return ""
	}
	for _, field := range []func(BotRef) string{func(b BotRef) string { return b.ID }, func(b BotRef) string { return b.Folder }, func(b BotRef) string { return b.Name }} {
		var first string
		for _, b := range bots {
			if norm(field(b)) != n {
				continue
			}
			if strings.EqualFold(b.Project, project) {
				return b.ID
			}
			if first == "" {
				first = b.ID
			}
		}
		if first != "" {
			return first
		}
	}
	return ""
}

// column is a card's place as a line of the log writes it: a plain status
// ("todo"), or an object with the status and the stage
// ({"status": "todo", "stage": ""}). A value of any other kind is no place.
type column struct {
	Status string
	Stage  string
}

func (c *column) UnmarshalJSON(b []byte) error {
	*c = column{}
	var s string
	if json.Unmarshal(b, &s) == nil {
		c.Status = s
		return nil
	}
	var o struct {
		Status string `json:"status"`
		Stage  string `json:"stage"`
	}
	if json.Unmarshal(b, &o) == nil {
		c.Status, c.Stage = o.Status, o.Stage
	}
	return nil // a place that is neither is left out, the line stays
}

// rawEvent is a line of events.jsonl as written; fields may be left out.
// The time is "time" in the documented shape and "ts" in the board tool's
// own; the text is "changed", "what" or "detail".
type rawEvent struct {
	Seq      json.RawMessage `json:"seq"`
	Time     json.RawMessage `json:"time"`
	Ts       json.RawMessage `json:"ts"`
	Card     string          `json:"card"`
	Project  string          `json:"project"`
	From     column          `json:"from"`
	To       column          `json:"to"`
	Stage    string          `json:"stage"`
	Who      string          `json:"who"`
	Target   string          `json:"target"`
	Role     string          `json:"role"`
	Action   string          `json:"action"`
	Revision json.RawMessage `json:"revision"`
	Changed  json.RawMessage `json:"changed"`
	What     json.RawMessage `json:"what"`
	Detail   json.RawMessage `json:"detail"`
}

// readEvents reads what was added to the log since the last scan and
// returns the new moves, oldest first.
func (s *scanner) readEvents() []Event {
	path := filepath.Join(s.dir, EventsFile)
	fi, err := os.Lstat(path)
	if err != nil || !fi.Mode().IsRegular() {
		if s.evSeen {
			s.resetEvents() // the log went away: start over when it comes back
		}
		return nil
	}
	size := fi.Size()
	if size < s.evOff {
		s.resetEvents() // replaced by a shorter one: read it all again
	}
	if size == s.evOff {
		return nil
	}
	t := tail{off: s.evOff, part: s.evTail, first: s.evFirst}
	lines, ok := t.read(path, size)
	s.evTail = t.part // also lost when the read failed after a jump ahead
	if !ok {
		return nil
	}
	s.evOff, s.evSeen, s.evFirst = t.off, true, false
	var out []Event
	for _, line := range lines {
		e, ok := parseEvent(line)
		if !ok {
			s.evBad++
			continue
		}
		s.ingest(e)
		out = append(out, e)
	}
	if len(s.events) > MaxEvents {
		s.events = append([]Event(nil), s.events[len(s.events)-MaxEvents:]...)
	}
	return out
}

// tail follows a file that is appended to.
type tail struct {
	off   int64  // where the next read starts
	part  []byte // a last line that has no end yet
	first bool   // nothing was read yet: only the newest of a long file is
}

// read returns the whole lines added to the file at path up to size, not the
// empty ones, without their surrounding space. It reads at most
// MaxEventRead, and drops a line it starts in the middle of.
func (t *tail) read(path string, size int64) (lines [][]byte, ok bool) {
	f, err := os.Open(path)
	if err != nil {
		return nil, false
	}
	defer func() { _ = f.Close() }() // only read
	start := t.off
	dropFirst := false
	if t.first && size > FirstEventRead {
		start = size - FirstEventRead
		dropFirst = true
	}
	if size-start > MaxEventRead {
		start = size - MaxEventRead
		dropFirst = true
		t.part = nil
	}
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return nil, false
	}
	buf, err := io.ReadAll(io.LimitReader(f, size-start))
	if err != nil && len(buf) == 0 {
		return nil, false
	}
	t.off = start + int64(len(buf))
	buf = append(t.part, buf...)
	t.part = nil
	if dropFirst {
		if i := bytes.IndexByte(buf, '\n'); i >= 0 {
			buf = buf[i+1:]
		} else {
			buf = nil
		}
	}
	return t.split(buf), true
}

// split cuts the whole lines of buf and keeps a last one without an end,
// unless it is too long to become a line.
func (t *tail) split(buf []byte) (lines [][]byte) {
	for len(buf) > 0 {
		i := bytes.IndexByte(buf, '\n')
		if i < 0 {
			if len(buf) <= MaxEventLine {
				t.part = append([]byte(nil), buf...)
			}
			break
		}
		if line := bytes.TrimSpace(buf[:i]); len(line) > 0 {
			lines = append(lines, line)
		}
		buf = buf[i+1:]
	}
	return lines
}

func (s *scanner) resetEvents() {
	s.events, s.evOff, s.evSize, s.evTail, s.evFirst, s.evSeen = nil, 0, 0, nil, true, false
	s.enter = map[string]time.Time{}
	s.amended = map[string]time.Time{}
	s.reviewer = map[string]string{}
	s.stage = map[string]string{}
}

// parseEvent reads one line of the log. A line that is no JSON object or
// names no card or time is no move.
func parseEvent(line []byte) (Event, bool) {
	if len(line) > MaxEventLine {
		return Event{}, false
	}
	var r rawEvent
	if err := json.Unmarshal(line, &r); err != nil {
		return Event{}, false
	}
	t := parseReadTime(r.Time)
	if t.IsZero() {
		t = parseReadTime(r.Ts)
	}
	// A wake names the bot it woke; it need not name a card.
	if t.IsZero() || strings.TrimSpace(r.Card) == "" && lowerWord(r.Action) != ActionWake {
		return Event{}, false
	}
	e := Event{Time: t, Card: clean(r.Card, 64), Project: clean(r.Project, 64), From: lowerWord(r.From.Status), To: lowerWord(r.To.Status),
		Stage: lowerWord(firstNonEmpty(r.Stage, r.To.Stage)), Who: clean(r.Who, MaxNameRunes), Target: clean(r.Target, MaxNameRunes), Role: lowerWord(r.Role), Action: lowerWord(r.Action)}
	e.Seq = jsonInt(r.Seq)
	e.Revision = int(jsonInt(r.Revision))
	e.Changed = clean(flatten(r.Changed, r.What, r.Detail), 160)
	return e, true
}

func lowerWord(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	s = strings.ReplaceAll(strings.ReplaceAll(s, "_", "-"), " ", "-")
	if len(s) > 40 {
		return s[:40]
	}
	return s
}

func jsonInt(m json.RawMessage) int64 {
	if len(m) == 0 {
		return 0
	}
	var n json.Number
	if err := json.Unmarshal(m, &n); err == nil {
		if i, err := n.Int64(); err == nil {
			return i
		}
		if f, err := n.Float64(); err == nil {
			return int64(f)
		}
	}
	var s string
	if json.Unmarshal(m, &s) == nil {
		i, _ := strconv.ParseInt(strings.TrimSpace(s), 10, 64)
		return i
	}
	return 0
}

// flatten turns "what changed" (a text, a list or an object) into words.
func flatten(ms ...json.RawMessage) string {
	for _, m := range ms {
		if len(m) == 0 || string(m) == "null" {
			continue
		}
		var s string
		if json.Unmarshal(m, &s) == nil {
			return s
		}
		var list []any
		if json.Unmarshal(m, &list) == nil {
			var parts []string
			for _, x := range list {
				parts = append(parts, fmt.Sprint(x))
			}
			return strings.Join(parts, ", ")
		}
		var obj map[string]any
		if json.Unmarshal(m, &obj) == nil {
			keys := make([]string, 0, len(obj))
			for k := range obj {
				keys = append(keys, k)
			}
			sort.Strings(keys)
			var parts []string
			for _, k := range keys {
				parts = append(parts, k+" "+fmt.Sprint(obj[k]))
			}
			return strings.Join(parts, ", ")
		}
	}
	return ""
}

// ingest keeps what the other parts of a scan need from a move.
func (s *scanner) ingest(e Event) {
	s.events = append(s.events, e)
	if e.Action == ActionWake {
		return // a wake says nothing of the card's columns or its reviewer
	}
	card := cardKey(e.Card)
	if e.To != "" && e.To != e.From {
		if t, ok := s.enter[card+"\x00"+e.To]; !ok || e.Time.After(t) {
			s.enter[card+"\x00"+e.To] = e.Time
		}
	}
	if e.Action == "amend" {
		if t, ok := s.amended[card]; !ok || e.Time.After(t) {
			s.amended[card] = e.Time
		}
	}
	if e.Action == "review" || isReviewerRole(e.Role, s.roles) {
		if e.Who != "" && !strings.EqualFold(e.Who, "owner") {
			s.reviewer[card] = e.Who
		}
	}
}

// eventsOf returns the moves of one card, oldest first.
func (s *scanner) eventsOf(card string) []Event {
	var out []Event
	for _, e := range s.events {
		if sameCard(e.Card, card) {
			out = append(out, e)
		}
	}
	return out
}

// moveID is the stable id of a move in the history: the same move
// has the same id after a restart.
func moveID(e Event) string {
	h := sha256.Sum256([]byte(strings.Join([]string{strconv.FormatInt(e.Seq, 10), e.Time.UTC().Format(time.RFC3339Nano), e.Card, e.From, e.To, e.Stage, e.Action, e.Who}, "\x00")))
	return "b" + hex.EncodeToString(h[:8])
}
