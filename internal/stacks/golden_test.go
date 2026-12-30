package stacks

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// updateGolden writes the golden files anew. They hold what this package
// answered before its functions were cut: write them again only for a change
// of behaviour that is meant.
var updateGolden = flag.Bool("update-golden", false, "write the golden files anew")

func sameAsGolden(t *testing.T, name string, got []byte) {
	t.Helper()
	path := filepath.Join("testdata", name)
	if *updateGolden {
		must(t, os.MkdirAll("testdata", 0o755))
		must(t, os.WriteFile(path, got, 0o644))
		return
	}
	want, err := os.ReadFile(path)
	must(t, err)
	if !bytes.Equal(got, want) {
		t.Errorf("%s differs:\n%s", name, got)
	}
}

func must(t testing.TB, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

var goldenYAML = []string{
	"", "a", "- a", "a: 1", "a: 1\nb:\n  - x\n  - y: 2\n    z: 3\n", "a:\n- 1\n- - 2\n  - 3\n", "a: &x\n  k: v\nb: *x\nc: <<\nd:\n  <<: [*x, *x]\n  k: own\n",
	"a: &s text\nb: *s", "a: &e\nb: 1", "a: &only", "a: !!str 5\nb: !tag\nc: ! x", "a: |\n  x\n   y\n\n  z\nb: >\n  one\n  two\n\n", "a: |-\n", "a: |\n x\ny: 1",
	"[1, [2, {a: b}], 'c', \"d\\n\"]", "{a: 1, b: [x, y], 'c d': \"e\", f}", "a: [x,\n  y,\n  z]\n", "a: {x: http://h:1/p, y: a:b}", "a: [", "a: [1}", "a: {b: 1]", "a: [1] x",
	"a: ]", "a: [1,,2]", "a: [,]", "a: {:}", "a: {a}", "a: [\"]\"]", "a: '[", "a: \"x\\\"y\" # c", "# only a comment\n---\n...\n", "%YAML 1.2\n---\na: 1", "a:\n  b: 1\n c: 2",
	"a: 1\n  b: 2", "- a\n  - b", "- a\nb: 1", "a: 1\n- b", "a\nb", "a: *nope", "\ta: 1", "a:\n\t- 1", "'k: q': v", "\"a\\\"b\": c", "key:value", "url: http://x#y # z",
	"a: null\nb: ~\nc: ''\n~: d\nnull: e", "? x", "a: \"\\u0041\"", "a: \"\\q\"", "a: 'it''s'", "- &a\n  - *a", "\xef\xbb\xbfa: 1\r\nb: 2\r\n",
}

func tellYAML(text string) string {
	v, err := parseYAML(text)
	if err != nil {
		return "error: " + err.Error()
	}
	return fmt.Sprintf("%#v", v)
}

func TestYAMLAnswersTheSame(t *testing.T) {
	var out bytes.Buffer
	for _, text := range goldenYAML {
		fmt.Fprintf(&out, "%q\n  %s\n", text, tellYAML(text))
	}
	deep := strings.Repeat("[", maxYAMLDepth+2) + strings.Repeat("]", maxYAMLDepth+2)
	var nested strings.Builder
	for i := range maxYAMLDepth + 2 {
		nested.WriteString(strings.Repeat(" ", i) + "a:\n")
	}
	for _, text := range []string{deep, nested.String(), "a: &x 1\nb: [" + strings.Repeat("*x,", 10) + "]", "a: &x 1\n" + strings.Repeat("- *x\n", 3),
		strings.Repeat("- *x\n", maxYAMLAliases+2), "[" + strings.Repeat("a,", maxYAMLItems+2) + "]"} {
		fmt.Fprintf(&out, "%d bytes: %.200s\n", len(text), tellYAML(text))
	}
	// Random documents of the characters that matter, from fixed seeds, kept
	// as one hash for each thousand.
	pieces := []string{"a", "b", " ", " ", " ", "\n", "\n", ":", ": ", "- ", "-", "[", "]", "{", "}", ",", "\"", "'", "\\", "#", "&x ", "*x", "!", "|", ">", "<<", "~", "\t"}
	r := rand.New(rand.NewPCG(1, 2))
	sum := sha256.New()
	errorsSeen := 0
	for i := 1; i <= 60000; i++ {
		var b strings.Builder
		if i%2 == 0 {
			b.WriteString("k: ")
		}
		for range r.IntN(24) {
			b.WriteString(pieces[r.IntN(len(pieces))])
		}
		got := tellYAML(b.String())
		if strings.HasPrefix(got, "error: ") {
			errorsSeen++
		}
		fmt.Fprintf(sum, "%q=%s\n", b.String(), got)
		if i%1000 == 0 {
			fmt.Fprintf(&out, "random %d: %x (%d errors so far)\n", i, sum.Sum(nil)[:12], errorsSeen)
		}
	}
	sameAsGolden(t, "yaml.golden", out.Bytes())
}

var goldenRepo = map[string]string{
	"docker-compose.yml": webCompose,
	".env.example":       "API_KEY=examplekey123\nMODE=slow\nDB_PORT=5433\n",
	"odd/compose.yaml": "name: ${N}\nservices:\n  b:\n    image: b\n    build: .\n    profiles: [z, a, \"\", z]\n    ports:\n      - 80\n      - \"x:y\"\n" +
		"      - target: 81\n        published: \"8100\"\n        protocol: udp\n        host_ip: 127.0.0.1\n      - target: nope\n      - \"1.2.3.4:5:6:7\"\n  a: {}\n",
	"named/compose.yml":   "name: My Stack!\nservices:\n  s:\n    image: s\n    environment: [\"A=$A\", \"B=$${B}\", \"C=${C-d}\", \"T=${TOKEN:-x}\"]\n",
	"empty/compose.yml":   "services: {}\n",
	"broken/compose.yml":  "services: [\n",
	"nothing/compose.yml": "version: '3'\n",
}

func TestDetectionAnswersTheSame(t *testing.T) {
	root := t.TempDir()
	for rel, body := range goldenRepo {
		p := filepath.Join(root, filepath.FromSlash(rel))
		must(t, os.MkdirAll(filepath.Dir(p), 0o755))
		must(t, os.WriteFile(p, []byte(body), 0o644))
	}
	var out bytes.Buffer
	for _, busy := range []func(int) bool{nil, func(p int) bool { return p%2 == 0 }} {
		composes, df := detect(root, busy)
		b, err := json.MarshalIndent(map[string]any{"composes": composes, "dockerfile": df}, "", " ")
		must(t, err)
		out.Write(bytes.ReplaceAll(b, []byte(filepath.Base(root)), []byte("ROOT")))
		out.WriteByte('\n')
	}
	for _, rel := range []string{"empty/compose.yml", "broken/compose.yml", "nothing/compose.yml", "missing.yml"} {
		cf, ok := readCompose(root, rel, nil)
		fmt.Fprintf(&out, "%s: %v %+v\n", rel, ok, cf)
	}
	sameAsGolden(t, "detection.golden", out.Bytes())
}

// told collects what a stack's requests answer and leave behind.
type told struct {
	e    *env
	out  bytes.Buffer
	read int // of the calls log
}

func (g *told) plain(s string) string {
	root := filepath.Dir(g.e.dir)
	// A refusal tells the folder redacted, where the test's random part may be.
	return strings.ReplaceAll(strings.ReplaceAll(s, root, "ROOT"), redactPath(root), "ROOT")
}

// post asks, waits for the operation that follows and writes down all of it.
func (g *told) post(name, path, body string) {
	g.e.t.Helper()
	resp, err := http.Post(g.e.srv.URL+path, "application/json", strings.NewReader(body))
	must(g.e.t, err)
	b, err := io.ReadAll(resp.Body)
	must(g.e.t, err)
	must(g.e.t, resp.Body.Close())
	var answer struct {
		Op string `json:"op"`
	}
	_ = json.Unmarshal(b, &answer) // a refusal by the mux is no JSON
	text := strings.TrimSpace(string(b))
	if answer.Op != "" {
		text = strings.ReplaceAll(text, answer.Op, "OP")
	}
	fmt.Fprintf(&g.out, "## %s\n%d %s\n", name, resp.StatusCode, g.plain(text))
	if answer.Op != "" {
		lines, ok, result := g.e.wait(answer.Op)
		// The program's own exit and its output come in no fixed order.
		fmt.Fprintf(&g.out, "ok %v %q\n%s\n", ok, g.plain(result), g.plain(strings.Join(lines, "\n")))
		g.idle()
	}
	calls := g.e.calls()
	fmt.Fprintf(&g.out, "calls %q\n", g.plain(calls[g.read:]))
	g.read = len(calls)
}

// idle waits until no operation holds a stack.
func (g *told) idle() {
	g.e.t.Helper()
	for limit := time.Now().Add(patience); time.Now().Before(limit); {
		g.e.svc.mu.Lock()
		n := len(g.e.svc.active)
		g.e.svc.mu.Unlock()
		if n == 0 {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	g.e.t.Fatal("an operation does not end")
}

func (g *told) files(names ...string) {
	for _, n := range names {
		b, err := os.ReadFile(filepath.Join(g.e.dir, n))
		if err != nil {
			fmt.Fprintf(&g.out, "file %s: none\n", n)
			continue
		}
		fmt.Fprintf(&g.out, "file %s: %q\n", n, g.plain(string(b)))
	}
}

func TestRequestsAnswerTheSame(t *testing.T) {
	e := newEnv(t)
	e.svc.opts.Now = func() time.Time { return time.Date(2026, 4, 1, 8, 0, 0, 0, time.UTC) }
	e.repo("acme-shop", goldenRepo)
	e.repo("acme-tool", map[string]string{"Dockerfile": "FROM scratch\nEXPOSE 3000/tcp nine 70000\n"})
	g := &told{e: e}
	add := "/api/stacks/add"
	for i, body := range []string{``, `[`, `{}`, `{"url":" "}`, `{"url":"` + strings.Repeat("a", 301) + `"}`, `{"url":"http://github.com/a/b"}`,
		`{"url":"https://u@github.com/a/b"}`, `{"url":"https://github.com/a/b?q"}`, `{"url":"https://github.com:1/a/b"}`, `{"url":"https://other.example/a/b"}`,
		`{"url":"https://github.com/a"}`, `{"url":"https://github.com/a/.."}`, `{"url":"https://github.com/a/b c"}`, `{"url":"https://github.com/-a/b"}`,
		`{"url":"https://github.com/a/b","ref":"-x"}`, `{"url":"https://github.com/a/b","ref":"a..b"}`, `{"url":"https://github.com/a/b","ref":"a/"}`,
		`{"url":"https://github.com/a/b","ref":"a.lock"}`, `{"url":"https://github.com/` + strings.Repeat("a", 100) + `/` + strings.Repeat("b", 101) + `"}`,
		`{"url":"https://github.com/acme/missing"}`, `{"url":"https://github.com/acme/shop.git","ref":" v1 "}`, `{"url":"https://github.com/acme/shop"}`,
		`{"url":"https://github.com/acme/tool"}`} {
		g.post(fmt.Sprintf("add %d %.80s", i, body), add, body)
	}
	must(t, os.MkdirAll(filepath.Join(e.dir, "acme-mine"), 0o755))
	g.post("add over a foreign folder", add, `{"url":"https://github.com/acme/mine"}`)
	g.files("acme-shop.stack.json", "acme-tool.stack.json")

	shop, tool := "/api/stacks/acme-shop/", "/api/stacks/acme-tool/"
	g.post("stop before a build", shop+"stop", "")
	g.post("unknown verb", shop+"explode", "")
	g.post("unknown stack", "/api/stacks/nope/stop", "")
	many := map[string]string{}
	for i := range maxVars + 1 {
		many[fmt.Sprintf("V%d", i)] = "1"
	}
	manyVars, err := json.Marshal(RunRequest{Project: "shop", Compose: "docker-compose.yml", Vars: many})
	must(t, err)
	with := func(rest string) string { return `{"project":"shop","compose":"docker-compose.yml",` + rest + `}` }
	for i, body := range []string{
		`x`, `{}`, `{"project":"Bad Name!"}`, `{"project":" Shop ","compose":"nope"}`, `{"project":"shop","compose":"../x.yml"}`, `{"project":"shop","dockerfile":true}`,
		with(`"services":["nope"]`), with(`"profiles":["nope"]`), string(manyVars), with(`"vars":{"EVIL":"1"}`), with(`"vars":{"API_KEY":"` + strings.Repeat("v", maxVarBytes+1) + `"}`),
		with(`"vars":{"MODE":"\u0000"}`), with(`"vars":{"EVIL":"1","A":"2"}`), with(`"ports":[{"service":"nope","port":"80/tcp","host":1}]`), with(`"ports":[{"service":"db","port":"5432/tcp","host":9000}]`),
		with(`"ports":[{"service":"web","port":"9/udp","host":1}]`), with(`"ports":[{"service":"web","port":"80/tcp","host":0}]`), with(`"ports":[{"service":"web","port":"80/tcp","host":70000}]`),
		with(`"services":["web"],"profiles":["debug","debug"],"vars":{"API_KEY":"","DB_PASSWORD":"s3cr3t-value","MODE":"it's \"q\" $x\ny"},"ports":[{"service":"web","port":"80/tcp","host":8081},{"service":"web","port":"90/tcp","host":9090}]`),
		with(`"vars":{"MODE":"","API_KEY":"k"},"ports":[{"service":"web","port":"80/tcp","host":8080}]`),
		`{"project":"odd","compose":"odd/compose.yaml","ports":[{"service":"b","port":"81/udp","host":9}]}`,
		`{"project":"named","compose":"named/compose.yml","vars":{"TOKEN":"abcd","A":""}}`,
	} {
		g.post(fmt.Sprintf("run %d %.120s", i, body), shop+"run", body)
		g.files("acme-shop.stack.json", "acme-shop.override.yaml", "acme-shop.generated.yaml", "acme-shop/.env", "acme-shop/named/.env")
	}
	for i, body := range []string{`{"project":"tool","dockerfile":true,"port":-1}`, `{"project":"tool","dockerfile":true,"port":70000}`, `{"project":"tool","compose":"x"}`,
		`{"project":"tool","dockerfile":true,"port":4000}`, `{"project":"tool","dockerfile":true}`} {
		g.post(fmt.Sprintf("tool run %d %s", i, body), tool+"run", body)
		g.files("acme-tool.stack.json", "acme-tool.generated.yaml")
	}
	sameAsGolden(t, "requests.golden", g.out.Bytes())
}

// streamed reads an operation's whole stream. Each step runs once what was
// read so far holds its text, so what a step adds comes in a frame of its own.
func (e *env) streamed(op string, steps ...step) (*http.Response, []byte) {
	t := e.t
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), patience)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, e.srv.URL+"/api/stacks/ops/"+op+"/stream", nil)
	must(t, err)
	resp, err := http.DefaultClient.Do(req)
	must(t, err)
	var all []byte
	buf := make([]byte, 32<<10)
	for {
		n, err := resp.Body.Read(buf)
		all = append(all, buf[:n]...)
		if len(steps) > 0 && bytes.Contains(all, []byte(steps[0].after)) && bytes.HasSuffix(all, []byte("\n\n")) {
			steps[0].do()
			steps = steps[1:]
		}
		if err == io.EOF {
			break
		}
		must(t, err)
	}
	must(t, resp.Body.Close())
	return resp, all
}

// step is what to do once a stream holds the text after.
type step struct {
	after string
	do    func()
}

func TestStreamAnswersTheSame(t *testing.T) {
	e := newEnv(t)
	var out bytes.Buffer
	id := strings.Repeat("ab", 16)
	get := func(name, op string, steps ...step) {
		resp, b := e.streamed(op, steps...)
		if len(b) > 1000 {
			b = fmt.Appendf(nil, "%d bytes %x", len(b), sha256.Sum256(b))
		}
		fmt.Fprintf(&out, "## %s\n%d %s %s\n%s\n", name, resp.StatusCode, resp.Header.Get("Content-Type"), resp.Header.Get("X-Accel-Buffering"), b)
	}
	get("unknown", id)
	get("not an id", "nope")
	o := &op{id: id, stack: "acme-shop", kind: "build", notify: make(chan struct{}), secrets: []string{"s3cr3t"}, cancel: func() {}}
	e.svc.mu.Lock()
	e.svc.ops[id] = o
	e.svc.mu.Unlock()
	o.say("one s3cr3t")
	o.say("two")
	get("live", id,
		step{"two", func() { o.say("three, later") }},
		step{"three", func() { o.finish(false, "Stopped on s3cr3t.") }})
	get("finished", id)
	for i := range maxOpLines + 5 {
		o.say(fmt.Sprint("line ", i))
	}
	get("more than are kept", id)
	sameAsGolden(t, "stream.golden", out.Bytes())
}

func BenchmarkDetect(b *testing.B) {
	root := b.TempDir()
	for rel, body := range goldenRepo {
		p := filepath.Join(root, filepath.FromSlash(rel))
		must(b, os.MkdirAll(filepath.Dir(p), 0o755))
		must(b, os.WriteFile(p, []byte(body), 0o644))
	}
	b.ReportAllocs()
	for b.Loop() {
		detect(root, nil)
	}
}

func BenchmarkParseYAML(b *testing.B) {
	var doc strings.Builder
	doc.WriteString("services:\n")
	for i := range 50 {
		fmt.Fprintf(&doc, "  s%d:\n    image: \"invented/s:%d\" # tag\n    ports: [\"%d:80\", {target: 81, published: 82}]\n    environment:\n      - A=${A:-1}\n      - B=2\n    labels: {x: y}\n", i, i, 8000+i)
	}
	text := doc.String()
	b.ReportAllocs()
	for b.Loop() {
		if _, err := parseYAML(text); err != nil {
			b.Fatal(err)
		}
	}
}
