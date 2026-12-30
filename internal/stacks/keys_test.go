package stacks

import (
	"bytes"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"agentmonitor/internal/redact"
)

// Invented names that read as random strings.
const (
	alikeFolder   = "550e8400-e29b-41d4-a716-446655440000"
	firstService  = "550e8400-e29b-41d4-a716-446655440001"
	secondService = "550e8400-e29b-41d4-a716-446655440002"
	firstVar      = "Zq9Xk2Lm7Pv4Rt8Wy3Nb6Hc1Jd5Fg0Sa"
	secondVar     = "Mn4Bv7Cx1Za8Sd3Fg6Hj9Kl2Qw5Er0Ty"
)

const alikeCompose = "services:\n" +
	"  " + firstService + ":\n    image: invented/web\n    ports: [\"8081:80\"]\n    profiles: [" + firstService + "]\n" +
	"  " + secondService + ":\n    image: invented/web\n    ports: [\"8082:80\"]\n    profiles: [" + secondService + "]\n" +
	"    environment:\n      - A=${" + firstVar + "}\n      - B=${" + secondVar + "}\n"

// alike adds a repository whose folder, services, profiles, variables and
// project name read alike, and returns what the answer tells of it.
func alike(t *testing.T) (*env, string, Detection) {
	t.Helper()
	e := newEnv(t)
	e.repo("acme-shop", map[string]string{alikeFolder + "/compose.yaml": alikeCompose})
	name := e.add("https://github.com/acme/shop")
	var d Detection
	if code := e.get("/api/stacks/"+name+"/detect", &d); code != 200 {
		t.Fatal(code)
	}
	c := d.Composes[0]
	if c.Services[0].Name != c.Services[1].Name || c.Vars[0].Name != c.Vars[1].Name || c.Profiles[0] != c.Profiles[1] {
		t.Fatalf("they do not read alike: %s", mustJSON(c))
	}
	for _, real := range []string{alikeFolder, firstService, secondService, firstVar, secondVar} {
		if strings.Contains(mustJSON(d), real) {
			t.Fatalf("%s is told: %s", real, mustJSON(d))
		}
	}
	return e, name, d
}

func TestKeysNameThingsThatReadAlike(t *testing.T) {
	e, name, d := alike(t)
	c := d.Composes[0]
	// The answer's order is the file's by name: Mn4 comes before Zq9.
	req := RunRequest{Keyed: true, ProjectKey: c.ProjectKey, Compose: c.Key, Services: []string{c.Services[1].Key},
		Profiles: []string{c.ProfileKeys[1]}, Vars: map[string]string{c.Vars[0].Key: "of-second", c.Vars[1].Key: "of-first"},
		Ports: []PortChange{{Service: c.Services[1].Key, Port: c.Services[1].Ports[0].Key, Host: 9090}}}
	code, out := e.post("/api/stacks/"+name+"/run", req)
	if code != 200 {
		t.Fatalf("run: %d %v", code, out)
	}
	e.wait(out["op"].(string))
	st, _ := e.svc.loadStack(name)
	if st.Compose != alikeFolder+"/compose.yaml" || st.Project != alikeFolder ||
		!slices.Equal(st.Services, []string{secondService}) || !slices.Equal(st.Profiles, []string{secondService}) {
		t.Errorf("saved %s", mustJSON(st))
	}
	dotEnv, err := os.ReadFile(filepath.Join(e.dir, name, alikeFolder, ".env"))
	must(t, err)
	for _, w := range []string{secondVar + "='of-second'", firstVar + "='of-first'"} {
		if !strings.Contains(string(dotEnv), w) {
			t.Errorf(".env lacks %s:\n%s", w, dotEnv)
		}
	}
	override, err := os.ReadFile(e.svc.overridePath(name))
	must(t, err)
	if !strings.Contains(string(override), "\""+secondService+"\":\n    ports: !override\n      - \"9090:80\"") || strings.Contains(string(override), firstService) {
		t.Errorf("override:\n%s", override)
	}
	// Read again, by a program started anew: the same keys, and the saved choice
	// by them.
	var again Detection
	e.get("/api/stacks/"+name+"/detect", &again)
	restarted := New(Options{Dir: e.dir})
	if got := restarted.key("service", st.Compose, secondService); got != c.Services[1].Key {
		t.Errorf("another key after a restart: %s", got)
	}
	want := Saved{Compose: c.Key, Project: c.ProjectKey, Services: []string{c.Services[1].Key}, Profiles: []string{c.ProfileKeys[1]}}
	if again.Saved == nil || mustJSON(*again.Saved) != mustJSON(want) {
		t.Errorf("saved keys %s, want %s", mustJSON(again.Saved), mustJSON(want))
	}
}

func TestNamesThatReadAlikeAreNotGuessed(t *testing.T) {
	e, name, d := alike(t)
	c := d.Composes[0]
	told := c.Services[0].Name
	for what, req := range map[string]RunRequest{
		"a service":            {Project: "shop", Compose: c.Path, Services: []string{told}},
		"a profile":            {Project: "shop", Compose: c.Path, Profiles: []string{c.Profiles[0]}},
		"a variable":           {Project: "shop", Compose: c.Path, Vars: map[string]string{c.Vars[0].Name: "x"}},
		"a port":               {Project: "shop", Compose: c.Path, Ports: []PortChange{{Service: told, Port: "80/tcp", Host: 9090}}},
		"a name as a key":      {Project: "shop", Compose: c.Key, Keyed: true, Services: []string{secondService}},
		"an unknown file key":  {Project: "shop", Compose: "nope", Keyed: true},
		"an unknown port key":  {Project: "shop", Compose: c.Key, Keyed: true, Ports: []PortChange{{Service: "nope", Host: 9090}}},
		"an unknown variable":  {Project: "shop", Compose: c.Key, Keyed: true, Vars: map[string]string{"nope": "x"}},
		"an unknown project":   {ProjectKey: "nope", Compose: c.Key, Keyed: true},
		"the redacted project": {Project: c.Project, Compose: c.Key, Keyed: true},
	} {
		before := e.calls()
		if code, out := e.post("/api/stacks/"+name+"/run", req); code != 400 || e.calls() != before {
			t.Errorf("%s: %d %v", what, code, out)
		}
	}
	// A real name is taken as it is.
	code, out := e.post("/api/stacks/"+name+"/run", RunRequest{Project: "shop", Compose: alikeFolder + "/compose.yaml", Services: []string{firstService}})
	if code != 200 {
		t.Fatalf("run by name: %d %v", code, out)
	}
	e.wait(out["op"].(string))
}

// A port is named by what it is: after the file changed under an open form, a
// change lands on the same port or is refused.
func TestAPortKeepsItsNameWhenItsPlaceChanges(t *testing.T) {
	const before = "services:\n  web:\n    image: invented/web\n    ports: [\"8081:80\", \"8443:443\"]\n"
	e := newEnv(t)
	e.repo("acme-shop", map[string]string{"compose.yaml": before})
	name := e.add("https://github.com/acme/shop")
	var d Detection
	e.get("/api/stacks/"+name+"/detect", &d)
	c := d.Composes[0]
	web := c.Services[0]
	change := func(port Port) RunRequest {
		return RunRequest{Project: "shop", Compose: c.Key, Keyed: true,
			Ports: []PortChange{{Service: web.Key, Port: port.Key, Host: 9090}}}
	}
	file := filepath.Join(e.dir, name, "compose.yaml")

	// The other way round, "tcp" now written out.
	must(t, os.WriteFile(file, []byte(strings.Replace(before, `"8081:80", "8443:443"`, `"8443:443", "8081:80/tcp"`, 1)), 0o644))
	code, out := e.post("/api/stacks/"+name+"/run", change(web.Ports[0]))
	if code != 200 {
		t.Fatalf("run: %d %v", code, out)
	}
	e.wait(out["op"].(string))
	override, err := os.ReadFile(e.svc.overridePath(name))
	must(t, err)
	if !strings.Contains(string(override), "- \"8443:443\"\n      - \"9090:80/tcp\"") {
		t.Errorf("override:\n%s", override)
	}

	// Gone, with another port in its place.
	must(t, os.WriteFile(file, []byte(strings.Replace(before, "8081:80", "8081:8000", 1)), 0o644))
	code, out = e.post("/api/stacks/"+name+"/run", change(web.Ports[0]))
	if want := "That port of web is no longer in compose.yaml; open the options again."; code != 400 || out["error"] != want {
		t.Errorf("a port that has gone: %d %v", code, out)
	}
}

// Ports that share the port in the container and the protocol are told apart by
// how they are written, never by their order.
func TestPortsOfOneContainerPort(t *testing.T) {
	two := []Port{
		{Container: 80, Raw: "8081:80"}, {Container: 80, Proto: "tcp", Raw: "8082:80/tcp"},
		{Container: 80, Proto: "udp", Raw: "8081:80/udp"}, {Container: 80, Raw: "8081:80"},
	}
	want := []string{"80/tcp 8081:80", "80/tcp 8082:80/tcp", "80/udp", "80/tcp 8081:80 #2"}
	if got := portNames(two); !slices.Equal(got, want) {
		t.Errorf("names %q", got)
	}
}

// A request by name that two ports answer to is told so, not that the port went.
func TestAPortNameThatTwoPortsShare(t *testing.T) {
	e := newEnv(t)
	e.repo("acme-shop", map[string]string{"compose.yaml": "services:\n  web:\n    image: invented/web\n    ports: [\"8081:80\", \"8082:80\"]\n"})
	name := e.add("https://github.com/acme/shop")
	code, out := e.post("/api/stacks/"+name+"/run", RunRequest{Project: "shop", Compose: "compose.yaml",
		Ports: []PortChange{{Service: "web", Port: "80/tcp", Host: 9090}}})
	if want := "Two ports of web in compose.yaml read alike; open the options to choose one."; code != 400 || out["error"] != want {
		t.Errorf("a shared name: %d %v", code, out)
	}
}

// Two ports whose names differ only in what is redacted are told as one name: a
// request by it is told that they read alike.
func TestARedactedPortNameThatTwoPortsShare(t *testing.T) {
	e := newEnv(t)
	e.repo("acme-shop", map[string]string{"compose.yaml": "services:\n  web:\n    image: invented/web\n    ports: [\"${TOKEN:-8081}:80\", \"${TOKEN:-8082}:80\"]\n"})
	name := e.add("https://github.com/acme/shop")
	var d Detection
	e.get("/api/stacks/"+name+"/detect", &d)
	ports := d.Composes[0].Services[0].Ports
	if ports[0].Raw != ports[1].Raw || !strings.Contains(ports[0].Raw, redact.Mask) {
		t.Fatalf("they do not read alike: %s", mustJSON(ports))
	}
	code, out := e.post("/api/stacks/"+name+"/run", RunRequest{Project: "shop", Compose: "compose.yaml",
		Ports: []PortChange{{Service: "web", Port: "80/tcp " + ports[0].Raw, Host: 9090}}})
	if want := "Two ports of web in compose.yaml read alike; open the options to choose one."; code != 400 || out["error"] != want {
		t.Errorf("a shared redacted name: %d %v", code, out)
	}
}

// The page sends every variable of the form. One that the repository has lost
// since is passed over while nobody changed it, and refused when somebody did.
func TestAVariableThatWentSinceTheFormWasOpened(t *testing.T) {
	const before = "services:\n  web:\n    image: invented/web\n    environment:\n      - A=${GONE:-old}\n      - B=${KEPT:-b}\n      - C=${GONE_TOKEN}\n"
	e := newEnv(t)
	e.repo("acme-shop", map[string]string{"compose.yaml": before})
	name := e.add("https://github.com/acme/shop")
	var d Detection
	e.get("/api/stacks/"+name+"/detect", &d)
	c := d.Composes[0]
	key := map[string]string{}
	for _, v := range c.Vars {
		key[v.Name] = v.Key
	}
	must(t, os.WriteFile(filepath.Join(e.dir, name, "compose.yaml"), []byte("services:\n  web:\n    image: invented/web\n    environment:\n      - B=${KEPT:-b}\n"), 0o644))
	req := RunRequest{Project: "shop", Compose: c.Key, Keyed: true,
		Vars:      map[string]string{key["GONE"]: "mine", key["KEPT"]: "b", key["GONE_TOKEN"]: ""},
		Unchanged: []string{key["KEPT"], key["GONE_TOKEN"]}}
	code, out := e.post("/api/stacks/"+name+"/run", req)
	if want := "A variable you changed is no longer in compose.yaml; open the options again."; code != 400 || out["error"] != want {
		t.Errorf("a changed variable that has gone: %d %v", code, out)
	}
	req.Vars[key["GONE"]], req.Unchanged = "old", append(req.Unchanged, key["GONE"])
	code, out = e.post("/api/stacks/"+name+"/run", req)
	if code != 200 {
		t.Fatalf("unchanged variables that have gone: %d %v", code, out)
	}
	e.wait(out["op"].(string))
	dotEnv, err := os.ReadFile(filepath.Join(e.dir, name, ".env"))
	must(t, err)
	if got, want := string(dotEnv), envMarker+"\nKEPT='b'\n"; got != want {
		t.Errorf(".env: %q", got)
	}
}

// Two projects whose names are redacted read alike in the list; the key beside
// them, the one the containers take too, tells them apart.
func TestProjectsThatReadAlikeHaveKeysOfTheirOwn(t *testing.T) {
	e := newEnv(t)
	e.repo("acme-shop", map[string]string{"compose.yaml": linkCompose})
	e.repo("acme-tool", map[string]string{"compose.yaml": linkCompose})
	names := []string{e.add("https://github.com/acme/shop"), e.add("https://github.com/acme/tool")}
	for i, project := range []string{firstService, secondService} {
		st, _ := e.svc.loadStack(names[i])
		st.Project = project
		must(t, e.svc.saveStack(st))
	}
	var list struct{ Stacks []Stack }
	e.get("/api/stacks", &list)
	a, b := list.Stacks[0], list.Stacks[1]
	if a.Project != b.Project || a.ProjectKey == b.ProjectKey ||
		a.ProjectKey != e.svc.ProjectKey(firstService) || b.ProjectKey != e.svc.ProjectKey(secondService) {
		t.Errorf("told %s", mustJSON(list.Stacks))
	}
	if key := e.svc.ProjectKey("shop"); key != "" {
		t.Errorf("a name told as it is has a key: %q", key)
	}
}

// The list of containers asks for keys with the feature off too, and the page
// keeps them: they are the same after a restart.
func TestProjectKeysLastWithTheFeatureOff(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "stacks")
	first := New(Options{Dir: dir})
	if first.ProjectKey("shop") != "" {
		t.Error("a name told as it is has a key")
	}
	if _, err := os.Lstat(dir); !os.IsNotExist(err) {
		t.Errorf("a folder was made before any key: %v", err)
	}
	cut := strings.Repeat("shop-", 20)
	for _, name := range []string{firstService, secondService, cut} {
		if was, is := first.ProjectKey(name), New(Options{Dir: dir}).ProjectKey(name); was == "" || was != is {
			t.Errorf("%s: %q, after a restart %q", name, was, is)
		}
	}
	if first.ProjectKey(firstService) == first.ProjectKey(secondService) {
		t.Error("one key for two names")
	}
}

// The secret tells the keys' names to whoever guesses them: only its owner reads
// it.
func TestTheKeySecretIsOnlyItsOwnersToRead(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("no such mode on Windows")
	}
	dir := filepath.Join(t.TempDir(), "stacks")
	New(Options{Dir: dir}).ProjectKey(firstService)
	info, err := os.Stat(filepath.Join(dir, ".key-salt"))
	must(t, err)
	if mode := info.Mode().Perm(); mode != 0o600 {
		t.Errorf("mode %o", mode)
	}
}

// Where the secret cannot be written there are keys all the same, for as long as
// the program runs, and the log says so once.
func TestKeysWithoutAFolderToWriteIn(t *testing.T) {
	if runtime.GOOS == "windows" || os.Getuid() == 0 {
		t.Skip("any folder can be written into")
	}
	dir := t.TempDir()
	must(t, os.Chmod(dir, 0o500))
	t.Cleanup(func() { _ = os.Chmod(dir, 0o700) })
	var said bytes.Buffer
	s := New(Options{Dir: dir, Log: log.New(&said, "", 0)})
	first, second := s.ProjectKey(firstService), s.ProjectKey(secondService)
	if first == "" || second == "" || first == second || s.ProjectKey(firstService) != first {
		t.Errorf("keys %q and %q", first, second)
	}
	if n := strings.Count(said.String(), "keys last until the program ends"); n != 1 {
		t.Errorf("said %d times: %q", n, said.String())
	}
	left, err := os.ReadDir(dir)
	must(t, err)
	if len(left) != 0 {
		t.Errorf("written: %v", left)
	}
}
