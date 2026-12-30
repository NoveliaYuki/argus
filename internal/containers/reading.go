package containers

import (
	"context"
	"errors"
	"io/fs"
	"maps"
	"slices"
	"sync"
	"syscall"
	"time"
)

// One reading of every runtime: which sockets answer, and the lists of those a
// page shows.

// probed is what one look at one socket found.
type probed struct {
	ok     bool // a runtime answers
	listed bool // its containers were read
	list   []Container
	denied bool // the socket refused us (permission denied)
}

// read takes one look at every runtime: the ones in want (and, for ""
// or a wanted one that does not answer, the first that answers) are read
// fully, the others only asked whether they answer. All of them are asked
// at the same time, each with its own time limit, so a slow or silent
// runtime holds up a reading by at most that limit.
func (s *Service) read(ctx context.Context, want []string) world {
	s.readMu.Lock()
	defer s.readMu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	now := s.opts.Now()

	cands := Candidates(s.env, s.opts.Socket)
	keys := runtimeKeys(s.env, cands)
	wanted := map[string]bool{}
	wantFirst := false
	for _, k := range want {
		if k == "" {
			wantFirst = true
		} else {
			wanted[k] = true
		}
	}
	res, present := s.askAll(ctx, cands, keys, wanted, now)
	s.dropGone(present)

	for k := range wanted {
		// A wanted runtime that does not answer: its page sees the first.
		if idx := slices.Index(keys, k); idx < 0 || !res[idx].ok {
			wantFirst = true
		}
	}
	if wantFirst {
		s.readFirst(ctx, cands, keys, res, now)
	}
	return s.worldOf(cands, keys, res, now)
}

// askAll probes at once every socket that is there and was not silent lately.
// present are the sockets that are there.
func (s *Service) askAll(ctx context.Context, cands []Candidate, keys []string, wanted map[string]bool, now time.Time) (res []probed, present map[string]bool) {
	res = make([]probed, len(cands))
	present = map[string]bool{}
	var wg sync.WaitGroup
	silent := s.stillSilent(now)
	for i, c := range cands {
		if !s.env.exists(c.Path) {
			continue
		}
		present[c.Path] = true
		if _, quiet := silent[c.Path]; quiet {
			continue // it did not answer in time lately: asked again later
		}
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			res[i] = s.probe(ctx, cands[i], keys[i], wanted[keys[i]], now)
		}(i)
	}
	wg.Wait()
	return res, present
}

// stillSilent forgets the pauses that are over and returns the others.
func (s *Service) stillSilent(now time.Time) map[string]time.Time {
	s.connMu.Lock()
	defer s.connMu.Unlock()
	for p, until := range s.silent {
		if !now.Before(until) {
			delete(s.silent, p)
		}
	}
	return maps.Clone(s.silent)
}

// dropGone lets go of the runtimes whose socket went away.
func (s *Service) dropGone(present map[string]bool) {
	s.connMu.Lock()
	var gone []string
	for p := range s.conns {
		if !present[p] {
			gone = append(gone, p)
		}
	}
	s.connMu.Unlock()
	for _, p := range gone {
		s.dropConn(p)
	}
}

// readFirst reads the list of the first runtime that answers, when a page
// needs it; one whose list fails counts as not answering, and the next one is
// read.
func (s *Service) readFirst(ctx context.Context, cands []Candidate, keys []string, res []probed, now time.Time) {
	for i := range res {
		if ctx.Err() != nil {
			return
		}
		if !res[i].ok {
			continue
		}
		if !res[i].listed {
			res[i] = s.probe(ctx, cands[i], keys[i], true, now)
		}
		if res[i].ok {
			return
		}
	}
}

// worldOf puts together what the probes found, with advice when no runtime
// answers.
func (s *Service) worldOf(cands []Candidate, keys []string, res []probed, now time.Time) world {
	w := world{lists: map[string][]Container{}, checked: now.UTC()}
	denied := ""
	for i := range res {
		switch {
		case res[i].ok:
			w.order = append(w.order, keys[i])
			if res[i].listed {
				w.lists[keys[i]] = res[i].list
			}
		case res[i].denied && denied == "":
			denied = cands[i].Runtime
		}
	}
	w.ok = len(w.order) > 0
	if !w.ok {
		a := adviceDown(s.env, s.opts.Socket, Installed(s.env), denied)
		w.advice = &a
	}
	return w
}

// probe looks at one socket: a runtime seen for the first time must answer
// a ping; then either its list is read (full) or it is pinged again.
func (s *Service) probe(ctx context.Context, c Candidate, key string, full bool, now time.Time) probed {
	conn := s.conn(c.Path)
	if conn == nil {
		cl := newClient(c.Path)
		pctx, cancel := context.WithTimeout(ctx, pingTimeout)
		err := cl.ping(pctx)
		cancel()
		if err != nil {
			cl.close()
			if errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil {
				// Silent (it takes the connection, but says nothing): do not
				// let it hold up every reading; ask again in a while.
				s.connMu.Lock()
				s.silent[c.Path] = now.Add(silentPause)
				s.connMu.Unlock()
			}
			return probed{denied: errors.Is(err, fs.ErrPermission) || errors.Is(err, syscall.EACCES)}
		}
		if !full {
			// A runtime offered on the page must be able to show its list:
			// asked once when it is first found.
			lctx, cancel := context.WithTimeout(ctx, listTimeout)
			_, err := cl.list(lctx)
			cancel()
			if err != nil {
				cl.close()
				if errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil {
					s.connMu.Lock()
					s.silent[c.Path] = now.Add(silentPause)
					s.connMu.Unlock()
				}
				return probed{}
			}
		}
		conn = &rtConn{key: key, path: c.Path, cl: cl, inspects: map[string]inspectEntry{}, images: map[string]imageEntry{}}
		s.connMu.Lock()
		if old := s.conns[c.Path]; old != nil {
			old.cl.close()
		}
		s.conns[c.Path] = conn
		s.connMu.Unlock()
	}
	s.connMu.Lock()
	conn.key = key // names follow the runtimes found (they rarely change)
	s.connMu.Unlock()
	if !full {
		pctx, cancel := context.WithTimeout(ctx, pingTimeout)
		err := conn.cl.ping(pctx)
		cancel()
		if err != nil {
			s.dropConn(c.Path)
			return probed{}
		}
		return probed{ok: true}
	}
	lctx, cancel := context.WithTimeout(ctx, listTimeout)
	defer cancel()
	listedAt := s.opts.Now()
	list, err := conn.cl.list(lctx)
	if err != nil {
		s.dropConn(c.Path)
		return probed{}
	}
	return probed{ok: true, listed: true, list: s.build(lctx, conn, list, now, listedAt)}
}
