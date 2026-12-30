//go:build !windows

package v3

import (
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"agentmonitor/internal/runlimit"
)

// timedGet reads path and returns how long the answer took.
func timedGet(t *testing.T, url string) time.Duration {
	t.Helper()
	start := time.Now()
	if code, m := get(t, url); code != http.StatusOK {
		t.Fatalf("%s: %d %v", url, code, m)
	}
	return time.Since(start)
}

// A task read a moment ago and clicked again is not held for the long rest of
// what is read in the background.
func TestAClickedTaskIsNotHeldForTheRest(t *testing.T) {
	bin, argvLog, _ := fakeAsys(t, "sleep 0.3; echo '"+okJSON+"'")
	s, ts := newServer(t, liveOpts(bin))
	timedGet(t, ts.URL+"/api/v3/task/T-901")
	s.Invalidate()
	if d := timedGet(t, ts.URL+"/api/v3/task/T-901?click"); d > 900*time.Millisecond {
		t.Errorf("the clicked task took %v after a run of 0.3 s", d)
	}
	if n := len(runs(t, argvLog)); n != 2 {
		t.Errorf("%d runs, want 2", n)
	}
}

// Slow background questions hold what they may: a clicked job and a clicked
// task that already waits behind them are answered, and the background ones
// still are.
func TestAClickIsAnsweredWhileSlowBackgroundReadsRun(t *testing.T) {
	bin, argvLog, _ := fakeAsys(t, `case "$*" in
*T-91*) sleep 3 ;;
esac
echo '`+okJSON+`'`)
	_, ts := newServer(t, liveOpts(bin))
	var wg sync.WaitGroup
	for _, id := range []string{"T-911", "T-912", "T-913"} {
		wg.Add(1)
		go func() { defer wg.Done(); timedGet(t, ts.URL+"/api/v3/task/"+id) }()
	}
	for deadline := time.Now().Add(2 * time.Second); len(runs(t, argvLog)) < runlimit.Most-1; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("background runs: %q", runs(t, argvLog))
		}
	}
	wg.Add(1)
	go func() { defer wg.Done(); timedGet(t, ts.URL+"/api/v3/job/J-92") }()
	time.Sleep(100 * time.Millisecond) // it may take the place left, or wait
	if d := timedGet(t, ts.URL+"/api/v3/job/J-92?click"); d > 1500*time.Millisecond {
		t.Errorf("the clicked job took %v beside slow background reads", d)
	}
	wg.Wait()
	if n := len(runs(t, argvLog)); n != 4 {
		t.Errorf("runs %q, want the three tasks and the job", runs(t, argvLog))
	}
}

// The list of a task's reports that the reader has just opened is not held for
// the rest of what is read in the background, and the one worker list command
// goes the same way.
func TestAClickedReportListIsNotHeldForTheRest(t *testing.T) {
	bin, argvLog, _ := fakeAsys(t, `sleep 0.6
case "$1 $2" in
"task show") echo '{"schema":1,"task":"T-63","project":"atlas","steps":[{"job":"J-231","status":"succeeded"},{"job":"J-232","status":"succeeded"}]}' ;;
"worker list") echo '{"jobs":[{"id":"J-231","task":"T-63","result":null},{"id":"J-232","task":"T-63","result":null}]}' ;;
esac`)
	var mu sync.Mutex
	now := time.Now()
	o := liveOpts(bin)
	o.Home = reportHome(t)
	o.Now = func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
	s, ts := newServer(t, o)
	timedGet(t, ts.URL+"/api/v3/documents/T-63")
	s.Invalidate()
	mu.Lock()
	now = now.Add(emptyFor + time.Second)
	mu.Unlock()
	if d := timedGet(t, ts.URL+"/api/v3/documents/T-63?click"); d > 2200*time.Millisecond {
		t.Errorf("the clicked list took %v after 0.6 s task show and worker list runs", d)
	}
	var taskShows, workerLists, workerShows int
	for _, l := range runs(t, argvLog) {
		switch {
		case strings.HasPrefix(l, "task show"):
			taskShows++
		case strings.HasPrefix(l, "worker list"):
			workerLists++
		case strings.HasPrefix(l, "worker show"):
			workerShows++
		}
	}
	if taskShows != 2 || workerLists != 2 || workerShows != 0 {
		t.Errorf("runs %q: want 2 task show, 2 worker list, 0 worker show", runs(t, argvLog))
	}
}

// While slow background reads hold their places, a clicked report list still
// runs task show and worker list at once (readTogether propagates the click),
// while a fallback single-job worker show (readJob strips the click) waits for
// a background place instead of taking the kept one.
func TestAClickedReportListClicksWorkerListNotWorkerShow(t *testing.T) {
	bin, argvLog, _ := fakeAsys(t, `case "$*" in
*T-93*) sleep 2; echo '`+okJSON+`'; exit 0 ;;
esac
case "$1 $2" in
"task show") echo '{"schema":1,"task":"T-64","project":"atlas","steps":[{"job":"J-241","status":"succeeded"},{"job":"J-242","status":"succeeded"},{"job":"J-243","status":"succeeded"}]}' ;;
"worker list") printf '%s\n' '{"jobs":[{"id":"J-241","task":"T-64","result":"{\"summary\":\"specs/first-report.md\"}","run_dir":"~/runs/T-64/J-241","cwd":"~/work/atlas"},{"id":"J-242","task":"T-64","result":null,"run_dir":"~/runs/T-64/J-242","cwd":"~/work/atlas"},{"id":"J-243","task":"T-64","result":"not json","run_dir":"~/runs/T-64/J-243","cwd":"~/work/atlas"}]}' ;;
"worker show") echo '{"schema":1,"id":"'$3'","task":"T-64","result":{"summary":"nothing written"},"run_dir":"~/runs/T-64/'$3'"}' ;;
esac`)
	o := liveOpts(bin)
	o.Home = reportHome(t)
	_, ts := newServer(t, o)
	var wg sync.WaitGroup
	for _, id := range []string{"T-931", "T-932"} {
		wg.Add(1)
		go func() { defer wg.Done(); timedGet(t, ts.URL+"/api/v3/task/"+id) }()
	}
	for deadline := time.Now().Add(2 * time.Second); len(runs(t, argvLog)) < runlimit.Most-1; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("background runs: %q", runs(t, argvLog))
		}
	}

	type resp struct {
		code int
		body map[string]any
		took time.Duration
	}
	got := make(chan resp, 1)
	go func() {
		start := time.Now()
		code, body := get(t, ts.URL+"/api/v3/documents/T-64?click")
		got <- resp{code, body, time.Since(start)}
	}()

	hasRun := func(prefix string) bool {
		for _, l := range runs(t, argvLog) {
			if strings.HasPrefix(l, prefix) {
				return true
			}
		}
		return false
	}
	// task show and worker list must run promptly via the kept click place.
	for deadline := time.Now().Add(time.Second); !hasRun("worker list"); time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("clicked worker list did not run beside slow background reads: %q", runs(t, argvLog))
		}
	}
	// Fallback single-job worker show must NOT take the kept click place while
	// the slow background reads still hold their places.
	time.Sleep(250 * time.Millisecond)
	if hasRun("worker show") {
		t.Errorf("fallback worker show took the kept click place while slow background reads ran: %q", runs(t, argvLog))
	}

	r := <-got
	wg.Wait()
	if r.code != http.StatusOK {
		t.Fatalf("%d %v", r.code, r.body)
	}
	docs, _ := r.body["documents"].([]any)
	if len(docs) != 1 || docs[0].(map[string]any)["job"] != "J-241" {
		t.Errorf("documents %v, want J-241 from clicked worker list", r.body["documents"])
	}
	if !hasRun("worker show J-243") {
		t.Errorf("runs %q: want fallback worker show J-243 once a background place frees", runs(t, argvLog))
	}
}
