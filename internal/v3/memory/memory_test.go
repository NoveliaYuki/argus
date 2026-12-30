package memory

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

type mux struct{ *http.ServeMux }

func (m mux) Handle(p string, h http.Handler) { m.ServeMux.Handle(p, h) }

func serve(s *Service) *httptest.Server {
	m := http.NewServeMux()
	s.Register(mux{m})
	return httptest.NewServer(m)
}

func get(t *testing.T, url string) (int, map[string]any) {
	t.Helper()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var v map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&v); err != nil {
		t.Fatalf("GET %s: not JSON: %v", url, err)
	}
	return resp.StatusCode, v
}

func status(t *testing.T, url string) int {
	t.Helper()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	return resp.StatusCode
}

func TestDemoNotesHoldTogether(t *testing.T) {
	s := New(Options{Demo: true})
	ts := serve(s)
	defer ts.Close()
	code, g := get(t, ts.URL+"/api/v3/memory/graph")
	if code != 200 || g["schema"] != float64(1) || g["origin"] != "demo" {
		t.Fatalf("graph: %d %v", code, g["origin"])
	}
	nodes := g["nodes"].([]any)
	if len(nodes) < 60 {
		t.Fatalf("only %d demo notes", len(nodes))
	}
	ids := map[string]map[string]any{}
	kinds, spaces := map[string]int{}, map[string]int{}
	for _, n := range nodes {
		m := n.(map[string]any)
		id := m["id"].(string)
		if !ValidID(id) || ids[id] != nil {
			t.Errorf("bad or repeated id %q", id)
		}
		ids[id] = m
		kinds[m["kind"].(string)]++
		spaces[m["namespace"].(string)]++
		if r := []rune(m["excerpt"].(string)); len(r) > 200 || len(r) == 0 {
			t.Errorf("%s: excerpt of %d characters", id, len(r))
		}
		for _, k := range []string{"title", "owner", "date", "confidence", "status", "scope"} {
			if s, _ := m[k].(string); s == "" {
				t.Errorf("%s: no %s", id, k)
			}
		}
	}
	checkDemoSpread(t, g, kinds, spaces)
	checkDemoEdges(t, g["edges"].([]any), ids)
	checkDemoBodies(t, ts.URL, ids)
	if code, _ := get(t, ts.URL+"/api/v3/memory/note/20200101-nothing-0000"); code != 404 {
		t.Errorf("an unknown note: %d", code)
	}
	if code := status(t, ts.URL+"/api/v3/memory/note/..%2Fetc"); code == 200 {
		t.Error("a path was accepted as a note id")
	}
}

func checkDemoSpread(t *testing.T, g map[string]any, kinds, spaces map[string]int) {
	t.Helper()
	for _, k := range []string{"decision", "lesson", "result", "artefact", "state"} {
		if kinds[k] < 3 {
			t.Errorf("kind %s has %d notes", k, kinds[k])
		}
	}
	for _, ns := range []string{"common/policy", "common/handbook", "common/experiments", "common/ledger"} {
		if spaces[ns] < 3 {
			t.Errorf("namespace %s has %d notes", ns, spaces[ns])
		}
	}
	for _, prefix := range []string{"topics/", "agents/"} {
		n := 0
		for ns := range spaces {
			if strings.HasPrefix(ns, prefix) {
				n++
			}
		}
		if n < 2 {
			t.Errorf("only %d namespaces under %s", n, prefix)
		}
	}
	// The namespaces list agrees with the notes.
	for _, x := range g["namespaces"].([]any) {
		m := x.(map[string]any)
		if spaces[m["name"].(string)] != int(m["count"].(float64)) {
			t.Errorf("namespace %v counts %v, notes say %d", m["name"], m["count"], spaces[m["name"].(string)])
		}
	}
}

func checkDemoEdges(t *testing.T, edges []any, ids map[string]map[string]any) {
	t.Helper()
	types := map[string]int{}
	for _, e := range edges {
		m := e.(map[string]any)
		types[m["type"].(string)]++
		if ids[m["from"].(string)] == nil || ids[m["to"].(string)] == nil || m["from"] == m["to"] {
			t.Errorf("edge %v does not join two notes", m)
		}
		if m["type"] == "supersedes" {
			old := ids[m["to"].(string)]
			if old["status"] != "superseded" {
				t.Errorf("%v is superseded but its status is %v", m["to"], old["status"])
			}
		}
	}
	for _, ty := range []string{"supersedes", "same_task", "mentions", "same_topic"} {
		if types[ty] < 4 {
			t.Errorf("only %d %s edges", types[ty], ty)
		}
	}
}

func checkDemoBodies(t *testing.T, url string, ids map[string]map[string]any) {
	t.Helper()
	// Every note reads, its body is longer than its excerpt somewhere, decisions have quotes,
	// superseded notes name an existing replacement, a chain of three exists.
	longer := 0
	superseder := map[string]string{}
	for id, n := range ids {
		code, note := get(t, url+"/api/v3/memory/note/"+id)
		if code != 200 || note["id"] != id || note["origin"] != "demo" {
			t.Fatalf("note %s: %d", id, code)
		}
		body := note["body"].(string)
		if len([]rune(body)) > len([]rune(n["excerpt"].(string)))+20 {
			longer++
		}
		if note["kind"] == "decision" {
			if q, _ := note["quote"].(string); q == "" {
				t.Errorf("decision %s has no owner's quote", id)
			}
		}
		if by, _ := note["superseded_by"].(string); by != "" {
			if ids[by] == nil || note["status"] != "superseded" {
				t.Errorf("%s: superseded_by %q / status %v", id, by, note["status"])
			}
			superseder[id] = by
		}
		if len(body) > 4000 {
			t.Errorf("%s: body of %d bytes", id, len(body))
		}
	}
	checkDemoChains(t, superseder, longer)
}

func checkDemoChains(t *testing.T, superseder map[string]string, longer int) {
	t.Helper()
	chain := 0
	for _, by := range superseder {
		if superseder[by] != "" {
			chain++
		}
	}
	if longer < 40 {
		t.Errorf("only %d notes have a body longer than their excerpt", longer)
	}
	if chain < 1 {
		t.Error("no supersede chain of three notes")
	}
}

func TestDemoSearch(t *testing.T) {
	ts := serve(New(Options{Demo: true}))
	defer ts.Close()
	code, r := get(t, ts.URL+"/api/v3/memory/search?q=retry")
	if code != 200 || r["mode"] != "fts" || r["origin"] != "demo" {
		t.Fatalf("search: %d %v", code, r)
	}
	res := r["results"].([]any)
	if len(res) < 2 {
		t.Fatalf("retry found %d notes", len(res))
	}
	for _, x := range res {
		m := x.(map[string]any)
		if m["id"] == nil || m["title"] == nil || m["excerpt"] == nil {
			t.Errorf("result %v", m)
		}
	}
	_, none := get(t, ts.URL+"/api/v3/memory/search?q=zzzxqj")
	if len(none["results"].([]any)) != 0 {
		t.Error("a nonsense query matched")
	}
	// The meaning search finds notes the words do not.
	_, plain := get(t, ts.URL+"/api/v3/memory/search?q=money")
	_, sem := get(t, ts.URL+"/api/v3/memory/search?q=money&semantic=1")
	if sem["mode"] != "semantic" || len(sem["results"].([]any)) <= len(plain["results"].([]any)) {
		t.Errorf("semantic: %v vs plain %d", sem["mode"], len(plain["results"].([]any)))
	}
	for _, bad := range []string{"", "%20", "-x", "a%00b", strings.Repeat("x", MaxQuery+1)} {
		if code, _ := get(t, ts.URL+"/api/v3/memory/search?q="+bad); code != 400 {
			t.Errorf("q=%q: %d", bad, code)
		}
	}
	if code, _ := get(t, ts.URL+"/api/v3/memory/search?q=a&semantic=maybe"); code != 400 {
		t.Errorf("semantic=maybe: %d", code)
	}
}

const graphOK = `{"schema":1,"generated_at":"2026-12-20T10:00:00Z","namespaces":[{"name":"common/policy","count":1}],"nodes":[{"id":"20261220-rule-3f2a","title":"A rule","kind":"decision","namespace":"common/policy","scope":"common/policy","owner":"Orchestrator","date":"2026-12-20","confidence":"measured","status":"active","excerpt":"text","task":null,"topic":null}],"edges":[],"extra":"dropped"}`

// fake writes a fake asys: it records every call's arguments and the
// ASYS_/PATH variables, then answers by case.
func fake(t *testing.T, cases string) (bin, log string) {
	t.Helper()
	dir := t.TempDir()
	log = filepath.Join(dir, "calls")
	bin = filepath.Join(dir, "asys")
	script := "#!/bin/sh\nprintf '%s\\n' \"$*\" >> " + log + "\nprintf 'HOME=%s PY=%s OTHER=%s\\n' \"$ASYS_HOME\" \"$ASYS_PYTHON\" \"$SECRET_OTHER\" >> " + log + ".env\n" + cases
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return bin, log
}

func calls(t *testing.T, log string) []string {
	b, _ := os.ReadFile(log)
	s := strings.TrimSpace(string(b))
	if s == "" {
		return nil
	}
	return strings.Split(s, "\n")
}

func liveService(t *testing.T, cases string, mod func(*Options)) (*Service, string) {
	bin, log := fake(t, cases)
	o := Options{Bin: bin, Env: map[string]string{"ASYS_HOME": "/srv/asys", "ASYS_PYTHON": "/usr/bin/python3"}, BaseEnv: []string{"PATH=/usr/bin:/bin"}, Timeout: 3 * time.Second}
	if mod != nil {
		mod(&o)
	}
	return New(o), log
}

const allCases = `case "$2" in
graph) printf '%s' '` + graphOK + `' ;;
read) case "$3" in
  20261220-rule-3f2a) printf '%s' '{"id":"20261220-rule-3f2a","title":"A rule","kind":"decision","scope":"common/policy","namespace":"common/policy","owner":"Orchestrator","date":"2026-12-20","source":"T-3","quote":"q","confidence":"measured","status":"active","superseded_by":null,"review_date":null,"expires":null,"body":"The full body of the note, long enough.","links":[]}' ;;
  20261220-other-0000) printf '%s' '{"id":"20261220-rule-3f2a","body":"x"}' ;;
  *) echo "NOT FOUND: memory note $3" >&2; exit 3 ;;
  esac ;;
search) printf '%s' '{"query":"x","mode":"fts","results":[{"id":"20261220-rule-3f2a","title":"A rule","kind":"decision","namespace":"common/policy","date":"2026-12-20","score":1.5,"excerpt":"text"}],"junk":1}' ;;
esac
`

func TestLiveRunsAsysWithFixedArguments(t *testing.T) {
	s, log := liveService(t, allCases, nil)
	ts := serve(s)
	defer ts.Close()
	code, g := get(t, ts.URL+"/api/v3/memory/graph")
	if code != 200 || g["origin"] != "live" || len(g["nodes"].([]any)) != 1 || g["extra"] != nil {
		t.Fatalf("graph: %d %v", code, g)
	}
	_, g2 := get(t, ts.URL+"/api/v3/memory/graph") // inside the TTL: no second run
	if g2["origin"] != "live" {
		t.Error("second graph")
	}
	code, n := get(t, ts.URL+"/api/v3/memory/note/20261220-rule-3f2a")
	if code != 200 || n["body"] != "The full body of the note, long enough." || n["source"] != "T-3" || n["origin"] != "live" {
		t.Fatalf("note: %d %v", code, n)
	}
	code, r := get(t, ts.URL+"/api/v3/memory/search?q=zero%20cost")
	if code != 200 || r["mode"] != "fts" || len(r["results"].([]any)) != 1 || r["junk"] != nil {
		t.Fatalf("search: %d %v", code, r)
	}
	get(t, ts.URL+"/api/v3/memory/search?q=zero%20cost&semantic=1")
	checkAsysCalls(t, log)
}

func checkAsysCalls(t *testing.T, log string) {
	t.Helper()
	want := []string{
		"memory graph --json",
		"memory read 20261220-rule-3f2a --json",
		"memory search zero cost --limit 60 --json",
		"memory search zero cost --limit 60 --json --semantic",
	}
	got := calls(t, log)
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("arguments:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	// The environment: the configured ASYS_ variables, nothing else of ours.
	t.Setenv("SECRET_OTHER", "leak")
	env, _ := os.ReadFile(log + ".env")
	if !strings.Contains(string(env), "HOME=/srv/asys PY=/usr/bin/python3 OTHER=\n") {
		t.Errorf("environment: %q", env)
	}
}

func TestLiveRefusesBadInputBeforeRunning(t *testing.T) {
	s, log := liveService(t, allCases, nil)
	ts := serve(s)
	defer ts.Close()
	for _, id := range []string{"-rf", "a", "a%20b", "x;ls", "..", "a.b.c", strings.Repeat("a", 121), "$(id)"} {
		if code := status(t, ts.URL+"/api/v3/memory/note/"+id); code == 200 {
			t.Errorf("id %q was accepted", id)
		}
	}
	for _, q := range []string{"-version", "--semantic", "", "a%0Ab", strings.Repeat("é", MaxQuery+1)} {
		if code, _ := get(t, ts.URL+"/api/v3/memory/search?q="+q); code != 400 {
			t.Errorf("q %q: %d", q, code)
		}
	}
	if n := len(calls(t, log)); n != 0 {
		t.Errorf("the program ran %d times for refused input", n)
	}
}

// Only the program's own words for the note asked for are a note that is not
// there. Anything else that reads alike is a failure, said as one.
func TestLiveNoteMissingOnlyAsTheProgramSaysIt(t *testing.T) {
	const id = "20261220-rule-3f2a"
	for name, c := range map[string]struct {
		body string
		code int
	}{
		"its own words":           {"echo 'NOT FOUND: memory note " + id + "' >&2; exit 3", 404},
		"after a warning":         {"echo 'a warning' >&2; echo 'NOT FOUND: memory note " + id + "' >&2; exit 3", 404},
		"an interpreter missing":  {"echo 'env: python3: No such file or directory' >&2; exit 127", 502},
		"a command missing":       {"echo 'asys: line 9: git: command not found' >&2; exit 127", 502},
		"the notes folder gone":   {"echo 'NOT FOUND: no directory /srv/asys/notes' >&2; exit 3", 502},
		"a file gone":             {"echo 'the file does not exist: index.db' >&2; exit 1", 502},
		"another note":            {"echo 'NOT FOUND: memory note 20200101-gone-0000' >&2; exit 3", 502},
		"a longer id":             {"echo 'NOT FOUND: memory note " + id + "-x' >&2; exit 3", 502},
		"the words, another exit": {"echo 'NOT FOUND: memory note " + id + "' >&2; exit 1", 502},
	} {
		s, _ := liveService(t, c.body, nil)
		ts := serve(s)
		code, v := get(t, ts.URL+"/api/v3/memory/note/"+id)
		ts.Close()
		if code != c.code {
			t.Errorf("%s: %d %v, want %d", name, code, v, c.code)
		}
	}
}

func TestLiveErrorsAreClear(t *testing.T) {
	s, _ := liveService(t, allCases, nil)
	ts := serve(s)
	code, v := get(t, ts.URL+"/api/v3/memory/note/20200101-gone-0000")
	if code != 404 || !strings.Contains(v["error"].(string), "no such note") {
		t.Errorf("not found: %d %v", code, v)
	}
	// A different note than asked for.
	code, v = get(t, ts.URL+"/api/v3/memory/note/20261220-other-0000")
	if code != 502 {
		t.Errorf("wrong note: %d %v", code, v)
	}
	ts.Close()

	for name, tc := range map[string]struct {
		cases string
		want  string
	}{
		"exit code":  {`echo "REFUSED: store has a remote" >&2; exit 2`, "exited with code 2: REFUSED: store has a remote"},
		"not json":   {`echo "hello"`, "not one JSON object"},
		"schema 2":   {`printf '%s' '{"schema":2,"nodes":[],"edges":[]}'`, "schema is not 1"},
		"no nodes":   {`printf '%s' '{"schema":1}'`, "must be lists"},
		"bad id":     {`printf '%s' '{"schema":1,"nodes":[{"id":"../x"}],"edges":[]}'`, "valid id"},
		"two values": {`printf '%s' '{"schema":1,"nodes":[],"edges":[]} {}'`, "more than one"},
	} {
		s, _ := liveService(t, tc.cases, nil)
		ts := serve(s)
		code, v := get(t, ts.URL+"/api/v3/memory/graph")
		if code != 502 || !strings.Contains(v["error"].(string), tc.want) || v["nodes"] != nil {
			t.Errorf("%s: %d %v", name, code, v)
		}
		ts.Close()
	}
	s, _ = liveService(t, `printf '%s' '{"query":"x","mode":"magic","results":[]}'`, nil)
	ts = serve(s)
	if code, _ := get(t, ts.URL+"/api/v3/memory/search?q=x"); code != 502 {
		t.Errorf("unknown mode: %d", code)
	}
	ts.Close()
}

func TestLiveTimeoutAndSize(t *testing.T) {
	s, _ := liveService(t, "exec sleep 5", func(o *Options) { o.Timeout = 300 * time.Millisecond })
	ts := serve(s)
	defer ts.Close()
	start := time.Now()
	code, v := get(t, ts.URL+"/api/v3/memory/graph")
	if code != 504 || !strings.Contains(v["error"].(string), "did not answer") || time.Since(start) > 60*time.Second {
		t.Errorf("timeout: %d %v after %s", code, v, time.Since(start))
	}
	// Output over the cap is refused, not cut and parsed.
	s2, _ := liveService(t, `printf '%s' '{"id":"x"}'; head -c 1100000 /dev/zero | tr '\0' 'a'`, nil)
	if _, err := s2.Note(context.Background(), "20261220-rule-3f2a"); err == nil || !strings.Contains(err.Error(), "larger") {
		t.Errorf("a huge answer: %v", err)
	}
}

func TestLiveRedactsText(t *testing.T) {
	secret := "ghp_abcdefghijklmnopqrstuvwxyz0123456789"
	s, _ := liveService(t, `printf '%s' '{"id":"20261220-rule-3f2a","body":"token `+secret+` here","title":"t","links":[]}'`, nil)
	b, err := s.Note(context.Background(), "20261220-rule-3f2a")
	if err != nil || strings.Contains(string(b), secret) || !strings.Contains(string(b), `"id":"20261220-rule-3f2a"`) {
		t.Errorf("note: %v %s", err, b)
	}
}

func TestLiveRedactsNames(t *testing.T) {
	secret := "ghp_inventedOnlyForTheTest01"
	s, _ := liveService(t, `printf '%s' '{"id":"20261220-rule-3f2a","body":"b","title":"t","links":[{"`+secret+`":1}],"`+secret+`":"x"}'`, nil)
	b, err := s.Note(context.Background(), "20261220-rule-3f2a")
	if err != nil || strings.Contains(string(b), secret) || strings.Count(string(b), `"[redacted]":`) != 2 {
		t.Errorf("note: %v %s", err, b)
	}
}

func TestWithoutAsysNothingIsInvented(t *testing.T) {
	s := New(Options{}) // live setup, no work.asys
	ts := serve(s)
	defer ts.Close()
	for _, p := range []string{"graph", "note/20261220-rule-3f2a", "search?q=x"} {
		code, v := get(t, ts.URL+"/api/v3/memory/"+p)
		if code != 503 || !strings.Contains(v["error"].(string), "work.asys") || v["nodes"] != nil || v["results"] != nil || v["body"] != nil {
			t.Errorf("%s: %d %v", p, code, v)
		}
	}
	if s.Source() != "off" {
		t.Errorf("source %q", s.Source())
	}
	// A configured program wins over demo mode: never a mix.
	bin, _ := fake(t, allCases)
	if New(Options{Bin: bin, Demo: true}).Source() != "live" {
		t.Error("demo mode with asys configured is not live")
	}
}

func TestGraphIsReadOncePerTTL(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	s, log := liveService(t, allCases, func(o *Options) { o.Now = func() time.Time { return now } })
	for i := 0; i < 3; i++ {
		if _, err := s.Graph(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	if n := len(calls(t, log)); n != 1 {
		t.Errorf("%d runs inside the TTL", n)
	}
	now = now.Add(GraphTTL + time.Second)
	_, _ = s.Graph(context.Background())
	if n := len(calls(t, log)); n != 2 {
		t.Errorf("%d runs after the TTL", n)
	}
}

func TestExcerptAndQueryHelpers(t *testing.T) {
	if e := Excerpt("# Title\n\n**Bold** and `code`.\n```\nhidden\n```\nrest"); e != "Title Bold and code . rest" && !regexp.MustCompile(`^Title Bold and code`).MatchString(e) {
		t.Errorf("excerpt %q", e)
	}
	if strings.Contains(Excerpt("a ```x``` b"), "x") {
		t.Error("a code block is in the excerpt")
	}
	if q, err := CleanQuery("  zero cost "); err != nil || q != "zero cost" {
		t.Errorf("CleanQuery: %q %v", q, err)
	}
}
