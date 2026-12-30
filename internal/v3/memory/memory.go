// Package memory serves the v3 Memory page: the knowledge map, one note and
// the search, read from the agent system (`asys memory ...`) or, in demo mode,
// from invented notes (demo_notes.json).
//
//	GET /api/v3/memory/graph        asys memory graph --json
//	GET /api/v3/memory/note/<id>    asys memory read <id> --json
//	GET /api/v3/memory/search?q=    asys memory search <q> --limit 60 --json [--semantic]
//
// The argument lists are built here from fixed words and checked values,
// never through a shell; every run has a timeout and capped output; the
// answers are checked (schema 1, the right shape), passed through the
// redaction step and given an "origin" field ("demo" or "live"). A live setup
// without `work.asys` answers 503 with a message and never serves invented
// notes. The routes register through the program's server, so its Host and
// Origin checks apply to them.
package memory

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"agentmonitor/internal/redact"
	"agentmonitor/internal/runlimit"
)

// What one run of the program may take and answer, and what a page may ask
// of it.
const (
	DefaultTimeout = 10 * time.Second
	MaxGraphBytes  = 8 << 20
	MaxNoteBytes   = 1 << 20
	MaxSearchBytes = 2 << 20
	MaxNodes       = 5000
	MaxEdges       = 40000
	MaxResults     = 100
	// SearchLimit is the --limit given to the search command.
	SearchLimit = 60
	// MaxQuery is the longest search text (characters).
	MaxQuery = 200
	// GraphTTL is the shortest time between two readings of the graph, however
	// many pages ask.
	GraphTTL = 3 * time.Second
)

// Sources of the answers.
const (
	SourceDemo = "demo"
	SourceLive = "live"
)

var (
	idRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{2,119}$`)
	// envKeep is what the program inherits besides the configured variables.
	envKeep = []string{"PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "USER", "LOGNAME"}
)

// Router is what the service registers its routes on (the program's server).
type Router interface {
	Handle(pattern string, h http.Handler)
}

// Options configure the service.
type Options struct {
	// Bin is the full path of asys and Env the extra ASYS_* variables
	// (`work.asys`). Without Bin a non-demo service answers 503.
	Bin string
	Env map[string]string
	// Store is the folder of the note files (home/memory/store). When set, a
	// note's stamp also follows its file (modification time and size), so a
	// body-only edit moves it.
	Store string
	// Demo: the monitor runs on its invented data, so the notes may too.
	Demo bool
	// Timeout of one run of the program (default 10 s).
	Timeout time.Duration
	// AuthorAliases maps legacy author names to their current canonical names.
	// When non-empty, it is returned as "aliases" on the graph response so the
	// browser preserves each renamed author's mark.
	AuthorAliases map[string]string
	// AuthorMarks pins the shape and colour tone of Memory author marks. When
	// non-empty, it is returned as "marks" on the graph response.
	AuthorMarks map[string]AuthorMark
	// BaseEnv replaces the inherited part of the environment (tests).
	BaseEnv []string
	Log     *log.Logger
	Now     func() time.Time
}

// AuthorMark pins the shape and colour tone of a Memory author's mark.
type AuthorMark struct {
	Shape string `json:"shape"`
	Tone  string `json:"tone"`
}

// Service is the Memory data source.
type Service struct {
	o    Options
	demo *demoStore

	mu      sync.Mutex
	aliases json.RawMessage // encoded non-empty aliases, nil when none
	marks   json.RawMessage // encoded non-empty author marks, nil when none
	graph   []byte
	graphAt time.Time
	gen     uint64     // moved by Invalidate: what began before is out of date
	flight  *graphCall // the run that is going
}

// graphCall is one reading of the graph, shared by those who wait for it.
type graphCall struct {
	done    chan struct{}
	started bool // the run has begun; until then every request may join it
	gen     uint64
	out     []byte
	err     error
}

// New prepares the service.
func New(o Options) *Service {
	if o.Timeout <= 0 {
		o.Timeout = DefaultTimeout
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Log == nil {
		o.Log = log.New(io.Discard, "", 0)
	}
	s := &Service{
		o:       o,
		aliases: encodeAliases(o.AuthorAliases),
		marks:   encodeMarks(o.AuthorMarks),
	}
	if o.Bin == "" && o.Demo {
		s.demo = newDemoStore(o.Now())
	}
	return s
}

// Invalidate drops the graph kept for a few seconds (a watched file
// changed): the next request reads it again. It does not wait for a run that
// is going; that run is neither kept nor shared with a later request.
func (s *Service) Invalidate() {
	s.mu.Lock()
	s.graph = nil
	s.gen++
	s.mu.Unlock()
}

func (s *Service) authorExtras() (aliases, marks json.RawMessage) {
	s.mu.Lock()
	aliases, marks = s.aliases, s.marks
	s.mu.Unlock()
	return aliases, marks
}

// UpdateConfig replaces author aliases and marks together, invalidating any
// cached graph and reporting whether either setting changed.
func (s *Service) UpdateConfig(aliases map[string]string, marks map[string]AuthorMark) bool {
	encAliases := encodeAliases(aliases)
	encMarks := encodeMarks(marks)
	s.mu.Lock()
	changed := !bytes.Equal(s.aliases, encAliases) || !bytes.Equal(s.marks, encMarks)
	if changed {
		s.aliases = encAliases
		s.marks = encMarks
		s.graph = nil
		s.gen++
	}
	s.mu.Unlock()
	return changed
}

// Source is "demo", "live" or "off" (a live setup without work.asys).
func (s *Service) Source() string {
	switch {
	case s.demo != nil:
		return SourceDemo
	case s.o.Bin != "":
		return SourceLive
	}
	return "off"
}

// Register adds the routes.
func (s *Service) Register(r Router) {
	r.Handle("GET /api/v3/memory/graph", http.HandlerFunc(s.handleGraph))
	r.Handle("GET /api/v3/memory/note/{id}", http.HandlerFunc(s.handleNote))
	r.Handle("GET /api/v3/memory/search", http.HandlerFunc(s.handleSearch))
}

// ValidID reports whether id may be given to the program.
func ValidID(id string) bool { return idRe.MatchString(id) }

// CleanQuery checks a search text: one to MaxQuery characters, no control
// characters, not an option. It returns the trimmed text.
func CleanQuery(q string) (string, error) {
	q = strings.TrimSpace(q)
	switch {
	case q == "":
		return "", errors.New("the search text is empty")
	case !utf8.ValidString(q):
		return "", errors.New("the search text is not valid text")
	case utf8.RuneCountInString(q) > MaxQuery:
		return "", fmt.Errorf("the search text is longer than %d characters", MaxQuery)
	case strings.HasPrefix(q, "-"):
		return "", errors.New("the search text may not start with a dash")
	}
	for _, r := range q {
		if r < 0x20 || r == 0x7f {
			return "", errors.New("the search text has a control character")
		}
	}
	return q, nil
}

type apiError struct {
	Status int
	Msg    string
	// Exit and Stderr are those of a run of the program that failed.
	Exit   int
	Stderr string
}

func (e *apiError) Error() string { return e.Msg }

func writeJSON(w http.ResponseWriter, code int, b []byte) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	w.Write(b)
}

func (s *Service) fail(w http.ResponseWriter, err error) {
	var ae *apiError
	if !errors.As(err, &ae) {
		ae = &apiError{Status: http.StatusBadGateway, Msg: err.Error()}
	}
	b, _ := json.Marshal(map[string]any{"error": ae.Msg, "origin": s.Source()})
	writeJSON(w, ae.Status, b)
}

func (s *Service) handleGraph(w http.ResponseWriter, r *http.Request) {
	b, err := s.Graph(r.Context())
	if err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, b)
}

func (s *Service) handleNote(w http.ResponseWriter, r *http.Request) {
	b, err := s.Note(r.Context(), r.PathValue("id"))
	if err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, b)
}

func (s *Service) handleSearch(w http.ResponseWriter, r *http.Request) {
	semantic := false
	switch r.URL.Query().Get("semantic") {
	case "", "0", "false":
	case "1", "true":
		semantic = true
	default:
		s.fail(w, &apiError{Status: http.StatusBadRequest, Msg: "semantic must be 1 or 0"})
		return
	}
	b, err := s.Search(r.Context(), r.URL.Query().Get("q"), semantic)
	if err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, b)
}

var errOff = &apiError{Status: http.StatusServiceUnavailable, Msg: "the agent system is not set up for this page: set work.asys (bin and env) in the configuration"}

// Graph returns the knowledge map.
func (s *Service) Graph(ctx context.Context) ([]byte, error) {
	switch s.Source() {
	case SourceDemo:
		out, err := s.demo.graphJSON(s.o.Now())
		if err != nil {
			return nil, err
		}
		aliases, marks := s.authorExtras()
		return withGraphExtras(out, aliases, marks)
	case "off":
		return nil, errOff
	}
	s.mu.Lock()
	if s.graph != nil && s.o.Now().Sub(s.graphAt) < GraphTTL {
		defer s.mu.Unlock()
		return s.graph, nil
	}
	f := s.flight
	if f == nil || f.started && f.gen != s.gen {
		prev := f
		f = &graphCall{done: make(chan struct{})}
		s.flight = f
		// The run belongs to every waiting request, not to the first one.
		go s.readGraph(f, prev)
	}
	s.mu.Unlock()
	select {
	case <-f.done:
		return f.out, f.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (s *Service) readGraph(f, prev *graphCall) {
	if prev != nil {
		<-prev.done // one run at a time, and one waiting for it
	}
	// Marked when the command starts, after its rest: it sees every change
	// made until then, so a request may still join it.
	ctx := runlimit.OnStart(context.Background(), func(time.Time) {
		s.mu.Lock()
		f.started, f.gen = true, s.gen
		s.mu.Unlock()
	})
	out, err := s.run(ctx, MaxGraphBytes, "memory", "graph", "--json")
	if err == nil {
		out, err = checkGraph(out, s.o.Store)
	}
	if err == nil {
		aliases, marks := s.authorExtras()
		out, err = withGraphExtras(out, aliases, marks)
	}
	if err != nil {
		out = nil
	}
	s.mu.Lock()
	f.out, f.err = out, err
	if s.flight == f {
		s.flight = nil
	}
	if f.gen == s.gen {
		// A failed reading is not kept; a good one older than the TTL is
		// not served as current either.
		s.graph = out
		if err == nil {
			s.graphAt = s.o.Now()
		}
	}
	s.mu.Unlock()
	close(f.done)
}

// Note returns one note with its body.
func (s *Service) Note(ctx context.Context, id string) ([]byte, error) {
	if !ValidID(id) {
		return nil, &apiError{Status: http.StatusBadRequest, Msg: "that is not a note id"}
	}
	switch s.Source() {
	case SourceDemo:
		return s.demo.noteJSON(id)
	case "off":
		return nil, errOff
	}
	out, err := s.run(ctx, MaxNoteBytes, "memory", "read", id, "--json")
	if err != nil {
		var ae *apiError
		if errors.As(err, &ae) && noSuchNote(ae, id) {
			return nil, &apiError{Status: http.StatusNotFound, Msg: "there is no such note"}
		}
		return nil, err
	}
	return checkNote(out, id, s.o.Store)
}

// exitNotFound is the program's exit code for a thing it does not have.
const exitNotFound = 3

// noSuchNote reports whether the run that failed said that there is no note
// id: its exit code and the line that names the note asked for. Other words
// that read alike (a missing folder, interpreter or command) are failures.
func noSuchNote(e *apiError, id string) bool {
	return e.Exit == exitNotFound && slices.Contains(strings.Split(e.Stderr, "\n"), "NOT FOUND: memory note "+id)
}

// Search returns the notes that match q.
func (s *Service) Search(ctx context.Context, q string, semantic bool) ([]byte, error) {
	q, err := CleanQuery(q)
	if err != nil {
		return nil, &apiError{Status: http.StatusBadRequest, Msg: err.Error()}
	}
	switch s.Source() {
	case SourceDemo:
		return s.demo.searchJSON(q, semantic)
	case "off":
		return nil, errOff
	}
	args := []string{"memory", "search", q, "--limit", fmt.Sprint(SearchLimit), "--json"}
	if semantic {
		args = append(args, "--semantic")
	}
	out, err := s.run(ctx, MaxSearchBytes, args...)
	if err != nil {
		return nil, err
	}
	return checkSearch(out)
}

type capped struct {
	buf  bytes.Buffer
	max  int
	over bool
}

func (c *capped) Write(p []byte) (int, error) {
	if room := c.max - c.buf.Len(); len(p) > room {
		c.over = true
		if room > 0 {
			c.buf.Write(p[:room])
		}
		return len(p), nil
	}
	return c.buf.Write(p)
}

func (s *Service) env() []string {
	var env []string
	if s.o.BaseEnv != nil {
		env = append(env, s.o.BaseEnv...)
	} else {
		for _, k := range envKeep {
			if v, ok := os.LookupEnv(k); ok {
				env = append(env, k+"="+v)
			}
		}
	}
	for k, v := range s.o.Env {
		env = append(env, k+"="+v)
	}
	return env
}

// run runs the program with args (never through a shell) and returns its
// standard output.
func (s *Service) run(parent context.Context, max int, args ...string) ([]byte, error) {
	key := append([]string{s.o.Bin}, args...)
	out, err := runlimit.DoContext(parent, key, s.o.Timeout, func(rctx context.Context) ([]byte, error) {
		return s.run1(rctx, max, args)
	})
	if errors.Is(err, runlimit.ErrBusy) {
		return nil, &apiError{Status: http.StatusServiceUnavailable, Msg: "the agent system is busy; try again in a moment"}
	}
	return out, err
}

// run1 is one run of the program.
func (s *Service) run1(parent context.Context, max int, args []string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(parent, s.o.Timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, s.o.Bin, args...)
	cmd.Env = s.env()
	cmd.Dir = os.TempDir()
	out, errb := &capped{max: max}, &capped{max: 4096}
	cmd.Stdout, cmd.Stderr = out, errb
	cmd.WaitDelay = 2 * time.Second
	err := cmd.Run()
	if ctx.Err() == context.DeadlineExceeded {
		return nil, &apiError{Status: http.StatusGatewayTimeout, Msg: fmt.Sprintf("the agent system did not answer within %s", s.o.Timeout)}
	}
	if parent.Err() != nil {
		return nil, parent.Err()
	}
	var ee *exec.ExitError
	if err != nil && !errors.As(err, &ee) {
		s.o.Log.Printf("memory: asys could not be started: %s", redact.Line(err.Error(), 200))
		return nil, &apiError{Status: http.StatusBadGateway, Msg: "the agent system's program could not be started"}
	}
	if ee != nil {
		msg := firstLine(errb.buf.Bytes())
		if msg == "" {
			msg = "no message"
		}
		return nil, &apiError{Status: http.StatusBadGateway, Msg: fmt.Sprintf("the agent system exited with code %d: %s", ee.ExitCode(), msg),
			Exit: ee.ExitCode(), Stderr: errb.buf.String()}
	}
	if out.over {
		return nil, &apiError{Status: http.StatusBadGateway, Msg: "the agent system's answer is larger than the monitor accepts"}
	}
	return out.buf.Bytes(), nil
}

func firstLine(b []byte) string {
	for _, l := range strings.Split(string(b), "\n") {
		if l = strings.TrimSpace(l); l != "" {
			return redact.Line(l, 300)
		}
	}
	return ""
}

func badAnswer(why string) error {
	return &apiError{Status: http.StatusBadGateway, Msg: "the agent system's answer is not what the monitor expects: " + why}
}

func decodeObject(b []byte) (map[string]json.RawMessage, error) {
	var m map[string]json.RawMessage
	dec := json.NewDecoder(bytes.NewReader(b))
	if err := dec.Decode(&m); err != nil || m == nil {
		return nil, badAnswer("it is not one JSON object")
	}
	if dec.More() {
		return nil, badAnswer("there is more than one value")
	}
	return m, nil
}

func requireSchema1(m map[string]json.RawMessage) error {
	var v int
	if err := json.Unmarshal(m["schema"], &v); err != nil || v != 1 {
		return badAnswer("its schema is not 1")
	}
	return nil
}

// redactJSON passes every string of a value, the names in its objects too,
// through the redaction step and returns it as new JSON. What stands under a
// name of keepKeys keeps its text (identifiers are not secrets and must stay
// linkable).
func redactJSON(raw json.RawMessage) (json.RawMessage, error) {
	var v any
	if err := json.Unmarshal(raw, &v); err != nil {
		return nil, badAnswer("it is not valid JSON")
	}
	return json.Marshal(redactValue(v, ""))
}

var keepKeys = map[string]bool{"id": true, "to": true, "from": true, "superseded_by": true, "task": true, "generated_at": true, "date": true}

func redactValue(v any, key string) any {
	switch x := v.(type) {
	case string:
		if keepKeys[key] {
			return x
		}
		return redact.String(x)
	case []any:
		for i := range x {
			x[i] = redactValue(x[i], key)
		}
		return x
	case map[string]any:
		for k, e := range x {
			x[k] = redactValue(e, k)
		}
		redact.Keys(x, redact.String)
		return x
	}
	return v
}

func finish(m map[string]json.RawMessage, source string) ([]byte, error) {
	m["origin"], _ = json.Marshal(source)
	return json.Marshal(m)
}

func encodeAliases(in map[string]string) json.RawMessage {
	var out map[string]string
	for k, v := range in {
		k, v = strings.TrimSpace(k), strings.TrimSpace(v)
		if k == "" || v == "" || k == v {
			continue
		}
		if out == nil {
			out = make(map[string]string)
		}
		out[k] = v
	}
	if len(out) == 0 {
		return nil
	}
	b, err := json.Marshal(out)
	if err != nil {
		return nil
	}
	return b
}

func encodeMarks(in map[string]AuthorMark) json.RawMessage {
	var out map[string]AuthorMark
	for k, v := range in {
		k = strings.TrimSpace(k)
		shape := strings.TrimSpace(v.Shape)
		tone := strings.TrimSpace(v.Tone)
		if k == "" || shape == "" || tone == "" {
			continue
		}
		if out == nil {
			out = make(map[string]AuthorMark)
		}
		out[k] = AuthorMark{Shape: shape, Tone: tone}
	}
	if len(out) == 0 {
		return nil
	}
	b, err := json.Marshal(out)
	if err != nil {
		return nil
	}
	return b
}

func withGraphExtras(b []byte, aliases, marks json.RawMessage) ([]byte, error) {
	if len(aliases) == 0 && len(marks) == 0 {
		return b, nil
	}
	m, err := decodeObject(b)
	if err != nil {
		return nil, err
	}
	if len(aliases) > 0 {
		m["aliases"] = aliases
	}
	if len(marks) > 0 {
		m["marks"] = marks
	}
	return json.Marshal(m)
}

// noteFile is the file of one note in the store.
type noteFile struct {
	path  string
	stamp string // its modification time and size
}

// noteFiles maps the id of every note file below store (<scope>/<id>.md) to
// that file. Without a store it is empty.
func noteFiles(store string) map[string]noteFile {
	out := map[string]noteFile{}
	if store == "" {
		return out
	}
	n := 0
	// A note that cannot be walked to is one whose file is not known.
	_ = filepath.WalkDir(store, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if d.Name() == ".git" {
				return filepath.SkipDir
			}
			return nil
		}
		if n++; n > MaxNodes*2 {
			return filepath.SkipAll
		}
		if id, ok := strings.CutSuffix(d.Name(), ".md"); ok {
			if st, err := d.Info(); err == nil && st.Mode().IsRegular() {
				out[id] = noteFile{p, fmt.Sprintf("|%d|%d", st.ModTime().UnixNano(), st.Size())}
			}
		}
		return nil
	})
	return out
}

// noSourceWords: a source that is only one of these, punctuation and case
// aside, names nothing (the work system's own rule).
var noSourceWords = map[string]bool{"": true, "none": true, "unknown": true, "na": true, "nil": true, "null": true, "nosource": true,
	"notknown": true, "unspecified": true, "unsourced": true, "tbd": true, "todo": true}

// shownConfidence is the one place that decides what a note's confidence is to
// the pages: a note filed as unsourced that does state a source is stated.
// Every other word is as it was written.
func shownConfidence(written, source string) string {
	if written != "unsourced" {
		return written
	}
	name := strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			return unicode.ToLower(r)
		}
		return -1
	}, source)
	if noSourceWords[name] {
		return written
	}
	return "stated"
}

// frontMatterSource is the source a note file states in its front matter, or "".
func frontMatterSource(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer func() { _ = f.Close() }()
	b, err := io.ReadAll(io.LimitReader(f, 32<<10))
	if err != nil {
		return ""
	}
	head, _, _ := strings.Cut(strings.ReplaceAll(string(b), "\r\n", "\n"), "\n\n")
	rest, ok := strings.CutPrefix(head, "---\n")
	if !ok {
		return ""
	}
	for _, line := range strings.Split(rest, "\n") {
		if line == "---" {
			break
		}
		if v, ok := strings.CutPrefix(line, "source: "); ok {
			var s string
			if json.Unmarshal([]byte(v), &s) != nil {
				return v
			}
			return s
		}
	}
	return ""
}

// decideConfidence sets "confidence" of one decoded note to what the pages
// show. For the map and the note alike the source is the one the note's file
// states, and without that file the word stays as written: the program's graph
// gives no source, so one that only the note's answer gives would let the
// reader say another word than the map, the filters and the table.
func decideConfidence(n map[string]json.RawMessage, file string) {
	var written string
	if json.Unmarshal(n["confidence"], &written) != nil || written != "unsourced" || file == "" {
		return
	}
	if shown := shownConfidence(written, frontMatterSource(file)); shown != written {
		n["confidence"], _ = json.Marshal(shown)
	}
}

// graphFields are what of the program's graph is handed on.
var graphFields = []string{"nodes", "edges", "namespaces", "generated_at", "schema"}

func checkGraph(b []byte, store string) ([]byte, error) {
	m, err := decodeObject(b)
	if err != nil {
		return nil, err
	}
	if err := requireSchema1(m); err != nil {
		return nil, err
	}
	if err := checkLists(m); err != nil {
		return nil, err
	}
	for k, v := range m {
		if !slices.Contains(graphFields, k) {
			delete(m, k)
			continue
		}
		r, err := redactJSON(v)
		if err != nil {
			return nil, err
		}
		if k == "nodes" {
			r = finishNodes(r, noteFiles(store))
		}
		m[k] = r
	}
	return finish(m, SourceLive)
}

// checkLists refuses a graph whose notes and links are no lists, are too many,
// or hold a note without a valid id.
func checkLists(m map[string]json.RawMessage) error {
	var nodes, edges []json.RawMessage
	if json.Unmarshal(m["nodes"], &nodes) != nil || json.Unmarshal(m["edges"], &edges) != nil {
		return badAnswer("nodes and edges must be lists")
	}
	if len(nodes) > MaxNodes || len(edges) > MaxEdges {
		return badAnswer("the map is larger than the monitor accepts")
	}
	for _, n := range nodes {
		var x struct{ ID string }
		if json.Unmarshal(n, &x) != nil || !ValidID(x.ID) {
			return badAnswer("a note has no valid id")
		}
	}
	return nil
}

// finishNodes decides the confidence of every note of the graph and adds
// "stamp": a short hash of everything the program gave for the note (its
// fields except an earlier stamp), so a client that keeps a note's body fetches
// it again when the stamp changes. A change that the program's graph does not
// show (a body edit that moves no field) moves it only when the note's file is
// known.
func finishNodes(raw json.RawMessage, files map[string]noteFile) json.RawMessage {
	var nodes []map[string]json.RawMessage
	if json.Unmarshal(raw, &nodes) != nil {
		return raw
	}
	for _, n := range nodes {
		var id string
		_ = json.Unmarshal(n["id"], &id) // no id: ""
		decideConfidence(n, files[id].path)
		delete(n, "stamp")
		b, _ := json.Marshal(n) // map keys are written in order
		b = append(b, files[id].stamp...)
		sum := sha256.Sum256(b)
		n["stamp"], _ = json.Marshal(hex.EncodeToString(sum[:6]))
	}
	out, err := json.Marshal(nodes)
	if err != nil {
		return raw
	}
	return out
}

func checkNote(b []byte, want, store string) ([]byte, error) {
	m, err := decodeObject(b)
	if err != nil {
		return nil, err
	}
	var id string
	if json.Unmarshal(m["id"], &id) != nil || id != want {
		return nil, badAnswer("it is not the note asked for")
	}
	var body string
	if raw, ok := m["body"]; !ok || json.Unmarshal(raw, &body) != nil {
		return nil, badAnswer("the note has no body")
	}
	for k, v := range m {
		r, err := redactJSON(v)
		if err != nil {
			return nil, err
		}
		m[k] = r
	}
	// Every field of a note is handed on, so their names are redacted too.
	redact.Keys(m, redact.String)
	if string(m["confidence"]) == `"unsourced"` { // only then is the store walked
		decideConfidence(m, noteFiles(store)[id].path)
	}
	return finish(m, SourceLive)
}

func checkSearch(b []byte) ([]byte, error) {
	m, err := decodeObject(b)
	if err != nil {
		return nil, err
	}
	var results []json.RawMessage
	if json.Unmarshal(m["results"], &results) != nil {
		return nil, badAnswer("results must be a list")
	}
	if len(results) > MaxResults {
		results = results[:MaxResults]
		m["results"], _ = json.Marshal(results)
	}
	for _, r := range results {
		var x struct{ ID string }
		if json.Unmarshal(r, &x) != nil || !ValidID(x.ID) {
			return nil, badAnswer("a result has no valid id")
		}
	}
	var mode string
	_ = json.Unmarshal(m["mode"], &mode) // no mode: ""
	switch mode {
	case "fts", "semantic", "fts-fallback":
	default:
		return nil, badAnswer("its mode is not fts, semantic or fts-fallback")
	}
	for k, v := range m {
		if k == "query" || k == "mode" || k == "results" {
			r, err := redactJSON(v)
			if err != nil {
				return nil, err
			}
			m[k] = r
		} else {
			delete(m, k)
		}
	}
	return finish(m, SourceLive)
}
