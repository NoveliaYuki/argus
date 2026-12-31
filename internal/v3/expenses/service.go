package expenses

import (
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"agentmonitor/internal/push"
)

// Router is what the service registers its read-only route on.
type Router interface {
	Handle(pattern string, h http.Handler)
}

// Options configure the read-only expenses Service.
type Options struct {
	File           string
	FallbackFXRate float64
	Demo           bool
	Now            func() time.Time
	PollEvery      time.Duration
}

// Service serves GET /api/v3/expenses and watches expenses.file for SSE pushes.
type Service struct {
	demo      bool
	now       func() time.Time
	pollEvery time.Duration

	mu             sync.RWMutex
	file           string
	fallbackFXRate float64
	again          chan struct{}
}

// New creates a new read-only expenses Service.
func New(o Options) *Service {
	now := o.Now
	if now == nil {
		now = time.Now
	}
	fb := o.FallbackFXRate
	if !finitePos(fb) {
		fb = DefaultFallbackFXRate
	}
	return &Service{
		demo:           o.Demo,
		now:            now,
		pollEvery:      o.PollEvery,
		file:           o.File,
		fallbackFXRate: fb,
		again:          make(chan struct{}, 1),
	}
}

// Register adds the single read-only route. No write endpoints exist.
func (s *Service) Register(r Router) {
	r.Handle("GET /api/v3/expenses", http.HandlerFunc(s.handleGet))
}

func (s *Service) handleGet(w http.ResponseWriter, _ *http.Request) {
	data, err := json.Marshal(s.View())
	if err != nil {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"error":"failed to encode expenses"}`))
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

// UpdateConfig hot-reloads the ledger path and fallback FX rate, waking any
// active file watcher. It returns true if either value changed.
func (s *Service) UpdateConfig(file string, fallbackFX float64) bool {
	if !finitePos(fallbackFX) {
		fallbackFX = DefaultFallbackFXRate
	}
	s.mu.Lock()
	changed := s.file != file || s.fallbackFXRate != fallbackFX
	s.file = file
	s.fallbackFXRate = fallbackFX
	s.mu.Unlock()
	if changed {
		select {
		case s.again <- struct{}{}:
		default:
		}
	}
	return changed
}

// File returns the currently configured ledger file path.
func (s *Service) File() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.file
}

// View returns the current redacted ledger view.
func (s *Service) View() *View {
	s.mu.RLock()
	file := s.file
	fb := s.fallbackFXRate
	s.mu.RUnlock()

	if s.demo {
		return RedactView(DemoView(s.now(), fb))
	}
	if file == "" {
		return emptyView("live", false, false, fb, "")
	}
	l, exists, err := ReadLedger(file)
	if err != nil {
		return emptyView("live", true, exists, fb, err.Error())
	}
	if !exists {
		return emptyView("live", true, false, fb, "")
	}
	SortEntries(l.Entries)
	return RedactView(&View{
		Version:        Version,
		Origin:         "live",
		Configured:     true,
		Exists:         true,
		FallbackFXRate: fb,
		Organizations:  l.Organizations,
		Kinds:          l.Kinds,
		Entries:        l.Entries,
	})
}

func emptyView(origin string, configured, exists bool, fb float64, errMsg string) *View {
	return RedactView(&View{
		Version:        Version,
		Origin:         origin,
		Configured:     configured,
		Exists:         exists,
		FallbackFXRate: fb,
		Organizations:  []Organization{},
		Kinds:          DefaultKinds(),
		Entries:        []Entry{},
		Error:          errMsg,
	})
}

func (s *Service) watchPaths() []string {
	f := s.File()
	if f == "" || s.demo {
		return nil
	}
	return []string{f}
}

// Start implements collector.Watcher using internal/push.Files so changes to
// the ledger file emit an "expenses" SSE stamp.
func (s *Service) Start(emit func(event string, v any)) (stop func()) {
	f := &push.Files{
		Event:  "expenses",
		Source: s.watchPaths,
		Again:  s.again,
		Poll:   s.pollEvery,
	}
	return f.Start(emit)
}
