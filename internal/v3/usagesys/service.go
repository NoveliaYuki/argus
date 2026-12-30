package usagesys

import (
	"context"
	"encoding/json"
	"net/http"
	"reflect"
	"sync/atomic"
	"time"

	"agentmonitor/internal/runlimit"
)

// Router is what the service registers its endpoints on (the program's server).
type Router interface {
	Handle(pattern string, h http.Handler)
}

// Options configure the service.
type Options struct {
	// Bin and Env are work.asys. Without Bin (and not Demo) the pages show
	// that the agent system is not connected.
	Bin string
	Env map[string]string
	// Demo serves invented fixtures instead of running asys.
	Demo    bool
	Timeout time.Duration
	// TTL is how long a live answer is reused (default 4 s), so a few open
	// pages cost one set of commands.
	TTL time.Duration
	Now func() time.Time
	// Known lists the bots as the Agents page names them.
	Known func() []Known
	// Home is the work system's home: what ran below its work folder is shown
	// as the workers. "" where none is configured.
	Home string
	// Feed returns the work feed's own fields (source, fresh_s, interval_s,
	// error) for the System page; nil leaves them empty.
	Feed func(context.Context) map[string]json.RawMessage
	// ReportWait is how long the System view waits for the failures report,
	// and the Usage view for the report of the week's jobs (default 1 s).
	ReportWait time.Duration
	// Changed tells the pages that the System view has changed although no
	// file did: the failures report came after it was given. It may be nil.
	Changed func()
	// UsageChanged does the same for the Usage view: a newer reading, or a job
	// report that came after it. It may be nil.
	UsageChanged func()
}

// reportWait is how long a view waits for a slow report where
// Options.ReportWait does not say.
const reportWait = time.Second

// Service answers GET /api/v3/usage, GET /api/v3/system and the reports under
// /api/v3/reports/.
type Service struct {
	// since is when the service started: the demo's question keeps the time it
	// was asked from then on.
	since  time.Time
	o      Options
	run    *Runner
	runErr error
	work   workFolder
	usage  known[UsageView]
	system known[SystemView]
	// jobs is kept longer than the usage view, and no change drops it.
	jobs cached[jobsRead]
	// lastJobs is the last reading of the job report, goodJobs the last that
	// gave the jobs of a week it names; jobsSeq numbers the readings and
	// toldJobs is the last one the pages were told of.
	lastJobs, goodJobs atomic.Pointer[jobsRead]
	jobsSeq, toldJobs  atomic.Int64
	// changed is the last change of what the system view reads, usageChanged
	// that of what the usage view reads.
	changed, usageChanged atomic.Int64
	// lastStatus is the status document read last.
	lastStatus atomic.Pointer[statusRead]
	// after is the timer of the wait for a slow report.
	after func(time.Duration) <-chan time.Time
	reportStore
}

// crew is what tells the bots' own folders from the workers'.
func (s *Service) crew() crew {
	c := crew{work: s.work}
	if s.o.Known != nil {
		c.known = s.work.spelled(s.o.Known())
	}
	return c
}

// New builds the service. A bad work.asys is not fatal: the pages say what
// is wrong.
func New(o Options) *Service {
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.TTL <= 0 {
		o.TTL = 4 * time.Second
	}
	if o.ReportWait <= 0 {
		o.ReportWait = reportWait
	}
	s := &Service{o: o, since: o.Now().Truncate(time.Second), after: time.After, work: newWorkFolder(o.Home)}
	if !o.Demo {
		s.run, s.runErr = NewRunner(o.Bin, o.Env, o.Timeout)
	}
	return s
}

// Close cancels the readings, also those behind an answer: each asys process
// that runs is killed, and no other starts. A process that asys itself started
// is not ended and may outlive the program. It returns when the readings are
// over, or with ctx's error when ctx ends first.
func (s *Service) Close(ctx context.Context) error {
	if s.run == nil {
		return nil
	}
	return s.run.Close(ctx)
}

// InvalidateUsage and InvalidateSystem drop the answers kept for a few
// seconds (a watched file changed): the next request reads again.
func (s *Service) InvalidateUsage() { s.invalidateUsageAt(time.Now()) }

// invalidateUsageAt is InvalidateUsage for a change noticed at at, as
// InvalidateSystemAt is for the System view.
func (s *Service) invalidateUsageAt(at time.Time) {
	if at.IsZero() {
		at = time.Now()
	}
	later(&s.usageChanged, at)
	s.weeks.cache.dropAt(at)
	s.usage.dropAt(at)
}

// later moves the change kept in last to at, never back.
func later(last *atomic.Int64, at time.Time) {
	for n := at.UnixNano(); ; {
		old := last.Load()
		if n <= old || last.CompareAndSwap(old, n) {
			return
		}
	}
}

// InvalidateSystem is InvalidateSystemAt for a change noticed now.
func (s *Service) InvalidateSystem() { s.InvalidateSystemAt(time.Now()) }

// InvalidateSystemAt is InvalidateSystem for a change noticed at at: a run
// that started later has seen it and may be shared.
func (s *Service) InvalidateSystemAt(at time.Time) {
	if at.IsZero() {
		at = time.Now()
	}
	later(&s.changed, at)
	// The reports first: the system view counts from the failures.
	s.weeks.cache.dropAt(at)
	s.failures.cache.dropAt(at)
	s.checks.cache.dropAt(at)
	s.system.dropAt(at)
}

func (s *Service) now() time.Time { return s.o.Now() }

// stamp is the server's clock as an answer says it.
func (s *Service) stamp() string { return s.now().UTC().Format(time.RFC3339) }

// Register adds the routes of the service.
func (s *Service) Register(r Router) {
	r.Handle("GET /api/v3/usage", http.HandlerFunc(s.handleUsage))
	r.Handle("GET /api/v3/system", http.HandlerFunc(s.handleSystem))
	r.Handle("GET /api/v3/reports/weeks", http.HandlerFunc(s.handleWeeks))
	r.Handle("GET /api/v3/reports/weeks/{week}", http.HandlerFunc(s.handleWeek))
	r.Handle("GET /api/v3/reports/failures", http.HandlerFunc(s.handleFailures))
	r.Handle("GET /api/v3/reports/checks", http.HandlerFunc(s.handleChecks))
}

func writeJSON(w http.ResponseWriter, v any) {
	b, err := json.Marshal(v)
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Write(b)
}

const notConnected = "The agent system is not connected: set work.asys.bin (and env) in the configuration."

// Usage returns the usage view as of now.
func (s *Service) Usage(ctx context.Context) UsageView {
	now := s.now()
	switch {
	case s.o.Demo:
		return DemoUsage(now)
	case s.run == nil:
		msg := notConnected
		if s.runErr != nil && s.o.Bin != "" {
			msg = "work.asys is not usable: " + s.runErr.Error()
		}
		return UsageView{Schema: 1, Mode: "off", GeneratedAt: now.UTC().Format(time.RFC3339), Metric: Metric, Days: dayList(now),
			Rows: []Row{}, Tasks: []TaskRow{}, Errors: map[string]string{}, Error: msg, JobsToday: []JobRow{}}
	}
	// The reading is shared: it does not end with the first request.
	ctx = context.WithoutCancel(ctx)
	jobs := s.askJobs(ctx, now, true)
	v := s.readUsage(ctx, now, nil)
	// The jobs have their own, longer, keep: they are not part of the kept view.
	s.addJobs(&v, jobs)
	return v
}

// readUsage gives the kept usage view, or reads one; places is usageLive's.
func (s *Service) readUsage(ctx context.Context, now time.Time, places chan struct{}) UsageView {
	return s.usage.get(now, s.o.TTL, func(started func(time.Time)) UsageView {
		return s.usageLive(runlimit.OnStart(ctx, started), started, places)
	})
}

// System returns the system view as of now, with the deaths counted from the
// failures report (countedBy).
func (s *Service) System(ctx context.Context) SystemView {
	if s.o.Demo || s.run == nil {
		return s.SystemSources(ctx)
	}
	return s.counted(func() SystemView { return s.SystemSources(ctx) }, true)
}

// counted gives the view that view returns the counts of the failures report,
// which is asked beside it. Where wait says so, its answer is waited for, at
// most Options.ReportWait from now; one that comes later is taken in.
func (s *Service) counted(view func() SystemView, wait bool) SystemView {
	bound := s.after(s.o.ReportWait)
	came := make(chan struct{})
	go func() {
		s.Failures()
		close(came)
	}()
	v := view()
	if wait {
		select {
		case <-came:
		case <-bound:
		}
	}
	others := v.Deaths
	v.Deaths = s.counting(others)
	go s.takeIn(came, others, v.Deaths)
	return v
}

// counting is countedBy with the last answer, as of now.
func (s *Service) counting(d Deaths) Deaths { return countedBy(d, s.last.Load(), s.now()) }

// takeIn waits for a late answer and has the pages told where the deaths they
// got (given, made from others) would now be shown otherwise: once for an
// answer, however many waited for it.
func (s *Service) takeIn(came <-chan struct{}, others, given Deaths) {
	<-came
	a := s.last.Load()
	if reflect.DeepEqual(countedBy(others, a, s.now()), given) || s.told.Swap(a) == a {
		return
	}
	if s.o.Changed != nil {
		s.o.Changed()
	}
}

// SystemSources is the system view without the failures report: what Refresh
// reads, whether or not a page shows the counts.
func (s *Service) SystemSources(ctx context.Context) SystemView {
	now := s.now()
	var v SystemView
	switch {
	case s.o.Demo:
		v = DemoSystem(now, s.since)
	case s.run == nil:
		msg := notConnected
		if s.runErr != nil && s.o.Bin != "" {
			msg = "work.asys is not usable: " + s.runErr.Error()
		}
		v = SystemView{Schema: 1, Mode: "off", GeneratedAt: now.UTC().Format(time.RFC3339), Cadences: []Cadence{}, Notifications: []Notification{},
			Deaths: ParseDeaths(nil, now, false), Vault: ParseVault(nil), Errors: map[string]string{}, Error: msg,
			Unavailable: []Unavailable{}, Titles: map[string]string{}}
		v.Deaths.Report = StateUnavailable
	default:
		v = s.readSystem(ctx, now)
	}
	// The cadences' ages move with the clock, not with the cache.
	v.Feed = Feed{}
	if s.o.Feed != nil {
		v.Feed = feedOf(s.o.Feed(ctx))
	}
	return v
}

// readSystem gives the kept system view, or reads one. The reading is shared:
// it does not end with the request that began it.
func (s *Service) readSystem(ctx context.Context, now time.Time) SystemView {
	ctx = context.WithoutCancel(ctx)
	return s.system.get(now, s.o.TTL, func(started func(time.Time)) SystemView {
		// The last change is read after the wait for an earlier reading.
		shared := runlimit.Since(ctx, time.Unix(0, s.changed.Load()))
		return s.systemLive(runlimit.OnStart(shared, started), started)
	})
}

func (s *Service) handleUsage(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, s.shownUsage(r.Context()))
}

func (s *Service) handleSystem(w http.ResponseWriter, r *http.Request) {
	v := s.shownSystem(r.Context())
	v.Now = s.stamp()
	writeJSON(w, v)
}
