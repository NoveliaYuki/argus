package v3

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"agentmonitor/internal/config"
	"agentmonitor/internal/redact"
)

// The Markdown reports that a job's result, or a task's delivered line, result
// in one line or criteria, names: which of them can be opened, and their text.
// A request names the job or task and repeats the name as it is written there;
// no path comes from the page. A report lies in the folder of the task's own
// project or in the task's run folder. See docs/v3/PIPELINE-API.md, "Written
// reports".

func init() { registrars = append(registrars, registerDocuments) }

func registerDocuments(s *Service, r Router) {
	r.Handle("GET /api/v3/document/{id}", http.HandlerFunc(s.handleDocument))
	r.Handle("GET /api/v3/documents/{id}", http.HandlerFunc(s.handleDocuments))
}

const (
	// MaxReportBytes is the largest report handed over, as of a memory note.
	MaxReportBytes = 1 << 20
	maxNames       = 50  // names taken from one job or task
	maxNameLen     = 512 // bytes of one name
	maxListedJobs  = 100 // jobs of a task whose results are looked through
	maxFoundJobs   = 2000
	headBytes      = 8 << 10 // of a listed report, what is read for its title
	// listTime is how long one list goes on asking for jobs before it answers
	// with what it has, and emptyFor how long an answer that named no report
	// is believed.
	listTime = 2 * time.Second
	emptyFor = 5 * time.Minute
)

// jobResult is what is kept of an ended job for the lists.
type jobResult struct {
	read bool                       // false: it was asked for and could not be read
	body map[string]json.RawMessage // result, run_dir and cwd; empty when it named no report
	at   time.Time
}

// report is one Markdown file that can be opened.
type report struct {
	title string
	date  time.Time
	md    string
	stamp string      // tells one writing of the file from another
	file  fs.FileInfo // of a listed report: tells one file from another; nil in the demo
}

// stampOf is a report's stamp: when it was written and how long it is.
func stampOf(written time.Time, size int64) string {
	return strconv.FormatInt(written.UnixNano(), 36) + "-" + strconv.FormatInt(size, 36)
}

var (
	wordRe = regexp.MustCompile("[^\\s\"'`<>()\\[\\]{},;|*=\\\\]+")
	lineRe = regexp.MustCompile(`:\d+(-\d+)?$`)
)

// reportName returns the report a word of a text names, "" for none: what
// ends a sentence and a line number are not of the name. A name that redaction
// changes is none: it stays plain words.
func reportName(word string) string {
	name := strings.TrimRight(word, ".:!?…")
	name = lineRe.ReplaceAllString(name, "")
	switch {
	case len(name) > maxNameLen, !strings.HasSuffix(name, ".md"), strings.Contains(name, "://"),
		strings.ContainsFunc(name, unicode.IsControl), slices.Contains(strings.Split(name, "/"), ".."),
		redact.String(name) != name:
		return ""
	}
	return name
}

// addNames adds the reports that the texts of a JSON value name.
func addNames(names []string, v any) []string {
	switch x := v.(type) {
	case string:
		for _, w := range wordRe.FindAllString(x, -1) {
			if n := reportName(w); n != "" && len(names) < maxNames && !slices.Contains(names, n) {
				names = append(names, n)
			}
		}
	case []any:
		for _, e := range x {
			names = addNames(names, e)
		}
	case map[string]any:
		for _, k := range slices.Sorted(maps.Keys(x)) {
			names = addNames(names, x[k])
		}
	}
	return names
}

// named returns the reports that a job's or task's own text names: a job's
// result; a task's delivered line, its result in one line and its criteria.
func named(body map[string]json.RawMessage) []string {
	var names []string
	for _, k := range []string{"result", "delivered", "result_summary"} {
		var v any
		if json.Unmarshal(body[k], &v) == nil {
			names = addNames(names, v)
		}
	}
	var means any
	_ = json.Unmarshal(body["done_means"], &means) // none names none
	list, ok := means.([]any)
	if !ok {
		list = []any{means}
	}
	// Written by hand, so read one by one: a criterion is a record, of which
	// the evidence is looked at, or words, alone or in the list.
	for _, m := range list {
		switch x := m.(type) {
		case string:
			names = addNames(names, x)
		case map[string]any:
			names = addNames(names, x["evidence"])
		}
	}
	return names
}

var errNoReport = errors.New("no such report")
var errLargeReport = errors.New("the report is larger than 1 MB")
var errSameReport = errors.New("the report has not changed")

// scope is whose folders the reports of one job or task may lie in.
type scope struct {
	project string // work/<project>, "" for a task without one
	task    string // runs/<task>
}

// shelf is where the reports of one job or task are looked for.
type shelf struct {
	roots []string // the project's work folder and the task's run folder, links resolved
	bases []string // where a relative name may start, the nearest first
	seen  *look    // notes the files that are looked at; nil notes none
	// opening, when set, runs between the look at a file and its opening
	// (tests).
	opening func()
}

// field is a text of an answer, "" when it is none.
func field(body map[string]json.RawMessage, key string) string {
	var v string
	_ = json.Unmarshal(body[key], &v) // another kind of value is no text
	return v
}

// masked reports whether asys answered that this reader may not see the job or
// task (a confidential project, or a task with none): nothing of it is handed
// out then.
func masked(body map[string]json.RawMessage) bool {
	_, ok := body["masked"]
	return ok
}

// scopeOf says whose folders the reports of the job or task id may lie in. A
// job's answer names its task only, so the project is read from that task. A
// job or task that is masked, or a job without a task, has no folder at all.
func (s *Service) scopeOf(ctx context.Context, id string, body map[string]json.RawMessage, seen *look) (scope, error) {
	if masked(body) {
		return scope{}, nil
	}
	if taskIDRe.MatchString(id) {
		return scope{project: field(body, "project"), task: id}, nil
	}
	task := field(body, "task")
	if !taskIDRe.MatchString(task) {
		return scope{}, nil
	}
	of, err := s.showFor(ctx, task, seen)
	if err != nil || masked(of) {
		return scope{}, err
	}
	return scope{project: field(of, "project"), task: task}, nil
}

// within reports whether path is root or lies in it; both are resolved.
func within(root, path string) bool {
	rel, err := filepath.Rel(root, path)
	return err == nil && filepath.IsLocal(rel)
}

// ownFolder is the folder of that name directly in top, links of top resolved.
// A name that is more than one folder's, or a folder that is a link, is none.
func ownFolder(top, name string) (string, bool) {
	if name == "." || !filepath.IsLocal(name) || filepath.Base(name) != name {
		return "", false
	}
	top, err := filepath.EvalSymlinks(top)
	if err != nil {
		return "", false
	}
	dir := filepath.Join(top, name)
	real, err := filepath.EvalSymlinks(dir)
	return dir, err == nil && real == dir
}

func (sh shelf) holds(path string) bool {
	return slices.ContainsFunc(sh.roots, func(r string) bool { return within(r, path) })
}

// shelfOf finds the folders for the names in body: the reports lie in the
// scope's two folders, and a relative name starts at the job's run folder, at
// the folders above the one it worked in (as far as they are in the two), at
// the two, at work/, at runs/ or at the home. Without a home there are none.
func (s *Service) shelfOf(body map[string]json.RawMessage, sc scope) shelf {
	var sh shelf
	home := s.o.Home
	if home == "" {
		return sh
	}
	work, runs := filepath.Join(home, "work"), filepath.Join(home, "runs")
	for _, of := range [][2]string{{work, sc.project}, {runs, sc.task}} {
		if dir, ok := ownFolder(of[0], of[1]); ok {
			sh.roots = append(sh.roots, dir)
		}
	}
	add := func(dir string) bool {
		real, err := filepath.EvalSymlinks(dir)
		if err != nil || !sh.holds(real) {
			return false
		}
		sh.bases = append(sh.bases, real)
		return true
	}
	if dir := config.ExpandHome(field(body, "run_dir")); filepath.IsAbs(dir) {
		add(dir)
	}
	if dir := config.ExpandHome(field(body, "cwd")); filepath.IsAbs(dir) {
		for add(dir) && dir != filepath.Dir(dir) {
			dir = filepath.Dir(dir)
		}
	}
	// "specs/..." from the project, "<project>/..." from work/, and
	// "work/..." and "runs/..." from the home.
	sh.bases = append(sh.bases, sh.roots...)
	sh.bases = append(sh.bases, work, runs, home)
	return sh
}

// open opens a named report for reading: a regular Markdown file of a fair
// size that lies, every link resolved, in one of the roots.
func (sh shelf) open(name string) (*os.File, fs.FileInfo, error) {
	paths := []string{config.ExpandHome(name)}
	if !filepath.IsAbs(paths[0]) {
		paths = nil
		for _, b := range sh.bases {
			paths = append(paths, filepath.Join(b, name))
		}
	}
	err := errNoReport
	for _, p := range paths {
		f, info, e := sh.openPath(p)
		if e == nil {
			return f, info, nil
		}
		if errors.Is(e, errLargeReport) {
			err = e
		}
	}
	return nil, nil, err
}

func (sh shelf) openPath(path string) (*os.File, fs.FileInfo, error) {
	sh.seen.watch(path)
	real, err := filepath.EvalSymlinks(path)
	if err != nil || filepath.Ext(real) != ".md" {
		return nil, nil, errNoReport
	}
	i := slices.IndexFunc(sh.roots, func(r string) bool { return within(r, real) })
	if i < 0 {
		return nil, nil, errNoReport
	}
	// Opened through its root, so that a link put there meanwhile leads nowhere else.
	root, err := os.OpenRoot(sh.roots[i])
	if err != nil {
		return nil, nil, errNoReport
	}
	defer func() { _ = root.Close() }()
	rel, err := filepath.Rel(sh.roots[i], real)
	if err != nil {
		return nil, nil, errNoReport
	}
	was, err := root.Lstat(rel)
	if err != nil || !was.Mode().IsRegular() {
		return nil, nil, errNoReport
	} else if was.Size() > MaxReportBytes {
		return nil, nil, errLargeReport
	}
	if sh.opening != nil {
		sh.opening()
	}
	f, err := root.Open(rel)
	if err != nil {
		return nil, nil, errNoReport
	}
	// The name, which ends in .md, is that of the file just looked at. Only
	// that file is handed out, not what a link put there meanwhile leads to.
	info, err := f.Stat()
	if err != nil || !os.SameFile(was, info) {
		_ = f.Close()
		return nil, nil, errNoReport
	}
	return f, info, nil
}

// read returns a named report, every text of it redacted. A file whose stamp
// is have is not read: errSameReport.
func (sh shelf) read(name, have string) (report, error) {
	f, info, err := sh.open(name)
	if err != nil {
		return report{}, err
	}
	defer func() { _ = f.Close() }()
	stamp := stampOf(info.ModTime(), info.Size())
	if stamp == have {
		return report{}, errSameReport
	}
	b, err := io.ReadAll(io.LimitReader(f, MaxReportBytes+1))
	if err != nil {
		return report{}, errNoReport
	}
	if len(b) > MaxReportBytes {
		return report{}, errLargeReport
	}
	md := redact.String(strings.ToValidUTF8(string(b), "\uFFFD"))
	return report{title: titleOf(md, name), date: info.ModTime(), md: md, stamp: stamp}, nil
}

// head returns a named report's title and date, from its first few KB: of a
// longer file the rest is not read.
func (sh shelf) head(name string) (report, error) {
	f, info, err := sh.open(name)
	if err != nil {
		return report{}, err
	}
	defer func() { _ = f.Close() }()
	b, err := io.ReadAll(io.LimitReader(f, headBytes+1))
	if err != nil {
		return report{}, errNoReport
	}
	if len(b) > headBytes {
		// A line cut short is no line: a secret in it would not be known.
		b = b[:bytes.LastIndexByte(b[:headBytes], '\n')+1]
	}
	md := redact.String(strings.ToValidUTF8(string(b), "\uFFFD"))
	return report{title: titleOf(md, name), date: info.ModTime(), file: info}, nil
}

// titleOf is a report's first heading, else the name of its file, redacted.
func titleOf(md, name string) string {
	for line := range strings.Lines(md) {
		if t, ok := strings.CutPrefix(line, "# "); ok && strings.TrimSpace(t) != "" {
			return redact.Line(strings.TrimSpace(t), 200)
		}
	}
	return redact.Line(filepath.Base(name), 200)
}

// readReport reads one report that body names, in the demo an invented one;
// errSameReport when its stamp is have.
func (s *Service) readReport(body map[string]json.RawMessage, sc scope, name, have string, seen *look) (report, error) {
	if !s.o.Demo {
		sh := s.shelfOf(body, sc)
		sh.seen = seen
		return sh.read(name, have)
	}
	rep, err := demoReport(name, s.since)
	if err != nil {
		return report{}, err
	}
	rep.stamp = stampOf(rep.date, int64(len(rep.md)))
	if rep.stamp == have {
		return report{}, errSameReport
	}
	return rep, nil
}

// openable are the reports that the job or task id names and that can be opened
// now.
func (s *Service) openable(ctx context.Context, id string, body map[string]json.RawMessage) []string {
	names := named(body)
	if len(names) == 0 {
		return nil
	}
	if s.o.Demo {
		return slices.DeleteFunc(names, func(n string) bool { _, err := demoReport(n, s.since); return err != nil })
	}
	sc, err := s.scopeOf(ctx, id, body, nil)
	if err != nil {
		return nil // not known whose folders, or whether it may be shown
	}
	sh := s.shelfOf(body, sc)
	return slices.DeleteFunc(names, func(n string) bool {
		f, _, err := sh.open(n)
		if err == nil {
			_ = f.Close()
		}
		return err != nil
	})
}

// showArgv is the command that shows a job or a task, nil for a strange id.
func showArgv(id string) []string {
	switch {
	case jobIDRe.MatchString(id):
		return []string{"worker", "show", id, "--json", "--with-files"}
	case taskIDRe.MatchString(id):
		return []string{"task", "show", id, "--json", "--with-md"}
	}
	return nil
}

// show returns what the page is shown of a job or a task.
func (s *Service) show(ctx context.Context, id string) (map[string]json.RawMessage, error) {
	return s.showFor(ctx, id, nil)
}

// showFor is show as a part of the full check seen.
func (s *Service) showFor(ctx context.Context, id string, seen *look) (map[string]json.RawMessage, error) {
	if !s.o.Demo {
		seen.watchTask(id)
		c, err := s.asked(ctx, time.Second, showArgv(id)...)
		seen.used(c.began)
		return c.body, err
	}
	now := s.o.Now()
	if j := s.findJob(now, id); j != nil {
		return rawOf(j.d.jobShow(j.p, j.t))
	}
	if t := s.findTask(now, id); t != nil {
		return rawOf(t.d.taskShow(t.t))
	}
	return nil, &runError{msg: "not found: " + id, notFound: true}
}

func rawOf(o obj) (map[string]json.RawMessage, error) {
	b, err := json.Marshal(o)
	if err != nil {
		return nil, err
	}
	var out map[string]json.RawMessage
	err = json.NewDecoder(bytes.NewReader(b)).Decode(&out)
	return out, err
}

func (s *Service) source() string {
	switch {
	case s.o.Demo:
		return "demo"
	case s.o.Asys.Bin == "":
		return "off"
	}
	return "live"
}

// GET /api/v3/document/{id}?name= hands over one report that the job or the
// task names. Every refusal of a name reads the same. With have= the stamp of
// an earlier answer, a report that was not written since is a 304; with that
// stamp in If-None-Match too, it may be one without a command (see held).
func (s *Service) handleDocument(w http.ResponseWriter, r *http.Request) {
	id, name := r.PathValue("id"), r.URL.Query().Get("name")
	of := address{r.URL.Path, name}
	if s.still(of, r.Header.Get("If-None-Match")) {
		notModified(w)
		return
	}
	seen := s.newLook()
	body, ok := s.shownTo(w, r, id, seen)
	if !ok {
		s.forget(of)
		return
	}
	rep, err := report{}, errNoReport
	if slices.Contains(named(body), name) {
		var sc scope
		if !s.o.Demo {
			if sc, err = s.scopeOf(r.Context(), id, body, seen); err != nil {
				s.forget(of)
				writeJSON(w, codeOf(err), obj{"error": err.Error(), "source": s.source()})
				return
			}
		}
		rep, err = s.readReport(body, sc, name, r.URL.Query().Get("have"), seen)
	}
	switch {
	case errors.Is(err, errSameReport):
		s.remember(of, r.URL.Query().Get("have"), seen)
	case err != nil:
		s.forget(of)
	default:
		s.remember(of, rep.stamp, seen)
	}
	switch {
	case errors.Is(err, errSameReport):
		notModified(w)
	case errors.Is(err, errLargeReport):
		writeJSON(w, http.StatusRequestEntityTooLarge, obj{"error": err.Error(), "source": s.source()})
	case err != nil:
		writeJSON(w, http.StatusNotFound, obj{"error": err.Error(), "source": s.source()})
	default:
		writeJSON(w, http.StatusOK, obj{"schema": 1, "source": s.source(), "id": id, "name": name,
			"title": rep.title, "date": iso(rep.date), "md": rep.md, "stamp": rep.stamp})
	}
}

// shownTo reads the job or task of a request, or answers why it cannot.
func (s *Service) shownTo(w http.ResponseWriter, r *http.Request, id string, seen *look) (map[string]json.RawMessage, bool) {
	if showArgv(id) == nil {
		badID(w, "job or task")
		return nil, false
	}
	if s.source() == "off" {
		writeJSON(w, http.StatusServiceUnavailable, obj{"error": "agent-sys is not configured: set work.asys.bin", "source": "off"})
		return nil, false
	}
	body, err := s.showFor(r.Context(), id, seen)
	if err == nil {
		return body, true
	}
	if r.Context().Err() == nil {
		writeJSON(w, codeOf(err), obj{"error": err.Error(), "source": s.source()})
	}
	return nil, false
}

// listed is a report in the list of a task: Job is the job, or the task, whose
// text names it and under whose id it opens.
type listed struct {
	Job   string `json:"job"`
	Name  string `json:"name"`
	Title string `json:"title"`
	Date  any    `json:"date"`
	at    time.Time
	file  fs.FileInfo
}

// GET /api/v3/documents/{id} lists the reports that the results of a task's
// jobs, its delivered line and its result in one line name, the newest first.
// "partial" says that not every job was read and "unread" how many were not,
// and "last" how many jobs were looked through when older ones were left out.
// With have= the "stamp" of an earlier answer, a list that reads the same is a
// 304, and with that stamp in If-None-Match too one that may come without a
// command. With ?click the reader has just opened the task: its show and the
// one `worker list` go before what is read in the background; a job read by
// itself (when that command does not tell) still waits its turn.
func (s *Service) handleDocuments(w http.ResponseWriter, r *http.Request) {
	r = byClick(r)
	id := r.PathValue("id")
	if !taskIDRe.MatchString(id) {
		badID(w, "task")
		return
	}
	of := address{path: r.URL.Path}
	if s.still(of, r.Header.Get("If-None-Match")) {
		notModified(w)
		return
	}
	seen := s.newLook()
	// Without a home no report can be opened: the list is empty whatever the
	// task and its jobs say, so the agent system is not asked.
	var body map[string]json.RawMessage
	if s.o.Demo || s.o.Home != "" || s.source() == "off" {
		var ok bool
		if body, ok = s.shownTo(w, r, id, seen); !ok {
			s.forget(of)
			return
		}
	}
	list, unread, older := []listed{}, 0, false
	if !masked(body) {
		list, unread, older = s.reportsOf(r.Context(), scope{project: field(body, "project"), task: id}, body, seen)
	}
	if r.Context().Err() != nil {
		return
	}
	out := obj{"schema": 1, "source": s.source(), "task": id, "documents": list}
	if unread > 0 {
		out["partial"], out["unread"] = true, unread
	}
	if older {
		out["last"] = maxListedJobs
	}
	stamp := listStamp(out)
	// A list that is not whole is to be gone on with at the next asking.
	if unread > 0 {
		s.forget(of)
	} else {
		s.remember(of, stamp, seen)
	}
	if r.URL.Query().Get("have") == stamp {
		notModified(w)
		return
	}
	out["stamp"] = stamp
	writeJSON(w, http.StatusOK, out)
}

// listStamp tells one list from another; "" for one that cannot be written.
func listStamp(list obj) string {
	b, err := json.Marshal(list)
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:8])
}

// notModified says that what the page has still holds.
func notModified(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNotModified)
}

// step is a job in a task's answer.
type step struct {
	Job    string `json:"job"`
	Status string `json:"status"`
}

func (s *Service) reportsOf(ctx context.Context, sc scope, task map[string]json.RawMessage, seen *look) (list []listed, unread int, older bool) {
	jobs, older := endedJobs(task)
	s.readTogether(ctx, sc.task, jobs)
	s.readJobs(ctx, jobs)
	var all []listed
	for _, job := range jobs {
		r, _ := s.known(job)
		if !r.read {
			unread++
		}
		all = append(all, s.reportsOfJob(sc, job, r.body, seen)...)
	}
	// After the jobs', so that a report a job names too is listed as the job's.
	// The criteria are not taken: their names are links where the page shows them.
	own := map[string]json.RawMessage{"delivered": task["delivered"], "result_summary": task["result_summary"]}
	all = append(all, s.reportsOfJob(sc, sc.task, own, seen)...)
	return newestFirst(all), unread, older
}

// endedJobs are the last jobs of a task that have their last result, the
// oldest first; older says that there are more before them.
func endedJobs(task map[string]json.RawMessage) (jobs []string, older bool) {
	var steps []step
	_ = json.Unmarshal(task["steps"], &steps) // none, or no list: no jobs
	for _, st := range steps {
		if jobIDRe.MatchString(st.Job) && ended(st.Status) {
			jobs = append(jobs, st.Job)
		}
	}
	if len(jobs) > maxListedJobs {
		return jobs[len(jobs)-maxListedJobs:], true
	}
	return jobs, false
}

// readJobs asks for the jobs whose answer is wanted. It stops when the
// request ends, or when its listTime is over, the wait for the shared place
// included; the next request goes on from what is kept.
func (s *Service) readJobs(ctx context.Context, jobs []string) {
	began := s.o.Now()
	for i, job := range s.toRead(jobs) {
		left := listTime - s.o.Now().Sub(began)
		if i > 0 && left <= 0 || !s.readJob(ctx, job, left) {
			return
		}
	}
}

// readTogether asks for what the lists keep of the jobs a task's list still
// needs in one command, `worker list --task`, whose rows hold the same result,
// run_dir and cwd as `worker show` of each job, instead of one command for
// every job in turn. A job whose row is not there or cannot be read like
// that is left to readJobs.
func (s *Service) readTogether(ctx context.Context, task string, jobs []string) {
	want := s.toRead(jobs)
	if s.o.Demo || len(want) < 2 || !taskIDRe.MatchString(task) || !s.takePlace(ctx, listTime) {
		return
	}
	defer func() { <-s.listing }()
	c, err := s.asked(ctx, time.Second, "worker", "list", "--task", task, "--json")
	if err != nil || ctx.Err() != nil {
		return
	}
	var rows []map[string]json.RawMessage
	if json.Unmarshal(c.body["jobs"], &rows) != nil {
		return
	}
	for _, row := range rows {
		var id string
		if json.Unmarshal(row["id"], &id) != nil || !slices.Contains(want, id) {
			continue
		}
		if all, ok := asShown(row); ok {
			s.keepResult(id, all, nil)
		}
	}
}

// asShown is a row of `worker list` as `worker show` prints that job, as far as
// the lists use it: the list prints the result as the JSON text that is
// stored. False for a result that is not JSON.
func asShown(row map[string]json.RawMessage) (map[string]json.RawMessage, bool) {
	out := map[string]json.RawMessage{}
	for _, k := range []string{"masked", "run_dir", "cwd", "result"} {
		if v, ok := row[k]; ok {
			out[k] = v
		}
	}
	raw := bytes.TrimSpace(out["result"])
	if len(raw) > 0 && raw[0] == '"' {
		var text string
		if json.Unmarshal(raw, &text) != nil || !json.Valid([]byte(text)) {
			return nil, false
		}
		out["result"] = json.RawMessage(text)
	}
	return out, true
}

// toRead are the jobs to ask for, each group the newest first: those never
// asked for, then those that could not be read, then those that had named no
// report a while ago.
func (s *Service) toRead(jobs []string) []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var never, failed, again []string
	for _, job := range slices.Backward(jobs) {
		switch r, asked := s.results[job]; {
		case !asked:
			never = append(never, job)
		case !r.read:
			failed = append(failed, job)
		case s.old(r):
			again = append(again, job)
		}
	}
	return slices.Concat(never, failed, again)
}

// old reports whether an answer is to be asked for again: a result that names a
// report does not change any more, one that named none may still be written.
func (s *Service) old(r jobResult) bool {
	return len(r.body) == 0 && s.o.Now().Sub(r.at) >= emptyFor
}

// takePlace takes the one place for a command that all lists share, so that
// they never hold more of the places for commands. A taken place is waited for
// no longer than wait and only as long as the request lasts.
func (s *Service) takePlace(ctx context.Context, wait time.Duration) bool {
	select {
	case s.listing <- struct{}{}:
		return true
	default:
	}
	over := time.NewTimer(wait)
	defer over.Stop()
	select {
	case s.listing <- struct{}{}:
		return true
	case <-over.C:
	case <-ctx.Done():
	}
	return false
}

// readJob asks for one job in the shared place. False when it did not get the
// place within wait, or the request ended.
func (s *Service) readJob(ctx context.Context, job string, wait time.Duration) bool {
	if !s.takePlace(ctx, wait) {
		return false
	}
	defer func() { <-s.listing }()
	if ctx.Err() != nil {
		return false
	}
	if r, ok := s.known(job); ok && r.read && !s.old(r) {
		return true // another list read it meanwhile
	}
	// The command stops when the request ends, unless another request waits
	// for the same run; then nothing is kept of it.
	// A click is for the task and the one command of the list, not for every job
	// in turn: those wait their turn like any read in the background.
	all, err := s.show(context.WithValue(ctx, clickKey{}, nil), job)
	if ctx.Err() != nil {
		return false
	}
	s.keepResult(job, all, err)
	return true
}

// known is what is kept of an ended job's answer.
func (s *Service) known(job string) (jobResult, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, ok := s.results[job]
	return r, ok
}

// keepResult keeps what an ended job's answer says of its reports, or that it could
// not be read; a failure takes nothing from what was known, and a failed
// re-reading counts as an asking.
func (s *Service) keepResult(job string, all map[string]json.RawMessage, err error) {
	r := jobResult{read: err == nil, at: s.o.Now()}
	if r.read && !masked(all) && len(named(all)) > 0 {
		r.body = map[string]json.RawMessage{}
		for _, k := range []string{"result", "run_dir", "cwd"} {
			r.body[k] = all[k]
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if had, ok := s.results[job]; ok && !r.read {
		if had.read {
			had.at = r.at
			s.results[job] = had
		}
		return
	}
	if len(s.results) >= maxFoundJobs {
		clear(s.results)
	}
	s.results[job] = r
}

// ForgetEmptyReports makes the next list ask again for the jobs that had named
// no report (Refresh), and every report and list be checked in full.
func (s *Service) ForgetEmptyReports() {
	s.mu.Lock()
	defer s.mu.Unlock()
	clear(s.held)
	for job, r := range s.results {
		if len(r.body) == 0 {
			r.at = time.Time{}
			s.results[job] = r
		}
	}
}

// newestFirst sorts the reports and leaves out one that is listed already: the
// same file, however it is named, or the same name written at the same time.
func newestFirst(all []listed) []listed {
	slices.SortStableFunc(all, func(a, b listed) int { return b.at.Compare(a.at) })
	out := []listed{}
	for _, l := range all {
		again := func(o listed) bool {
			return o.Name == l.Name && o.at.Equal(l.at) || o.file != nil && l.file != nil && os.SameFile(o.file, l.file)
		}
		if !slices.ContainsFunc(out, again) {
			out = append(out, l)
		}
	}
	return out
}

// ended reports whether a job of this status has its last result.
func ended(status string) bool {
	return slices.Contains([]string{"succeeded", "failed", "died", "cancelled"}, status)
}

// reportsOfJob are the reports that a job's kept answer, or a task's own lines,
// name and whose files can be opened now.
func (s *Service) reportsOfJob(sc scope, job string, body map[string]json.RawMessage, seen *look) []listed {
	names := named(body)
	if len(names) == 0 {
		return nil
	}
	read := func(n string) (report, error) { return demoReport(n, s.since) }
	if !s.o.Demo {
		sh := s.shelfOf(body, sc)
		sh.seen = seen
		read = sh.head
	}
	var out []listed
	for _, n := range names {
		if rep, err := read(n); err == nil {
			out = append(out, listed{Job: job, Name: n, Title: rep.title, Date: iso(rep.date), at: rep.date, file: rep.file})
		}
	}
	return out
}
