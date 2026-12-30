package server

import (
	"sort"
	"strings"
	"testing"
)

// streams hold the connection open; they are checked over a real socket.
func isStream(pattern string) bool { return strings.HasSuffix(pattern, "stream") }

func TestRemoteRefusesWhatItMustAndChangesNothing(t *testing.T) {
	s, calls := remoteServer(t)
	for _, p := range RemotePatterns() {
		if ok, _ := RemoteRule(p); ok {
			continue
		}
		method, path := concrete(p)
		before := calls.n.Load()
		w := forward(s, method, path, nil)
		if w.Code != 403 {
			t.Errorf("remote %s: %d, want 403", p, w.Code)
		}
		if !strings.Contains(w.Body.String(), "not available from this device") {
			t.Errorf("remote %s: body %q", p, w.Body.String())
		}
		if calls.n.Load() != before {
			t.Errorf("remote %s ran its handler", p)
		}
		// The same request on the main listener is answered by the handler.
		if m := onMain(s, method, path); m.Code != 200 {
			t.Errorf("main %s: %d, want 200", p, m.Code)
		}
	}
}

func TestRemoteAnswersLikeTheMainListenerWhereAllowed(t *testing.T) {
	s, _ := remoteServer(t)
	n := 0
	for _, p := range RemotePatterns() {
		if ok, _ := RemoteRule(p); !ok || isStream(p) {
			continue
		}
		n++
		method, path := concrete(p)
		r := forward(s, method, path, nil)
		m := onMain(s, method, path)
		if r.Code != m.Code {
			t.Errorf("%s: remote %d, main %d", p, r.Code, m.Code)
		}
		if r.Code == 403 {
			t.Errorf("%s: refused on the remote listener", p)
		}
		if a, b := r.Header().Get("Content-Type"), m.Header().Get("Content-Type"); a != b {
			t.Errorf("%s: content type %q, main %q", p, a, b)
		}
		if strings.Contains(r.Body.String(), `"stub"`) && r.Body.String() != m.Body.String() {
			t.Errorf("%s: body %q, main %q", p, r.Body.String(), m.Body.String())
		}
	}
	if n < 20 {
		t.Errorf("only %d allowed routes checked", n)
	}
}

func TestRemoteAnswerNeedsTheTokenAndKeepsItsOrigin(t *testing.T) {
	s, calls := remoteServer(t)
	if w := forward(s, "POST", "/api/work/answer", nil); w.Code != 200 || calls.n.Load() != 1 {
		t.Errorf("answer: %d (ran %d)", w.Code, calls.n.Load())
	}
	for name, hdr := range map[string]map[string]string{
		"no token":       {TokenHeader: "-"},
		"wrong token":    {TokenHeader: "nope"},
		"no origin":      {"Origin": "-"},
		"main's origin":  {"Origin": "http://127.0.0.1:" + "1"},
		"no identity":    {IdentityHeader: "-"},
		"other login":    {IdentityHeader: "stranger@example.com"},
		"cross-site":     {"Sec-Fetch-Site": "cross-site"},
		"unlisted route": nil,
	} {
		path := "/api/work/answer"
		if name == "unlisted route" {
			path = "/api/work/answered"
		}
		if w := forward(s, "POST", path, hdr); w.Code == 200 {
			t.Errorf("%s: %d", name, w.Code)
		}
	}
	if calls.n.Load() != 1 {
		t.Errorf("a refused answer ran the handler (%d calls)", calls.n.Load())
	}
}

func TestRemoteStaticFilesAndUnlistedRoutes(t *testing.T) {
	s, _ := remoteServer(t)
	for path, want := range map[string]int{
		"/": 200, "/app.js": 200, "/slimes/catalogue/index.js": 403, "/dev/livereload.js": 403,
	} {
		if w := forward(s, "GET", path, nil); w.Code != want {
			t.Errorf("remote GET %s: %d, want %d", path, w.Code, want)
		}
		if w := onMain(s, "GET", path); w.Code != 200 {
			t.Errorf("main GET %s: %d, want 200", path, w.Code)
		}
	}
	// A disk that does not tell the cases apart opens these names too, also
	// with the long s, which folds to s.
	for _, path := range []string{"/DEV/livereload.js", "/Slimes/catalogue/index.js", "/slimes/CATALOGUE/index.js", "/%C5%BFlimes/catalogue/index.js"} {
		if w := forward(s, "GET", path, nil); w.Code != 403 {
			t.Errorf("remote GET %s: %d, want 403", path, w.Code)
		}
	}
	// A route added with no rule is open on the main listener only.
	s.Handle("GET /api/brand/new", handlerOK())
	if w := forward(s, "GET", "/api/brand/new", nil); w.Code != 403 {
		t.Errorf("unlisted route on the remote listener: %d", w.Code)
	}
	if w := onMain(s, "GET", "/api/brand/new"); w.Code != 200 {
		t.Errorf("unlisted route on the main listener: %d", w.Code)
	}
}

// TestRemoteReportsAreRefused: a report is a whole file that may be of a
// confidential project, so none leaves over the remote listener.
func TestRemoteReportsAreRefused(t *testing.T) {
	s, calls := remoteServer(t)
	for _, path := range []string{"/api/v3/document/J-7?name=notes.md", "/api/v3/documents/T-5"} {
		if w := forward(s, "GET", path, nil); w.Code != 403 || !strings.Contains(w.Body.String(), "not available from this device") {
			t.Errorf("remote GET %s: %d %q", path, w.Code, w.Body.String())
		}
		if w := onMain(s, "GET", path); w.Code != 200 {
			t.Errorf("main GET %s: %d, want 200", path, w.Code)
		}
	}
	if n := calls.n.Load(); n != 2 {
		t.Errorf("the handlers ran %d times, want only for the main listener", n)
	}
}

// TestServerReadsTheRulesItIsGiven: a server uses the rules in its options,
// the shared table is not changed by it, and none given means the built-in
// table.
func TestServerReadsTheRulesItIsGiven(t *testing.T) {
	before := RemotePatterns()
	s, _ := tailServer(t, tailnetOn()) // allows POST /api/test/poke in its own copy
	if w := forward(s, "POST", "/api/test/poke", nil); w.Code != 200 {
		t.Errorf("the rule given to the server: %d", w.Code)
	}
	if _, known := RemoteRule("POST /api/test/poke"); known {
		t.Error("the shared table gained the test rule")
	}
	if got := RemotePatterns(); strings.Join(got, "|") != strings.Join(before, "|") {
		t.Errorf("the shared table changed: %v", got)
	}
	if remoteAllowed(nil, "GET /api/health", "/api/health") {
		t.Error("a pattern with no rule was allowed")
	}
	if !remoteAllowed(remoteRules, "GET /api/health", "/api/health") || remoteAllowed(remoteRules, "GET /", "/dev/livereload.js") {
		t.Error("the built-in rules answer wrongly")
	}
}

// TestRemoteStreamHasNoEntities: the live stream is open to remote requests,
// its entity records are not.
func TestRemoteStreamHasNoEntities(t *testing.T) {
	s, _ := tailServer(t, tailnetOn())
	w := forward(s, "GET", "/api/stream?entities=1", nil)
	if w.Code != 403 || !strings.Contains(w.Body.String(), "not available from this device") {
		t.Errorf("remote entities stream: %d %q", w.Code, w.Body.String())
	}
	if w := forward(s, "GET", "/api/state", nil); w.Code != 403 {
		t.Errorf("remote state: %d, want 403", w.Code)
	}
}

// RemoteRule reports the rule of a route pattern: whether a remote request
// may use it, and whether the pattern has a rule at all.
func RemoteRule(pattern string) (allowed, known bool) {
	allowed, known = remoteRules[pattern]
	return allowed, known
}

// RemotePatterns lists every pattern that has a rule, sorted.
func RemotePatterns() []string {
	out := make([]string, 0, len(remoteRules))
	for p := range remoteRules {
		out = append(out, p)
	}
	sort.Strings(out)
	return out
}
