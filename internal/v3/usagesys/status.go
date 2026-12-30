package usagesys

// `asys status --json` is read by the System view and by the Usage view. The
// question rests after each run (runlimit), so Usage takes the document that
// was just read instead of asking again.

import (
	"context"
	"sync/atomic"
	"time"

	"agentmonitor/internal/runlimit"
)

// statusKeep is how long a status document is taken for another reading where
// no change is known of: longer than the rest of the question, short enough
// that today's jobs stay current where no file is watched.
const statusKeep = 10 * time.Second

// statusRead is a status document, when its run began and when it came.
type statusRead struct {
	doc         map[string]any
	began, came time.Time
}

// askStatus runs `asys status --json`, or shares a run as ctx allows, and keeps
// the document. started is told when the run that answers began.
func (s *Service) askStatus(ctx context.Context, started func(time.Time)) (map[string]any, error) {
	var began atomic.Pointer[time.Time] // atomic: it may be told after we left
	doc, err := s.run.JSON(runlimit.OnStart(ctx, func(at time.Time) {
		began.Store(&at)
		started(at)
	}), "status", "--json")
	if at := began.Load(); err == nil && at != nil {
		s.lastStatus.Store(&statusRead{doc, *at, s.now()})
	}
	return doc, err
}

// recentStatus is the document that was read last, where its run began after
// the last change known; else one of a run that began after it.
func (s *Service) recentStatus(ctx context.Context, started func(time.Time)) (map[string]any, error) {
	since := time.Unix(0, max(s.changed.Load(), s.usageChanged.Load()))
	if k := s.lastStatus.Load(); k != nil && k.began.After(since) && s.now().Sub(k.came) < statusKeep {
		started(k.began)
		return k.doc, nil
	}
	return s.askStatus(runlimit.Since(ctx, since), started)
}
