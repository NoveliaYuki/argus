package stacks

import (
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"

	"agentmonitor/internal/redact"
)

const invented = "password=hunter2hunter2"

// fill puts a secret into every string a value can hold, so that a field added
// later cannot leave the answer as it is.
func fill(v reflect.Value) {
	switch v.Kind() {
	case reflect.String:
		v.SetString(invented)
	case reflect.Pointer:
		v.Set(reflect.New(v.Type().Elem()))
		fill(v.Elem())
	case reflect.Struct:
		for i := range v.NumField() {
			if f := v.Field(i); f.CanSet() && f.Type().PkgPath() != "time" {
				fill(f)
			}
		}
	case reflect.Slice:
		v.Set(reflect.MakeSlice(v.Type(), 1, 1))
		fill(v.Index(0))
	}
}

func TestEveryStringOfADetectionIsRedacted(t *testing.T) {
	var d Detection
	fill(reflect.ValueOf(&d).Elem())
	redactDetection(&d, func(string, ...string) string { return "key" })
	// The program's own handles.
	d.Name, d.Stack.Name, d.Stack.Op, d.Stack.ProjectKey = "", "", "", ""
	if got := mustJSON(d); strings.Contains(got, "hunter2") {
		t.Errorf("a string left as it was: %s", got)
	}
}

const urlCompose = `services:
  web:
    image: invented/web
    environment:
      - DATABASE_URL=${DATABASE_URL}
      - CACHE_URL=${CACHE_URL:-redis://app:invented-cache-pw@cache/0}
`

// A default with a password in it is told masked; sent back untouched, the
// repository's own value is written, and a value edited around the mask is
// refused.
func TestARedactedDefaultComesBackWhole(t *testing.T) {
	const database, cache = "postgres://app:invented-db-pw@db/shop", "redis://app:invented-cache-pw@cache/0"
	e := newEnv(t)
	e.repo("acme-shop", map[string]string{"compose.yaml": urlCompose, ".env.example": "DATABASE_URL=" + database + "\n"})
	name := e.add("https://github.com/acme/shop")
	var d Detection
	if code := e.get("/api/stacks/"+name+"/detect", &d); code != 200 {
		t.Fatal(code)
	}
	if got := mustJSON(d); strings.Contains(got, "invented-db-pw") || strings.Contains(got, "invented-cache-pw") {
		t.Fatalf("a password in the answer: %s", got)
	}
	told := map[string]string{}
	for _, v := range d.Composes[0].Vars {
		told[v.Name] = v.Default
	}
	edited := map[string]string{"DATABASE_URL": strings.Replace(told["DATABASE_URL"], "@db/", "@other/", 1)}
	if !strings.Contains(edited["DATABASE_URL"], redact.Mask) {
		t.Fatalf("told: %v", told)
	}
	e.refused("/api/stacks/"+name+"/run", mustJSON(RunRequest{Project: "shop", Compose: "compose.yaml", Vars: edited}))
	code, out := e.post("/api/stacks/"+name+"/run", RunRequest{Project: "shop", Compose: "compose.yaml", Vars: told})
	if code != 200 {
		t.Fatalf("run: %d %v", code, out)
	}
	lines, ok, text := e.wait(out["op"].(string))
	if !ok || strings.Contains(strings.Join(lines, "\n"), "invented-db-pw") {
		t.Fatalf("build: %v %s %v", ok, text, lines)
	}
	env, err := os.ReadFile(filepath.Join(e.dir, name, ".env"))
	must(t, err)
	for _, w := range []string{"DATABASE_URL='" + database + "'", "CACHE_URL='" + cache + "'"} {
		if !strings.Contains(string(env), w) {
			t.Errorf(".env lacks %s:\n%s", w, env)
		}
	}
}

// Names that look random are told masked and still name their things.
func TestARedactedNameStillNamesItsThing(t *testing.T) {
	const folder = "550e8400-e29b-41d4-a716-446655440000"
	e := newEnv(t)
	e.repo("acme-shop", map[string]string{folder + "/compose.yaml": linkCompose})
	name := e.add("https://github.com/acme/shop")
	var d Detection
	e.get("/api/stacks/"+name+"/detect", &d)
	told := d.Composes[0].Path
	if strings.Contains(told, folder) {
		t.Fatalf("told %q", told)
	}
	code, out := runMode(e, name, told)
	if code != 200 {
		t.Fatalf("run: %d %v", code, out)
	}
	e.wait(out["op"].(string))
	if st, _ := e.svc.loadStack(name); st.Compose != folder+"/compose.yaml" {
		t.Errorf("saved %q", st.Compose)
	}
}

// Taken whole, a long path with digits in it reads as one random string.
func TestAnOrdinaryPathStaysReadable(t *testing.T) {
	const folder = "/var/folders/0a/11b_qwer2tyu345i067o8p90a0000sd/T/run4821-a9bcd2/stacks/acme-shop"
	d := Detection{Folder: folder, Composes: []ComposeFile{{Path: "deploy2/env-v3/k8s/stage1/r2d2x9/compose.yaml"}}}
	noKeys := func(string, ...string) string { return "" }
	keyDetection(&d, noKeys)
	want := mustJSON(d)
	redactDetection(&d, noKeys)
	if got := mustJSON(d); got != want {
		t.Errorf("told %s", got)
	}
}

// Two files told alike cannot be chosen between, so neither is built.
func TestPathsToldAlikeAreNotGuessed(t *testing.T) {
	e := newEnv(t)
	e.repo("acme-shop", map[string]string{
		"550e8400-e29b-41d4-a716-446655440000/compose.yaml": linkCompose,
		"550e8400-e29b-41d4-a716-446655440001/compose.yaml": linkCompose,
	})
	name := e.add("https://github.com/acme/shop")
	var d Detection
	e.get("/api/stacks/"+name+"/detect", &d)
	if len(d.Composes) != 2 || d.Composes[0].Path != d.Composes[1].Path {
		t.Fatalf("told %s", mustJSON(d.Composes))
	}
	e.refused("/api/stacks/"+name+"/run", mustJSON(RunRequest{Project: "shop", Compose: d.Composes[1].Path}))
}

// The list of stacks and the refusals tell no more than the detection does.
func TestTheListAndRefusalsAreRedacted(t *testing.T) {
	const folder, secret = "550e8400-e29b-41d4-a716-446655440000", "invented-db-pw"
	e := newEnv(t)
	e.repo("acme-shop", map[string]string{folder + "/compose.yaml": linkCompose})
	name := e.add("https://github.com/acme/shop")
	st, _ := e.svc.loadStack(name)
	st.Compose, st.Project = folder+"/compose.yaml", folder
	st.Services, st.Profiles = []string{"password=" + secret}, []string{"token=" + secret}
	st.URL, st.Ref = "https://app:"+secret+"@example.invalid/x", folder
	must(t, e.svc.saveStack(st))
	var list struct{ Stacks []Stack }
	if code := e.get("/api/stacks", &list); code != 200 || len(list.Stacks) != 1 {
		t.Fatal(code, list)
	}
	if got := mustJSON(list.Stacks); strings.Contains(got, folder) || strings.Contains(got, secret) {
		t.Errorf("told %s", got)
	}
	if list.Stacks[0].Name != name {
		t.Errorf("the stack's own name: %q", list.Stacks[0].Name)
	}
	if kept, _ := e.svc.loadStack(name); kept.Project != folder {
		t.Errorf("the saved stack was changed: %q", kept.Project)
	}
}

// A service with an editable port, one made by a variable and a second one for
// the same port in the container, and a service with a short and a long port.
const refusingCompose = "services:\n" +
	"  " + firstService + ":\n    image: invented/web\n    ports: [\"8081:80\", \"${P:-8082}:81\", \"8083:80\"]\n" +
	"  " + secondService + ":\n    image: invented/web\n    ports:\n      - \"8090:90\"\n      - target: 91\n        published: \"8091\"\n" +
	"    environment:\n      - A=${" + firstVar + "}\n      - B=${" + secondVar + ":-password=invented-db-pw}\n"

var aKey = regexp.MustCompile(`\b[0-9a-f]{16}\b`)

// Every refusal that names something of the repository or of this computer
// tells it redacted, and none shows a key.
func TestEveryRefusalIsRedacted(t *testing.T) {
	e := newEnv(t)
	// A stacks folder whose own path holds a name that reads as random.
	e.dir = filepath.Join(filepath.Dir(e.dir), alikeFolder, "stacks")
	e.svc.opts.Dir = e.dir
	e.repo("acme-shop", map[string]string{alikeFolder + "/compose.yaml": refusingCompose})
	name := e.add("https://github.com/acme/shop")
	var d Detection
	if code := e.get("/api/stacks/"+name+"/detect", &d); code != 200 {
		t.Fatal(code)
	}
	c := d.Composes[0]
	first, second := c.Services[0], c.Services[1]
	vars := map[string]string{}
	for _, v := range c.Vars {
		switch {
		case v.Key == e.svc.key("var", alikeFolder+"/compose.yaml", firstVar):
			vars[firstVar] = v.Key
		case v.Key == e.svc.key("var", alikeFolder+"/compose.yaml", secondVar):
			vars[secondVar] = v.Key
		}
	}
	gone := e.svc.key("service", "compose.yaml", "gone")
	keyed := func(r RunRequest) RunRequest {
		r.Project, r.Keyed, r.Compose = "shop", true, c.Key
		return r
	}
	named := func(r RunRequest) RunRequest {
		r.Project, r.Compose = "shop", alikeFolder+"/compose.yaml"
		return r
	}
	port := func(service, port string) RunRequest {
		return keyed(RunRequest{Ports: []PortChange{{Service: service, Port: port, Host: 9090}}})
	}
	run := "/api/stacks/" + name + "/run"
	refused := func(what, path string, body any, code int, says string) {
		t.Helper()
		before := e.calls()
		got, out := e.post(path, body)
		text, _ := out["error"].(string)
		if got != code || !strings.Contains(text, says) || !strings.Contains(text, redact.Mask) || e.calls() != before {
			t.Errorf("%s: %d %q, want %d with %q and %s", what, got, text, code, says, redact.Mask)
		}
		for _, real := range []string{alikeFolder, firstService, secondService, firstVar, secondVar, "invented-db-pw"} {
			if strings.Contains(text, real) {
				t.Errorf("%s shows %s: %q", what, real, text)
			}
		}
		if aKey.MatchString(text) {
			t.Errorf("%s shows a key: %q", what, text)
		}
	}
	refused("a chosen service that went", run, keyed(RunRequest{Services: []string{gone}}), 400, "A chosen service is no longer in ")
	refused("a chosen profile that went", run, keyed(RunRequest{Profiles: []string{gone}}), 400, "A chosen profile is no longer in ")
	refused("an unknown service by name", run, named(RunRequest{Services: []string{secondVar}}), 400, "There is no service ")
	refused("an unknown variable by name", run, named(RunRequest{Vars: map[string]string{alikeFolder: "x"}}), 400, "is not a variable of this repository.")
	refused("a changed variable that went", run, keyed(RunRequest{Vars: map[string]string{gone: "x"}}), 400, "A variable you changed is no longer in ")
	refused("a value too long", run, keyed(RunRequest{Vars: map[string]string{vars[firstVar]: strings.Repeat("v", maxVarBytes+1)}}), 400, "is too long or not text.")
	refused("a value with the mark in it", run, keyed(RunRequest{Vars: map[string]string{vars[secondVar]: "password=" + redact.Mask + "x"}}), 400, "type the whole value.")
	refused("a port of a service that went", run, port(gone, first.Ports[0].Key), 400, "A service whose port was changed is no longer in ")
	refused("a port of an unknown service by name", run, named(RunRequest{Ports: []PortChange{{Service: secondVar, Port: "80/tcp", Host: 9090}}}), 400, "cannot be changed here.")
	refused("a port that went", run, port(first.Key, gone), 400, "That port of [redacted] is no longer in ")
	refused("a port name that two ports share", run, named(RunRequest{Ports: []PortChange{{Service: firstService, Port: "80/tcp", Host: 9090}}}), 400,
		"Two ports of [redacted] in [redacted]/compose.yaml read alike; open the options to choose one.")
	refused("a port made by a variable", run, port(first.Key, first.Ports[1].Key), 400, "cannot be changed here.")
	refused("a port beside a long one", run, port(second.Key, second.Ports[0].Key), 400, "uses the long ports syntax")

	must(t, os.MkdirAll(filepath.Join(e.dir, "acme-mine"), 0o755))
	refused("a folder of somebody else", "/api/stacks/add", addRequest{URL: "https://github.com/acme/mine"}, 409, "was not made by this program")

	file := filepath.Join(filepath.Dir(e.dir), "a-file")
	must(t, os.WriteFile(file, nil, 0o600))
	e.svc.opts.Dir = filepath.Join(file, alikeFolder)
	refused("a stacks folder that cannot be made", "/api/stacks/add", addRequest{URL: "https://github.com/acme/other"}, 500, "Cannot make the folder ")
	e.svc.opts.Dir = e.dir

	// The clone goes while the request is read: the system's own error names it.
	e.svc.opts.PortBusy = func(int) bool {
		_ = os.Rename(filepath.Join(e.dir, name), filepath.Join(e.dir, "moved")) // once
		return false
	}
	refused("a clone that went", run, named(RunRequest{Vars: map[string]string{firstVar: "x"}}), 409, "no such file or directory")
}

// buryFolder moves the stacks folder below ordinary words around a name that
// reads as random, and returns that name: taken whole, the path does not read
// so, and only the redaction of each part hides the name.
func (e *env) buryFolder() string {
	const random = "Kx7Qm2Vb9Tn4Rp8Ws3Zd6Lf1"
	words := strings.Repeat("an-invented-folder-of-plain-words-", 4)
	e.dir = filepath.Join(filepath.Dir(e.dir), words, random, words)
	e.svc.opts.Dir = e.dir
	return random
}

// A file the build cannot write ends it, and the folder in the message is
// redacted a part at a time, as a refusal's is.
func TestAWriteThatFailsTellsTheFolderRedacted(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root writes into any folder")
	}
	e := newEnv(t)
	random := e.buryFolder()
	e.repo("acme-shop", map[string]string{"compose.yaml": linkCompose})
	name := e.add("https://github.com/acme/shop")
	must(t, os.Chmod(e.dir, 0o500))
	t.Cleanup(func() { _ = os.Chmod(e.dir, 0o700) })
	code, out := e.post("/api/stacks/"+name+"/run", RunRequest{Project: "shop", Compose: "compose.yaml"})
	if code != 200 {
		t.Fatal(code, out)
	}
	_, ok, text := e.wait(out["op"].(string))
	if ok || !strings.Contains(text, "permission denied") || !strings.Contains(text, redact.Mask) || strings.Contains(text, random) {
		t.Errorf("done %v: %q", ok, text)
	}
}

// A clone whose stack cannot be saved names the file as redacted as that.
func TestACloneThatCannotBeSavedTellsTheFolderRedacted(t *testing.T) {
	e := newEnv(t)
	random := e.buryFolder()
	e.repo("acme-shop", map[string]string{"compose.yaml": linkCompose})
	// A folder in the place of the file that the stack is written to first.
	must(t, os.MkdirAll(e.svc.metaPath("acme-shop")+".tmp", 0o700))
	code, out := e.post("/api/stacks/add", addRequest{URL: "https://github.com/acme/shop"})
	if code != 200 {
		t.Fatal(code, out)
	}
	_, ok, text := e.wait(out["op"].(string))
	if ok || !strings.Contains(text, "is a directory") || !strings.Contains(text, redact.Mask) || strings.Contains(text, random) {
		t.Errorf("done %v: %q", ok, text)
	}
}

// A clone that cannot be removed names what stayed as redacted as that.
func TestARemovalThatFailsTellsTheFolderRedacted(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root removes from any folder")
	}
	e := newEnv(t)
	random := e.buryFolder()
	e.repo("acme-shop", map[string]string{"kept/a-file": "invented"})
	name := e.add("https://github.com/acme/shop")
	kept := filepath.Join(e.dir, name, "kept")
	must(t, os.Chmod(kept, 0o500))
	t.Cleanup(func() { _ = os.Chmod(kept, 0o700) })
	code, out := e.post("/api/stacks/"+name+"/remove", verbRequest{RemoveFolder: true})
	if code != 200 {
		t.Fatal(code, out)
	}
	_, ok, text := e.wait(out["op"].(string))
	if ok || !strings.Contains(text, "permission denied") || !strings.Contains(text, redact.Mask) || strings.Contains(text, random) {
		t.Errorf("done %v: %q", ok, text)
	}
}
