package prdrafts

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"agentmonitor/internal/latest"
	"agentmonitor/internal/push"
	"agentmonitor/internal/redact"
)

// Defaults of the live stream, and how many read drafts are kept.
const (
	DefaultInterval   = 2 * time.Second
	DefaultKeepAlive  = 25 * time.Second
	DefaultMaxStreams = 8
	streamBuffer      = 8
	detailCacheSize   = 8
)

// Options configure a Service.
type Options struct {
	// Dir is the drafts folder (already expanded); "" means not set up.
	Dir string
	// Repos maps a draft's repository ("owner/name") to a local clone's
	// folder (already expanded), read only (see git.go and compare.go).
	Repos map[string]string
	// Author is the GitHub login the pull requests are opened under ("" for
	// the owner part of each draft's repository).
	Author string
	// AuthorAvatar: a login or a file is configured, so the server has a
	// picture to serve at /api/avatar/author.png, which the page tries.
	AuthorAvatar bool
	// Demo enables built-in sample repositories when neither Dir nor Repos
	// is configured.
	Demo bool
	// Interval between scans of the folder while a stream is open.
	Interval time.Duration
	// KeepAlive is the interval of comment lines on idle streams.
	KeepAlive time.Duration
	// MaxStreams limits open live streams (503 beyond).
	MaxStreams int
	// OnCheck is called after every scan, with whether the listing changed
	// (the freshness table); nil: none.
	OnCheck func(changed bool)
	// OnClone is called after every reading of a clone for a draft page
	// (the freshness table's "PR clones"); nil: none.
	OnClone func(changed bool)
	// StaleFetchHours: a clone last fetched longer ago than this is
	// warned about (DefaultStaleFetchHours when 0).
	StaleFetchHours int
	// Log receives problems; it should redact (see redact.Writer).
	Log *log.Logger
	// Now is the clock of the check time (time.Now when nil).
	Now func() time.Time
}

// CheckedEvery is how often an unchanged listing is sent again to a stream,
// so that its check time stays true.
const CheckedEvery = 10 * time.Second

// Listing is what GET /api/prdrafts and the "drafts" stream event carry.
type Listing struct {
	// Configured: a drafts folder is set in the configuration.
	Configured bool `json:"configured"`
	// Available: the folder exists and can be read.
	Available bool `json:"available"`
	// Problem says in plain words why the folder cannot be read.
	Problem string `json:"problem"`
	// Missing: the folder is not there (yet), so there is no draft to list.
	Missing bool      `json:"missing,omitempty"`
	Drafts  []Summary `json:"drafts"`
	// More counts draft folders left out beyond MaxDrafts.
	More int `json:"more"`
	// Sample: no folder is configured, and Drafts holds only the built-in
	// sample draft (SampleID) so the look can be seen.
	Sample bool `json:"sample"`
	// Repos lists configured repository keys ("owner/name") available for
	// direct worktree/branch browsing even when Drafts is empty.
	Repos []string `json:"repos,omitempty"`
	// Author is prDrafts.author ("" when not set).
	Author string `json:"author,omitempty"`
	// AuthorAvatar: the page may try /api/avatar/author.png.
	AuthorAvatar bool `json:"authorAvatar,omitempty"`
	// CheckedAt is when the server looked at the folder (the page's
	// "Checked N ago"). A stream sends the listing again every
	// CheckedEvery with a newer time, even when nothing else changed.
	CheckedAt time.Time `json:"checkedAt"`
}

// Detail is what GET /api/prdrafts/draft/{id} returns.
type Detail struct {
	// Author is prDrafts.author ("" when not set).
	Author       string  `json:"author,omitempty"`
	AuthorAvatar bool    `json:"authorAvatar,omitempty"`
	Draft        Summary `json:"draft"`
	// BodyHTML is the description rendered by RenderMarkdown.
	BodyHTML string `json:"bodyHtml"`
	// BodyGitHub is the description rendered by RenderMarkdownGitHub (the
	// "Render like GitHub" mode).
	BodyGitHub string `json:"bodyGithub"`
	// Diff is the parsed diff.patch (nil when the draft is unreadable).
	Diff *Diff `json:"diff"`
}

// Service reads the drafts folder and serves it. Create it with New,
// register its endpoints with Register and run Run.
type Service struct {
	opts    Options
	scans   atomic.Int64
	started time.Time // the sample draft's creation time

	scanMu sync.Mutex // one scan at a time
	metas  map[string]metaEntry

	detailMu sync.Mutex
	details  map[string]*detailEntry
	uses     int

	order    latest.Order // of the scans
	every    atomic.Int64 // nanoseconds between the timed scans
	mu       sync.Mutex
	subs     map[*subscriber]struct{}
	lastSum  [32]byte
	lastData []byte
	lastSent time.Time // CheckedAt of lastData
	wake     chan struct{}

	compared compareCache // recent comparisons of a clone (compare.go)

	srcMu   sync.Mutex
	srcSigs map[string]string // per draft: what the last clone reading showed (source.go)
}

type metaEntry struct {
	fp  fingerprint
	sum Summary
}

type detailEntry struct {
	fp  fingerprint
	d   Detail
	use int
}

type subscriber struct {
	ch chan []byte
}

// New makes a Service.
func New(o Options) *Service {
	if o.Interval <= 0 {
		o.Interval = DefaultInterval
	}
	if o.KeepAlive <= 0 {
		o.KeepAlive = DefaultKeepAlive
	}
	if o.MaxStreams <= 0 {
		o.MaxStreams = DefaultMaxStreams
	}
	if o.Log == nil {
		o.Log = log.New(io.Discard, "", 0)
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	return &Service{
		opts:    o,
		started: time.Now(),
		metas:   map[string]metaEntry{},
		details: map[string]*detailEntry{},
		subs:    map[*subscriber]struct{}{},
		wake:    make(chan struct{}, 1),
	}
}

// List scans the folder and returns the drafts, newest first. Only
// draft.json files that changed since the previous scan are read; the
// other files are only looked at (size and modification time).
func (s *Service) List() Listing {
	l := s.list()
	l.Repos = s.repoNames()
	l.Author = s.opts.Author
	l.AuthorAvatar = s.opts.AuthorAvatar
	l.CheckedAt = s.opts.Now().UTC()
	return l
}

func (s *Service) list() Listing {
	s.scanMu.Lock()
	defer s.scanMu.Unlock()
	s.scans.Add(1)
	if s.opts.Dir == "" {
		// Not set up: the built-in sample shows the look.
		return Listing{Available: true, Sample: true, Drafts: []Summary{sampleSummary(s.started)}}
	}
	ids, bad, more, err := draftDirs(s.opts.Dir)
	if err != nil {
		s.metas = map[string]metaEntry{}
		return Listing{Configured: true, Problem: folderProblem(err), Missing: errors.Is(err, fs.ErrNotExist), Drafts: []Summary{}}
	}
	metas := make(map[string]metaEntry, len(ids))
	list := make([]Summary, 0, len(ids)+len(bad))
	for _, id := range ids {
		dir := filepath.Join(s.opts.Dir, id)
		fp, problem := statDraft(dir)
		e, ok := s.metas[id]
		if !ok || e.fp != fp {
			e = metaEntry{fp: fp}
			if problem == nil {
				var data []byte
				if data, problem = readLimited(dir, MetaName, MaxMetaSize); problem == nil {
					e.sum, problem = parseMeta(id, data)
				}
			}
			if problem != nil {
				e.sum = Summary{ID: id, Problem: Problem(problem)}
			}
			e.sum.Changed = fp.newest()
			e.sum.Version = fp.version()
		}
		metas[id] = e
		list = append(list, e.sum)
	}
	s.metas = metas
	for _, name := range bad {
		var changed time.Time
		if fi, err := os.Lstat(filepath.Join(s.opts.Dir, name)); err == nil {
			changed = fi.ModTime().UTC()
		}
		list = append(list, Summary{
			ID:      redact.Line(name, 64),
			Changed: changed,
			Problem: "the folder name is not a valid draft id (lower-case letters, digits, \".\", \"_\" and \"-\", at most 64 characters, starting with a letter or digit)",
		})
	}
	sortSummaries(list)
	return Listing{Configured: true, Available: true, Drafts: list, More: more}
}

func folderProblem(err error) string {
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return "The drafts folder does not exist (yet)."
	case errors.Is(err, fs.ErrPermission):
		return "The drafts folder cannot be read (permission denied)."
	}
	return "The drafts folder cannot be read."
}

// ErrNotFound says that there is no such draft, or that the section is not
// set up.
var ErrNotFound = errors.New("no such draft")

// Get reads one draft completely: metadata, the rendered description and
// the parsed diff. A draft that cannot be read is returned with Readable
// false and its problem.
func (s *Service) Get(id string) (Detail, error) {
	d, err := s.get(id)
	d.Author = s.opts.Author
	d.AuthorAvatar = s.opts.AuthorAvatar
	return d, err
}

func (s *Service) get(id string) (Detail, error) {
	if s.opts.Dir == "" && id == SampleID {
		return s.sample(), nil
	}
	if s.opts.Dir == "" || !ValidID(id) {
		return Detail{}, ErrNotFound
	}
	dir := filepath.Join(s.opts.Dir, id)
	fi, err := os.Lstat(dir)
	if err != nil || !fi.IsDir() {
		return Detail{}, ErrNotFound
	}
	fp, problem := statDraft(dir)
	if d, ok := s.cached(id, fp); ok {
		return d, nil
	}
	var d Detail
	if problem == nil {
		d, problem = readDetail(dir, id)
	}
	if problem != nil {
		d = Detail{Draft: Summary{ID: id, Problem: Problem(problem)}}
	}
	d.Draft.Changed = fp.newest()
	d.Draft.Version = fp.version()
	s.keep(id, fp, d)
	return d, nil
}

// readDetail reads the three files of a draft and renders them.
func readDetail(dir, id string) (Detail, error) {
	var d Detail
	meta, err := readLimited(dir, MetaName, MaxMetaSize)
	if err != nil {
		return d, err
	}
	if d.Draft, err = parseMeta(id, meta); err != nil {
		return d, err
	}
	body, err := readLimited(dir, BodyName, MaxBodySize)
	if err != nil {
		return d, err
	}
	diff, err := readLimited(dir, PatchName, MaxDiffSize)
	if err != nil {
		return d, err
	}
	d.BodyHTML = RenderMarkdown(string(body))
	d.BodyGitHub = RenderMarkdownGitHub(string(body))
	pd := ParseDiff(string(diff))
	d.Diff = &pd
	return d, nil
}

// cached is the draft as it was last read, if its files have not changed.
func (s *Service) cached(id string, fp fingerprint) (Detail, bool) {
	s.detailMu.Lock()
	defer s.detailMu.Unlock()
	s.uses++
	e, ok := s.details[id]
	if !ok || e.fp != fp {
		return Detail{}, false
	}
	e.use = s.uses
	return e.d, true
}

// keep remembers a read draft and forgets those used longest ago.
func (s *Service) keep(id string, fp fingerprint, d Detail) {
	s.detailMu.Lock()
	defer s.detailMu.Unlock()
	s.uses++
	s.details[id] = &detailEntry{fp: fp, d: d, use: s.uses}
	for len(s.details) > detailCacheSize {
		oldest, min := "", 0
		for k, e := range s.details {
			if oldest == "" || e.use < min {
				oldest, min = k, e.use
			}
		}
		delete(s.details, oldest)
	}
}

// Handler is what Register needs (server.Server has it).
type Handler interface {
	Handle(pattern string, h http.Handler)
}

// Register adds the read-only endpoints:
//
//	GET /api/prdrafts             the list (Listing)
//	GET /api/prdrafts/draft/{id}  one draft (Detail)
//	GET /api/prdrafts/stream      Server-Sent Events: "drafts" with a Listing
//	GET /frames/mermaid.html      the sandboxed diagram frame (mermaidframe.go)
func (s *Service) Register(h Handler) {
	h.Handle("GET /api/prdrafts", http.HandlerFunc(s.handleList))
	h.Handle("GET /api/prdrafts/draft/{id}", http.HandlerFunc(s.handleDraft))
	h.Handle("GET /api/prdrafts/stream", http.HandlerFunc(s.handleStream))
	h.Handle("GET "+MermaidFramePath, http.HandlerFunc(s.handleMermaidFrame))
	s.registerCompare(h)
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	b, err := json.Marshal(v)
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	w.Write(b)
}

func (s *Service) handleList(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.List())
}

func (s *Service) handleDraft(w http.ResponseWriter, r *http.Request) {
	d, err := s.Get(r.PathValue("id"))
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "This draft does not exist (any more)."})
		return
	}
	writeJSON(w, http.StatusOK, d)
}

// refresh scans and, when the listing changed, sends it to every stream.
func (s *Service) refresh() {
	n := s.order.Begin()
	l := s.List()
	data, err := json.Marshal(l)
	if err != nil {
		s.opts.Log.Printf("pr drafts: cannot encode the list: %v", err)
		return
	}
	// The sum leaves the check time out: it moves with every look.
	at := l.CheckedAt
	l.CheckedAt = time.Time{}
	same, _ := json.Marshal(l)
	sum := sha256.Sum256(same)
	s.order.Keep(n, func() { s.send(sum, data, at) })
}

// send keeps a listing and tells the streams.
func (s *Service) send(sum [sha256.Size]byte, data []byte, at time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	changed := sum != s.lastSum || s.lastData == nil
	if s.opts.OnCheck != nil {
		s.opts.OnCheck(changed)
	}
	if !changed && at.Sub(s.lastSent) < CheckedEvery {
		return
	}
	s.lastSum, s.lastData, s.lastSent = sum, data, at
	for sub := range s.subs {
		select {
		case sub.ch <- data:
		default:
			// Too slow: close it; the browser reconnects and starts fresh.
			delete(s.subs, sub)
			close(sub.ch)
		}
	}
}

var errTooManyStreams = errors.New("too many open PR preview streams")

func (s *Service) subscribe() (*subscriber, []byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.subs) >= s.opts.MaxStreams {
		return nil, nil, errTooManyStreams
	}
	sub := &subscriber{ch: make(chan []byte, streamBuffer)}
	s.subs[sub] = struct{}{}
	select {
	case s.wake <- struct{}{}:
	default:
	}
	return sub, s.lastData, nil
}

func (s *Service) unsubscribe(sub *subscriber) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.subs[sub]; ok {
		delete(s.subs, sub)
		close(sub.ch)
	}
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// Every is the time between two scans that no change asked for.
func (s *Service) Every() time.Duration {
	if d := s.every.Load(); d > 0 {
		return time.Duration(d)
	}
	return s.opts.Interval
}

func (s *Service) subscribers() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.subs)
}

// Watchers returns the number of open live streams.
func (s *Service) Watchers() int { return s.subscribers() }

// SafetyEvery is the time between two scans while the folder is watched.
const SafetyEvery = time.Minute

// Run scans the folder while at least one stream is open, until ctx ends: at
// every change of a file in it, and on a timer (every SafetyEvery with a watch,
// else every Interval). With no stream open it holds no watch and no timer, so
// nothing is read while nobody looks at the section.
func (s *Service) Run(ctx context.Context) {
	for {
		for s.subscribers() == 0 {
			select {
			case <-ctx.Done():
				return
			case <-s.wake:
			}
		}
		s.follow(ctx)
		if ctx.Err() != nil {
			return
		}
	}
}

// follow scans for as long as a stream is open.
func (s *Service) follow(ctx context.Context) {
	changed := make(chan struct{}, 1)
	// With no folder set there is nothing to watch (an empty name would stand
	// for the folder the server runs in).
	every := s.opts.Interval
	if s.opts.Dir != "" {
		files := &push.Files{Event: "drafts", Source: func() []string { return push.Tree(s.opts.Dir) }}
		stop := files.Start(func(string, any) {
			select {
			case changed <- struct{}{}:
			default:
			}
		})
		defer stop()
		// With the watch at work the timer only covers a missed change.
		if files.Covered() {
			every = max(every, SafetyEvery)
		}
	}
	s.every.Store(int64(every))
	s.refresh() // what changed before the watch was there
	t := time.NewTicker(every)
	defer t.Stop()
	for s.subscribers() > 0 {
		select {
		case <-ctx.Done():
			return
		case <-changed:
		case <-s.wake: // a stream came or went
			continue
		case <-t.C: // keeps the time of the last check current
		}
		if s.subscribers() > 0 {
			s.refresh()
		}
	}
}

func (s *Service) handleStream(w http.ResponseWriter, r *http.Request) {
	s.refresh()
	sub, first, err := s.subscribe()
	if err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": err.Error()})
		return
	}
	defer s.unsubscribe(sub)
	h := w.Header()
	h.Set("Content-Type", "text/event-stream; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	rc := http.NewResponseController(w)
	var id uint64
	write := func(text string) bool {
		_ = rc.SetWriteDeadline(time.Now().Add(10 * time.Second))
		if _, err := io.WriteString(w, text); err != nil {
			return false
		}
		return rc.Flush() == nil
	}
	send := func(data []byte) bool {
		id++
		return write(fmt.Sprintf("id: %d\nevent: drafts\ndata: %s\n\n", id, data))
	}
	if !write("retry: 3000\n\n") || !send(first) {
		return
	}
	keep := time.NewTicker(s.opts.KeepAlive)
	defer keep.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case data, ok := <-sub.ch:
			if !ok || !send(data) {
				return
			}
		case <-keep.C:
			if !write(": keep-alive\n\n") {
				return
			}
		}
	}
}

// Reread reads the drafts folder now, sends the list to its streams and
// reports why the folder could not be read.
func (s *Service) Reread() error {
	s.refresh()
	if l := s.List(); l.Configured && !l.Available {
		return errors.New(l.Problem)
	}
	return nil
}
