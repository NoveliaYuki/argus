//go:build !windows

package v3

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// sixJobs answers T-61 with six ended jobs that each name specs/first-report.md,
// with `worker list` where list is set, and without it otherwise.
func sixJobs(t *testing.T, home string, list bool) (*Service, string) {
	t.Helper()
	var steps, rows []string
	for i := range 6 {
		job := fmt.Sprintf("J-%d", 201+i)
		steps = append(steps, fmt.Sprintf(`{"job":%q,"status":"succeeded"}`, job))
		result, _ := json.Marshal(`{"summary":"specs/first-report.md"}`)
		rows = append(rows, fmt.Sprintf(`{"id":%q,"task":"T-61","status":"succeeded","result":%s,"run_dir":"~/runs/T-61/%s","cwd":"~/work/atlas"}`, job, result, job))
	}
	whole := `{"jobs":[` + strings.Join(rows, ",") + `]}`
	if !list {
		whole = ""
	}
	bin, argv, _ := fakeAsys(t, `case "$1 $2" in
"task show") echo '{"schema":1,"task":"T-61","project":"atlas","steps":[`+strings.Join(steps, ",")+`]}' ;;
"worker list") `+map[bool]string{true: "printf '%s\\n' '" + whole + "'", false: "echo 'no such command' >&2; exit 2"}[list]+` ;;
"worker show") echo '{"schema":1,"id":"'$3'","task":"T-61","result":{"summary":"specs/first-report.md"},"run_dir":"~/runs/T-61/'$3'","cwd":"~/work/atlas"}' ;;
esac`)
	o := liveOpts(bin)
	o.Home = home
	return New(o), argv
}

func listOf(t *testing.T, s *Service) string {
	t.Helper()
	mux := http.NewServeMux()
	s.Register(router{mux})
	ts := httptest.NewServer(mux)
	defer ts.Close()
	res, err := http.Get(ts.URL + "/api/v3/documents/T-61")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("%d %s", res.StatusCode, b)
	}
	return string(b)
}

// The reports of a task's jobs come from the one `worker list` of that task
// instead of a `worker show` for each job, with the same list.
func TestAReportListReadsItsJobsInOneCommand(t *testing.T) {
	home := reportHome(t)
	together, argvA := sixJobs(t, home, true)
	one, argvB := sixJobs(t, home, false)
	a, b := listOf(t, together), listOf(t, one)
	if a != b {
		t.Errorf("the list differs:\n one command: %s\n each job: %s", a, b)
	}
	if !strings.Contains(a, "first-report.md") {
		t.Fatalf("no report in %s", a)
	}
	var all, show, list int
	for _, l := range runs(t, argvA) {
		all++
		switch {
		case strings.HasPrefix(l, "worker show"):
			show++
		case strings.HasPrefix(l, "worker list"):
			list++
		}
	}
	if show != 0 || list != 1 || all != 2 {
		t.Errorf("runs %q: want the task and one worker list, no worker show", runs(t, argvA))
	}
	shows := 0
	for _, l := range runs(t, argvB) {
		if strings.HasPrefix(l, "worker show") {
			shows++
		}
	}
	if shows != 6 {
		t.Errorf("without the list command %d worker show runs, want 6", shows)
	}
}

// A job the list says nothing of (its task is masked for the reader), one whose
// result is not JSON, one that is fine, and one whose result is JSON null: only
// the second is asked for by itself, and the masked and null ones name no report.
func TestRowsTheOneListCannotUseAreLeftToWorkerShow(t *testing.T) {
	bin, argv, _ := fakeAsys(t, `case "$1 $2" in
"task show") echo '{"schema":1,"task":"T-62","project":"atlas","steps":[{"job":"J-211","status":"succeeded"},{"job":"J-212","status":"succeeded"},{"job":"J-213","status":"succeeded"},{"job":"J-214","status":"succeeded"}]}' ;;
"worker list") printf '%s\n' '{"jobs":[{"id":"J-211","task":"T-62","masked":"a task of a confidential project"},{"id":"J-212","task":"T-62","result":"not json","run_dir":"~/runs/T-62/J-212"},{"id":"J-213","task":"T-62","result":"{\"summary\":\"specs/first-report.md\"}","run_dir":"~/runs/T-62/J-213","cwd":"~/work/atlas"},{"id":"J-214","task":"T-62","result":null,"run_dir":"~/runs/T-62/J-214","cwd":"~/work/atlas"}]}' ;;
"worker show") echo '{"schema":1,"id":"'$3'","task":"T-62","result":{"summary":"nothing written"},"run_dir":"~/runs/T-62/'$3'"}' ;;
esac`)
	o := liveOpts(bin)
	o.Home = reportHome(t)
	_, ts := newServer(t, o)
	code, body := get(t, ts.URL+"/api/v3/documents/T-62")
	if code != http.StatusOK {
		t.Fatalf("%d %v", code, body)
	}
	docs, _ := body["documents"].([]any)
	if len(docs) != 1 || docs[0].(map[string]any)["job"] != "J-213" {
		t.Errorf("documents %v, want the one report of J-213", body["documents"])
	}
	var shows []string
	for _, l := range runs(t, argv) {
		if strings.HasPrefix(l, "worker show") {
			shows = append(shows, strings.Fields(l)[2])
		}
	}
	if len(shows) != 1 || shows[0] != "J-212" {
		t.Errorf("worker show asked for %v, want J-212 alone", shows)
	}
}
