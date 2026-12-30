package activity

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"io"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"agentmonitor/internal/model"
	"agentmonitor/internal/redact"
)

// The history file.
//
// Orca prunes its own mail history, and the program rebuilds its history from
// what Orca still holds, so a restart after a prune would lose it. A Record
// appends every line of the history to a file of the program's own (beside
// the configuration file), gives the newest back at the next start and the
// older ones a week at a time (Older).
//
// The file is JSON lines: a header line, then one line per event:
//
//	{"format":"agent-monitor activity log","version":1,"started":"2026-03-03T09:40:00Z"}
//	{"id":"m…","time":"2026-12-07T07:42:09.133Z","kind":"task","bot":"harbor","to":["harbor-reviewer"],"teams":["harbor"],"mail":true,"text":"Harbor delivered a task to Harbor-Reviewer","subject":"tidy the release notes"}
//
// A line may come again with the same id and newer content (a day's
// summary of skipped rounds that counted one more, a bot's last activity
// that moved): the last one in the file is the line; older versions are
// left out when read and dropped when the file is rewritten.
//
// The file is never read whole into memory: it is read line by line, and
// what is kept in memory is bounded: per line its id, time and a hash of
// its content (to leave out what it holds already and old versions), per
// day a count, and the newest lines, given back at the start.
//
// Safety:
//   - one writer: the file is written only while this process holds an
//     exclusive lock of the operating system on "<file>.lock" (released by
//     the system when the process ends, also on a crash); another program
//     on the same file reads it but adds nothing;
//   - every line is appended with one write and ends with a line break, so
//     a crash leaves at worst a last line without one (a torn tail), which
//     is dropped without fuss at the next start;
//   - the file is only ever rewritten (retention, size limit) by writing a
//     new file beside it, syncing it and renaming it over the old one;
//   - a file that cannot be read (anything but a torn tail) is set aside
//     as "<file>.corrupt-<time>" with a notice, its readable lines are
//     kept, and a new record starts; it is never fatal;
//   - every text is redacted again when it is written and when it is read.

// RecordFormat and RecordVersion are the header line's values.
const (
	RecordFormat  = "agent-monitor activity log"
	RecordVersion = 1
)

// Limits of one line of the record.
const (
	recordMaxLine    = 64 << 10
	recordMaxText    = 400
	recordMaxSubject = 120
	recordMaxTo      = 64
)

// OlderDays is how many days that hold lines one page of older lines
// (Older) covers, and OlderMax the most lines one page gives.
const (
	OlderDays = 7
	OlderMax  = 10000
)

// retentionSlack: a line older than the retention by this much starts a
// rewrite when the next lines are appended (so the file is not rewritten
// for every line that ages out).
const retentionSlack = time.Hour

var (
	recordIDRe   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$`)
	recordBotRe  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
	recordKindRe = regexp.MustCompile(`^[a-z]{1,24}$`)
	recordTeamRe = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,31}$`)
)

// errLocked: another process holds the record's lock.
var errLocked = errors.New("locked by another process")

// RecordOptions configure a Record.
type RecordOptions struct {
	// Path is the record file. Its folder must exist.
	Path string
	// Days a line is kept; 0 keeps lines by size only.
	Days int
	// MaxBytes bounds the file's size (below 1: 20 MB); the oldest lines
	// go first, down to three quarters of it.
	MaxBytes int64
	Now      func() time.Time
	Log      *log.Logger
	// Location is the time zone of the days Older counts in (nil: the
	// program's local time).
	Location *time.Location
}

// keyInfo is what the record remembers of each line it holds: the time
// and a hash of the content of its newest version.
type keyInfo struct {
	t int64
	h uint64
	n int64 // its size in the file (0 while it is not written yet)
}

func (k keyInfo) same(o keyInfo) bool { return k.t == o.t && k.h == o.h }

// dayInfo counts the lines of one day (in the record's time zone) and
// remembers the earliest.
type dayInfo struct {
	n   int
	min int64
}

// recordIndex is what one read of the file tells.
type recordIndex struct {
	loc     *time.Location // of the day keys
	keys    map[string]keyInfo
	days    map[string]*dayInfo
	size    int64
	oldest  time.Time
	started time.Time
	kept    int64 // bytes of the newest versions of the lines
}

// Record is the history file. Create it with OpenRecord;
// a nil *Record does nothing.
type Record struct {
	path string
	now  func() time.Time
	log  *log.Logger
	loc  *time.Location

	mu       sync.Mutex
	cond     *sync.Cond
	days     int
	maxBytes int64
	lock     io.Closer // held while this process may write
	f        *os.File  // append handle; nil while not writing
	ix       recordIndex
	pending  []model.Event
	queued   uint64
	written  uint64
	closed   bool
	level    string // the notice's level, "" for none
	notice   string
	kick     chan struct{}
	done     chan struct{}
	finished chan struct{}
}

type recordLine struct {
	ID      string    `json:"id"`
	Time    time.Time `json:"time"`
	Kind    string    `json:"kind"`
	Bot     string    `json:"bot"`
	To      []string  `json:"to"`
	Teams   []string  `json:"teams"`
	Mail    bool      `json:"mail"`
	Text    string    `json:"text"`
	Subject string    `json:"subject"`
}

type recordHeader struct {
	Format  string    `json:"format"`
	Version int       `json:"version"`
	Started time.Time `json:"started,omitzero"`
}

// OpenRecord opens (or starts) the record at o.Path and returns it with
// the newest lines it holds (what the log keeps: the newest 300 and the
// newest 30 of every team), oldest first. It never fails: a record it
// cannot write is opened for reading only, a file it cannot read is set
// aside, and Notice says what happened.
func OpenRecord(o RecordOptions) (*Record, []model.Event) {
	r := newRecord(o.withDefaults())
	now := r.now()

	// The lock file is made at the record's first start and never written
	// to: its time tells when a record from before "started" was written
	// down began.
	var lockMade time.Time
	if fi, err := os.Stat(o.Path + ".lock"); err == nil {
		lockMade = fi.ModTime()
	}
	lock, err := lockFile(o.Path + ".lock")
	if err != nil {
		return r, r.readOnly(err, now)
	}
	r.lock = lock
	_ = os.Remove(o.Path + ".tmp") // a rewrite a crash interrupted; there is mostly none
	return r, r.load(lockMade, now)
}

func (o RecordOptions) withDefaults() RecordOptions {
	o.Days = max(o.Days, 0)
	if o.MaxBytes < 1 {
		o.MaxBytes = 20 << 20
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Log == nil {
		o.Log = log.New(io.Discard, "", 0)
	}
	if o.Location == nil {
		o.Location = time.Local
	}
	return o
}

func newRecord(o RecordOptions) *Record {
	r := &Record{
		path: o.Path, now: o.Now, log: o.Log, loc: o.Location, days: o.Days, maxBytes: o.MaxBytes,
		kick: make(chan struct{}, 1), done: make(chan struct{}), finished: make(chan struct{}),
	}
	r.ix = r.emptyIndex()
	r.cond = sync.NewCond(&r.mu)
	return r
}

// readOnly shows what a record that cannot be locked holds, without ever
// touching it, and says why.
func (r *Record) readOnly(lockErr error, now time.Time) []model.Event {
	name := filepath.Base(r.path)
	if ix, info, err := r.index(r.path); err == nil && info.problem == "" && !info.newer {
		r.ix = ix
	}
	if errors.Is(lockErr, errLocked) {
		r.setNotice("info", fmt.Sprintf("Another server writes the history file %s; this one adds nothing to it.", name))
	} else {
		r.setNotice("warn", fmt.Sprintf("The history file %s cannot be written (%s), so new activity will not be kept.", name, plainErr(lockErr)))
	}
	close(r.finished)
	r.closed = true
	return r.tail(r.path, now)
}

// load reads the locked record, sets aside or rewrites what needs it, starts
// the writer and returns the newest lines.
func (r *Record) load(lockMade, now time.Time) []model.Event {
	name := filepath.Base(r.path)
	ix, info, err := r.index(r.path)
	src := r.path
	rewrite := info.torn || info.missingHeader || ix.started.IsZero()
	switch {
	case err != nil && !errors.Is(err, fs.ErrNotExist):
		r.giveUp(fmt.Sprintf("The history file %s cannot be read (%s), so new activity will not be kept.", name, plainErr(err)))
		return nil
	case info.newer:
		r.giveUp(fmt.Sprintf("The history file %s was written by a newer version of the server; it is left as it is and new activity will not be kept.", name))
		return nil
	case info.problem != "":
		aside, ok := r.setAside(info.problem, len(ix.keys), now)
		if !ok {
			return nil
		}
		src, rewrite = aside, true
	}
	if ix.started.IsZero() {
		ix.started = r.startOf(ix, info, lockMade, now)
	}
	r.ix.started = ix.started
	if rewrite || r.overgrown(ix, now) {
		if err := r.rewrite(src, ix, now); err != nil {
			r.giveUp(r.unwritable(err))
			return nil
		}
	} else {
		r.ix = ix
		if err := r.openAppend(); err != nil {
			r.giveUp(r.unwritable(err))
			return r.tail(r.path, now)
		}
	}
	lines := r.tail(r.path, now)
	go r.run()
	return lines
}

// overgrown reports whether the file holds lines past the retention or the
// size limit, or old versions of lines.
func (r *Record) overgrown(ix recordIndex, now time.Time) bool {
	return r.tooOld(ix.oldest, now, 0) || ix.size > r.maxBytes || ix.kept < ix.size-int64(len(headerLine(ix.started)))
}

func (r *Record) unwritable(err error) string {
	return fmt.Sprintf("The history file %s cannot be written (%s), so new activity will not be kept.", filepath.Base(r.path), plainErr(err))
}

// giveUp shows why nothing more is kept and releases the record.
func (r *Record) giveUp(notice string) {
	r.setNotice("warn", notice)
	r.release()
}

// setAside renames a record that cannot be read, so that a new one can be
// started with its readable lines.
func (r *Record) setAside(problem string, lines int, now time.Time) (aside string, ok bool) {
	name := filepath.Base(r.path)
	aside = fmt.Sprintf("%s.corrupt-%s", r.path, now.UTC().Format("20060102T150405Z"))
	if err := os.Rename(r.path, aside); err != nil {
		r.giveUp(fmt.Sprintf("The history file %s cannot be read (%s) nor set aside (%s), so new activity will not be kept.", name, problem, plainErr(err)))
		return "", false
	}
	r.setNotice("warn", fmt.Sprintf("The history file %s could not be read (%s); it was set aside as %s and a new one started (lines kept: %d).",
		name, problem, filepath.Base(aside), lines))
	r.log.Printf("history file: could not be read (%s); set aside as %s", problem, aside)
	return aside, true
}

// startOf dates a record from before the start was written down: it began
// when its lock file was made (the first start that kept it), else it has
// kept lines since its oldest one; a new one from now on.
func (r *Record) startOf(ix recordIndex, info recordInfo, lockMade, now time.Time) time.Time {
	switch {
	case info.missingHeader && !fileExists(r.path) && lockMade.IsZero():
		return now
	case !lockMade.IsZero() && !lockMade.After(now):
		return lockMade
	case !ix.oldest.IsZero() && ix.oldest.Before(now):
		return ix.oldest
	}
	return now
}

func plainErr(err error) string {
	var pe *fs.PathError
	if errors.As(err, &pe) {
		err = pe.Err
	}
	return err.Error()
}

func headerLine(started time.Time) []byte {
	h, _ := json.Marshal(recordHeader{Format: RecordFormat, Version: RecordVersion, Started: started.UTC()})
	return append(h, '\n')
}

func (r *Record) emptyIndex() recordIndex {
	return recordIndex{loc: r.loc, keys: map[string]keyInfo{}, days: map[string]*dayInfo{}}
}

func (ix *recordIndex) day(t time.Time) string {
	return t.In(ix.loc).Format("2006-01-02")
}

// tooOld reports whether a line of time t is past the retention by more
// than slack.
func (r *Record) tooOld(t, now time.Time, slack time.Duration) bool {
	return r.days > 0 && !t.IsZero() && t.Before(now.Add(-time.Duration(r.days)*24*time.Hour-slack))
}

func (r *Record) setNotice(level, text string) {
	r.level, r.notice = level, redact.Line(text, 300)
}

// release gives up writing (keeps nothing more).
func (r *Record) release() {
	if r.lock != nil {
		_ = r.lock.Close() // the system drops the lock with the process anyway
		r.lock = nil
	}
	r.closed = true
	close(r.finished)
}

// Notice returns a notice about the record for the page ("" when all is
// well) and its level ("info" or "warn").
func (r *Record) Notice() (level, text string) {
	if r == nil {
		return "", ""
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.level, r.notice
}

// Path returns the record file.
func (r *Record) Path() string {
	if r == nil {
		return ""
	}
	return r.path
}

// Started returns since when the record has kept lines (zero for none).
func (r *Record) Started() time.Time {
	if r == nil {
		return time.Time{}
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.ix.started
}

// Writing reports whether this process adds lines to the record.
func (r *Record) Writing() bool {
	if r == nil {
		return false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return !r.closed
}

// SetLimits changes the retention (0: by size only) and the size limit
// (a configuration reload); they apply when lines are next appended.
func (r *Record) SetLimits(days int, maxBytes int64) {
	if r == nil || days < 0 || maxBytes < 1 {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.days, r.maxBytes = days, maxBytes
}

// Add queues events to be appended (in this order). An event the record
// holds already with the same content is left out; one with the same id
// and new content (a day's summary that counted on) is a new version. It
// never waits for the disk.
func (r *Record) Add(events []model.Event) {
	if r == nil || len(events) == 0 {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return
	}
	n := 0
	for _, e := range events {
		if e.ID == "" {
			continue
		}
		k := keyInfo{t: e.Time.UnixNano(), h: lineHash(e)}
		if old, ok := r.ix.keys[e.ID]; ok && old.same(k) {
			continue
		}
		r.ix.note(e.ID, k)
		r.pending = append(r.pending, e)
		n++
	}
	if n == 0 {
		return
	}
	r.queued += uint64(n)
	select {
	case r.kick <- struct{}{}:
	default:
	}
}

// note enters the newest version of a line into the index (an older
// version no longer counts for its day nor for the bytes kept).
func (ix *recordIndex) note(id string, k keyInfo) {
	if old, ok := ix.keys[id]; ok {
		od := ix.day(time.Unix(0, old.t))
		if d := ix.days[od]; d != nil {
			d.n--
			if d.n <= 0 {
				delete(ix.days, od)
			}
		}
		ix.kept -= old.n
	}
	ix.keys[id] = k
	ix.kept += k.n
	day := ix.day(time.Unix(0, k.t))
	d := ix.days[day]
	if d == nil {
		d = &dayInfo{min: k.t}
		ix.days[day] = d
	}
	d.n++
	if k.t < d.min {
		d.min = k.t
	}
	if t := time.Unix(0, k.t); ix.oldest.IsZero() || t.Before(ix.oldest) {
		ix.oldest = t
	}
}

// Flush waits until every queued event is on disk (or the record closed).
func (r *Record) Flush() {
	if r == nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	for !r.closed && r.written < r.queued {
		r.cond.Wait()
	}
}

// Close writes what is queued, stops the writer and releases the lock.
func (r *Record) Close() {
	if r == nil {
		return
	}
	r.mu.Lock()
	if r.lock == nil {
		r.mu.Unlock()
		return
	}
	select {
	case <-r.done:
	default:
		close(r.done)
	}
	r.mu.Unlock()
	<-r.finished
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.f != nil {
		_ = r.f.Close() // every line was written at once: nothing is left to flush
		r.f = nil
	}
	if r.lock != nil {
		_ = r.lock.Close() // the system drops the lock with the process anyway
		r.lock = nil
	}
}

// run is the one writer: it appends what Add queued.
func (r *Record) run() {
	defer close(r.finished)
	for {
		select {
		case <-r.kick:
			r.writePending()
		case <-r.done:
			r.writePending()
			r.mu.Lock()
			r.closed = true
			r.cond.Broadcast()
			r.mu.Unlock()
			return
		}
	}
}

func (r *Record) writePending() {
	r.mu.Lock()
	batch := r.pending
	r.pending = nil
	f := r.f
	r.mu.Unlock()
	if len(batch) == 0 {
		return
	}
	var buf bytes.Buffer
	for _, e := range batch {
		if b, err := encodeLine(e); err == nil {
			buf.Write(b)
		}
	}
	var err error
	switch {
	case buf.Len() == 0:
	case f == nil:
		err = errors.New("the record is not open")
	default:
		_, err = f.Write(buf.Bytes())
	}
	r.mu.Lock()
	if err != nil {
		r.log.Printf("history file: cannot be written: %v", err)
	} else {
		r.ix.size += int64(buf.Len())
	}
	now := r.now()
	trim := err == nil && (r.ix.size > r.maxBytes || r.tooOld(r.ix.oldest, now, retentionSlack))
	var ix recordIndex
	if trim {
		// A copy of the index: Add changes it while the file is rewritten.
		ix = recordIndex{loc: r.ix.loc, keys: make(map[string]keyInfo, len(r.ix.keys))}
		for k, v := range r.ix.keys {
			ix.keys[k] = v
		}
	}
	if !trim {
		r.written += uint64(len(batch))
		r.cond.Broadcast()
	}
	r.mu.Unlock()
	if !trim {
		return
	}
	// Only this goroutine writes the file, so the disk work needs no lock.
	if err := r.rewrite(r.path, ix, now); err != nil {
		r.log.Printf("history file: cannot be trimmed: %v", err)
	}
	r.mu.Lock()
	r.written += uint64(len(batch))
	r.cond.Broadcast()
	r.mu.Unlock()
}

// rewrite writes a new record from the file src (the record itself, or a
// file set aside) with the newest version of every line that is within
// the retention and, past the size limit, only the newest that fit in
// three quarters of it, by writing a new file beside the record, syncing
// it and renaming it over the record; then it opens the new file for
// appending and indexes it. Only the writer (or OpenRecord before the
// writer starts) calls it. When anything fails the record stays as it
// was and appending goes on.
func (r *Record) rewrite(src string, ix recordIndex, now time.Time) error {
	r.mu.Lock()
	days, maxBytes, started := r.days, r.maxBytes, r.ix.started
	r.mu.Unlock()
	keep := keeper{ix: ix}
	if days > 0 {
		keep.cutoff = now.Add(-time.Duration(days) * 24 * time.Hour).UnixNano()
	}
	skip, err := keep.surplus(src, maxBytes)
	if err != nil {
		return err
	}
	tmp := r.path + ".tmp"
	if err := keep.write(tmp, src, headerLine(started), skip); err != nil {
		return err
	}
	if err := r.swapIn(tmp); err != nil {
		return err
	}
	syncDir(filepath.Dir(r.path))
	if err := r.reindex(started); err != nil {
		return err
	}
	return r.openAppend()
}

// keeper says which lines a rewrite keeps.
type keeper struct {
	ix     recordIndex
	cutoff int64 // the oldest time kept, in Unix nanoseconds (0: any)
}

func (k keeper) keeps(l model.Event) bool {
	v := keyInfo{t: l.Time.UnixNano(), h: lineHash(l)}
	cur, ok := k.ix.keys[l.ID]
	return ok && cur.same(v) && (k.cutoff == 0 || v.t >= k.cutoff)
}

// surplus is how many bytes to leave out at the start (the oldest written)
// for the size limit.
func (k keeper) surplus(src string, maxBytes int64) (int64, error) {
	var total int64
	if err := scanLines(src, func(l model.Event, raw int) {
		if k.keeps(l) {
			total += int64(raw)
		}
	}); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return 0, err
	}
	if total > maxBytes {
		return total - maxBytes*3/4, nil
	}
	return 0, nil
}

// write writes the kept lines of src as a new record at path and syncs it.
// Nothing stays at path when it fails.
func (k keeper) write(path, src string, header []byte, skip int64) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	// The writer keeps its first error, which Flush returns.
	w := bufio.NewWriter(f)
	_, _ = w.Write(header)
	err = k.copy(w, src, skip)
	if err == nil {
		err = w.Flush()
	}
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = os.Remove(path) // the first error is the one to report
	}
	return err
}

func (k keeper) copy(w *bufio.Writer, src string, skip int64) error {
	var lines []model.Event // kept in order, to sort by time before writing
	var skipped int64
	err := scanLines(src, func(l model.Event, raw int) {
		if !k.keeps(l) {
			return
		}
		if skipped < skip {
			skipped += int64(raw)
			return
		}
		lines = append(lines, l)
		if len(lines) >= 4096 {
			flushSorted(w, lines)
			lines = lines[:0]
		}
	})
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	flushSorted(w, lines)
	return nil
}

func (r *Record) swapIn(tmp string) error {
	// The append handle is closed only now, just before the rename (which
	// Windows needs), and opened again whatever the rename did.
	r.mu.Lock()
	old := r.f
	r.f = nil
	r.mu.Unlock()
	if old != nil {
		_ = old.Close() // every line was written at once: nothing is left to flush
	}
	err := os.Rename(tmp, r.path)
	if err != nil {
		_ = os.Remove(tmp) // the rename's error is the one to report
		if f, oerr := os.OpenFile(r.path, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o600); oerr == nil {
			r.mu.Lock()
			r.f = f
			r.mu.Unlock()
		}
	}
	return err
}

func (r *Record) reindex(started time.Time) error {
	nix, _, err := r.index(r.path)
	if err != nil {
		return err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	nix.started = started
	// What was queued while the file was rewritten is not in it yet.
	for _, e := range r.pending {
		nix.note(e.ID, keyInfo{t: e.Time.UnixNano(), h: lineHash(e)})
	}
	r.ix = nix
	return nil
}

// flushSorted writes a batch of lines in time order (a resumed reading
// appends lines dated earlier than some before them).
func flushSorted(w *bufio.Writer, lines []model.Event) {
	sort.SliceStable(lines, func(i, j int) bool { return lines[i].Time.Before(lines[j].Time) })
	for _, l := range lines {
		if b, err := encodeLine(l); err == nil {
			_, _ = w.Write(b) // Flush returns the writer's first error
		}
	}
}

func (r *Record) openAppend() error {
	f, err := os.OpenFile(r.path, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o600)
	if err != nil {
		return err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.f = f
	return nil
}

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// syncDir makes a rename durable where the system allows it.
func syncDir(dir string) {
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync() // not every system can sync a folder
		_ = d.Close()
	}
}

// lineHash is a hash of what a line says (to tell its versions apart).
func lineHash(e model.Event) uint64 {
	h := fnv.New64a()
	fmt.Fprintf(h, "%d\x00%s\x00%s\x00%s\x00%s\x00%v\x00%s", e.Time.UnixNano(), e.Kind, e.Bot, strings.Join(e.To, ","),
		redact.Line(e.Text, recordMaxText), e.Mail, redact.Line(e.Subject, recordMaxSubject))
	return h.Sum64()
}

// encodeLine renders one event as a line of the record, redacted.
func encodeLine(e model.Event) ([]byte, error) {
	l := recordLine{
		ID: e.ID, Time: e.Time.UTC(), Kind: e.Kind, Bot: e.Bot, To: e.To, Teams: e.Teams, Mail: e.Mail,
		Text: redact.Line(e.Text, recordMaxText), Subject: redact.Line(e.Subject, recordMaxSubject),
	}
	if l.To == nil {
		l.To = []string{}
	}
	if l.Teams == nil {
		l.Teams = []string{}
	}
	if err := checkLine(l); err != nil {
		return nil, err
	}
	b, err := json.Marshal(l)
	if err != nil {
		return nil, err
	}
	return append(b, '\n'), nil
}

type (
	// OlderRange says which days a page of older lines covers (see model).
	OlderRange = model.OlderRange
	// OlderPage is one page of older lines (see model).
	OlderPage = model.OlderPage
)

// Holds returns the time of the line the record holds with this id.
func (r *Record) Holds(id string) (time.Time, bool) {
	if r == nil {
		return time.Time{}, false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	k, ok := r.ix.keys[id]
	if !ok {
		return time.Time{}, false
	}
	return time.Unix(0, k.t).UTC(), true
}

// Range returns the page of lines before the time before: the newest
// OlderDays days that hold such lines (days without lines are skipped),
// or nil when there are none.
func (r *Record) Range(before time.Time) *OlderRange {
	if r == nil || before.IsZero() {
		return nil
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	days := r.olderDaysLocked(before)
	if len(days) == 0 {
		return nil
	}
	return &OlderRange{Before: before.UTC(), From: days[0], To: days[len(days)-1]}
}

func (r *Record) olderDaysLocked(before time.Time) []string {
	bd := r.ix.day(before)
	var out []string
	for d, info := range r.ix.days {
		if d < bd || (d == bd && info.min < before.UnixNano()) {
			out = append(out, d)
		}
	}
	sort.Sort(sort.Reverse(sort.StringSlice(out)))
	if len(out) > OlderDays {
		out = out[:OlderDays]
	}
	return out
}

// Older returns the page of lines before the time before (see Range),
// newest first, at most OlderMax (the newest), read from the file line
// by line, and the next page.
func (r *Record) Older(before time.Time) OlderPage {
	page := OlderPage{Events: []model.Event{}}
	if r == nil || before.IsZero() {
		return page
	}
	r.mu.Lock()
	days := r.olderDaysLocked(before)
	keys := r.ix.keys
	loc := r.ix.loc
	r.mu.Unlock()
	if len(days) == 0 {
		return page
	}
	want := map[string]bool{}
	for _, d := range days {
		want[d] = true
	}
	b := before.UnixNano()
	var found []model.Event
	// A file that cannot be read gives the lines read until then.
	_ = scanLines(r.path, func(l model.Event, _ int) {
		if l.Time.UnixNano() < b && want[l.Time.In(loc).Format("2006-01-02")] {
			found = append(found, l)
		}
	})
	// Only the newest version of each line (the index says which).
	var lines []model.Event
	r.mu.Lock()
	for _, l := range found {
		if cur, ok := keys[l.ID]; ok && cur.same(keyInfo{t: l.Time.UnixNano(), h: lineHash(l)}) {
			lines = append(lines, l)
		}
	}
	r.mu.Unlock()
	sort.SliceStable(lines, func(i, j int) bool {
		if lines[i].Time.Equal(lines[j].Time) {
			return lines[i].ID > lines[j].ID
		}
		return lines[i].Time.After(lines[j].Time)
	})
	next := r.startOfDay(days[len(days)-1])
	if len(lines) > OlderMax {
		lines = lines[:OlderMax]
		next = lines[len(lines)-1].Time
	}
	page.Events = lines
	page.Next = r.Range(next)
	return page
}

// startOfDay is the first moment of a day key in the record's time zone.
func (r *Record) startOfDay(day string) time.Time {
	t, err := time.ParseInLocation("2006-01-02", day, r.loc)
	if err != nil {
		return time.Time{}
	}
	return t
}
