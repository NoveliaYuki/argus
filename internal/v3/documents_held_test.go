//go:build !windows

package v3

import (
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// heldRig is a live service over the invented home of the reports, with a clock
// of its own and a stand-in agent system whose answers are files.
type heldRig struct {
	t                   *testing.T
	s                   *Service
	base, home, answers string
	argv                string
	later               atomic.Int64
	seen                int // commands already counted
}

const (
	taskReport = "/api/v3/document/T-5?name=J-7/result-notes.md"
	jobReport  = "/api/v3/document/J-7?name=result-notes.md"
	taskList   = "/api/v3/documents/T-5?"
)

func newHeldRig(t *testing.T) *heldRig {
	t.Helper()
	r := &heldRig{t: t, home: reportHome(t), answers: t.TempDir()}
	bin, argv, _ := fakeAsys(t, `cat "`+r.answers+`/$3.json" 2>/dev/null || { echo "NOT FOUND: job $3" >&2; exit 3; }`)
	r.argv = argv
	r.answer("T-5", `{"schema":1,"task":"T-5","project":"atlas","done_means":[{"evidence":"J-7/result-notes.md"}],"steps":[{"job":"J-7","status":"succeeded"}]}`)
	r.answer("J-7", `{"schema":1,"job":"J-7","task":"T-5","run_dir":"~/home/runs/T-5/J-7","result":{"summary":"result-notes.md"}}`)
	r.write("org.json", `{}`)
	r.write("config.json", `{}`)
	r.write("state/agentsys.db", "db")
	o := liveOpts(bin)
	o.Home = r.home
	o.Now = func() time.Time { return fixedNow.Add(time.Duration(r.later.Load())) }
	s, ts := newServer(t, o)
	r.s, r.base = s, ts.URL
	return r
}

func (r *heldRig) answer(id, body string) {
	r.t.Helper()
	if err := os.WriteFile(filepath.Join(r.answers, id+".json"), []byte(body), 0o600); err != nil {
		r.t.Fatal(err)
	}
}

// write writes a file of the home.
func (r *heldRig) write(name, text string) {
	r.t.Helper()
	p := filepath.Join(r.home, filepath.FromSlash(name))
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		r.t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(text), 0o600); err != nil {
		r.t.Fatal(err)
	}
}

func (r *heldRig) wait(d time.Duration) { r.later.Add(int64(d)) }

// ran is how many commands were run since it was last asked.
func (r *heldRig) ran() int {
	r.t.Helper()
	n := len(runs(r.t, r.argv))
	d := n - r.seen
	r.seen = n
	return d
}

// status asks path as the page does that holds stamp.
func (r *heldRig) status(path, stamp string) int {
	r.t.Helper()
	req, err := http.NewRequest("GET", r.base+path+"&have="+url.QueryEscape(stamp), nil)
	if err != nil {
		r.t.Fatal(err)
	}
	req.Header.Set("If-None-Match", `"`+stamp+`"`)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		r.t.Error(err)
		return 0
	}
	_ = res.Body.Close()
	return res.StatusCode
}

// read reads path without a stamp, after the last run's answer is too old to be
// used again, and gives the answer's stamp.
func (r *heldRig) read(path string) string {
	r.t.Helper()
	r.wait(2 * time.Second)
	code, m := get(r.t, r.base+path)
	stamp, _ := m["stamp"].(string)
	if code != http.StatusOK || stamp == "" {
		r.t.Fatalf("%s: %d %v", path, code, m)
	}
	r.ran()
	return stamp
}

func TestAnUnchangedReportAndListAre304WithoutACommand(t *testing.T) {
	r := newHeldRig(t)
	// The commands of one full check: the job's report asks for its task too.
	for path, full := range map[string]int{taskReport: 1, jobReport: 2, taskList: 1} {
		stamp := r.read(path)
		// Asked every 5 s across two minutes: a 304 at once does not renew
		// the minute of the full check.
		for at := 5; at <= 120; at += 5 {
			r.wait(5 * time.Second)
			want := 0
			if at%60 == 0 {
				want = full
			}
			if code, n := r.status(path, stamp), r.ran(); code != http.StatusNotModified || n != want {
				t.Errorf("%s after %d s: %d with %d commands, want %d", path, at, code, n, want)
			}
		}
		if code, n := r.status(path, "other"), r.ran(); code != http.StatusOK || n != 0 {
			// Within a second of the last run, its answer is used again.
			t.Errorf("%s, another stamp: %d with %d commands", path, code, n)
		}
	}
}

func TestAChangedFileIsAskedAbout(t *testing.T) {
	const report = "runs/T-5/J-7/result-notes.md"
	for name, c := range map[string]struct {
		change       func(*heldRig)
		report, list int
	}{
		"the report written anew": {func(r *heldRig) { r.write(report, "written anew") }, 200, 200},
		"the report deleted": {func(r *heldRig) {
			if err := os.Remove(filepath.Join(r.home, report)); err != nil {
				r.t.Fatal(err)
			}
		}, 404, 200},
		"a report where one was looked for first": {func(r *heldRig) { r.write("work/atlas/J-7/result-notes.md", "# Nearer") }, 200, 0},
		"the task's file":                         {func(r *heldRig) { r.write("tasks/T-5.md", "changed") }, 304, 304},
		"the job database":                        {func(r *heldRig) { r.write("state/agentsys.db", "changed") }, 304, 304},
		"the database's log, new":                 {func(r *heldRig) { r.write("state/agentsys.db-wal", "new") }, 304, 304},
		"who may see what":                        {func(r *heldRig) { r.write("org.json", `{"x":1}`) }, 304, 304},
		"the settings":                            {func(r *heldRig) { r.write("config.json", `{"x":1}`) }, 304, 304},
	} {
		t.Run(name, func(t *testing.T) {
			r := newHeldRig(t)
			// The task's reports lie in its run folder, the work folder first
			// for a relative name.
			one, list := r.read(taskReport), r.read(taskList)
			r.wait(5 * time.Second)
			if a, b, n := r.status(taskReport, one), r.status(taskList, list), r.ran(); a != 304 || b != 304 || n != 0 {
				t.Fatalf("before: %d %d with %d commands", a, b, n)
			}
			c.change(r)
			r.wait(5 * time.Second)
			if code, n := r.status(taskReport, one), r.ran(); code != c.report || n == 0 {
				t.Errorf("the report: %d with %d commands, want %d", code, n, c.report)
			}
			r.wait(5 * time.Second)
			code, n := r.status(taskList, list), r.ran()
			if c.list == 0 {
				// The job looks in its run folder first: the list reads the same files.
				if code != 304 || n != 0 {
					t.Errorf("the list: %d with %d commands, want none", code, n)
				}
			} else if code != c.list || n == 0 {
				t.Errorf("the list: %d with %d commands, want %d", code, n, c.list)
			}
		})
	}
}

// The page asks for an open task's list every 5 s, an empty one too.
func TestAnUnchangedEmptyListIs304WithoutACommand(t *testing.T) {
	r := newHeldRig(t)
	r.answer("T-5", `{"schema":1,"task":"T-5","project":"atlas","steps":[]}`)
	stamp := r.read(taskList)
	r.wait(5 * time.Second)
	if code, n := r.status(taskList, stamp), r.ran(); code != http.StatusNotModified || n != 0 {
		t.Errorf("an empty list: %d with %d commands", code, n)
	}
}

// The list of a masked task is empty and held like any other.
func TestAnUnchangedMaskedListIs304WithoutACommand(t *testing.T) {
	r := newHeldRig(t)
	r.answer("T-5", `{"schema":1,"task":"T-5","masked":"T-5 [confidential: North]"}`)
	stamp := r.read(taskList)
	for range 3 {
		r.wait(5 * time.Second)
		if code, n := r.status(taskList, stamp), r.ran(); code != http.StatusNotModified || n != 0 {
			t.Errorf("a masked task's list: %d with %d commands", code, n)
		}
	}
}

// Without a home no report can be opened, so a list asks the agent system for
// nothing, neither for the task nor for its jobs.
func TestAListWithoutAHomeRunsNoCommand(t *testing.T) {
	bin, argv, _ := fakeAsys(t, `echo '{"schema":1,"task":"T-5","delivered":"a.md","steps":[{"job":"J-7","status":"succeeded"}]}'`)
	o := liveOpts(bin)
	o.Home = ""
	_, ts := newServer(t, o)
	r := &heldRig{t: t, base: ts.URL, argv: argv}
	code, m := get(t, ts.URL+taskList)
	stamp, _ := m["stamp"].(string)
	if code != http.StatusOK || stamp == "" || m["documents"] == nil || len(arr(m["documents"])) != 0 || m["partial"] != nil {
		t.Fatalf("%d %v", code, m)
	}
	if code := r.status(taskList, stamp); code != http.StatusNotModified {
		t.Errorf("the same list: %d", code)
	}
	if n := r.ran(); n != 0 {
		t.Errorf("%d commands", n)
	}
}

// A project that turns confidential without a watched file changing may still
// be answered 304 for a minute, which hands over nothing; a body never.
func TestAConfidentialProjectGetsNoBodyAlsoRightAfterA304(t *testing.T) {
	r := newHeldRig(t)
	one, job, list := r.read(taskReport), r.read(jobReport), r.read(taskList)
	r.wait(5 * time.Second)
	if a, b, c, n := r.status(taskReport, one), r.status(jobReport, job), r.status(taskList, list), r.ran(); a != 304 || b != 304 || c != 304 || n != 0 {
		t.Fatalf("before: %d %d %d with %d commands", a, b, c, n)
	}
	r.answer("T-5", `{"schema":1,"task":"T-5","masked":"T-5 [confidential: North]"}`)
	r.answer("J-7", `{"schema":1,"job":"J-7","task":"T-5","masked":"T-5 [confidential: North]"}`)
	if code, n := r.status(taskReport, one), r.ran(); code != 304 || n != 0 {
		t.Errorf("nothing watched changed: %d with %d commands", code, n)
	}
	for _, path := range []string{taskReport, jobReport} {
		r.wait(2 * time.Second)
		code, m := get(t, r.base+path)
		if n := r.ran(); code != 404 || m["md"] != nil || m["title"] != nil || n == 0 {
			t.Errorf("%s: %d %v with %d commands", path, code, m, n)
		}
	}
	r.wait(2 * time.Second)
	if _, m := get(t, r.base+taskList); len(arr(m["documents"])) != 0 || r.ran() == 0 {
		t.Errorf("the list: %v", m)
	}
	// What was refused is held no more.
	r.refused(map[string]int{taskReport: 404, jobReport: 404, taskList: 200}, one, job, list)
}

// refused asks every path with every stamp held before and wants its status.
func (r *heldRig) refused(paths map[string]int, stamps ...string) {
	r.t.Helper()
	for path, want := range paths {
		r.wait(2 * time.Second)
		for _, stamp := range stamps {
			if code := r.status(path, stamp); code != want {
				r.t.Errorf("%s afterwards: %d, want %d", path, code, want)
			}
		}
	}
}

// What did not end as a whole answer is asked about at every request.
func TestNoRefusedOrPartialAnswerIsHeld(t *testing.T) {
	r := newHeldRig(t)
	r.answer("T-5", `{"schema":1,"task":"T-5","project":"atlas","done_means":[{"evidence":"J-7/result-notes.md"}],"steps":[{"job":"J-8","status":"succeeded"}]}`)
	list := r.read(taskList)
	for range 2 {
		r.wait(5 * time.Second)
		if code, n := r.status(taskList, list), r.ran(); code != 304 || n != 2 {
			t.Errorf("a list with a job that was not read: %d with %d commands", code, n)
		}
	}
	for range 2 {
		r.wait(5 * time.Second)
		if code, n := r.status("/api/v3/document/T-5?name=gone.md", "x"), r.ran(); code != 404 || n == 0 {
			t.Errorf("a name the task does not say: %d with %d commands", code, n)
		}
	}
	if len(r.s.held) != 0 {
		t.Errorf("held %v", r.s.held)
	}
	_, ts := newServer(t, Options{Demo: true})
	s := &heldRig{t: t, base: ts.URL}
	_, m := get(t, ts.URL+"/api/v3/documents/T-40")
	stamp, _ := m["stamp"].(string)
	if code := s.status("/api/v3/documents/T-40?", stamp); code != 304 {
		t.Errorf("the demo: %d", code)
	}
}

// A run that began before the files were looked at may not know what they say.
func TestAnAnswerFromBeforeTheCheckIsNotHeld(t *testing.T) {
	r := newHeldRig(t)
	get(t, r.base+"/api/v3/task/T-5")
	_, m := get(t, r.base+taskList) // the same second: the task's answer is used again
	stamp, _ := m["stamp"].(string)
	r.ran()
	r.wait(5 * time.Second)
	if code, n := r.status(taskList, stamp), r.ran(); code != 304 || n != 1 {
		t.Errorf("%d with %d commands, want one", code, n)
	}
}

func TestRefreshForgetsWhatIsHeld(t *testing.T) {
	r := newHeldRig(t)
	stamp := r.read(taskReport)
	r.s.ForgetEmptyReports()
	r.wait(5 * time.Second)
	if code, n := r.status(taskReport, stamp), r.ran(); code != 304 || n != 1 {
		t.Errorf("%d with %d commands, want one", code, n)
	}
}

func TestWhatIsHeldIsBounded(t *testing.T) {
	r := newHeldRig(t)
	for i := range heldMost + 3 {
		r.wait(time.Second)
		r.s.remember(address{path: fmt.Sprint(i)}, "s", r.s.newLook())
	}
	if len(r.s.held) != heldMost {
		t.Errorf("%d addresses held", len(r.s.held))
	}
	for i := range heldMost + 3 {
		if _, ok := r.s.held[address{path: fmt.Sprint(i)}]; ok != (i >= 3) {
			t.Errorf("address %d held: %v, the oldest go first", i, ok)
		}
	}
	seen := r.s.newLook()
	for i := range heldFiles {
		seen.watch(filepath.Join(r.home, fmt.Sprint(i)))
	}
	r.s.remember(address{path: "many"}, "s", seen)
	if _, ok := r.s.held[address{path: "many"}]; ok || len(seen.files) != heldFiles {
		t.Errorf("held with %d files looked at", len(seen.files))
	}
}

func TestHeldAnswersUnderParallelRequests(t *testing.T) {
	r := newHeldRig(t)
	stamps := map[string]string{taskReport: r.read(taskReport), jobReport: r.read(jobReport), taskList: r.read(taskList)}
	var all sync.WaitGroup
	for range 4 {
		for path, stamp := range stamps {
			all.Add(1)
			go func() {
				defer all.Done()
				for i := range 10 {
					r.wait(time.Second)
					if i == 5 {
						r.s.ForgetEmptyReports()
					}
					if code := r.status(path, stamp); code != 304 {
						t.Errorf("%s: %d", path, code)
					}
				}
			}()
		}
	}
	all.Wait()
}
