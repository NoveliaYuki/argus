package theme

import (
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// Source is the pack the configuration chooses: a folder, or a built-in
// pack by name. Both empty means the built-in default.
type Source struct {
	// Dir is the pack's folder, a full path ("~" already expanded).
	Dir string
	// Shown is the folder as the configuration writes it, for messages.
	Shown string
	// Builtin is the name of a built-in pack.
	Builtin string
}

func (s Source) builtin() string {
	if s.Builtin == "" {
		return BuiltinDefault
	}
	return s.Builtin
}

// norm writes the built-in default out, so two ways of saying it compare
// equal.
func (s Source) norm() Source {
	if s.Dir == "" {
		s.Shown = ""
		s.Builtin = s.builtin()
	} else {
		s.Builtin = ""
	}
	return s
}

// Describe names the source in plain words: `the theme in ~/my-theme` or
// `the built-in theme "example"`.
func (s Source) Describe() string {
	if s.Dir != "" {
		shown := s.Shown
		if shown == "" {
			shown = s.Dir
		}
		return "the theme in " + shown
	}
	return fmt.Sprintf("the built-in theme %q", s.builtin())
}

// Info names the pack in use, for the page (app.theme).
type Info struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Builtin   string `json:"builtin"`
	HasSlimes bool   `json:"hasSlimes"`
	// Problem says, while the chosen pack has a problem, what it is (the
	// first problem, with how many more); the last good pack stays in use.
	Problem string `json:"problem"`
}

// ManagerOptions configure a Manager.
type ManagerOptions struct {
	// MinInterval is the least time between two looks at a folder pack's
	// files. 0: one second.
	MinInterval time.Duration
	// Now is the clock (tests). nil: time.Now.
	Now func() time.Time
	// Log receives a line for every reload; it should redact.
	Log *log.Logger
}

// Manager holds the pack in use and reloads it when its files change or
// the configuration chooses another one. It never looks at anything on
// its own: the owner calls Check, and only while a page is open, so that
// nothing is read while nobody watches.
type Manager struct {
	opts ManagerOptions

	checkMu sync.Mutex // one load or look at a time

	mu       sync.RWMutex
	src      Source // the source the last load attempt was of
	want     Source // the source the configuration chooses
	cur      *Pack
	problems Problems
	failed   Source // the source of problems
	good     Source // the source the pack in use (cur) came from
	sig      []fileSig
	lastLook time.Time
}

// fileSig is what a look at one file of a folder pack compares.
type fileSig struct {
	name   string
	exists bool
	size   int64
	mod    time.Time
	mode   os.FileMode
}

// NewManager loads the chosen pack at once. When it cannot be used, the
// built-in default is used instead and Info says why.
func NewManager(src Source, o ManagerOptions) *Manager {
	if o.MinInterval <= 0 {
		o.MinInterval = time.Second
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Log == nil {
		o.Log = log.New(io.Discard, "", 0)
	}
	src = src.norm()
	m := &Manager{opts: o, want: src}
	m.load(src)
	return m
}

// Uses reports whether the pack in use is the one src chooses (its last
// good version while it has a problem).
func (m *Manager) Uses(src Source) bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.cur != nil && m.good == src.norm()
}

// LoadSource loads the pack a source chooses (a folder or a built-in pack),
// without making it current anywhere.
func LoadSource(src Source) (*Pack, error) {
	if src.Dir != "" {
		p, _, err := LoadDir(src.Dir)
		return p, err
	}
	return LoadBuiltin(src.builtin())
}

// SetSource chooses another pack (a configuration reload). It is loaded by
// the next Check.
func (m *Manager) SetSource(src Source) {
	m.mu.Lock()
	m.want = src.norm()
	m.mu.Unlock()
}

// Current returns the pack in use.
func (m *Manager) Current() *Pack {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.cur
}

// Info names the pack in use and the chosen pack's problem, if any.
func (m *Manager) Info() Info {
	m.mu.RLock()
	defer m.mu.RUnlock()
	info := Info{ID: m.cur.ID, Name: m.cur.Theme.Name, Builtin: m.cur.Builtin, HasSlimes: m.cur.HasSlimes()}
	if len(m.problems) > 0 {
		info.Problem = Summary(m.problems)
	}
	return info
}

// Problems returns every problem of the chosen pack (nil when it is in use).
func (m *Manager) Problems() Problems {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return append(Problems(nil), m.problems...)
}

// Notice is the calm sentence the page shows while the chosen pack has a
// problem ("" when it has none).
func (m *Manager) Notice() string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if len(m.problems) == 0 {
		return ""
	}
	return fmt.Sprintf("%s has a problem: %s. The last good version is shown.", capitalize(m.failed.Describe()), Summary(m.problems))
}

// Summary words a list of problems as one: the first, and how many more.
func Summary(ps Problems) string {
	if len(ps) == 0 {
		return ""
	}
	s := ps[0].String()
	if len(ps) > 1 {
		s += fmt.Sprintf(" (and %d more; run 'agent-monitor check' to see all)", len(ps)-1)
	}
	return s
}

func capitalize(s string) string {
	if s == "" {
		return s
	}
	return string(s[0]-'a'+'A') + s[1:]
}

// Check loads the chosen pack when the configuration chose another one,
// or when a file of the folder pack in use changed (it compares size,
// time and kind of theme.json and of every file it names, at most once a
// MinInterval). It reports whether Info changed.
func (m *Manager) Check() bool {
	m.checkMu.Lock()
	defer m.checkMu.Unlock()
	before := m.Info()
	m.mu.RLock()
	want, src, sig, last := m.want, m.src, m.sig, m.lastLook
	m.mu.RUnlock()
	switch {
	case want != src:
		m.load(want)
	case src.Dir != "":
		now := m.opts.Now()
		if now.Sub(last) < m.opts.MinInterval && !now.Before(last) {
			return false
		}
		m.mu.Lock()
		m.lastLook = now
		m.mu.Unlock()
		if !sameSig(sig, signature(src.Dir, sigNames(sig))) {
			m.load(src)
		}
	}
	return m.Info() != before
}

// load loads a source and makes it current, or keeps the last good pack
// and records the problems.
func (m *Manager) load(src Source) {
	var (
		p    *Pack
		refs []string
		err  error
	)
	if src.Dir != "" {
		p, refs, err = LoadDir(src.Dir)
	} else {
		p, err = LoadBuiltin(src.builtin())
	}
	var sig []fileSig
	if src.Dir != "" {
		sig = signature(src.Dir, refs)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.src, m.sig, m.lastLook = src, sig, m.opts.Now()
	if err != nil {
		var ps Problems
		if !errors.As(err, &ps) {
			ps = Problems{{Message: err.Error()}}
		}
		m.problems, m.failed = ps, src
		if m.cur == nil {
			m.cur = fallback()
		}
		m.opts.Log.Printf("theme: %s has a problem (%s); keeping %q", src.Describe(), Summary(ps), m.cur.Theme.Name)
		return
	}
	if m.cur == nil || m.cur.ID != p.ID || len(m.problems) > 0 {
		m.opts.Log.Printf("theme: using %q from %s", p.Theme.Name, src.Describe())
	}
	m.cur, m.problems, m.failed, m.good = p, nil, Source{}, src
}

// fallback is the built-in default, or an empty pack if even that cannot
// be loaded (a test proves it always can).
func fallback() *Pack {
	if p, err := LoadBuiltin(BuiltinDefault); err == nil {
		return p
	}
	t := &Theme{Format: Format, Name: "None", Items: map[string]*Item{}, Logo: &Logo{}}
	fillDefaults(t)
	return &Pack{Theme: t, Builtin: BuiltinDefault, ID: "none", Drawings: map[string]string{}, CSS: []byte{},
		bundle: []byte(`{"id":"none","builtin":"default","format":"` + Format + `","name":"None","about":"","stylesheet":false,"hasSlimes":false,"projectColor":"` + DefaultProjectColor + `","items":{},"aliases":{},"looks":{"roles":[],"markers":[],"top":"","emblems":[]},"logo":{"item":""},"drawings":{}}` + "\n")}
}

func sigNames(sig []fileSig) []string {
	names := make([]string, len(sig))
	for i, s := range sig {
		names[i] = s.name
	}
	return names
}

// signature looks at size, time and kind of each named file (never its
// contents); a missing file is part of the signature too.
func signature(dir string, names []string) []fileSig {
	sig := make([]fileSig, len(names))
	for i, n := range names {
		sig[i] = fileSig{name: n}
		if st, err := os.Stat(filepath.Join(dir, filepath.FromSlash(n))); err == nil {
			sig[i] = fileSig{name: n, exists: true, size: st.Size(), mod: st.ModTime(), mode: st.Mode()}
		}
	}
	return sig
}

func sameSig(a, b []fileSig) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i].name != b[i].name || a[i].exists != b[i].exists || a[i].size != b[i].size ||
			!a[i].mod.Equal(b[i].mod) || a[i].mode != b[i].mode {
			return false
		}
	}
	return true
}
