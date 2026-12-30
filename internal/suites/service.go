package suites

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"agentmonitor/internal/filewatch"
	"agentmonitor/internal/redact"
)

// Settings say which queue to show; the program passes them at start and
// on every reload of the configuration.
type Settings struct {
	Dir     string // the folder that holds queue.json ("" means no panel)
	Command string // the queue tool ("" means watch-only)
	// Repos maps a project key (lower case) to the folder of its clone, for
	// the subject lines of commits ("" or missing: no subject).
	Repos map[string]string
}

// How often a watched queue is looked at besides the change notifications
// (a safety net), and without notifications.
const (
	safetyNet = 5 * time.Second
	pollEvery = time.Second
)

// Service keeps the queue current while a page is open. It reads nothing
// while nobody watches.
type Service struct {
	log *log.Logger
	now func() time.Time

	mu       sync.Mutex
	set      Settings
	view     View
	logs     map[string]string // entry id -> its log path, as the queue file names it
	subjects map[string]string // repo folder + sha -> subject line ("" when unknown)
	sum      [32]byte
	rev      int
	scanned  time.Time
	watched  bool
	cancel   context.CancelFunc
	done     chan struct{}
	onChange func(View)
	onCheck  func(changed bool)
	notified bool
	watchKey string
	// runMu allows one action at a time (see Run).
	runMu sync.Mutex
	wake  chan struct{}
	// reading is the ask of the power mode on its way (see SetMode).
	readMu  sync.Mutex
	reading *modeRead
	// scanMu keeps one scan at a time.
	scanMu sync.Mutex
}

// New makes a service. onChange is called (from the service's own
// goroutine, with no lock held) whenever a scan finds the queue changed.
func New(l *log.Logger, now func() time.Time, onChange func(View)) *Service {
	if l == nil {
		l = log.New(io.Discard, "", 0)
	}
	if now == nil {
		now = time.Now
	}
	return &Service{log: l, now: now, onChange: onChange, wake: make(chan struct{}, 1), logs: map[string]string{}, subjects: map[string]string{}}
}

// SetOnChange sets the function called when the queue changed.
func (s *Service) SetOnChange(fn func(View)) {
	s.mu.Lock()
	s.onChange = fn
	s.mu.Unlock()
}

// SetOnCheck sets the function called after every scan, with whether it
// found something new (the freshness table).
func (s *Service) SetOnCheck(fn func(changed bool)) {
	s.mu.Lock()
	s.onCheck = fn
	s.mu.Unlock()
}

// Configure applies new settings (at start and on every reload).
func (s *Service) Configure(set Settings) {
	s.mu.Lock()
	old := s.set
	s.set = set
	if !sameRepos(old.Repos, set.Repos) {
		s.subjects = map[string]string{}
	}
	if old.Dir != set.Dir {
		s.view = s.emptyViewLocked()
		s.logs = map[string]string{}
		s.sum = [32]byte{}
		s.scanned = time.Time{}
	} else {
		s.view.WatchOnly = set.Command == ""
		s.scanned = time.Time{}
	}
	watched := s.watched
	s.mu.Unlock()
	if watched {
		s.start()
		s.poke()
	}
}

func (s *Service) emptyViewLocked() View {
	// The power mode is not read yet: absent, or a page would take the zero mode for full power.
	v := View{Name: nameOf(s.set), WatchOnly: s.set.Command == "", Power: Power{Mode: "normal", Effective: "normal", Absent: true}}
	if s.set.Dir != "" {
		v.Kind = "folder"
	}
	return fill(v)
}

func nameOf(set Settings) string {
	if set.Dir == "" {
		return ""
	}
	return filepath.Base(set.Dir)
}

func fill(v View) View {
	if v.Running == nil {
		v.Running = []Entry{}
	}
	if v.Waiting == nil {
		v.Waiting = []Entry{}
	}
	if v.History == nil {
		v.History = []Entry{}
	}
	if v.Red == nil {
		v.Red = []string{}
	}
	if v.Reds == nil {
		v.Reds = []Red{}
	}
	return v
}

// Kind returns "folder" when a queue folder is set up, else "".
func (s *Service) Kind() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.set.Dir == "" {
		return ""
	}
	return "folder"
}

// View returns the queue as last scanned.
func (s *Service) View() View {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.viewLocked()
}

func (s *Service) viewLocked() View {
	v := s.view
	v.Kind = ""
	if s.set.Dir != "" {
		v.Kind = "folder"
	}
	v.Name = nameOf(s.set)
	v.WatchOnly = s.set.Command == ""
	return fill(v)
}

// Fresh makes sure the view is no older than a second while nobody
// watches (a page's first snapshot), and returns it.
func (s *Service) Fresh() View {
	s.mu.Lock()
	need := s.set.Dir != "" && !s.watched && s.now().Sub(s.scanned) > time.Second
	s.mu.Unlock()
	if need {
		s.scanNow(false)
	}
	return s.View()
}

// SetWatched starts or stops the watching: while a page is open the queue
// is followed with file-change notifications (and a slow safety net); with
// none, nothing runs.
func (s *Service) SetWatched(on bool) {
	s.mu.Lock()
	if s.watched == on {
		s.mu.Unlock()
		return
	}
	s.watched = on
	s.mu.Unlock()
	if on {
		s.start()
	} else {
		s.stop()
	}
}

func (s *Service) poke() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (s *Service) start() {
	s.mu.Lock()
	if s.cancel != nil || s.set.Dir == "" {
		s.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.cancel = cancel
	s.done = make(chan struct{})
	done := s.done
	s.mu.Unlock()
	go func() {
		defer close(done)
		s.loop(ctx)
	}()
}

func (s *Service) stop() {
	s.mu.Lock()
	cancel, done := s.cancel, s.done
	s.cancel, s.done = nil, nil
	s.mu.Unlock()
	if cancel != nil {
		cancel()
		<-done
	}
}

// Close stops the watching.
func (s *Service) Close() {
	s.mu.Lock()
	s.watched = false
	s.mu.Unlock()
	s.stop()
}

// Notified says whether file-change notifications follow the queue now.
func (s *Service) Notified() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.notified
}

// loop scans at once, then whenever a notification comes, at the safety
// net's time, and (without notifications) every second.
func (s *Service) loop(ctx context.Context) {
	var w *filewatch.Watch
	defer func() {
		if w != nil {
			_ = w.Close() // given up: a failure leaves nothing to do
		}
		s.mu.Lock()
		s.notified = false
		s.watchKey = ""
		s.mu.Unlock()
	}()
	for {
		s.scanNow(true)
		w = s.rewatch(w)
		every := safetyNet
		if w == nil {
			every = pollEvery
		}
		t := time.NewTimer(every)
		select {
		case <-ctx.Done():
			t.Stop()
			return
		case <-s.wake:
			t.Stop()
		case <-t.C:
		}
	}
}

// rewatch (re)opens the notifications for the queue file when the folder
// changed. It returns the watch, or nil when there are none (the loop then
// polls).
func (s *Service) rewatch(w *filewatch.Watch) *filewatch.Watch {
	s.mu.Lock()
	dir := s.set.Dir
	same := dir == s.watchKey && (w != nil) == s.notified
	s.mu.Unlock()
	if same {
		return w
	}
	if w != nil {
		_ = w.Close() // given up: a failure leaves nothing to do
	}
	nw, err := filewatch.OpenFolders([]filewatch.Folder{{Dir: dir, Names: []string{QueueFile, ModeFile}}}, func(string, string) { s.poke() }, func(error) {
		s.mu.Lock()
		s.notified = false
		s.watchKey = ""
		s.mu.Unlock()
		s.poke()
	})
	s.mu.Lock()
	s.watchKey = dir
	s.notified = err == nil
	s.mu.Unlock()
	if err != nil {
		return nil
	}
	return nw
}

// scanNow reads the queue once and, when something changed, tells onChange
// (only when notify is set: a page's first snapshot reads without
// announcing).
func (s *Service) scanNow(notify bool) {
	s.mu.Lock()
	set := s.set
	s.mu.Unlock()
	if set.Dir == "" {
		return
	}
	s.scanMu.Lock()
	v, logs := read(set, s.now())
	s.addSubjects(&v, set)
	s.scanMu.Unlock()

	s.mu.Lock()
	if s.set.Dir != set.Dir {
		s.mu.Unlock() // another queue was configured meanwhile
		return
	}
	b, _ := json.Marshal(struct {
		V View
	}{v})
	sum := sha256.Sum256(b)
	changed := sum != s.sum
	if changed {
		s.sum = sum
		s.rev++
	}
	v.Rev = s.rev
	s.view, s.logs = v, logs
	s.scanned = s.now()
	cb, check := s.onChange, s.onCheck
	s.mu.Unlock()
	if check != nil {
		check(changed)
	}
	if changed && notify && cb != nil {
		v.Kind, v.Name, v.WatchOnly = "folder", nameOf(set), set.Command == ""
		cb(fill(v))
	}
}

func reason(err error) string {
	var pe *fs.PathError
	if errors.As(err, &pe) {
		err = pe.Err
	}
	return err.Error()
}

// ErrNoLog is returned for an entry that has no log to show.
var ErrNoLog = errors.New("that entry has no log")

// LogTail returns the last bytes of an entry's log, redacted. The path is
// the one queue.json names for the entry (never one from a request); a
// relative path is taken from the queue folder.
func (s *Service) LogTail(id string) (text string, truncated bool, err error) {
	s.mu.Lock()
	p, ok := s.logs[id]
	dir := s.set.Dir
	s.mu.Unlock()
	if !ok || p == "" {
		return "", false, ErrNoLog
	}
	p = expand(p)
	if !filepath.IsAbs(p) {
		p = filepath.Join(dir, p)
	}
	fi, err := os.Stat(p)
	if err != nil {
		return "", false, errors.New("the log cannot be read: " + redact.Line(reason(err), 120))
	}
	if !fi.Mode().IsRegular() || fi.Size() > MaxLogFileSize {
		return "", false, errors.New("the log is not a regular file of a readable size")
	}
	f, err := os.Open(p)
	if err != nil {
		return "", false, errors.New("the log cannot be read: " + redact.Line(reason(err), 120))
	}
	defer func() { _ = f.Close() }() // only read
	off := int64(0)
	if fi.Size() > MaxLogBytes {
		off = fi.Size() - MaxLogBytes
		truncated = true
	}
	buf := make([]byte, fi.Size()-off)
	n, err := f.ReadAt(buf, off)
	if err != nil && !errors.Is(err, io.EOF) {
		return "", false, errors.New("the log cannot be read")
	}
	buf = buf[:n]
	if truncated {
		if i := bytes.IndexByte(buf, '\n'); i >= 0 && i < len(buf)-1 {
			buf = buf[i+1:] // begin at a whole line
		}
	}
	return tidy(string(buf)), truncated, nil
}

func expand(p string) string {
	if p == "~" || strings.HasPrefix(p, "~/") {
		if h, err := os.UserHomeDir(); err == nil {
			return filepath.Join(h, strings.TrimPrefix(p, "~"))
		}
	}
	return p
}

// tidy redacts a log's text and drops control characters other than line
// breaks and tabs.
func tidy(s string) string {
	s = redact.String(strings.ToValidUTF8(s, "�"))
	s = strings.ReplaceAll(s, "\r\n", "\n")
	return strings.Map(func(r rune) rune {
		if r == '\n' || r == '\t' {
			return r
		}
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, s)
}

// Rescan reads the queue now and tells of a change.
func (s *Service) Rescan() { s.scanNow(true) }
