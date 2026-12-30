// Package runlimit runs the commands that answer the pages: one run at a time
// for each question (a key) and Most in all. From quiet a question is run at
// once. While it is asked again and again, a run starts at the earliest Floor,
// and at the earliest four times as long as the last one took, after that one
// ended; with more than two questions repeating, each waits longer, so that
// together they stay under half of one processor. Those who ask before a run
// starts share it.
//
// A question asked with First (the work feed, which every page shows) is
// outside that share: it takes none of the Most places and rests only Floor,
// or as long as its last run took, whatever else is asked.
//
// A question the reader has just asked for by a click (Click) goes before what
// is read again in the background: its next run rests only Floor after the last
// one. What nobody clicked for holds at most Most-1 of the places, so a click
// finds one however slow the others are, and no more than Most run at once.
//
// DoContext also stops a run that no caller waits for any more (a page that is
// left), at once, also while it waits for its rest or a place; a run that
// others still wait for goes on.
package runlimit

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"time"
)

// Most is the number of commands that run at once. Those nobody clicked for
// hold at most one fewer.
const Most = 3

// Floor is the shortest rest between two runs of one question.
const Floor = 250 * time.Millisecond

const (
	// costly is the run time from which a question counts among those that
	// share the processor.
	costly = 50 * time.Millisecond
	// repeating: a question counts for this many times its last run, and
	// this much more, after that run ended.
	repeating, repeatingMore = 10, 2 * time.Second
)

// ErrBusy means that no place came free within the wait.
var ErrBusy = errors.New("too many commands are running")

// flight is one run, shared by those who wait for it.
type flight struct {
	done      chan struct{}
	at        time.Time // when it started (zero: not yet)
	waiters   int
	abandoned bool // every waiter has left; nobody new joins it
	cancel    context.CancelFunc
	out       []byte
	err       error
	told      []func(time.Time) // see OnStart
}

type question struct {
	next, running *flight // waiting to start, going
	ended         time.Time
	took          time.Duration
	hurried       bool // no rest before the next run (Hurry)
	first         bool // see First
	clicked       bool // the next run is one the reader waits for (Click)
}

var (
	places = make(chan struct{}, Most)
	others = make(chan struct{}, Most-1) // held beside a place by a run nobody clicked for
	mu     sync.Mutex
	asked  = map[string]*question{}
	hurry  = make(chan struct{}) // closed (and replaced) by Hurry
)

type sinceKey struct{}

// Since lets a request join a run that is going already, when that run started
// after t, the last change the caller knows of (zero: none). Without it a
// request only joins a run that has not started.
func Since(ctx context.Context, t time.Time) context.Context {
	return context.WithValue(ctx, sinceKey{}, t)
}

type startKey struct{}

// OnStart has told called with the time the run that answers the request
// started: when it starts, or at once when the request joins one that is going.
// The run may be another request's, so this is the only way to know.
func OnStart(ctx context.Context, told func(at time.Time)) context.Context {
	return context.WithValue(ctx, startKey{}, told)
}

type firstKey struct{}

// First marks the question asked as the one that waits for no other.
func First(ctx context.Context) context.Context {
	return context.WithValue(ctx, firstKey{}, true)
}

// Click says that the reader has just asked for the question key by a click:
// its next run, one that waits already too, rests only Floor and may take the
// place that is kept for such. It is said before or after the Do it is for.
func Click(key []string) {
	k := strings.Join(key, "\x00")
	mu.Lock()
	defer mu.Unlock()
	lookLocked(k).clicked = true
	wakeLocked()
}

// lookLocked is the question k, made when nobody has asked it yet.
func lookLocked(k string) *question {
	q := asked[k]
	if q == nil {
		forgetLocked(time.Now())
		q = &question{}
		asked[k] = q
	}
	return q
}

// Hurry ends every rest: somebody asked by hand for everything to be read.
func Hurry() {
	mu.Lock()
	defer mu.Unlock()
	for _, q := range asked {
		q.hurried = true // also the rest after a run that is going
	}
	wakeLocked()
}

// wakeLocked has every waiting run look again at what it waits for.
func wakeLocked() {
	close(hurry)
	hurry = make(chan struct{})
}

// Key names a question by its command and the environment it runs in: who
// would run it in another environment does not share its runs.
func Key(env []string, argv ...string) []string {
	sorted := slices.Clone(env)
	slices.Sort(sorted)
	return append(append(sorted, ""), argv...)
}

// Do answers the question key: by a run of run, or by the run of another
// request for the same key, whose result it then returns. run is not called
// when everybody who asked has left before its start. A run waits at most wait
// for a place (zero: as long as it takes), not counting the rest between runs.
func Do(ctx context.Context, key []string, wait time.Duration, run func() ([]byte, error)) ([]byte, error) {
	return DoContext(ctx, key, wait, func(context.Context) ([]byte, error) { return run() })
}

// DoContext is Do with a context passed to run that is cancelled once every
// caller waiting for that run has left; while any caller still waits, the run
// goes on.
func DoContext(ctx context.Context, key []string, wait time.Duration, run func(context.Context) ([]byte, error)) ([]byte, error) {
	k := strings.Join(key, "\x00")
	mu.Lock()
	q := lookLocked(k)
	if ctx.Value(firstKey{}) != nil && !q.first {
		q.first = true // a run of another's asking may be waiting already
		wakeLocked()
	}
	f := joinLocked(ctx, q, wait, run)
	f.waiters++
	at := f.at
	told, _ := ctx.Value(startKey{}).(func(time.Time))
	if told != nil && at.IsZero() {
		f.told = append(f.told, told)
	}
	mu.Unlock()
	if told != nil && !at.IsZero() {
		told(at)
	}
	select {
	case <-f.done:
		return f.out, f.err
	case <-ctx.Done():
		leave(q, f)
		return nil, ctx.Err()
	}
}

// joinLocked is the run a caller joins: the one that waits for its turn, one
// that started after the click the caller's context holds, else a new one. A
// run that nobody waits for any more is never joined. The caller holds mu.
func joinLocked(ctx context.Context, q *question, wait time.Duration, run func(context.Context) ([]byte, error)) *flight {
	f := q.next
	if f != nil && f.abandoned {
		f = nil
	}
	since, joins := ctx.Value(sinceKey{}).(time.Time)
	if r := q.running; f == nil && joins && r != nil && !r.abandoned && r.at.After(since) {
		f = r
	}
	if f == nil {
		fctx, cancel := context.WithCancel(context.Background())
		f = &flight{done: make(chan struct{}), cancel: cancel}
		q.next = f
		go fly(fctx, q, f, q.running, wait, run)
	}
	return f
}

// leave notes that one waiter left f; when none is left, f is stopped at once.
func leave(q *question, f *flight) {
	mu.Lock()
	f.waiters--
	if f.waiters == 0 {
		f.abandoned = true
		if q.next == f {
			q.next = nil
			q.clicked = false
		}
		f.cancel()
	}
	mu.Unlock()
}

// fly waits for f's turn and runs it.
func fly(ctx context.Context, q *question, f, before *flight, wait time.Duration, run func(context.Context) ([]byte, error)) {
	defer f.cancel()
	if before != nil {
		select {
		case <-before.done:
		case <-ctx.Done():
			close(f.done)
			return
		}
	}
	awaitRest(ctx, q)
	free, busy := takePlace(ctx, q, wait)
	if !begin(q, f, busy) {
		free()
		close(f.done)
		return
	}
	out, err := run(ctx)
	free()
	mu.Lock()
	f.out, f.err = out, err
	if q.running == f {
		q.running = nil
	}
	if !f.abandoned {
		q.ended = time.Now()
		q.took = q.ended.Sub(f.at)
	}
	mu.Unlock()
	close(f.done)
}

// awaitRest sleeps until q has rested, Hurry ends the rest, or nobody waits.
func awaitRest(ctx context.Context, q *question) {
	for {
		mu.Lock()
		d := restLocked(q, time.Now())
		h := hurry
		mu.Unlock()
		if d <= 0 {
			return
		}
		select {
		case <-time.After(d):
		case <-h:
		case <-ctx.Done():
			return
		}
	}
}

// takePlace waits at most wait (zero: as long as it takes) for one of the Most
// places, and returns how to give it back. A question asked with First takes
// none. One nobody clicked for first takes one of the Most-1 that such may
// hold. busy says none came free (or nobody waits anymore).
func takePlace(ctx context.Context, q *question, wait time.Duration) (free func(), busy bool) {
	var late <-chan time.Time
	if wait > 0 {
		late = time.After(wait)
	}
	other := false // one of others is held
	giveOther := func() {
		if other {
			<-others
			other = false
		}
	}
	for {
		mu.Lock()
		first, clicked, h := q.first, q.clicked, hurry
		mu.Unlock()
		if ctx.Err() != nil {
			giveOther()
			return func() {}, true
		}
		if first || clicked {
			giveOther()
		}
		if first {
			return func() {}, false
		}
		var asOther, place chan<- struct{}
		if clicked || other {
			place = places
		} else {
			asOther = others
		}
		select {
		case asOther <- struct{}{}:
			other = true
		case place <- struct{}{}:
			return func() {
				<-places
				giveOther()
			}, false
		case <-late:
			giveOther()
			return func() {}, true
		case <-ctx.Done():
			giveOther()
			return func() {}, true
		case <-h:
		}
	}
}

// begin marks f as running and tells those who asked to hear it; false, with
// f.err set, when there was no place or everybody has left.
func begin(q *question, f *flight, busy bool) bool {
	mu.Lock()
	if q.next == f {
		q.next = nil
		if !f.abandoned {
			q.clicked = false
		}
	}
	if f.abandoned || busy || f.waiters == 0 {
		f.err = ErrBusy
		mu.Unlock()
		return false
	}
	f.at = time.Now()
	q.hurried = false
	q.running = f
	all := f.told
	f.told = nil
	mu.Unlock()
	for _, told := range all {
		told(f.at)
	}
	return true
}

// restLocked is how long q still has to rest.
func restLocked(q *question, now time.Time) time.Duration {
	if q.ended.IsZero() || q.hurried {
		return 0
	}
	if q.clicked {
		return Floor - now.Sub(q.ended)
	}
	if q.first {
		return max(Floor, q.took) - now.Sub(q.ended)
	}
	n := 0
	for _, o := range asked {
		if o.took >= costly && now.Sub(o.ended) < repeating*o.took+repeatingMore {
			n++
		}
	}
	return max(Floor, time.Duration(2*max(2, n))*q.took) - now.Sub(q.ended)
}

// forgetLocked drops the questions that nobody has asked for long.
func forgetLocked(now time.Time) {
	if len(asked) < 64 {
		return
	}
	for k, q := range asked {
		if q.next == nil && q.running == nil && !q.clicked && now.Sub(q.ended) > 2*time.Minute {
			delete(asked, k)
		}
	}
}
