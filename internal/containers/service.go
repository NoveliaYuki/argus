// Package containers is the containers section: it finds the local
// container runtimes (Docker Desktop, OrbStack, every running Colima
// profile, Podman, or a configured socket), lists their containers, starts,
// stops and restarts them on request (behind the per-run token) and
// streams their logs. Everything it sends to the browser is redacted.
//
// The runtimes are read only while a browser watches the section (its own
// event stream); with nobody watching, nothing runs and no socket is open.
// Each page watches one runtime (chosen on the page, remembered there); the
// others are only asked whether they still answer, so the page can offer a
// switch. Nothing of two runtimes is ever merged into one list.
package containers

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"agentmonitor/internal/redact"
)

// The defaults of Options, and the time and number limits of one reading.
const (
	DefaultInterval     = 2 * time.Second
	DefaultDownInterval = 3 * time.Second
	DefaultMaxStreams   = 16
	DefaultMaxLogs      = 8
	// DefaultStatsInterval is how often CPU and memory are read while the
	// section is watched.
	DefaultStatsInterval = 2 * time.Second
	readTimeout          = 10 * time.Second
	pingTimeout          = 1500 * time.Millisecond
	listTimeout          = 6 * time.Second
	silentPause          = 15 * time.Second
	actionTimeout        = 45 * time.Second
	maxInspectsPerRead   = 64
)

// Options configure a Service.
type Options struct {
	// Socket is the configured runtime socket (containers.socket); empty:
	// look in the usual places.
	Socket string
	// Env is what discovery may look at; nil: this computer.
	Env *Env
	// Interval between readings while a runtime answers; 0: 2s.
	Interval time.Duration
	// DownInterval between attempts while no runtime answers; 0: 3s.
	DownInterval time.Duration
	// StatsInterval between readings of CPU and memory; 0: 2s.
	StatsInterval time.Duration
	// HistoryStep and HistoryWindow: the sparkline's sample spacing and
	// reach; 0: 30s and 60 minutes.
	HistoryStep, HistoryWindow time.Duration
	// MaxStreams and MaxLogs limit open list and log streams; 0: 16 and 8.
	MaxStreams int
	MaxLogs    int
	// KeepAlive is the interval of comment lines on idle streams; 0: 25s.
	KeepAlive time.Duration
	// OnCheck is called after every reading, with whether the first
	// runtime's view changed (the freshness table); nil: none.
	OnCheck func(changed bool)
	// ProjectKey tells apart two projects whose names are not told as they are;
	// "" for a name that is. Nil: none.
	ProjectKey func(name string) string
	Now        func() time.Time
	Log        *log.Logger // should redact (redact.Writer); nil: discard
}

// View is what the page shows: one runtime and its containers, or why
// there are none.
type View struct {
	// Status is "ok" (a runtime answers) or "down" (none answers).
	Status string `json:"status"`
	// Runtime is the name shown in the header ("Colima · bench"; a lone
	// default Colima profile is just "Colima").
	Runtime string `json:"runtime,omitempty"`
	// RuntimeKey names the runtime shown; Runtimes every runtime that
	// answers, in the order they were found (the page's switch).
	RuntimeKey string      `json:"runtimeKey,omitempty"`
	Runtimes   []string    `json:"runtimes,omitempty"`
	Advice     *Advice     `json:"advice,omitempty"`
	Containers []Container `json:"containers"`
	CheckedAt  time.Time   `json:"checkedAt"`
}

// Container is one container, redacted.
type Container struct {
	ID       string `json:"id"` // the short id (12 hex characters)
	full     string // the full id; never sent
	rt       string // the key of its runtime; never sent
	Name     string `json:"name"`
	Image    string `json:"image"`
	State    string `json:"state"`    // running, starting, paused, restarting, unhealthy, stopped, done, failed
	RawState string `json:"rawState"` // the runtime's own word (exited, created, ...)
	Health   string `json:"health"`   // healthy, unhealthy, starting or ""
	Status   string `json:"status"`   // the runtime's words, e.g. "Exited (0) 3 hours ago"
	// ExitCode is the code of a container that exited; nil otherwise.
	ExitCode    *int       `json:"exitCode"`
	StartedAt   *time.Time `json:"startedAt"`
	Created     time.Time  `json:"created"`
	Ports       []string   `json:"ports"`
	Links       []int      `json:"links,omitempty"`       // published TCP ports, for localhost links
	Restarts    int        `json:"restarts,omitempty"`    // how many times the runtime restarted it
	RestartedAt *time.Time `json:"restartedAt,omitempty"` // the last of them (its latest start)
	ImageBuilt  *time.Time `json:"imageBuilt,omitempty"`  // when its image was built, when the runtime says
	Project     string     `json:"project,omitempty"`     // compose project, when there is one
	// ProjectKey stands for Project where that is not told as it is.
	ProjectKey string `json:"projectKey,omitempty"`
	// CPU is the CPU use in percent of one core (as "docker stats" shows
	// it: 250 means two and a half cores); nil while unknown.
	CPU *float64 `json:"cpu"`
	// Memory is the memory in use in bytes, MemoryLimit its limit (nil
	// when unknown or unlimited).
	Memory      *uint64 `json:"memory"`
	MemoryLimit *uint64 `json:"memoryLimit"`
	// CPUHistory and MemHistory are the recent samples (oldest first, one
	// every HistoryStep for the last HistoryWindow) behind the row's
	// sparkline: CPU in percent of one core, memory in MiB. Empty until the
	// first samples are taken.
	CPUHistory []float64 `json:"cpuHistory,omitempty"`
	MemHistory []float64 `json:"memHistory,omitempty"`
}

// rtConn is a runtime that answered on its socket.
type rtConn struct {
	key      string // the name the page knows it by ("Colima · bench")
	path     string
	cl       *client
	inspects map[string]inspectEntry // only the reading touches it
	images   map[string]imageEntry   // image id -> build time; only the reading touches it
}

// imageEntry is what is known of an image: its build time, or that asking failed.
type imageEntry struct {
	built   time.Time
	fetched time.Time
}

const maxImagesPerRead = 16

// world is one reading of every runtime: which ones answer, and the
// containers of those that were read.
type world struct {
	ok      bool
	advice  *Advice
	order   []string               // keys of the runtimes that answer, in the order found
	lists   map[string][]Container // key -> containers, for the runtimes read
	checked time.Time
}

// clone copies the lists, so numbers can be written into the copy.
func (w world) clone() world {
	n := w
	n.lists = make(map[string][]Container, len(w.lists))
	for k, cs := range w.lists {
		n.lists[k] = append([]Container(nil), cs...)
	}
	return n
}

// Service is the containers section's server side.
type Service struct {
	opts Options
	env  Env

	readMu sync.Mutex // one reading at a time

	connMu sync.Mutex
	conns  map[string]*rtConn   // socket path -> runtime that answered
	silent map[string]time.Time // socket path -> not asked again before

	mu        sync.Mutex
	subs      map[*viewSub]struct{}
	world     world
	haveWorld bool
	known     map[string]map[string]string // runtime key -> short id -> full id, from the last lists
	stopLoop  context.CancelFunc
	loopDone  chan struct{}
	wake      chan struct{}
	logs      int
	checkSeq  uint64               // readings published so far (the refresh button waits for the next)
	checkSum  string               // the first view's sum at the last reading (OnCheck)
	lastLog   string               // last status logged, to log changes only
	acting    map[string]string    // full id -> verb of the action that runs
	stopped   map[string]time.Time // key/full id -> when this program stopped it (until it runs again)
	forgetIDs map[string]bool      // full ids whose cached details are out of date
	hist      histStore            // sparkline history (memory only)
}

type inspectEntry struct {
	state     string
	startedAt time.Time
	fetched   time.Time
	exitCode  int
	hasCode   bool
	oom       bool
	health    string
	restarts  int
}

// New makes a service. It does nothing until a browser asks.
func New(o Options) *Service {
	if o.Interval <= 0 {
		o.Interval = DefaultInterval
	}
	if o.DownInterval <= 0 {
		o.DownInterval = DefaultDownInterval
	}
	if o.HistoryStep <= 0 {
		o.HistoryStep = DefaultHistoryStep
	}
	if o.HistoryWindow <= 0 {
		o.HistoryWindow = DefaultHistoryWindow
	}
	if o.StatsInterval <= 0 {
		o.StatsInterval = DefaultStatsInterval
	}
	if o.MaxStreams <= 0 {
		o.MaxStreams = DefaultMaxStreams
	}
	if o.MaxLogs <= 0 {
		o.MaxLogs = DefaultMaxLogs
	}
	if o.KeepAlive <= 0 {
		o.KeepAlive = 25 * time.Second
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Log == nil {
		o.Log = log.New(io.Discard, "", 0)
	}
	env := SystemEnv()
	if o.Env != nil {
		env = *o.Env
	}
	return &Service{
		opts:      o,
		env:       env,
		conns:     map[string]*rtConn{},
		silent:    map[string]time.Time{},
		subs:      map[*viewSub]struct{}{},
		known:     map[string]map[string]string{},
		acting:    map[string]string{},
		stopped:   map[string]time.Time{},
		forgetIDs: map[string]bool{},
		wake:      make(chan struct{}, 1),
	}
}

// viewSub is one open list stream. It only ever holds the newest view.
type viewSub struct {
	ch  chan []byte
	sel string // the runtime the page asked for ("": the first that answers)
	sum string // the last view offered
}

func (v *viewSub) offer(b []byte) {
	for {
		select {
		case v.ch <- b:
			return
		default:
		}
		select {
		case <-v.ch: // drop the older view; the newest one replaces it
		default:
		}
	}
}

var errTooMany = errors.New("too many open container streams")

func (s *Service) subscribe(sel string) (*viewSub, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.subs) >= s.opts.MaxStreams {
		return nil, errTooMany
	}
	sub := &viewSub{ch: make(chan []byte, 1), sel: sel}
	s.subs[sub] = struct{}{}
	if s.stopLoop == nil {
		// Start reading; views of an earlier watch may be out of date.
		s.haveWorld = false
		ctx, cancel := context.WithCancel(context.Background())
		s.stopLoop = cancel
		s.loopDone = make(chan struct{})
		go s.loop(ctx, s.loopDone)
	} else if s.haveWorld {
		if v, ok := viewFor(s.world, sel); ok {
			s.offerLocked(sub, v)
		} else {
			s.poke() // a runtime nobody read yet: read it now
		}
	}
	return sub, nil
}

func (s *Service) unsubscribe(sub *viewSub) {
	s.mu.Lock()
	delete(s.subs, sub)
	var done chan struct{}
	if len(s.subs) == 0 && s.stopLoop != nil {
		s.stopLoop()
		s.stopLoop = nil
		done = s.loopDone
	}
	s.mu.Unlock()
	if done != nil {
		<-done
	}
}

// Watchers returns the number of open list streams.
func (s *Service) Watchers() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.subs)
}

// Close stops reading (open streams end with their requests).
func (s *Service) Close() {
	s.mu.Lock()
	stop, done := s.stopLoop, s.loopDone
	s.stopLoop = nil
	s.mu.Unlock()
	if stop != nil {
		stop()
		<-done
	}
}

// wants lists the runtimes the open pages asked for.
func (s *Service) wants() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []string
	for sub := range s.subs {
		if !slices.Contains(out, sub.sel) {
			out = append(out, sub.sel)
		}
	}
	if len(out) == 0 {
		out = []string{""}
	}
	return out
}

func (s *Service) loop(ctx context.Context, done chan struct{}) {
	defer close(done)
	defer s.closeConns() // no socket stays open while nobody watches
	// CPU and memory are read in rounds beside the loop (see stats.go); the
	// loop waits for a running round before it lets the sockets go.
	var rounds sync.WaitGroup
	defer rounds.Wait()
	st := &statsState{samples: map[string]statSample{}, hist: &s.hist}
	var roundDone chan []statsResult // non-nil while a round runs
	for {
		w := s.read(ctx, s.wants())
		if ctx.Err() != nil {
			return
		}
		applyStats(&w, st, s.opts.Now(), s.opts.HistoryWindow)
		s.publish(w)
		if now := s.opts.Now(); roundDone == nil {
			if due, early := s.statsDue(w, st, now); due {
				st.at, st.early = now, early
				roundDone = make(chan []statsResult, 1)
				cs := pickStats(w, st)
				rounds.Add(1)
				go func(out chan<- []statsResult) {
					defer rounds.Done()
					out <- s.statsRound(ctx, cs)
				}(roundDone)
			}
		}
		wait := s.opts.Interval
		if !w.ok {
			wait = s.opts.DownInterval
		}
		t := time.NewTimer(wait)
	waiting:
		for {
			select {
			case <-ctx.Done():
				t.Stop()
				return
			case <-t.C:
				break waiting
			case <-s.wake:
				t.Stop()
				break waiting
			case res := <-roundDone:
				// The numbers arrived: show them at once with the last lists.
				roundDone = nil
				mergeStats(st, res, s.opts.HistoryStep, s.opts.HistoryWindow)
				nw := w.clone()
				applyStats(&nw, st, s.opts.Now(), s.opts.HistoryWindow)
				s.publish(nw)
			}
		}
	}
}

// poke asks the loop to read again now.
func (s *Service) poke() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// viewFor is the view of one page: the runtime it asked for when that one
// answers, else the first that answers. ok is false while the runtime it
// asked for answers but was not read yet (the next reading reads it).
func viewFor(w world, sel string) (View, bool) {
	if !w.ok || len(w.order) == 0 {
		a := w.advice
		if a == nil {
			a = &Advice{Title: "No container runtime is running", Hint: fillsIn}
		}
		return View{Status: "down", Advice: a, Containers: []Container{}, CheckedAt: w.checked}, true
	}
	key := w.order[0]
	if sel != "" && slices.Contains(w.order, sel) {
		key = sel
	}
	list, ok := w.lists[key]
	if !ok {
		return View{}, false
	}
	if list == nil {
		list = []Container{}
	}
	label := key
	if len(w.order) == 1 && key == RuntimeColima+" · default" {
		label = RuntimeColima // one runtime: shown as it always was
	}
	return View{Status: "ok", Runtime: label, RuntimeKey: key, Runtimes: append([]string(nil), w.order...),
		Containers: list, CheckedAt: w.checked}, true
}

func (s *Service) publish(w world) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.world = w
	s.haveWorld = true
	s.checkSeq++
	s.setKnownLocked(w)
	logKey := "down"
	if w.ok {
		logKey = strings.Join(w.order, ", ")
	}
	if s.lastLog != logKey {
		s.lastLog = logKey
		if w.ok {
			s.opts.Log.Printf("containers: %s answers", logKey)
		} else {
			s.opts.Log.Printf("containers: no container runtime answers")
		}
	}
	for sub := range s.subs {
		if v, ok := viewFor(w, sub.sel); ok {
			s.offerLocked(sub, v)
		}
	}
	if s.opts.OnCheck != nil {
		v, _ := viewFor(w, "")
		sum := viewSum(v)
		s.opts.OnCheck(sum != s.checkSum)
		s.checkSum = sum
	}
}

// offerLocked sends a view to one page when it differs from the last one.
func (s *Service) offerLocked(sub *viewSub, v View) {
	// The check time is part of what a page is sent, so that its "Checked
	// N ago" is true: a view is offered again after every check.
	sum := viewSum(v) + v.CheckedAt.Format(time.RFC3339Nano)
	if sum == sub.sum {
		return
	}
	sub.sum = sum
	sub.offer(encodeView(v))
}

func encodeView(v View) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		return []byte(`{"status":"down","containers":[]}`)
	}
	return b
}

func viewSum(v View) string {
	v.CheckedAt = time.Time{}
	b, _ := json.Marshal(v)
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

// current returns the latest view of a runtime; when nobody watches it
// reads once.
func (s *Service) current(ctx context.Context, sel string) View {
	s.mu.Lock()
	watching := s.stopLoop != nil && s.haveWorld
	w := s.world
	s.mu.Unlock()
	if watching {
		if v, ok := viewFor(w, sel); ok {
			return v
		}
	}
	w = s.read(ctx, []string{sel})
	s.setKnown(w)
	v, _ := viewFor(w, sel)
	if v.Status == "" {
		v = View{Status: "down", Advice: &Advice{Title: "No container runtime is running", Hint: fillsIn}, Containers: []Container{}, CheckedAt: w.checked}
	}
	return v
}

// setKnown remembers which short id stands for which container.
func (s *Service) setKnown(w world) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.setKnownLocked(w)
}

func (s *Service) setKnownLocked(w world) {
	if !w.ok {
		return // keep the last lists: a runtime that blinks is not a new list
	}
	known := make(map[string]map[string]string, len(w.order))
	for _, key := range w.order {
		cs, read := w.lists[key]
		if !read {
			if old, ok := s.known[key]; ok {
				known[key] = old // answers, but nobody reads it now
			}
			continue
		}
		m := make(map[string]string, len(cs))
		for _, c := range cs {
			m[c.ID] = c.full
		}
		known[key] = m
	}
	s.known = known
}

func (s *Service) conn(path string) *rtConn {
	s.connMu.Lock()
	defer s.connMu.Unlock()
	return s.conns[path]
}

// clientOf is the client of the runtime with that name, or nil.
func (s *Service) clientOf(key string) *client {
	s.connMu.Lock()
	defer s.connMu.Unlock()
	for _, c := range s.conns {
		if c.key == key {
			return c.cl
		}
	}
	return nil
}

func (s *Service) dropConn(path string) {
	s.connMu.Lock()
	c := s.conns[path]
	delete(s.conns, path)
	s.connMu.Unlock()
	if c != nil {
		c.cl.close()
	}
}

func (s *Service) closeConns() {
	s.connMu.Lock()
	conns := s.conns
	s.conns = map[string]*rtConn{}
	clear(s.silent) // a new watch asks every socket afresh
	s.connMu.Unlock()
	s.mu.Lock()
	clear(s.forgetIDs) // the details go with the connections
	s.mu.Unlock()
	for _, c := range conns {
		c.cl.close()
	}
}

// runtimeKeys names each candidate the way the page shows it: the runtime,
// with its Colima profile or Podman machine, and a number when two would
// otherwise have the same name.
func runtimeKeys(e Env, cs []Candidate) []string {
	keys := make([]string, len(cs))
	count := map[string]int{}
	for i, c := range cs {
		k := c.Runtime
		switch c.Runtime {
		case RuntimeColima:
			if p := colimaProfile(e, c.Path); p != "" {
				k += " · " + p
			}
		case RuntimePodman:
			if b := strings.TrimSuffix(filepathBase(c.Path), "-api.sock"); b != filepathBase(c.Path) && profileName.MatchString(b) {
				k += " · " + b
			}
		}
		count[k]++
		if count[k] > 1 {
			k = fmt.Sprintf("%s · %d", k, count[k])
		}
		keys[i] = k
	}
	return keys
}

func filepathBase(p string) string {
	if i := strings.LastIndexAny(p, `/\`); i >= 0 {
		return p[i+1:]
	}
	return p
}

// ended: the container does not run (stopped, done or failed).
func ended(state string) bool {
	return state == "stopped" || state == "done" || state == "failed"
}

func (s *Service) forget(full string) {
	s.mu.Lock()
	s.forgetIDs[full] = true
	s.mu.Unlock()
}

// markStopped remembers that this program stopped a container, so its end
// shows as "Stopped" whatever code it ended with.
func (s *Service) markStopped(key, full string, stopped bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if stopped {
		s.stopped[key+"/"+full] = s.opts.Now()
	} else {
		delete(s.stopped, key+"/"+full)
	}
}

func containerName(a apiContainer) string {
	name := ""
	for _, n := range a.Names {
		n = strings.TrimPrefix(n, "/")
		if n != "" && !strings.Contains(n, "/") {
			name = n
			break
		}
	}
	if name == "" && len(a.Names) > 0 {
		name = strings.TrimPrefix(a.Names[0], "/")
	}
	if name == "" {
		name = a.ID[:12]
	}
	return redact.Line(name, 120)
}

func imageName(img string) string {
	if strings.HasPrefix(img, "sha256:") && len(img) > 19 {
		img = img[:19] // an untagged image: its short digest
	}
	return redact.Line(img, 200)
}

func healthFromStatus(st string) string {
	l := strings.ToLower(st)
	switch {
	case strings.Contains(l, "(unhealthy)"):
		return "unhealthy"
	case strings.Contains(l, "(healthy)"):
		return "healthy"
	case strings.Contains(l, "health: starting"):
		return "starting"
	}
	return ""
}

var exitRe = regexp.MustCompile(`(?i)^exited \((-?\d{1,5})\)`)

// exitCodeFromStatus reads the code from "Exited (2) 5 minutes ago".
func exitCodeFromStatus(st string) (int, bool) {
	m := exitRe.FindStringSubmatch(strings.TrimSpace(st))
	if m == nil {
		return 0, false
	}
	n, err := strconv.Atoi(m[1])
	return n, err == nil
}

var freshRe = regexp.MustCompile(`(?i)^up (less than a second|\d+ seconds?|about a minute)`)

// freshStatus: the runtime says the container started moments ago.
func freshStatus(st string) bool { return freshRe.MatchString(st) }

// displayState maps the runtime's state to the badges of a container that
// runs; every other one is "stopped" here (endState says more).
func displayState(raw, health string) string {
	switch raw {
	case "running":
		switch health {
		case "unhealthy":
			return "unhealthy"
		case "starting":
			return "starting" // its health check has not passed yet
		}
		return "running"
	case "paused":
		return "paused"
	case "restarting":
		return "restarting"
	}
	return "stopped" // created, exited, dead, removing, stopped, configured, ...
}

// endState tells how a container that does not run ended:
//   - "stopped": stopped by hand, as far as can be told: stopped from this
//     program (whatever its code), ended by the signal a stop sends (exit
//     codes 130, 137 and 143, unless the kernel killed it for memory), or
//     never started (created) or ended without a code;
//   - "done": it ended by itself with code 0 (a one-shot job that finished);
//   - "failed": any other code, a container killed for memory, or "dead".
func endState(raw string, code *int, oom, stoppedHere bool) string {
	switch {
	case raw == "dead":
		return "failed"
	case raw != "exited" || code == nil:
		return "stopped"
	case stoppedHere:
		return "stopped"
	case oom:
		return "failed"
	case *code == 0:
		return "done"
	case *code == 130 || *code == 137 || *code == 143:
		return "stopped"
	}
	return "failed"
}

// formatPorts writes published ports as "8080→80/tcp" (with the address
// when it is not every address, e.g. "127.0.0.1:5432→5432/tcp") and
// unpublished ones as "80/tcp". The same port on IPv4 and IPv6 shows once.
func formatPorts(ps []apiPort) []string {
	type key struct {
		pub, priv int
		ip, typ   string
	}
	seen := map[string]bool{}
	var keys []key
	for _, p := range ps {
		ip := p.IP
		if ip == "0.0.0.0" || ip == "::" || p.PublicPort == 0 {
			ip = ""
		}
		k := key{p.PublicPort, p.PrivatePort, ip, strings.ToLower(p.Type)}
		if k.typ == "" {
			k.typ = "tcp"
		}
		id := fmt.Sprint(k)
		if seen[id] || p.PrivatePort <= 0 {
			continue
		}
		seen[id] = true
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool {
		a, b := keys[i], keys[j]
		if (a.pub == 0) != (b.pub == 0) {
			return a.pub != 0
		}
		if a.pub != b.pub {
			return a.pub < b.pub
		}
		if a.priv != b.priv {
			return a.priv < b.priv
		}
		return a.ip+a.typ < b.ip+b.typ
	})
	out := make([]string, 0, len(keys))
	for _, k := range keys {
		var s string
		switch {
		case k.pub == 0:
			s = fmt.Sprintf("%d/%s", k.priv, k.typ)
		case strings.Contains(k.ip, ":"):
			s = fmt.Sprintf("[%s]:%d→%d/%s", k.ip, k.pub, k.priv, k.typ)
		case k.ip != "":
			s = fmt.Sprintf("%s:%d→%d/%s", k.ip, k.pub, k.priv, k.typ)
		default:
			s = fmt.Sprintf("%d→%d/%s", k.pub, k.priv, k.typ)
		}
		out = append(out, redact.Line(s, 80))
	}
	return out
}

// publishedTCP lists the host ports published for TCP, once each, in order.
func publishedTCP(ps []apiPort) []int {
	var out []int
	seen := map[int]bool{}
	for _, p := range ps {
		if p.PublicPort <= 0 || p.PublicPort > 65535 || seen[p.PublicPort] {
			continue
		}
		if t := strings.ToLower(p.Type); t != "" && t != "tcp" {
			continue
		}
		seen[p.PublicPort] = true
		out = append(out, p.PublicPort)
	}
	sort.Ints(out)
	return out
}
