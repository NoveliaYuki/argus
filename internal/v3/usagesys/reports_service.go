package usagesys

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"agentmonitor/internal/runlimit"
)

// How the reports are read:
//
//   - only when a request asks, and the failures once when the server starts:
//     nothing runs on a change or a timer;
//   - the list, the failures and the checks follow the present answers: kept
//     for the TTL, dropped on a change of usage (the list) or of the system
//     (all three), and on Refresh;
//   - a saved week never changes and is asked once per run of the server, a
//     week worked out from the records again after a day or on Refresh;
//   - while asys does not say that it has the reports ("reports" in
//     `auto status --json`), or has been found without them, each is asked at
//     most once in ten minutes.

const (
	// absentRest is the rest between two questions to an asys without reports.
	absentRest = 10 * time.Minute
	// recordsKeep is how long a week worked out from the records is kept.
	recordsKeep = 24 * time.Hour
)

// What `auto status` last said about the reports.
const (
	reportsUnsaid int32 = iota
	reportsThere
	reportsAbsent
)

// held is one report that is asked again and again.
type held[T any] struct {
	cache cached[T]
	mu    sync.Mutex
	at    time.Time // when last was read
	last  T
}

// get returns the answer: while asys has no reports the last one, for
// absentRest; else as the present answers are kept.
func (h *held[T]) get(s *Service, now time.Time, read func(context.Context) T) T {
	if s.reports.Load() == reportsAbsent {
		h.mu.Lock()
		at, last := h.at, h.last
		h.mu.Unlock()
		if !at.IsZero() && now.Sub(at) < absentRest {
			return last
		}
	}
	return h.cache.get(now, s.o.TTL, func(started func(time.Time)) T {
		v := read(runlimit.OnStart(context.Background(), started))
		h.mu.Lock()
		h.at, h.last = now, v
		h.mu.Unlock()
		return v
	})
}

func (h *held[T]) forget() {
	h.mu.Lock()
	h.at = time.Time{}
	h.mu.Unlock()
	h.cache.drop()
}

type keptWeek struct {
	view WeekView
	at   time.Time
}

// fresh tells whether a kept answer may be given again at now. absent: asys
// does not say that it has the reports.
func (k keptWeek) fresh(now time.Time, ttl time.Duration, absent bool) bool {
	ok := k.view.State == StateOK
	if ok && k.view.Week.Origin == "saved" {
		return true
	}
	age := now.Sub(k.at)
	switch {
	case age < -time.Second:
		return false
	case ok:
		return age < recordsKeep
	case absent:
		return age < absentRest
	}
	return age < ttl
}

type weekFlight struct {
	done chan struct{}
	gen  uint64
	view WeekView
}

// weekStore keeps single weeks by their key and has one reading of a week at
// a time.
type weekStore struct {
	mu      sync.Mutex
	kept    map[string]keptWeek
	flights map[string]*weekFlight
	gen     uint64 // moved by Refresh
	// The last answer of an asys without the command: it holds for all weeks.
	missingAt time.Time
	missing   ReportHead
}

// maxKept is how many answers are kept before all but the saved weeks are
// dropped.
const maxKept = 200

func (w *weekStore) keep(key string, v WeekView, now time.Time) {
	if len(w.kept) >= maxKept {
		for k, x := range w.kept {
			if x.view.State != StateOK || x.view.Week.Origin != "saved" {
				delete(w.kept, k)
			}
		}
	}
	w.kept[key] = keptWeek{v, now}
}

type reportStore struct {
	// reports is what asys last said about having the reports.
	reports  atomic.Int32
	weeks    held[WeeksView]
	failures held[FailuresView]
	checks   held[ChecksView]
	week     weekStore
	// last is the last failures answer, for the System view; told is the last
	// late one the pages heard of.
	last, told atomic.Pointer[answered]
}

// reportFresh is how old a report may be for its counts to be shown.
const reportFresh = 2 * time.Minute

// answered is an answer of the failures report and when it was asked.
type answered struct {
	view FailuresView
	at   time.Time
}

// noteReports keeps what an answer of `auto status --json` says.
func (s *Service) noteReports(auto map[string]any) {
	if num(auto["reports"]) >= 1 {
		s.reports.Store(reportsThere)
	} else {
		s.reports.Store(reportsAbsent)
	}
}

// ForgetReports drops what is kept of the reports, but not the saved weeks:
// somebody asked by hand, the next request reads again at once.
func (s *Service) ForgetReports() {
	s.reports.Store(reportsUnsaid)
	s.weeks.forget()
	s.failures.forget()
	s.checks.forget()
	w := &s.week
	w.mu.Lock()
	defer w.mu.Unlock()
	w.gen++
	w.missingAt = time.Time{}
	for key, k := range w.kept {
		if k.view.State != StateOK || k.view.Week.Origin != "saved" {
			delete(w.kept, key)
		}
	}
}

// head starts an answer; ok is false where no command can be run.
func (s *Service) head(now time.Time) (h ReportHead, ok bool) {
	h = ReportHead{Schema: 1, Mode: "live", State: StateOK, GeneratedAt: now.UTC().Format(time.RFC3339)}
	switch {
	case s.o.Demo:
		h.Mode = "demo"
	case s.run == nil:
		h.Mode, h.State, h.Error = "off", StateUnavailable, notConnected
		if s.runErr != nil && s.o.Bin != "" {
			h.Error = "work.asys is not usable: " + s.runErr.Error()
		}
	default:
		return h, true
	}
	return h, false
}

// ask runs one report command and judges its answer: the state is in h, the
// document is nil unless it is "ok".
func (s *Service) ask(ctx context.Context, now time.Time, args ...string) (map[string]any, ReportHead) {
	h, _ := s.head(now)
	// Until asys has said that the reports are there, ask it.
	var wg sync.WaitGroup
	if s.reports.Load() != reportsThere {
		wg.Add(1)
		go func() {
			defer wg.Done()
			// The same run as the system view's, where one is going.
			shared := runlimit.Since(context.Background(), time.Unix(0, s.changed.Load()))
			if auto, err := s.run.JSON(shared, "auto", "status", "--json"); err == nil {
				s.noteReports(auto)
			}
		}()
	}
	doc, err := s.run.JSON(ctx, append([]string{"report"}, args...)...)
	wg.Wait()
	var exit *ExitError
	switch {
	case errors.As(err, &exit) && exit.Missing:
		s.reports.Store(reportsAbsent)
		h.State, h.Error = StateUnavailable, "Not available yet: this agent-sys has no reports."
	case errors.As(err, &exit) && exit.Refused:
		h.State, h.Error = StateRefused, exit.Msg
	case errors.Is(err, errTooBig) || errors.Is(err, errNotJSON):
		h.State, h.Error = StateUnreadable, err.Error()
	case err != nil:
		h.State, h.Error = StateUnknown, err.Error()
	default:
		if n, ok := doc["schema"].(float64); !ok || n != reportSchema {
			h.State, h.Error = StateUnreadable, "agent-sys answered in a form this version does not read."
		} else {
			h.Reader = readerOf(doc["reader"])
		}
	}
	if h.State != StateOK {
		return nil, h
	}
	return doc, h
}

// unreadable is an answer of the right schema without what it must hold.
func unreadable(h ReportHead) ReportHead {
	h.State, h.Error = StateUnreadable, "agent-sys's answer lacks what was asked."
	return h
}

// Weeks returns the saved weeks, newest first.
func (s *Service) Weeks() WeeksView {
	now := s.now()
	if h, ok := s.head(now); !ok {
		if s.o.Demo {
			return demoWeeks(now)
		}
		return WeeksView{ReportHead: h}
	}
	return s.weeks.get(s, now, func(ctx context.Context) WeeksView {
		doc, h := s.ask(ctx, now, "weeks", "--json")
		if doc == nil {
			return WeeksView{ReportHead: h}
		}
		weeks, ok := parseWeeks(doc, now, false, s.crew())
		if !ok {
			return WeeksView{ReportHead: unreadable(h)}
		}
		return WeeksView{ReportHead: h, Weeks: weeks, WeeksNotShown: count(doc["weeks_not_shown"])}
	})
}

// Week returns one saved week with its rows and tasks. key must be a week's
// key (validWeek).
func (s *Service) Week(key string) WeekView {
	now := s.now()
	if h, ok := s.head(now); !ok {
		if s.o.Demo {
			return demoWeek(now, key)
		}
		return WeekView{ReportHead: h}
	}
	view, f, mine := s.week.join(s, now, key)
	switch {
	case f == nil:
		return view
	case !mine:
		<-f.done
		return f.view
	}
	f.view = s.readWeek(now, key)
	s.week.land(key, f, now)
	return f.view
}

// join gives the kept answer for the week (no flight), or else the run that is
// to answer it; mine says that the caller has to make that run.
func (w *weekStore) join(s *Service, now time.Time, key string) (view WeekView, f *weekFlight, mine bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	absent := s.reports.Load() == reportsAbsent
	if k, ok := w.kept[key]; ok && k.fresh(now, s.o.TTL, absent) {
		return k.view, nil, false
	}
	if absent && !w.missingAt.IsZero() && now.Sub(w.missingAt) < absentRest {
		return WeekView{ReportHead: w.missing}, nil, false
	}
	if f := w.flights[key]; f != nil && f.gen == w.gen {
		return view, f, false
	}
	if w.flights == nil {
		w.flights, w.kept = map[string]*weekFlight{}, map[string]keptWeek{}
	}
	f = &weekFlight{done: make(chan struct{}), gen: w.gen}
	w.flights[key] = f
	return view, f, true
}

// land keeps what the run read and lets those waiting for it have it.
func (w *weekStore) land(key string, f *weekFlight, now time.Time) {
	w.mu.Lock()
	if w.flights[key] == f {
		delete(w.flights, key)
	}
	// A saved week is kept even if somebody asked by hand meanwhile.
	if f.gen == w.gen || f.view.State == StateOK && f.view.Week.Origin == "saved" {
		w.keep(key, f.view, now)
	}
	if f.gen == w.gen && f.view.State == StateUnavailable {
		w.missingAt, w.missing = now, f.view.ReportHead
	}
	w.mu.Unlock()
	close(f.done)
}

// noRecord is the answer for a week nothing is saved about.
func noRecord(h ReportHead) WeekView {
	h.State, h.Error = StateUnknown, "No record of this week."
	return WeekView{ReportHead: h}
}

func (s *Service) readWeek(now time.Time, key string) WeekView {
	doc, h := s.ask(context.Background(), now, "weeks", "--json", "--week", key)
	if doc == nil {
		return WeekView{ReportHead: h}
	}
	weeks, ok := parseWeeks(doc, now, true, s.crew())
	if !ok {
		return WeekView{ReportHead: unreadable(h)}
	}
	for _, x := range weeks {
		if x.Week == key {
			return WeekView{ReportHead: h, Week: &x}
		}
	}
	return noRecord(h)
}

// Failures returns the failures of the last 7 days.
func (s *Service) Failures() FailuresView {
	now := s.now()
	if h, ok := s.head(now); !ok {
		if s.o.Demo {
			return demoFailures(now)
		}
		return FailuresView{ReportHead: h}
	}
	return s.failures.get(s, now, func(ctx context.Context) FailuresView {
		doc, h := s.ask(ctx, now, "failures", "--json")
		v := FailuresView{ReportHead: h}
		if doc != nil {
			v.Failures = parseFailures(doc, true)
		}
		s.last.Store(&answered{v, now})
		return v
	})
}

// Checks returns the daily check as it stands now.
func (s *Service) Checks() ChecksView {
	now := s.now()
	if h, ok := s.head(now); !ok {
		if s.o.Demo {
			return demoChecks(now, s.since)
		}
		return ChecksView{ReportHead: h}
	}
	return s.checks.get(s, now, func(ctx context.Context) ChecksView {
		doc, h := s.ask(ctx, now, "checks", "--json")
		if doc == nil {
			return ChecksView{ReportHead: h}
		}
		return ChecksView{ReportHead: h, Checks: parseChecks(doc)}
	})
}

func (s *Service) handleWeeks(w http.ResponseWriter, r *http.Request) { writeJSON(w, s.Weeks()) }

func (s *Service) handleWeek(w http.ResponseWriter, r *http.Request) {
	key := r.PathValue("week")
	if !validWeek(key) {
		http.Error(w, "a week is named by a date, like 2026-03-02", http.StatusBadRequest)
		return
	}
	writeJSON(w, s.Week(key))
}

func (s *Service) handleFailures(w http.ResponseWriter, r *http.Request) { writeJSON(w, s.Failures()) }

func (s *Service) handleChecks(w http.ResponseWriter, r *http.Request) {
	v := s.Checks()
	v.Now = s.stamp()
	writeJSON(w, v)
}
