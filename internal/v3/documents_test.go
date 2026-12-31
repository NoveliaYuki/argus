//go:build !windows

package v3

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"agentmonitor/internal/redact"
)

// reportHome is an invented home of the work system: work/atlas/lane is where
// job J-7 worked, runs/T-5/J-7 its run folder.
func reportHome(t *testing.T) string {
	t.Helper()
	top := t.TempDir()
	// Written from "~": the redaction takes the name of a test's folder for a secret.
	t.Setenv("HOME", top)
	home := filepath.Join(top, "home")
	write := func(name, text string, at time.Time) {
		p := filepath.Join(top, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(p, at, at); err != nil {
			t.Fatal(err)
		}
	}
	day := func(n int) time.Time { return fixedNow.AddDate(0, 0, -n) }
	write("home/work/atlas/specs/first-report.md", "---\na: b\n---\n\n# The first report\n\npassword=hunter2hunter2 <b>x</b>\n", day(3))
	write("home/work/atlas/lane/notes.txt", "text", day(1))
	write("home/work/atlas/lane/huge.md", strings.Repeat("a", MaxReportBytes+1), day(1))
	write("home/work/atlas/lane/full.md", strings.Repeat("a", MaxReportBytes), day(4))
	write("home/runs/T-5/J-7/result-notes.md", "No heading.\n", day(1))
	write("home/tasks/T-5.md", "# Not a report", day(1))
	write("home/work-other/beside.md", "# Beside", day(1))
	write("outside/secret.md", "# Outside", day(1))
	if err := os.MkdirAll(filepath.Join(home, "work/atlas/lane/folder.md"), 0o755); err != nil {
		t.Fatal(err)
	}
	for link, to := range map[string]string{
		"work/atlas/lane/leak.md":   filepath.Join(top, "outside/secret.md"),
		"work/atlas/lane/away":      filepath.Join(top, "outside"),
		"work/atlas/lane/masked.md": filepath.Join(home, "work/atlas/lane/notes.txt"),
		"work/atlas/lane/inside.md": filepath.Join(home, "work/atlas/specs/first-report.md"),
	} {
		if err := os.Symlink(to, filepath.Join(home, link)); err != nil {
			t.Fatal(err)
		}
	}
	return home
}

// reportServer answers J-7 with a result that holds the names, and T-5 with
// them in its evidence.
func reportServer(t *testing.T, home string, names ...string) (string, string) {
	t.Helper()
	said := strings.Join(names, ", ") + "."
	bin, argv, _ := fakeAsys(t, `case "$3" in
J-7) cat <<'EOF'
{"schema":1,"job":"J-7","task":"T-5","status":"succeeded","cwd":"~/home/work/atlas/lane","run_dir":"~/home/runs/T-5/J-7","spec_md":"see spec-only.md","result":{"summary":"Written: `+said+`"}}
EOF
;;
J-8) echo '{"schema":1,"job":"J-8","status":"succeeded","cwd":"~/home/work/atlas","result":{"summary":"again specs/first-report.md"}}' ;;
T-5) cat <<'EOF'
{"schema":1,"task":"T-5","project":"atlas","delivered":"specs/first-report.md","done_means":[{"n":1,"evidence":"`+said+`"}],"steps":[{"job":"J-7","status":"succeeded"},{"job":"J-8","status":"succeeded"},{"job":"J-9","status":"running"},{"job":"--help","status":"succeeded"}]}
EOF
;;
*) echo "NOT FOUND: job $3" >&2; exit 3 ;;
esac`)
	o := liveOpts(bin)
	o.Home = home
	_, ts := newServer(t, o)
	return ts.URL, argv
}

func askFor(t *testing.T, base, id, name string) (int, map[string]any) {
	t.Helper()
	return get(t, base+"/api/v3/document/"+id+"?name="+url.QueryEscape(name))
}

func TestAReportThatAResultNamesIsHandedOver(t *testing.T) {
	home := reportHome(t)
	const abs = "~/home/work/atlas/specs/first-report.md"
	names := []string{"specs/first-report.md", "`result-notes.md`", "(" + abs + ")", "work/atlas/specs/first-report.md:12", "inside.md", "full.md"}
	base, _ := reportServer(t, home, names...)
	for name, title := range map[string]string{
		"specs/first-report.md": "The first report", "result-notes.md": "result-notes.md", abs: "The first report",
		"work/atlas/specs/first-report.md": "The first report", "inside.md": "The first report", "full.md": "full.md",
	} {
		code, m := askFor(t, base, "J-7", name)
		if code != 200 || m["title"] != title || m["name"] != name || m["id"] != "J-7" || m["source"] != "live" {
			t.Errorf("%s: %d %v %v", name, code, m["title"], m["error"])
		}
	}
	_, m := askFor(t, base, "T-5", "specs/first-report.md")
	md, _ := m["md"].(string)
	if !strings.Contains(md, "<b>x</b>") || strings.Contains(md, "hunter2") || m["date"] != "2026-12-17T10:00:00Z" {
		t.Errorf("the text of a report, redacted, and its date: %v", m)
	}
}

func TestAReportIsRefused(t *testing.T) {
	home := reportHome(t)
	inText := map[string]int{
		"tasks/T-5.md":                   404, // another folder of the home
		"work-other/beside.md":           404, // a folder whose name only begins like the work folder's
		"../specs/first-report.md":       404,
		"specs/../specs/first-report.md": 404,
		"~/outside/secret.md":            404,
		"/etc/secret.md":                 404,
		"~/home/tasks/T-5.md":            404,
		"leak.md":                        404, // a link to a file outside
		"away/secret.md":                 404, // a link to a folder outside
		"masked.md":                      404, // a link to another file type
		"notes.txt":                      404,
		"folder.md":                      404,
		"gone.md":                        404,
	}
	names := []string{"specs/first-report.md", "huge.md"}
	for n := range inText {
		names = append(names, n)
	}
	base, _ := reportServer(t, home, names...)
	inText["result-notes.md"] = 404 // it is there, but the text does not name it
	inText["spec-only.md"] = 404    // only the spec names it
	inText["first-report.md"] = 404 // a part of a name
	inText[""] = 404
	if code, m := askFor(t, base, "J-7", "huge.md"); code != 413 || m["md"] != nil {
		t.Errorf("a file over the limit: %d %v", code, m)
	}
	for _, id := range []string{"J-7", "T-5"} {
		for name, want := range inText {
			if code, m := askFor(t, base, id, name); code != want || m["md"] != nil || m["title"] != nil {
				t.Errorf("%s %q: %d %v, want %d", id, name, code, m, want)
			}
		}
	}
	for path, id := range map[string]string{"/api/v3/job/J-7": "J-7", "/api/v3/task/T-5": "T-5"} {
		_, m := get(t, base+path)
		if d := arr(m["documents"]); len(d) != 1 || d[0] != "specs/first-report.md" {
			t.Errorf("%s names as openable %v", id, d)
		}
	}
}

func TestAStrangeIDOpensNoReport(t *testing.T) {
	base, argv := reportServer(t, reportHome(t), "specs/first-report.md")
	ran := len(runs(t, argv))
	for _, id := range []string{"X-7", "J-", "J-7;ls", "--help", "j-7", "T-1234567890123", "J-%2e%2e"} {
		for _, kind := range []string{"document", "documents"} {
			if code, m := get(t, base+"/api/v3/"+kind+"/"+id+"?name=specs/first-report.md"); code != 400 || m["md"] != nil {
				t.Errorf("%s %s: %d %v", kind, id, code, m)
			}
		}
	}
	if code, _ := get(t, base+"/api/v3/documents/J-7"); code != 400 {
		t.Errorf("the list of a job: %d", code)
	}
	if now := len(runs(t, argv)); now != ran {
		t.Errorf("a strange id ran the program %d times", now-ran)
	}
	if code, _ := askFor(t, base, "J-404", "specs/first-report.md"); code != 404 {
		t.Errorf("an unknown job: %d", code)
	}
}

// J-8 has no task, so no folder is its own: the report it names, which is
// there in the folder it worked in, is refused.
func TestAJobWithoutATaskOpensNoReport(t *testing.T) {
	base, argv := reportServer(t, reportHome(t), "specs/first-report.md")
	if code, m := askFor(t, base, "J-7", "specs/first-report.md"); code != 200 {
		t.Fatalf("a job of a task: %d %v", code, m["error"])
	}
	ran := len(runs(t, argv))
	if code, m := askFor(t, base, "J-8", "specs/first-report.md"); code != 404 || m["md"] != nil || m["title"] != nil {
		t.Errorf("a job without a task: %d %v", code, m)
	}
	if now := len(runs(t, argv)); now != ran+1 {
		t.Errorf("%d commands, want the job's alone", now-ran)
	}
	if _, m := get(t, base+"/api/v3/job/J-8"); m["documents"] != nil {
		t.Errorf("it names as openable %v", m["documents"])
	}
}

func TestWithoutAHomeNoReportOpens(t *testing.T) {
	reportHome(t)
	bin, _, _ := fakeAsys(t, `echo '{"schema":1,"job":"J-7","cwd":"~/home/work/atlas","result":{"summary":"specs/first-report.md"}}'`)
	_, ts := newServer(t, liveOpts(bin))
	if code, _ := askFor(t, ts.URL, "J-7", "specs/first-report.md"); code != 404 {
		t.Errorf("no home: %d", code)
	}
	_, ts = newServer(t, Options{})
	if code, m := askFor(t, ts.URL, "J-7", "a.md"); code != 503 || m["source"] != "off" {
		t.Errorf("no agent system: %d %v", code, m)
	}
}

func TestATaskListsTheReportsOfItsJobs(t *testing.T) {
	home := reportHome(t)
	base, argv := reportServer(t, home, "specs/first-report.md", "result-notes.md", "gone.md")
	want := []string{"J-7 result-notes.md 2026-12-19T10:00:00Z", "J-7 The first report 2026-12-17T10:00:00Z"}
	for range 2 {
		code, m := get(t, base+"/api/v3/documents/T-5")
		var got []string
		for _, d := range arr(m["documents"]) {
			got = append(got, strings.Join([]string{mp(d)["job"].(string), mp(d)["title"].(string), mp(d)["date"].(string)}, " "))
		}
		if code != 200 || !slices.Equal(got, want) {
			t.Errorf("%d %q, want %q", code, got, want)
		}
	}
	if n := strings.Count(strings.Join(runs(t, argv), "\n"), "worker show J-7 "); n != 1 {
		t.Errorf("an ended job was read %d times", n)
	}
	if strings.Contains(strings.Join(runs(t, argv), "\n"), "J-9") {
		t.Error("a running job was read for the list")
	}
	if err := os.Remove(filepath.Join(home, "runs/T-5/J-7/result-notes.md")); err != nil {
		t.Fatal(err)
	}
	if _, m := get(t, base+"/api/v3/documents/T-5"); len(arr(m["documents"])) != 1 {
		t.Errorf("a file that is gone is still listed: %v", m)
	}
}

// The reports that a task's own delivered line and result in one line name
// stand in its list, under the task's id, by the same rule of what may be
// opened and each once, however its name is written.
func TestATaskListsTheReportsItsOwnLinesName(t *testing.T) {
	home := reportHome(t)
	bin, _, _ := fakeAsys(t, `case "$3" in
T-5) echo '{"schema":1,"task":"T-5","project":"atlas","delivered":"work/atlas/specs/first-report.md, tasks/T-5.md, leak.md","result_summary":"Written: work/atlas/lane/full.md and runs/T-5/J-7/result-notes.md.","steps":[{"job":"J-7","status":"succeeded"}]}' ;;
J-7) echo '{"schema":1,"job":"J-7","task":"T-5","run_dir":"~/home/runs/T-5/J-7","result":{"summary":"specs/first-report.md"}}' ;;
*) echo "unknown $3" >&2; exit 1 ;;
esac`)
	o := liveOpts(bin)
	o.Home = home
	_, ts := newServer(t, o)
	_, m := get(t, ts.URL+"/api/v3/documents/T-5")
	var got []string
	for _, d := range arr(m["documents"]) {
		job, name := mp(d)["job"].(string), mp(d)["name"].(string)
		got = append(got, job+" "+name)
		if code, m := askFor(t, ts.URL, job, name); code != 200 {
			t.Errorf("%s %s is listed and does not open: %d %v", job, name, code, m["error"])
		}
	}
	want := []string{"T-5 runs/T-5/J-7/result-notes.md", "J-7 specs/first-report.md", "T-5 work/atlas/lane/full.md"}
	if !slices.Equal(got, want) {
		t.Errorf("listed %q, want %q", got, want)
	}
}

func TestDemoReports(t *testing.T) {
	_, ts := newServer(t, Options{Demo: true})
	_, list := get(t, ts.URL+"/api/v3/documents/T-40")
	docs := arr(list["documents"])
	if len(docs) != 2 || mp(docs[0])["name"] != "reports/index-build-result.md" {
		t.Fatalf("T-40 lists %v", docs)
	}
	for _, d := range docs {
		code, m := askFor(t, ts.URL, mp(d)["job"].(string), mp(d)["name"].(string))
		if code != 200 || m["source"] != "demo" || m["title"] != mp(d)["title"] {
			t.Errorf("%v: %d %v", d, code, m)
		}
	}
	if _, m := get(t, ts.URL+"/api/v3/documents/T-41"); m["documents"] == nil || len(arr(m["documents"])) != 0 {
		t.Errorf("a task without reports lists %v", m)
	}
	if _, m := get(t, ts.URL+"/api/v3/task/T-39"); len(arr(m["documents"])) != 1 {
		t.Errorf("T-39 names as openable %v", m["documents"])
	}
	if code, _ := askFor(t, ts.URL, "T-40", "docs/search.md"); code != 404 {
		t.Errorf("a report whose file is gone: %d", code)
	}
}

// Invented: task T-5 is of the project atlas, T-6 of borealis. T-7 has no
// project, T-8 and J-30 are masked, and T-9's project is no folder's name.
// What is masked holds all that would open its reports without the mask.
// Every job and task names the same reports; outsideAtlas are those that lie
// in no folder of T-5.
var outsideAtlas = []string{"work/loose.md", "work/borealis/notes.md", "~/home/work/borealis/notes.md", "borealis/notes.md",
	"runs/T-6/J-9/other.md", "~/home/runs/T-6/J-9/other.md", "across.md"}

func foldersServer(t *testing.T) string {
	t.Helper()
	home := reportHome(t)
	for _, name := range []string{"work/loose.md", "work/borealis/notes.md", "runs/T-6/J-9/other.md", "runs/T-7/J-17/mine.md", "runs/T-5/J-30/held.md"} {
		p := filepath.Join(home, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("# "+name+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	for link, to := range map[string]string{
		"work/atlas/lane/across.md": "work/borealis/notes.md",
		"work/comet":                "work/borealis",
	} {
		if err := os.Symlink(filepath.Join(home, to), filepath.Join(home, link)); err != nil {
			t.Fatal(err)
		}
	}
	said := strings.Join(append([]string{"specs/first-report.md", "runs/T-5/J-7/result-notes.md", "runs/T-7/J-17/mine.md", "held.md"}, outsideAtlas...), " ")
	bin, _, _ := fakeAsys(t, `said='`+said+`'
job() { echo "{\"schema\":1,\"id\":\"$1\",\"task\":\"$2\",\"cwd\":\"~/home/work/$3\",\"run_dir\":\"~/home/runs/$2/$1\",\"result\":{\"summary\":\"$said\"}}"; }
task() { echo "{\"schema\":1,\"task\":\"$1\",\"project\":\"$2\",\"delivered\":\"$said\",\"steps\":[{\"job\":\"$3\",\"status\":\"succeeded\"}]}"; }
case "$3" in
J-7) job J-7 T-5 atlas/lane ;;
J-9) job J-9 T-6 borealis ;;
J-17) job J-17 T-7 atlas ;;
J-18) job J-18 T-8 atlas ;;
J-19) job J-19 T-404 atlas ;;
J-30) echo '{"schema":1,"id":"J-30","task":"T-5","masked":"T-5 [confidential: Lead]","cwd":"~/home/work/atlas","run_dir":"~/home/runs/T-5/J-30","result":{"summary":"held.md"}}' ;;
T-5) task T-5 atlas J-30 ;;
T-6) task T-6 borealis J-9 ;;
T-7) task T-7 "" J-17 ;;
T-8) echo '{"schema":1,"task":"T-8","project":"atlas","masked":"T-8 [confidential: Lead]","delivered":"specs/first-report.md","steps":[{"job":"J-7","status":"succeeded"}]}' ;;
T-9) task T-9 . J-7 ;;
T-10) task T-10 comet J-7 ;;
*) echo "unknown $3" >&2; exit 1 ;;
esac`)
	o := liveOpts(bin)
	o.Home = home
	_, ts := newServer(t, o)
	return ts.URL
}

func TestOnlyTheTasksOwnFoldersOpen(t *testing.T) {
	base := foldersServer(t)
	for _, id := range []string{"J-7", "T-5"} {
		for _, name := range outsideAtlas {
			if code, m := askFor(t, base, id, name); code != 404 || m["md"] != nil {
				t.Errorf("%s opens %q of another: %d %v", id, name, code, m["title"])
			}
		}
	}
	for _, c := range []struct {
		id, name string
		want     int
	}{
		{"J-7", "specs/first-report.md", 200}, {"J-7", "runs/T-5/J-7/result-notes.md", 200}, {"J-7", "runs/T-7/J-17/mine.md", 404},
		{"J-9", "work/borealis/notes.md", 200}, {"J-9", "runs/T-6/J-9/other.md", 200}, {"J-9", "specs/first-report.md", 404},
		{"J-17", "runs/T-7/J-17/mine.md", 200}, {"J-17", "specs/first-report.md", 404}, {"T-7", "runs/T-7/J-17/mine.md", 200},
		{"J-18", "specs/first-report.md", 404}, {"T-8", "specs/first-report.md", 404}, // the task is masked
		{"J-30", "held.md", 404},               // the job is masked
		{"J-19", "specs/first-report.md", 502}, // its task cannot be read
		{"T-9", "work/loose.md", 404}, {"T-9", "specs/first-report.md", 404}, {"T-10", "work/borealis/notes.md", 404},
	} {
		if code, m := askFor(t, base, c.id, c.name); code != c.want {
			t.Errorf("%s %q: %d %v, want %d", c.id, c.name, code, m["error"], c.want)
		}
	}
}

func TestNothingOfAMaskedJobOrTaskIsNamed(t *testing.T) {
	base := foldersServer(t)
	if _, m := get(t, base+"/api/v3/documents/T-8"); m["documents"] == nil || len(arr(m["documents"])) != 0 {
		t.Errorf("a masked task lists a report: %v", m)
	}
	// T-5 itself may be seen: its own lines' reports are listed, none of J-30.
	_, m := get(t, base+"/api/v3/documents/T-5")
	for _, d := range arr(m["documents"]) {
		if mp(d)["job"] != "T-5" || mp(d)["name"] == "held.md" {
			t.Errorf("T-5 lists a report of its masked job: %v", d)
		}
	}
	if len(arr(m["documents"])) != 2 {
		t.Errorf("T-5 lists %v", m["documents"])
	}
	for _, path := range []string{"/api/v3/job/J-18", "/api/v3/job/J-30", "/api/v3/task/T-8"} {
		if _, m := get(t, base+path); m["documents"] != nil {
			t.Errorf("%s names as openable %v", path, m["documents"])
		}
	}
}

func TestOnlyTheFileThatWasLookedAtIsOpened(t *testing.T) {
	home := reportHome(t)
	sh := New(Options{Home: home}).shelfOf(nil, scope{project: "atlas", task: "T-5"})
	at := filepath.Join(home, "work/atlas/specs/first-report.md")
	// A link put there meanwhile: the name still ends in .md, the file does not.
	sh.opening = func() {
		if err := os.Remove(at); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink("../lane/notes.txt", at); err != nil {
			t.Fatal(err)
		}
	}
	if f, info, err := sh.open("specs/first-report.md"); err == nil {
		_ = f.Close()
		t.Errorf("opened %s in place of the report", info.Name())
	}
}

// manyJobs answers T-60 with the steps J-101 up to J-(100+n), all ended, each
// naming the report specs/first-report.md. What the file "gate" holds back
// waits: a job whose id is in it does not answer until the line is gone.
func manyJobs(t *testing.T, home string, n int) (*Service, string, string) {
	t.Helper()
	var steps []string
	for i := range n {
		steps = append(steps, fmt.Sprintf(`{"job":"J-%d","status":"succeeded"}`, 101+i))
	}
	gate := filepath.Join(t.TempDir(), "gate")
	bin, argv, _ := fakeAsys(t, `case "$3" in
T-60) echo '{"schema":1,"task":"T-60","project":"atlas","steps":[`+strings.Join(steps, ",")+`]}' ;;
*) while grep -qx "$3" '`+gate+`' 2>/dev/null; do sleep 0.02; done
echo '{"schema":1,"id":"'$3'","task":"T-60","result":{"summary":"specs/first-report.md"}}' ;;
esac`)
	o := liveOpts(bin)
	o.Home = home
	return New(o), argv, gate
}

// asked are the jobs that were asked for, in order.
func asked(t *testing.T, argv string) []string {
	t.Helper()
	var ids []string
	for _, l := range runs(t, argv) {
		if f := strings.Fields(l); len(f) > 2 && f[0] == "worker" && f[1] == "show" {
			ids = append(ids, f[2])
		}
	}
	return ids
}

func TestACancelledListStopsAndKeepsOnlyWhatItRead(t *testing.T) {
	s, argv, gate := manyJobs(t, reportHome(t), 6)
	if err := os.WriteFile(gate, []byte("J-104\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		s.readJobs(ctx, []string{"J-101", "J-102", "J-103", "J-104", "J-105", "J-106"})
	}()
	if !waitFor(5*time.Second, func() bool { return len(asked(t, argv)) == 3 }) {
		t.Fatalf("asked %v", asked(t, argv))
	}
	cancel()
	if err := os.WriteFile(gate, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	<-done
	if got, want := asked(t, argv), []string{"J-106", "J-105", "J-104"}; !slices.Equal(got, want) {
		t.Errorf("asked %v, want %v: the newest first, none after the request ended", got, want)
	}
	// J-104's command was stopped with the request: nothing is kept of it.
	for job, want := range map[string]bool{"J-106": true, "J-105": true, "J-104": false, "J-103": false} {
		if r, ok := s.known(job); (ok && r.read) != want {
			t.Errorf("%s kept: %v", job, ok)
		}
	}
}

// hurried is a clock by which every list has only 20 ms left to wait for the
// shared place: each look at it is that much short of listTime later.
func hurried() func() time.Time {
	var looks atomic.Int64
	return func() time.Time {
		return fixedNow.Add(time.Duration(looks.Add(1)) * (listTime - 20*time.Millisecond))
	}
}

func TestAListWaitsForTheSharedPlaceOnlyInItsTime(t *testing.T) {
	s, argv, _ := manyJobs(t, reportHome(t), 2)
	s.o.Now = hurried()
	s.listing <- struct{}{} // another list's command runs
	done := make(chan struct{})
	go func() {
		defer close(done)
		s.readJobs(context.Background(), []string{"J-101", "J-102"})
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the list waits for the place past its time")
	}
	if got := asked(t, argv); len(got) != 0 {
		t.Errorf("asked %v beside another list's command", got)
	}
}

// All lists together run one command at a time: beside a list whose command is
// held, another with a live request starts none.
func TestASecondListRunsNoCommandBesideTheFirst(t *testing.T) {
	s, argv, gate := manyJobs(t, reportHome(t), 2)
	s.o.Now = hurried()
	if err := os.WriteFile(gate, []byte("J-102\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	first := make(chan struct{})
	go func() {
		defer close(first)
		s.readJobs(context.Background(), []string{"J-102"})
	}()
	if !waitFor(5*time.Second, func() bool { return len(asked(t, argv)) == 1 }) {
		t.Fatalf("asked %v", asked(t, argv))
	}
	s.readJobs(context.Background(), []string{"J-101"})
	if got := asked(t, argv); !slices.Equal(got, []string{"J-102"}) {
		t.Errorf("asked %v while the first list's command ran", got)
	}
	if err := os.WriteFile(gate, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	<-first
	s.readJobs(context.Background(), []string{"J-101"})
	if got := asked(t, argv); !slices.Equal(got, []string{"J-102", "J-101"}) {
		t.Errorf("asked %v once the place was free", got)
	}
}

func TestAListReadsOnlyTheHeadOfAReport(t *testing.T) {
	home := reportHome(t)
	sh := New(Options{Home: home}).shelfOf(nil, scope{project: "atlas"})
	long := strings.Repeat("word ", headBytes/5) + "\n"
	for name, c := range map[string]struct{ text, title string }{
		"near.md": {"# Near\n" + long, "Near"},
		"far.md":  {long + "# Far\n", "far.md"},
		"cut.md":  {strings.Repeat("a", headBytes-4) + "\n# Cut short\n", "cut.md"},
	} {
		if err := os.WriteFile(filepath.Join(home, "work/atlas", name), []byte(c.text), 0o600); err != nil {
			t.Fatal(err)
		}
		if rep, err := sh.head(name); err != nil || rep.title != c.title || rep.md != "" {
			t.Errorf("%s: %q %v, want %q", name, rep.title, err, c.title)
		}
	}
}

// A job that cannot be read, one that named nothing and one whose report is
// written: what the list says of them, request by request.
func TestAListSaysThatItIsPartialAndAsksAgain(t *testing.T) {
	home := reportHome(t)
	dir := t.TempDir()
	bad, late := filepath.Join(dir, "bad"), filepath.Join(dir, "late")
	bin, argv, _ := fakeAsys(t, `case "$3" in
T-60) echo '{"schema":1,"task":"T-60","project":"atlas","steps":[{"job":"J-101","status":"succeeded"},{"job":"J-102","status":"failed"}]}' ;;
J-101) if [ -e '`+late+`' ]; then echo '{"schema":1,"id":"J-101","result":{"summary":"specs/first-report.md"}}'; else echo '{"schema":1,"id":"J-101","result":null}'; fi ;;
J-102) [ -e '`+bad+`' ] && { echo "the store is busy" >&2; exit 1; }
echo '{"schema":1,"id":"J-102","run_dir":"~/home/runs/T-60/J-102","result":{"summary":"new.md"}}' ;;
esac`)
	if err := os.WriteFile(bad, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	report := filepath.Join(home, "runs/T-60/J-102/new.md")
	if err := os.MkdirAll(filepath.Dir(report), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(report, []byte("# New\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	var later atomic.Int64
	o := liveOpts(bin)
	o.Home = home
	o.Now = func() time.Time { return fixedNow.Add(time.Duration(later.Load())) }
	s, ts := newServer(t, o)
	ask := func(want int, partial bool) {
		t.Helper()
		// Past the second for which a command's answer is shared.
		later.Add(int64(2 * time.Second))
		_, m := get(t, ts.URL+"/api/v3/documents/T-60")
		if len(arr(m["documents"])) != want || (m["partial"] == true) != partial {
			t.Errorf("%d reports, partial %v; got %v", want, partial, m)
		}
	}
	ask(0, true)
	ask(0, true)
	if got, want := asked(t, argv), []string{"J-102", "J-101", "J-102"}; !slices.Equal(got, want) {
		t.Errorf("asked %v, want %v: the failed one again, the empty one not yet", got, want)
	}
	for _, p := range []string{bad, late} {
		if p == late {
			err := os.WriteFile(p, nil, 0o600)
			if err != nil {
				t.Fatal(err)
			}
		} else if err := os.Remove(p); err != nil {
			t.Fatal(err)
		}
	}
	ask(1, false) // the failed job is read now
	s.ForgetEmptyReports()
	ask(2, false) // Refresh: the empty one too
	if err := os.Remove(report); err != nil {
		t.Fatal(err)
	}
	ask(1, false) // a file that is gone leaves the list
}

func TestAnEmptyAnswerIsNotKeptForEver(t *testing.T) {
	var later atomic.Int64
	s := New(Options{Now: func() time.Time { return fixedNow.Add(time.Duration(later.Load())) }})
	s.keepResult("J-1", map[string]json.RawMessage{}, nil)
	s.keepResult("J-2", map[string]json.RawMessage{"result": json.RawMessage(`"specs/a.md"`)}, nil)
	s.keepResult("J-2", nil, errNoReport) // a failure takes nothing from what was known
	if got := s.toRead([]string{"J-1", "J-2"}); len(got) != 0 {
		t.Errorf("asked again at once: %v", got)
	}
	later.Store(int64(emptyFor))
	if got := s.toRead([]string{"J-1", "J-2"}); !slices.Equal(got, []string{"J-1"}) {
		t.Errorf("asked again after a while: %v", got)
	}
	s.keepResult("J-1", nil, errNoReport) // a failed re-reading is an asking too
	if got := s.toRead([]string{"J-1"}); len(got) != 0 {
		t.Errorf("asked again right after a failed re-reading: %v", got)
	}
	if r, _ := s.known("J-1"); !r.read {
		t.Error("a failed re-reading takes the earlier reading away")
	}
	later.Store(int64(2 * emptyFor))
	if got := s.toRead([]string{"J-1"}); !slices.Equal(got, []string{"J-1"}) {
		t.Errorf("asked again a while after the failure: %v", got)
	}
}

// A name that redaction changes is none: it is not offered and cannot be
// asked for. A title taken from a file name is redacted as any other.
func TestNamesAndTitlesAreRedacted(t *testing.T) {
	const key = "ghp_Inv3ntedK3y0000" //gitleaks:allow
	body := map[string]json.RawMessage{"result": json.RawMessage(`"notes/` + key + `.md and plain.md"`),
		"delivered": json.RawMessage(`"` + key + `.md"`)}
	if got := named(body); !slices.Equal(got, []string{"plain.md"}) {
		t.Errorf("named %q", got)
	}
	// One part of a long plain path looks like no secret, the file name by itself does.
	const base = "Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8.md"
	dir := strings.Repeat("under-the-long-plain-name-of-a-folder/", 4)
	if name := dir + base; reportName(name) != name || redact.String(base) == base {
		t.Fatalf("the invented name does not show the case: %q %q", reportName(name), redact.String(base))
	}
	home := reportHome(t)
	p := filepath.Join(home, "runs/T-5", dir+base)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte("No heading.\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	sh := (&Service{o: Options{Home: home}}).shelfOf(nil, scope{task: "T-5"})
	for how, read := range map[string]func(string) (report, error){
		"listed": sh.head, "opened": func(n string) (report, error) { return sh.read(n, "") },
	} {
		if rep, err := read(dir + base); err != nil || rep.title != redact.String(base) || !strings.Contains(rep.title, redact.Mask) {
			t.Errorf("%s: %q %v", how, rep.title, err)
		}
	}
}

// The limits of one list and of what is taken from one text.
func TestTheLimitsOfReports(t *testing.T) {
	var many []string
	for i := range maxNames + 5 {
		many = append(many, fmt.Sprintf("r%d.md", i))
	}
	if got := addNames(nil, strings.Join(many, " ")); len(got) != maxNames {
		t.Errorf("%d names of one text", len(got))
	}
	fits := strings.Repeat("a", maxNameLen-3) + ".md"
	if reportName(fits) != fits || reportName("a"+fits) != "" {
		t.Errorf("a name of %d bytes, and of one more", maxNameLen)
	}
	var steps []string
	for i := range maxListedJobs + 5 {
		steps = append(steps, fmt.Sprintf(`{"job":"J-%d","status":"succeeded"}`, i))
	}
	got, older := endedJobs(map[string]json.RawMessage{"steps": json.RawMessage("[" + strings.Join(steps, ",") + "]")})
	if len(got) != maxListedJobs || got[0] != "J-5" || !older {
		t.Errorf("%d jobs of a task, from %s", len(got), got[0])
	}
	s := New(Options{})
	for i := range maxFoundJobs {
		s.keepResult(fmt.Sprintf("J-%d", i), nil, nil)
	}
	if len(s.results) != maxFoundJobs {
		t.Fatalf("%d answers kept", len(s.results))
	}
	s.keepResult("J-9999", nil, nil)
	if _, ok := s.known("J-9999"); !ok || len(s.results) != 1 {
		t.Errorf("over the limit %d answers are kept", len(s.results))
	}
}

func TestAListSaysThatOlderJobsAreLeftOut(t *testing.T) {
	for jobs, want := range map[int]any{2: nil, maxListedJobs: nil, maxListedJobs + 1: float64(maxListedJobs)} {
		s, _, _ := manyJobs(t, reportHome(t), jobs)
		s.o.Now = hurried()
		r := httptest.NewRequest("GET", "/api/v3/documents/T-60", nil)
		r.SetPathValue("id", "T-60")
		w := httptest.NewRecorder()
		s.handleDocuments(w, r)
		var m map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &m); err != nil || m["last"] != want {
			t.Errorf("%d jobs: last %v, want %v (%v)", jobs, m["last"], want, err)
		}
		// One job is read in the time of this list: the others are counted.
		if left := min(jobs, maxListedJobs) - 1; m["partial"] != true || m["unread"] != float64(left) {
			t.Errorf("%d jobs: partial %v, %v unread, want %d", jobs, m["partial"], m["unread"], left)
		}
	}
}

// A list that takes long answers with what it has, and the next goes on.
func TestAListAnswersAfterItsTime(t *testing.T) {
	s, argv, _ := manyJobs(t, reportHome(t), 3)
	var ticks atomic.Int64
	s.o.Now = func() time.Time { return fixedNow.Add(time.Duration(ticks.Add(1)) * listTime) }
	jobs := []string{"J-101", "J-102", "J-103"}
	s.readJobs(context.Background(), jobs)
	if got := asked(t, argv); !slices.Equal(got, []string{"J-103"}) {
		t.Errorf("asked %v in one list's time", got)
	}
	s.readJobs(context.Background(), jobs)
	if got := asked(t, argv); !slices.Equal(got, []string{"J-103", "J-102"}) {
		t.Errorf("the next list goes on: %v", got)
	}
}

func TestAReportThatHasNotChangedIsNotSentAgain(t *testing.T) {
	home := reportHome(t)
	base, _ := reportServer(t, home, "result-notes.md")
	at := base + "/api/v3/document/J-7?name=result-notes.md"
	_, m := get(t, at)
	stamp, _ := m["stamp"].(string)
	if stamp == "" {
		t.Fatalf("no stamp: %v", m)
	}
	code := func(url string) int {
		t.Helper()
		res, err := http.Get(url)
		if err != nil {
			t.Fatal(err)
		}
		_ = res.Body.Close()
		return res.StatusCode
	}
	if got := code(at + "&have=" + stamp); got != http.StatusNotModified {
		t.Errorf("unchanged: %d", got)
	}
	if got := code(base + "/api/v3/document/J-7?name=gone.md&have=" + stamp); got != http.StatusNotFound {
		t.Errorf("a name the job does not say: %d", got)
	}
	// Written again within the same second.
	p := filepath.Join(home, "runs/T-5/J-7/result-notes.md")
	if err := os.Chtimes(p, time.Time{}, fixedNow.AddDate(0, 0, -1).Add(time.Millisecond)); err != nil {
		t.Fatal(err)
	}
	if got := code(at + "&have=" + stamp); got != http.StatusOK {
		t.Errorf("written again: %d", got)
	}
}

func TestAListThatReadsTheSameIsNotSentAgain(t *testing.T) {
	home := reportHome(t)
	base, _ := reportServer(t, home, "result-notes.md")
	at := base + "/api/v3/documents/T-5"
	_, m := get(t, at)
	stamp, _ := m["stamp"].(string)
	if stamp == "" {
		t.Fatalf("no stamp: %v", m)
	}
	code := func() int {
		t.Helper()
		res, err := http.Get(at + "?have=" + stamp)
		if err != nil {
			t.Fatal(err)
		}
		_ = res.Body.Close()
		return res.StatusCode
	}
	if got := code(); got != http.StatusNotModified {
		t.Errorf("unchanged: %d", got)
	}
	if err := os.Remove(filepath.Join(home, "runs/T-5/J-7/result-notes.md")); err != nil {
		t.Fatal(err)
	}
	if got := code(); got != http.StatusOK {
		t.Errorf("a report gone: %d", got)
	}
}
