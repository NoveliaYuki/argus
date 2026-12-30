// Package stacks adds containers from a repository link: it
// clones a repository with git, finds its compose files, writes the
// owner's choices (variables, ports) beside the clone and runs
// `docker compose up -d --build` with fixed arguments, streaming the
// output. It is the only part of the program that changes containers
// besides start, stop and restart, it exists only when the configuration
// enables it, and every request that changes something carries the
// per-run token (the server's HandleAction).
package stacks

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"agentmonitor/internal/server"
)

// Registrar is the part of the HTTP server the feature needs.
type Registrar interface {
	Handle(pattern string, h http.Handler)
	HandleAction(pattern string, h http.Handler)
}

// Options configure a Service.
type Options struct {
	// Enabled is containers.stacks.enabled. A disabled service answers the
	// page's question and nothing else.
	Enabled bool
	// Dir is the folder the repositories are cloned into.
	Dir string
	// Hosts are the git hosts besides github.com that may be cloned from.
	Hosts []string
	// Git and Docker are the programs to run ("git" and "docker" when empty).
	Git, Docker string
	// PortBusy says whether a port of this computer is taken; nil: asks the system.
	PortBusy func(int) bool
	Log      *log.Logger
	Now      func() time.Time
}

const (
	cloneTimeout   = 10 * time.Minute
	upTimeout      = 45 * time.Minute
	quickTimeout   = 10 * time.Minute
	maxParallel    = 4
	maxOpLines     = 3000
	maxLineBytes   = 600
	keepOps        = 16
	maxVarBytes    = 4096
	maxVars        = 200
	envMarker      = "# written by agent-monitor; edit through the Add from repository panel"
	stackFileSufix = ".stack.json"
)

var (
	nameRe  = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,200}$`)
	partRe  = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$`)
	refRe   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$`)
	hostRe  = regexp.MustCompile(`^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$`)
	opIDRe  = regexp.MustCompile(`^[0-9a-f]{32}$`)
	varName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
)

// Stack is an added repository, saved beside its clone.
type Stack struct {
	Name          string    `json:"name"`
	URL           string    `json:"url"`
	Ref           string    `json:"ref,omitempty"`
	Compose       string    `json:"compose,omitempty"` // relative to the clone; "" for a Dockerfile build
	Dockerfile    bool      `json:"dockerfile,omitempty"`
	Project       string    `json:"project,omitempty"`
	Services      []string  `json:"services,omitempty"`
	Profiles      []string  `json:"profiles,omitempty"`
	Port          int       `json:"port,omitempty"`          // Dockerfile builds: published port
	ContainerPort int       `json:"containerPort,omitempty"` // and the port in the container
	Ran           bool      `json:"ran,omitempty"`           // built and started at least once
	Added         time.Time `json:"added"`
	// Op is the id of the operation running on the stack now; not saved.
	Op string `json:"op,omitempty"`
	// ProjectKey stands for Project where the list cannot tell it as it is (see
	// Service.ProjectKey); not saved.
	ProjectKey string `json:"projectKey,omitempty"`
}

// Service is the feature.
type Service struct {
	opts Options
	mu   sync.Mutex
	ops  map[string]*op
	// active maps a stack name to the operation running on it.
	active  map[string]*op
	recent  []string
	closing bool
	// salt makes the keys of a detection; see key.
	saltOnce sync.Once
	salt     []byte
}

// New makes the service; nothing runs until a request comes.
func New(o Options) *Service {
	if o.Git == "" {
		o.Git = "git"
	}
	if o.Docker == "" {
		o.Docker = "docker"
	}
	if o.PortBusy == nil {
		o.PortBusy = systemPortBusy
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Log == nil {
		o.Log = log.New(discard{}, "", 0)
	}
	return &Service{opts: o, ops: map[string]*op{}, active: map[string]*op{}}
}

type discard struct{}

func (discard) Write(p []byte) (int, error) { return len(p), nil }

// Close stops every running operation.
func (s *Service) Close() {
	s.mu.Lock()
	s.closing = true
	var all []*op
	for _, o := range s.active {
		all = append(all, o)
	}
	s.mu.Unlock()
	for _, o := range all {
		o.cancel()
	}
}

// Register adds the endpoints. The question "is it on?" is always answered;
// the others exist only when the feature is enabled.
func (s *Service) Register(r Registrar) {
	r.Handle("GET /api/stacks", http.HandlerFunc(s.handleList))
	if !s.opts.Enabled {
		return
	}
	r.Handle("GET /api/stacks/ports", http.HandlerFunc(s.handlePorts))
	r.Handle("GET /api/stacks/{name}/detect", http.HandlerFunc(s.handleDetect))
	r.Handle("GET /api/stacks/ops/{op}/stream", http.HandlerFunc(s.handleStream))
	r.HandleAction("POST /api/stacks/add", http.HandlerFunc(s.handleAdd))
	r.HandleAction("POST /api/stacks/ops/{op}/cancel", http.HandlerFunc(s.handleCancel))
	r.HandleAction("POST /api/stacks/{name}/{verb}", http.HandlerFunc(s.handleVerb))
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	b, err := json.Marshal(v)
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	w.Write(b)
}

func errJSON(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}

// parseRepo checks a link and returns its parts: https only, an allowed
// host, exactly /owner/repo, nothing else in the link.
func (s *Service) parseRepo(raw string) (owner, repo, clean string, err error) {
	u, err := plainLink(raw)
	if err != nil {
		return "", "", "", err
	}
	host := strings.ToLower(u.Hostname())
	if !hostRe.MatchString(host) || !s.hostAllowed(host) {
		return "", "", "", fmt.Errorf("%s is not an allowed host; github.com is, and the configuration (containers.stacks.hosts) can list more.", host)
	}
	segs := strings.Split(strings.Trim(u.Path, "/"), "/")
	if len(segs) != 2 {
		return "", "", "", errors.New("The link must end with /owner/name.")
	}
	owner = segs[0]
	repo = strings.TrimSuffix(segs[1], ".git")
	if !partRe.MatchString(owner) || !partRe.MatchString(repo) || owner == ".." || repo == ".." {
		return "", "", "", errors.New("That owner or repository name is not valid.")
	}
	return owner, repo, "https://" + host + "/" + owner + "/" + repo, nil
}

// plainLink reads an https link with nothing but a host and a path.
func plainLink(raw string) (*url.URL, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > 300 {
		return nil, errors.New("Give the repository's link, for example https://github.com/owner/name.")
	}
	u, perr := url.Parse(raw)
	if perr != nil || u.Scheme != "https" || u.Host == "" {
		return nil, errors.New("Only https links work here (no ssh, file or other links).")
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Port() != "" || strings.ContainsAny(raw, " \t\r\n\\") {
		return nil, errors.New("Use the plain link of the repository: no login, port, query or fragment in it.")
	}
	return u, nil
}

func (s *Service) hostAllowed(host string) bool {
	if host == "github.com" {
		return true
	}
	for _, h := range s.opts.Hosts {
		if strings.EqualFold(strings.TrimSpace(h), host) {
			return true
		}
	}
	return false
}

func (s *Service) folder(name string) string { return filepath.Join(s.opts.Dir, name) }
func (s *Service) metaPath(name string) string {
	return filepath.Join(s.opts.Dir, name+stackFileSufix)
}
func (s *Service) overridePath(name string) string {
	return filepath.Join(s.opts.Dir, name+".override.yaml")
}
func (s *Service) generatedPath(name string) string {
	return filepath.Join(s.opts.Dir, name+".generated.yaml")
}

func (s *Service) loadStack(name string) (Stack, bool) {
	if !nameRe.MatchString(name) {
		return Stack{}, false
	}
	b, err := os.ReadFile(s.metaPath(name))
	if err != nil {
		return Stack{}, false
	}
	var st Stack
	if json.Unmarshal(b, &st) != nil || st.Name != name {
		return Stack{}, false
	}
	return st, true
}

func (s *Service) saveStack(st Stack) error {
	st.Op, st.ProjectKey = "", ""
	b, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(s.opts.Dir, 0o700); err != nil {
		return err
	}
	tmp := s.metaPath(st.Name) + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.metaPath(st.Name))
}

func (s *Service) stacks() []Stack {
	entries, _ := os.ReadDir(s.opts.Dir)
	var out []Stack
	for _, e := range entries {
		n := e.Name()
		if e.IsDir() || !strings.HasSuffix(n, stackFileSufix) {
			continue
		}
		if st, ok := s.loadStack(strings.TrimSuffix(n, stackFileSufix)); ok {
			s.mu.Lock()
			if o := s.active[st.Name]; o != nil {
				st.Op = o.id
			}
			s.mu.Unlock()
			out = append(out, st)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

func (s *Service) handleList(w http.ResponseWriter, r *http.Request) {
	if !s.opts.Enabled {
		writeJSON(w, http.StatusOK, map[string]any{"enabled": false})
		return
	}
	hosts := append([]string{"github.com"}, s.opts.Hosts...)
	st := s.stacks()
	if st == nil {
		st = []Stack{}
	}
	for i := range st {
		st[i].ProjectKey = s.ProjectKey(st[i].Project)
		redactStack(&st[i])
	}
	out := map[string]any{"enabled": true, "hosts": hosts, "stacks": st}
	if !server.IsRemote(r) {
		out["dir"] = s.opts.Dir // a full path holds the home folder's name
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Service) handlePorts(w http.ResponseWriter, r *http.Request) {
	out := map[string]bool{}
	for i, f := range strings.Split(r.URL.Query().Get("p"), ",") {
		if i >= 64 {
			break
		}
		if n, err := strconv.Atoi(strings.TrimSpace(f)); err == nil && n > 0 && n < 65536 {
			out[strconv.Itoa(n)] = s.opts.PortBusy(n)
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Service) handleDetect(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	st, ok := s.loadStack(name)
	if !ok {
		errJSON(w, http.StatusNotFound, "That repository is not added.")
		return
	}
	root := s.folder(name)
	if fi, err := os.Lstat(root); err != nil || !fi.IsDir() {
		errJSON(w, http.StatusNotFound, "The folder of that repository is gone.")
		return
	}
	composes, df := detect(root, s.opts.PortBusy)
	if composes == nil {
		composes = []ComposeFile{}
	}
	d := Detection{Name: name, Folder: root, URL: st.URL, Ref: st.Ref, Composes: composes, Dockerfile: df}
	s.mu.Lock()
	if o := s.active[name]; o != nil {
		st.Op = o.id
	}
	s.mu.Unlock()
	d.Stack = &st
	redactDetection(&d, s.key)
	writeJSON(w, http.StatusOK, d)
}

// decodeBody reads a request's body into v. The body must be one JSON object
// with no other fields than v's: a part of a request is never acted on.
func decodeBody(body io.Reader, v any) error {
	data, err := io.ReadAll(body)
	if err != nil {
		return err
	}
	if !json.Valid(data) || !bytes.HasPrefix(bytes.TrimSpace(data), []byte("{")) {
		return errors.New("the body is not one JSON object")
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	return dec.Decode(v)
}

type addRequest struct {
	URL string `json:"url"`
	Ref string `json:"ref"`
}

// addition is a checked request to add a repository.
type addition struct{ name, repo, url, ref string }

// checkAdd checks the link and the branch or tag of a request to add.
func (s *Service) checkAdd(req addRequest) (addition, error) {
	owner, repo, clean, err := s.parseRepo(req.URL)
	if err != nil {
		return addition{}, err
	}
	ref := strings.TrimSpace(req.Ref)
	if ref != "" && (!refRe.MatchString(ref) || strings.Contains(ref, "..") || strings.HasSuffix(ref, "/") || strings.HasSuffix(ref, ".lock")) {
		return addition{}, errors.New("That branch or tag name is not valid.")
	}
	name := owner + "-" + repo
	if !nameRe.MatchString(name) {
		return addition{}, errors.New("That repository name is not valid.")
	}
	return addition{name, repo, clean, ref}, nil
}

func (s *Service) handleAdd(w http.ResponseWriter, r *http.Request) {
	var req addRequest
	if err := decodeBody(r.Body, &req); err != nil {
		errJSON(w, http.StatusBadRequest, "That request is not understood.")
		return
	}
	a, err := s.checkAdd(req)
	if err != nil {
		errJSON(w, http.StatusBadRequest, err.Error())
		return
	}
	dest := s.folder(a.name)
	if _, err := os.Lstat(dest); err == nil {
		// Already cloned: offer Update instead; a folder without our file
		// is not touched.
		if _, ok := s.loadStack(a.name); !ok {
			errJSON(w, http.StatusConflict, "The folder "+redactPath(dest)+" exists but was not made by this program; it is left alone.")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"name": a.name, "exists": true})
		return
	}
	if err := os.MkdirAll(s.opts.Dir, 0o700); err != nil {
		errJSON(w, http.StatusInternalServerError, redactPath("Cannot make the folder "+s.opts.Dir+": "+err.Error()))
		return
	}
	o, err := s.clone(a, dest)
	if err != nil {
		errJSON(w, http.StatusConflict, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"name": a.name, "op": o.id})
}

// clone starts the clone of a new repository into dest.
func (s *Service) clone(a addition, dest string) (*op, error) {
	st := Stack{Name: a.name, URL: a.url, Ref: a.ref, Project: SanitizeProject(a.repo), Added: s.opts.Now().UTC()}
	return s.start(a.name, "clone", cloneTimeout, nil, func(ctx context.Context, o *op) error {
		args := []string{"clone", "--depth", "1"}
		if a.ref != "" {
			args = append(args, "--branch", a.ref)
		}
		args = append(args, "--", a.url, dest)
		if err := o.run(ctx, s.opts.Git, s.opts.Dir, args...); err != nil {
			_ = os.RemoveAll(dest) // only ever made by this very clone
			return err
		}
		if err := s.saveStack(st); err != nil {
			return fileError(err)
		}
		o.say("Cloned into " + dest + ".")
		return nil
	})
}

// RunRequest is what "Build & start" sends.
type RunRequest struct {
	Project  string            `json:"project"`
	Compose  string            `json:"compose"`
	Services []string          `json:"services"`
	Profiles []string          `json:"profiles"`
	Vars     map[string]string `json:"vars"`
	Ports    []PortChange      `json:"ports"`
	// Dockerfile builds: the port published on this computer (0: none).
	Port int `json:"port"`
	// Dockerfile asks for a build from the repository's Dockerfile, not from a
	// compose file.
	Dockerfile bool `json:"dockerfile"`
	// Keyed says that compose, services, profiles, variables, ports and their
	// services are the keys the detection answer gave, not names.
	Keyed bool `json:"keyed,omitempty"`
	// Unchanged are the keys of the variables whose value is still the one the
	// answer told. One of them that the repository no longer has asks for
	// nothing and is passed over.
	Unchanged []string `json:"unchanged,omitempty"`
	// ProjectKey stands for a project name the answer told redacted and nobody
	// typed over; Project is then not read.
	ProjectKey string `json:"projectKey,omitempty"`
}

// PortChange publishes a port of a service on another port of this computer.
type PortChange struct {
	Service string `json:"service"`
	// Port names the port by what it is, not by its place among the service's:
	// its key when the request is keyed, else its port in the container and
	// protocol, as in 80/tcp.
	Port string `json:"port"`
	Host int    `json:"host"`
}

type verbRequest struct {
	RemoveFolder bool `json:"removeFolder"`
	Volumes      bool `json:"volumes"`
}

func (s *Service) handleVerb(w http.ResponseWriter, r *http.Request) {
	name, verb := r.PathValue("name"), r.PathValue("verb")
	st, ok := s.loadStack(name)
	if !ok {
		errJSON(w, http.StatusNotFound, "That repository is not added.")
		return
	}
	var o *op
	var err error
	switch verb {
	case "run":
		var req RunRequest
		if err := decodeBody(r.Body, &req); err != nil {
			errJSON(w, http.StatusBadRequest, "That request is not understood.")
			return
		}
		o, err = s.run(st, req)
	case "update":
		o, err = s.update(st)
	case "stop", "start":
		o, err = s.simple(st, verb)
	case "remove":
		var req verbRequest
		if err := decodeBody(r.Body, &req); err != nil {
			errJSON(w, http.StatusBadRequest, "That request is not understood.")
			return
		}
		o, err = s.remove(st, req)
	default:
		errJSON(w, http.StatusNotFound, "Unknown action.")
		return
	}
	if err != nil {
		var he *httpError
		if errors.As(err, &he) {
			errJSON(w, he.code, he.msg)
		} else {
			errJSON(w, http.StatusConflict, redactPath(err.Error())) // may name a file
		}
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"name": name, "op": o.id})
}

type httpError struct {
	code int
	msg  string
}

func (e *httpError) Error() string { return e.msg }

func bad(format string, a ...any) error {
	return &httpError{http.StatusBadRequest, fmt.Sprintf(format, a...)}
}

func (s *Service) handleCancel(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("op")
	s.mu.Lock()
	o := s.ops[id]
	s.mu.Unlock()
	if o == nil || !opIDRe.MatchString(id) {
		errJSON(w, http.StatusNotFound, "That operation is not running.")
		return
	}
	o.markCanceled()
	o.cancel()
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func newID() string {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

// start runs fn as the one operation of the stack; secrets are values to
// hide from the output.
func (s *Service) start(stack, kind string, timeout time.Duration, secrets []string, fn func(ctx context.Context, o *op) error) (*op, error) {
	s.mu.Lock()
	if s.closing {
		s.mu.Unlock()
		return nil, errors.New("The program is shutting down.")
	}
	if cur := s.active[stack]; cur != nil {
		s.mu.Unlock()
		return nil, errors.New("Another action on this repository is still running (" + cur.kind + ").")
	}
	if len(s.active) >= maxParallel {
		s.mu.Unlock()
		return nil, errors.New("Too many repositories are being worked on at once; wait for one to finish.")
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	o := &op{id: newID(), stack: stack, kind: kind, cancel: cancel, notify: make(chan struct{}), secrets: secrets}
	s.ops[o.id] = o
	s.active[stack] = o
	s.mu.Unlock()
	go func() {
		err := fn(ctx, o)
		timedOut := errors.Is(ctx.Err(), context.DeadlineExceeded)
		cancel()
		switch {
		case err == nil:
			o.finish(true, "Done.")
		case o.wasCanceled():
			o.finish(false, "Cancelled.")
		case timedOut:
			o.finish(false, "That took too long and was stopped.")
		default:
			o.finish(false, err.Error())
		}
		s.mu.Lock()
		delete(s.active, stack)
		s.recent = append(s.recent, o.id)
		for len(s.recent) > keepOps {
			delete(s.ops, s.recent[0])
			s.recent = s.recent[1:]
		}
		s.mu.Unlock()
		s.opts.Log.Printf("stacks: %s %s: %s", kind, stack, o.resultText())
	}()
	return o, nil
}

// composeArgs are the arguments of docker before the verb.
func (s *Service) composeArgs(st Stack) (args []string, dir string) {
	root := s.folder(st.Name)
	file := s.generatedPath(st.Name)
	dir = root
	if !st.Dockerfile {
		file = filepath.Join(root, filepath.FromSlash(st.Compose))
		dir = filepath.Dir(file)
	}
	args = []string{"compose", "-p", st.Project, "-f", file}
	if _, err := os.Stat(s.overridePath(st.Name)); err == nil && !st.Dockerfile {
		args = append(args, "-f", s.overridePath(st.Name))
	}
	for _, p := range st.Profiles {
		args = append(args, "--profile", p)
	}
	return args, dir
}

// compose runs one compose verb of the stack.
func (s *Service) compose(ctx context.Context, o *op, st Stack, verb ...string) error {
	if st.Project == "" || (st.Compose == "" && !st.Dockerfile) {
		return errors.New("This repository was not built yet; choose its compose file and press Build & start.")
	}
	args, dir := s.composeArgs(st)
	args = append(args, verb...)
	if len(verb) > 0 && verb[0] == "up" {
		args = append(args, st.Services...)
	}
	return o.run(ctx, s.opts.Docker, dir, args...)
}

func (s *Service) update(st Stack) (*op, error) {
	return s.start(st.Name, "update", upTimeout, nil, func(ctx context.Context, o *op) error {
		if err := o.run(ctx, s.opts.Git, s.folder(st.Name), "pull", "--ff-only"); err != nil {
			return err
		}
		if !st.Ran {
			o.say("Updated. It was not built yet: choose its compose file and press Build & start.")
			return nil
		}
		return s.compose(ctx, o, st, "up", "-d", "--build")
	})
}

func (s *Service) simple(st Stack, verb string) (*op, error) {
	return s.start(st.Name, verb, quickTimeout, nil, func(ctx context.Context, o *op) error {
		return s.compose(ctx, o, st, verb)
	})
}

func (s *Service) remove(st Stack, req verbRequest) (*op, error) {
	return s.start(st.Name, "remove", quickTimeout, nil, func(ctx context.Context, o *op) error {
		if st.Compose != "" || st.Dockerfile {
			verb := []string{"down"}
			if req.Volumes {
				verb = append(verb, "--volumes")
			}
			if err := s.compose(ctx, o, st, verb...); err != nil {
				if st.Ran {
					return err
				}
			}
		}
		if !req.RemoveFolder {
			o.say("The containers are removed; the folder " + s.folder(st.Name) + " is kept.")
			return nil
		}
		return s.deleteFiles(st.Name, o)
	})
}

// deleteFiles removes the clone and the files beside it (only inside Dir).
func (s *Service) deleteFiles(name string, o *op) error {
	if !nameRe.MatchString(name) {
		return errors.New("Not a valid name.")
	}
	dir, err := filepath.Abs(s.opts.Dir)
	if err != nil {
		return err
	}
	target := filepath.Join(dir, name)
	if filepath.Dir(target) != dir {
		return errors.New("That folder is outside the stacks folder.")
	}
	if fi, err := os.Lstat(target); err == nil && fi.Mode()&os.ModeSymlink != 0 {
		_ = os.Remove(target) // the link only, never what it points to
	} else if err := os.RemoveAll(target); err != nil {
		return fileError(err)
	}
	for _, p := range []string{s.overridePath(name), s.generatedPath(name), s.metaPath(name)} {
		_ = os.Remove(p) // one that is not there needs no removing
	}
	o.say("Removed the folder " + target + ".")
	return nil
}
