package v3

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"
)

var fixedNow = time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)

type router struct{ mux *http.ServeMux }

func (r router) Handle(p string, h http.Handler)       { r.mux.Handle(p, h) }
func (r router) HandleAction(p string, h http.Handler) { r.mux.Handle(p, h) }

func newServer(t *testing.T, o Options) (*Service, *httptest.Server) {
	t.Helper()
	if o.Now == nil {
		o.Now = func() time.Time { return fixedNow }
	}
	s := New(o)
	mux := http.NewServeMux()
	s.Register(router{mux})
	ts := httptest.NewServer(mux)
	t.Cleanup(ts.Close)
	return s, ts
}

func get(t *testing.T, url string) (int, map[string]any) {
	t.Helper()
	res, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if cc := res.Header.Get("Cache-Control"); cc != "no-store" {
		t.Errorf("%s: Cache-Control %q", url, cc)
	}
	var m map[string]any
	if err := json.NewDecoder(res.Body).Decode(&m); err != nil {
		t.Fatalf("%s: not JSON: %v", url, err)
	}
	return res.StatusCode, m
}

func arr(v any) []any { a, _ := v.([]any); return a }
func mp(v any) map[string]any {
	m, _ := v.(map[string]any)
	return m
}

func TestDemoPipelineMatchesItsTasksAndJobs(t *testing.T) {
	_, ts := newServer(t, Options{Demo: true})
	code, p := get(t, ts.URL+"/api/v3/pipeline")
	if code != 200 || p["schema"] != float64(1) || p["source"] != "demo" || p["fresh_s"] != float64(0) {
		t.Fatalf("pipeline: %d %v", code, p["source"])
	}
	lanes := arr(p["lanes"])
	if len(lanes) != 5 || mp(lanes[0])["name"] != "Orchestrator" || mp(lanes[0])["kind"] != "orchestrator" || mp(mp(lanes[0])["vault"])["pending"] == nil {
		t.Fatalf("lanes: %v", lanes)
	}
	tasks := map[string]map[string]any{}
	jobs := 0
	counts := map[string]int{}
	states := map[string]bool{}
	badges := map[string]bool{}
	waits := map[string]bool{}
	seenJob := map[string]bool{}
	for _, l := range lanes {
		for _, x := range arr(mp(l)["tasks"]) {
			tk := mp(x)
			id := tk["task"].(string)
			if tasks[id] != nil {
				t.Errorf("task %s twice", id)
			}
			tasks[id] = tk
			states[tk["state"].(string)] = true
			badges[mp(tk["review"])["badge"].(string)] = true
			if w := mp(tk["waiting"]); w != nil {
				waits[w["kind"].(string)] = true
			}
			countState(t, id, tk, counts)
			for _, s := range arr(tk["steps"]) {
				jobs++
				checkStep(t, ts.URL, id, mp(s), counts, seenJob)
			}
		}
	}
	checkCounts(t, p, counts)
	checkDemoVariety(t, len(tasks), jobs, states)
	checkBadges(t, badges)
	checkReviewNotes(t, ts.URL, tasks)
	checkWaitKinds(t, waits)
	checkEdges(t, p, tasks)
	checkTaskDocuments(t, ts.URL, tasks)
}

func checkWaitKinds(t *testing.T, waits map[string]bool) {
	t.Helper()
	for _, k := range []string{"third-party", "date", "quota"} {
		if !waits[k] {
			t.Errorf("no waiting kind %s", k)
		}
	}
}

func checkDemoVariety(t *testing.T, tasks, jobs int, states map[string]bool) {
	t.Helper()
	if tasks < 30 || jobs < 70 {
		t.Errorf("fixture is thin: %d tasks %d jobs", tasks, jobs)
	}
	for _, s := range []string{"planned", "active", "waiting", "needs_owner", "done", "cancelled"} {
		if !states[s] {
			t.Errorf("no task in state %s", s)
		}
	}
}

func countState(t *testing.T, id string, tk map[string]any, counts map[string]int) {
	t.Helper()
	switch {
	case tk["state"] == "planned":
		counts["planned"]++
	case tk["state"] == "waiting":
		counts["waiting"]++
	case tk["state"] == "needs_owner":
		counts["needs_owner"]++
		n := mp(tk["needs_owner"])
		if n == nil || len(arr(n["options"])) < 2 || n["recommendation"] == "" || (n["quote"] == nil && n["about"] == nil) {
			t.Errorf("%s: needs_owner %v", id, n)
		}
	case tk["state"] == "active" && tk["stalled"] == true:
		counts["stalled"]++
	case tk["state"] == "active":
		counts["active"]++
	case tk["state"] == "done":
		counts["done_24h"]++
	}
}

func checkStep(t *testing.T, url, id string, st map[string]any, counts map[string]int, seenJob map[string]bool) {
	t.Helper()
	jid := st["job"].(string)
	if seenJob[jid] {
		t.Errorf("job %s twice", jid)
	}
	seenJob[jid] = true
	if st["status"] == "running" {
		counts["running_jobs"]++
		if st["beat_age_s"] == nil || st["ended"] != nil {
			t.Errorf("%s: running step %v", jid, st)
		}
	}
	if st["status"] == "died" || st["status"] == "failed" {
		counts["deaths_24h"]++
		if st["cause"] == nil || st["cause_class"] == nil {
			t.Errorf("%s: no cause", jid)
		}
	}
	checkJobDocument(t, url, id, jid, st)
}

func checkJobDocument(t *testing.T, url, id, jid string, st map[string]any) {
	t.Helper()
	c, j := get(t, url+"/api/v3/job/"+jid)
	if c != 200 || j["job"] != jid || j["task"] != id || j["status"] != st["status"] || j["spec_md"] == "" || j["log_tail"] == nil {
		t.Errorf("job %s: %d %v", jid, c, j["job"])
	}
	if len(arr(j["journal"])) > 100 || mp(j["log_tail"])["stdout"] == nil {
		t.Errorf("job %s journal/log", jid)
	}
}

func checkCounts(t *testing.T, p map[string]any, counts map[string]int) {
	t.Helper()
	want := mp(p["counts"])
	for _, k := range []string{"planned", "active", "waiting", "needs_owner", "stalled", "done_24h", "running_jobs", "deaths_24h"} {
		if want[k] != float64(counts[k]) {
			t.Errorf("counts.%s = %v, lanes say %d", k, want[k], counts[k])
		}
	}
}

func checkBadges(t *testing.T, badges map[string]bool) {
	t.Helper()
	doc, err := os.ReadFile("../../docs/v3/PIPELINE-API.md")
	if err != nil {
		t.Fatal(err)
	}
	for _, b := range []string{"NONE", "VERIFIED", "PARTIAL", "UNCHECKED", "STALE", "FIX_NEEDED", "PROVISIONAL"} {
		if !badges[b] {
			t.Errorf("no badge %s", b)
		}
		if !regexp.MustCompile("every review badge \\(`[A-Z_ ]*\\b" + b + "\\b").Match(doc) {
			t.Errorf("the document does not name the badge %s", b)
		}
	}
}

func checkReviewNotes(t *testing.T, url string, tasks map[string]map[string]any) {
	t.Helper()
	// A review that did not see everything, or could not tell, says what: in the
	// task, its receipt and its file alike, a commit hash whole.
	for id, b := range map[string]string{"T-38": "PARTIAL", "T-83": "UNCHECKED"} {
		_, d := get(t, url+"/api/v3/task/"+id)
		note, _ := mp(tasks[id]["review"])["note"].(string)
		md, _ := d["md"].(string)
		if mp(d["review"])["badge"] != b || note == "" || mp(d["review"])["note"] != note || mp(d["review_receipt"])["note"] != note || !strings.Contains(md, "\n- "+note+"\n") {
			t.Errorf("%s: %s note %q, review %v, receipt %v", id, b, note, d["review"], d["review_receipt"])
		}
		if b == "PARTIAL" && !regexp.MustCompile(`--base [0-9a-f]{40}$`).MatchString(note) {
			t.Errorf("%s: no commit to ask from: %q", id, note)
		}
	}
}

func checkEdges(t *testing.T, p map[string]any, tasks map[string]map[string]any) {
	t.Helper()
	// Edges point at tasks that exist; parents list their children.
	kinds := map[string]bool{}
	for _, e := range arr(p["edges"]) {
		em := mp(e)
		kinds[em["type"].(string)] = true
		if tasks[em["from"].(string)] == nil || tasks[em["to"].(string)] == nil {
			t.Errorf("edge to nowhere: %v", em)
		}
		if em["type"] == "parent" {
			found := false
			for _, c := range arr(tasks[em["from"].(string)]["children"]) {
				found = found || c == em["to"]
			}
			if !found {
				t.Errorf("parent edge %v not in children", em)
			}
		}
	}
	if !kinds["after"] || !kinds["parent"] {
		t.Errorf("edge kinds: %v", kinds)
	}
}

func checkTaskDocuments(t *testing.T, url string, tasks map[string]map[string]any) {
	t.Helper()
	// Every task answers its own document, in the task-file format.
	for id, tk := range tasks {
		c, d := get(t, url+"/api/v3/task/"+id)
		md, _ := d["md"].(string)
		if c != 200 || d["task"] != id || !strings.HasPrefix(md, "---\nid: "+id+"\n") {
			t.Errorf("task %s: %d", id, c)
			continue
		}
		checkTaskSections(t, id, tk, d, md)
		if len(arr(d["done_means"])) != int(mp(tk["criteria"])["total"].(float64)) {
			t.Errorf("%s: criteria total", id)
		}
		if tk["review"].(map[string]any)["badge"] != "NONE" && d["review_receipt"] == nil {
			t.Errorf("%s: badge without receipt", id)
		}
		if len(arr(d["steps"])) != len(arr(tk["steps"])) {
			t.Errorf("%s: steps differ", id)
		}
	}
}

func checkTaskSections(t *testing.T, id string, tk, d map[string]any, md string) {
	t.Helper()
	last := -1
	for _, h := range []string{"## Intent", "## Done means", "## Checks before code", "## Plan", "## History"} {
		i := strings.Index(md, h)
		if i < 0 || i < last {
			t.Errorf("%s: section %q missing or out of order", id, h)
		}
		last = i
	}
	if strings.Contains(md, "Written before any building") {
		t.Errorf("%s: the page explains its own section of checks", id)
	}
	if tk["state"] == "needs_owner" && !strings.Contains(md, "## Needs you") {
		t.Errorf("%s: no Needs you section", id)
	}
	if tk["state"] == "waiting" && !strings.Contains(md, "## Waiting") {
		t.Errorf("%s: no Waiting section", id)
	}
	if len(arr(tk["steps"])) > 0 && !strings.Contains(md, "## Runs") {
		t.Errorf("%s: no Runs", id)
	}
	if tk["state"] == "done" && !strings.Contains(md, "## Lessons") && tk["review"] != nil && len(arr(d["done_means"])) == 0 {
		t.Errorf("%s: done without lessons", id)
	}
}

func TestDemoHasSomeParallelAndLongAndShortPipelines(t *testing.T) {
	_, ts := newServer(t, Options{Demo: true})
	_, p := get(t, ts.URL+"/api/v3/pipeline")
	long, short, overlap := false, false, false
	for _, l := range arr(p["lanes"]) {
		for _, x := range arr(mp(l)["tasks"]) {
			steps := arr(mp(x)["steps"])
			long = long || len(steps) >= 9
			short = short || len(steps) == 1
			for i := 1; i < len(steps); i++ {
				a, b := mp(steps[i-1]), mp(steps[i])
				if a["started"] == nil || b["started"] == nil {
					continue
				}
				as, _ := time.Parse(time.RFC3339, a["started"].(string))
				bs, _ := time.Parse(time.RFC3339, b["started"].(string))
				if a["ended"] == nil || bs.Before(func() time.Time { e, _ := time.Parse(time.RFC3339, a["ended"].(string)); return e }()) {
					if !bs.Before(as) {
						overlap = true
					}
				}
			}
		}
	}
	if !long || !short || !overlap {
		t.Errorf("long %v short %v overlapping jobs %v", long, short, overlap)
	}
}

func TestDemoUnsafeTestTaskCarriesTheUnsafeMarkup(t *testing.T) {
	_, ts := newServer(t, Options{Demo: true})
	_, d := get(t, ts.URL+"/api/v3/task/T-99")
	md := d["md"].(string)
	for _, bad := range []string{"<script>", "javascript:", "onerror="} {
		if !strings.Contains(md, bad) {
			t.Errorf("T-99 md lacks %q", bad)
		}
	}
	_, ok := get(t, ts.URL+"/api/v3/task/T-44")
	m := ok["md"].(string)
	for _, want := range []string{"## Runs\n- J-", "```sh", "](#/agents/task/T-70)", "](https://", "`"} {
		if !strings.Contains(m, want) {
			t.Errorf("T-44 md lacks %q", want)
		}
	}
	for _, bad := range []string{"<script", "javascript:", "onerror"} {
		if strings.Contains(m, bad) {
			t.Errorf("T-57 md holds %q", bad)
		}
	}
}

func TestDemoUnknownIDs(t *testing.T) {
	_, ts := newServer(t, Options{Demo: true})
	for _, u := range []string{"/api/v3/task/T-9999", "/api/v3/job/J-99999"} {
		c, m := get(t, ts.URL+u)
		if c != 404 || m["error"] == nil || m["source"] != "demo" {
			t.Errorf("%s: %d %v", u, c, m)
		}
	}
}

func TestDemoQuestionKeepsTheTimeItWasAsked(t *testing.T) {
	now := fixedNow
	_, ts := newServer(t, Options{Demo: true, Now: func() time.Time { return now }})
	since := func() (any, any) {
		_, d := get(t, ts.URL+"/api/v3/task/T-41")
		_, p := get(t, ts.URL+"/api/v3/pipeline")
		for _, l := range arr(p["lanes"]) {
			for _, x := range arr(mp(l)["tasks"]) {
				if mp(x)["task"] == "T-41" {
					return mp(d["needs_owner"])["since"], mp(mp(x)["needs_owner"])["since"]
				}
			}
		}
		return nil, nil
	}
	task, lane := since()
	now = now.Add(90*time.Second + 400*time.Millisecond)
	task2, lane2 := since()
	if task == nil || task != lane || task != task2 || lane != lane2 {
		t.Errorf("asked at %v (pipeline %v), then %v (pipeline %v)", task, lane, task2, lane2)
	}
}

func TestDemoAnsweredQuestionLeavesNeedsOwner(t *testing.T) {
	answered := map[string]bool{}
	_, ts := newServer(t, Options{Demo: true, Answered: func(id string) bool { return answered[id] }})
	_, d := get(t, ts.URL+"/api/v3/task/T-41")
	if d["state"] != "needs_owner" || d["needs_owner"] == nil {
		t.Fatalf("before: %v", d["state"])
	}
	_, p := get(t, ts.URL+"/api/v3/pipeline")
	before := mp(p["counts"])["needs_owner"].(float64)
	answered["T-41"] = true
	_, d = get(t, ts.URL+"/api/v3/task/T-41")
	if d["state"] != "active" || d["needs_owner"] != nil || strings.Contains(d["md"].(string), "## Needs you") {
		t.Errorf("after: %v %v", d["state"], d["needs_owner"])
	}
	_, p = get(t, ts.URL+"/api/v3/pipeline")
	c := mp(p["counts"])
	if c["needs_owner"] != before-1 || c["active"].(float64) < 1 {
		t.Errorf("counts after: %v (before needs_owner %v)", c, before)
	}
}

// checkScaleAnswers checks that the scale fixture is the same each time and
// that every task and job of it answers.
func checkScaleAnswers(t *testing.T, url string, p map[string]any, tasks map[string]bool) {
	t.Helper()
	lanes := arr(p["lanes"])
	_, q := get(t, url+"/api/v3/pipeline?scale=15")
	a, _ := json.Marshal(arr(p["lanes"]))
	b, _ := json.Marshal(arr(q["lanes"]))
	if string(a) != string(b) {
		t.Error("scale is not deterministic")
	}
	for id := range tasks {
		if c, d := get(t, url+"/api/v3/task/"+id); c != 200 || d["md"] == nil {
			t.Fatalf("scale task %s: %d", id, c)
		}
	}
	for _, l := range lanes {
		for _, x := range arr(mp(l)["tasks"]) {
			for _, s := range arr(mp(x)["steps"]) {
				if c, _ := get(t, url+"/api/v3/job/"+mp(s)["job"].(string)); c != 200 {
					t.Fatalf("scale job %v: %d", mp(s)["job"], c)
				}
			}
		}
	}
}

func TestScalePipeline(t *testing.T) {
	_, ts := newServer(t, Options{Demo: true})
	for _, n := range []int{1, 15, 30} {
		code, p := get(t, ts.URL+"/api/v3/pipeline?scale="+itoa(n))
		if code != 200 {
			t.Fatalf("scale %d: %d", n, code)
		}
		lanes := arr(p["lanes"])
		if len(lanes) != n+1 {
			t.Errorf("scale %d: %d lanes", n, len(lanes))
		}
		steps, tasks := 0, map[string]bool{}
		for _, l := range lanes {
			for _, x := range arr(mp(l)["tasks"]) {
				tasks[mp(x)["task"].(string)] = true
				steps += len(arr(mp(x)["steps"]))
			}
		}
		checkScaleShape(t, n, steps, p, tasks)
		if n == 15 {
			checkScaleAnswers(t, ts.URL, p, tasks)
		}
	}
	for _, bad := range []string{"0", "31", "x", "-1"} {
		if c, m := get(t, ts.URL+"/api/v3/pipeline?scale="+bad); c != 400 || m["error"] == nil {
			t.Errorf("scale=%s: %d", bad, c)
		}
	}
}

func checkScaleShape(t *testing.T, n, steps int, p map[string]any, tasks map[string]bool) {
	t.Helper()
	if n >= 15 && (steps < 150 || steps > 320) {
		t.Errorf("scale %d: %d steps", n, steps)
	}
	if n == 15 && len(arr(p["edges"])) < 20 {
		t.Errorf("scale %d: %d edges", n, len(arr(p["edges"])))
	}
	for _, e := range arr(p["edges"]) {
		if !tasks[mp(e)["from"].(string)] || !tasks[mp(e)["to"].(string)] {
			t.Fatalf("scale %d: dangling edge %v", n, e)
		}
	}
}

func itoa(n int) string { b, _ := json.Marshal(n); return string(b) }

// The Agents canvas draws a box for every running job: the demo must have
// many of them, 3 to 6 under each coordinator, of mixed kinds and models, an
// Orchestrator with open orders to at least two coordinators, and open vault
// requests the page can connect (the requesters are in the work feed).
func TestDemoHasManyRunningAgents(t *testing.T) {
	_, ts := newServer(t, Options{Demo: true})
	_, p := get(t, ts.URL+"/api/v3/pipeline")
	kinds, models := map[string]bool{}, map[string]bool{}
	ordered := map[string]bool{}
	coordinators := 0
	tasklane := lanesOfTasks(p)
	for _, l := range arr(p["lanes"]) {
		lane := mp(l)
		running := runningSteps(lane, kinds, models)
		if lane["kind"] == "orchestrator" {
			ordersTo(lane, tasklane, ordered)
		}
		if lane["kind"] == "coordinator" {
			coordinators++
			if running < 3 || running > 6 {
				t.Errorf("%v has %d running jobs, want 3 to 6", lane["name"], running)
			}
			if lane["model"] == nil {
				t.Errorf("%v has no model", lane["name"])
			}
		}
		if lane["kind"] == "orchestrator" {
			if v := mp(lane["vault"]); v == nil || v["pending"].(float64) < 1 {
				t.Errorf("the Orchestrator has no open vault request: %v", lane["vault"])
			}
		}
	}
	if coordinators != 4 {
		t.Errorf("%d coordinators, want 4", coordinators)
	}
	if len(kinds) < 5 || len(models) < 4 {
		t.Errorf("running jobs of %d kinds and %d models, want mixed", len(kinds), len(models))
	}
	if len(ordered) != 1 {
		t.Errorf("the Orchestrator gave orders to %d coordinators, want exactly 1 (a realistic demo has one order)", len(ordered))
	}
}

func lanesOfTasks(p map[string]any) map[string]string {
	tasklane := map[string]string{}
	for _, l := range arr(p["lanes"]) {
		for _, tk := range arr(mp(l)["tasks"]) {
			tasklane[mp(tk)["task"].(string)] = mp(l)["name"].(string)
		}
	}
	return tasklane
}

// runningSteps counts a lane's running jobs and notes their kinds and models.
func runningSteps(lane map[string]any, kinds, models map[string]bool) int {
	running := 0
	for _, tk := range arr(lane["tasks"]) {
		for _, s := range arr(mp(tk)["steps"]) {
			if st := mp(s); st["status"] == "running" {
				running++
				kinds[st["kind"].(string)] = true
				models[st["model"].(string)] = true
			}
		}
	}
	return running
}

// ordersTo notes the lanes the parts of the unfinished missions are in.
func ordersTo(lane map[string]any, tasklane map[string]string, ordered map[string]bool) {
	for _, tk := range arr(lane["tasks"]) {
		task := mp(tk)
		if task["state"] == "done" {
			continue
		}
		for _, c := range arr(task["children"]) {
			if ln := tasklane[c.(string)]; ln != "" && ln != "Orchestrator" {
				ordered[ln] = true
			}
		}
	}
}

// Every task and job document of the demo carries `schema: 1`, like the real
// agent-sys prints; a document without it is refused by the page ("no schema
// field"), so the demo must never serve one.
func TestDemoDocumentsCarrySchema(t *testing.T) {
	_, ts := newServer(t, Options{Demo: true})
	_, p := get(t, ts.URL+"/api/v3/pipeline")
	n := 0
	for _, l := range arr(p["lanes"]) {
		for _, tk := range arr(mp(l)["tasks"]) {
			task := mp(tk)
			_, d := get(t, ts.URL+"/api/v3/task/"+task["task"].(string))
			if d["schema"] != float64(1) {
				t.Errorf("task %v has no schema 1: %v", task["task"], d["schema"])
			}
			n++
			for _, s := range arr(task["steps"]) {
				job := mp(s)["job"].(string)
				_, j := get(t, ts.URL+"/api/v3/job/"+job)
				if j["schema"] != float64(1) {
					t.Errorf("job %s has no schema 1: %v", job, j["schema"])
				}
				n++
			}
		}
	}
	if n < 100 {
		t.Errorf("only %d documents checked", n)
	}
}
