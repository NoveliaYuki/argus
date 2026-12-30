package stacks

import (
	"bufio"
	"maps"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// What is found in a cloned repository: every compose file with its
// services, ports and variables, or a Dockerfile, or nothing.

const (
	maxComposeBytes = 1 << 20
	maxComposeDepth = 4
	maxComposeFiles = 40
	maxEnvBytes     = 256 << 10
)

// Detection is what the panel shows after a clone.
type Detection struct {
	Name   string `json:"name"`
	Folder string `json:"folder"`
	URL    string `json:"url"`
	Ref    string `json:"ref,omitempty"`
	// Composes are the compose files found, the best first.
	Composes []ComposeFile `json:"composes"`
	// Dockerfile is set when there is a Dockerfile at the top and no
	// compose file: a single-service build.
	Dockerfile *DockerfileInfo `json:"dockerfile,omitempty"`
	// Stack is the saved stack when the folder was added before.
	Stack *Stack `json:"stack,omitempty"`
	// Saved is what Stack chose, by the keys below (see keys.go).
	Saved *Saved `json:"saved,omitempty"`
}

// ComposeFile is one compose file of the repository.
type ComposeFile struct {
	Path     string           `json:"path"` // relative to the repository, with slashes
	Best     bool             `json:"best,omitempty"`
	Project  string           `json:"project"` // the default project name
	Services []ComposeService `json:"services"`
	Profiles []string         `json:"profiles"`
	Vars     []Var            `json:"vars"`
	EnvFile  string           `json:"envFile,omitempty"` // the example file read for defaults
	// The keys of the file, of its project name and of its profiles in their
	// order; set in an answer only.
	Key         string   `json:"key,omitempty"`
	ProjectKey  string   `json:"projectKey,omitempty"`
	ProfileKeys []string `json:"profileKeys,omitempty"`
}

// ComposeService is one service of a compose file.
type ComposeService struct {
	Name     string   `json:"name"`
	Image    string   `json:"image,omitempty"`
	Build    bool     `json:"build,omitempty"`
	Profiles []string `json:"profiles,omitempty"`
	Ports    []Port   `json:"ports,omitempty"`
	Key      string   `json:"key,omitempty"`
}

// Port is one published port.
type Port struct {
	Service   string `json:"service"`
	Index     int    `json:"index"`
	Host      int    `json:"host"` // 0: not a plain number
	Container int    `json:"container"`
	Proto     string `json:"proto,omitempty"`
	IP        string `json:"ip,omitempty"`
	Raw       string `json:"raw"`
	Editable  bool   `json:"editable"`
	Long      bool   `json:"long,omitempty"` // the long syntax: not changed through an override
	Busy      bool   `json:"busy,omitempty"`
	Key       string `json:"key,omitempty"` // names the port in a request; set in an answer only
}

// Var is a variable a compose file refers to.
type Var struct {
	Name     string `json:"name"`
	Default  string `json:"default,omitempty"`
	Secret   bool   `json:"secret,omitempty"`
	Required bool   `json:"required,omitempty"`
	// HasDefault tells that a secret has a default which is not sent.
	HasDefault bool   `json:"hasDefault,omitempty"`
	Key        string `json:"key,omitempty"`
}

// DockerfileInfo describes a repository with only a Dockerfile.
type DockerfileInfo struct {
	Path  string `json:"path"`
	Ports []int  `json:"ports"`
}

var (
	composeStd  = regexp.MustCompile(`(?i)^(docker-)?compose\.ya?ml$`)
	composeAny  = regexp.MustCompile(`(?i)^[^/]*compose[^/]*\.ya?ml$`)
	composeBad  = regexp.MustCompile(`(?i)(^|[.-])(dev|development|test|tests|testing|prod|production|ci|local|override|example|debug|stage|staging)([.-]|$)`)
	skipDirs    = map[string]bool{".git": true, "node_modules": true, "vendor": true, ".github": true, ".venv": true, "venv": true, "__pycache__": true}
	varBrace    = regexp.MustCompile(`\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-?+])([^}]*))?\}`)
	varPlain    = regexp.MustCompile(`\$([A-Za-z_][A-Za-z0-9_]*)`)
	secretWords = regexp.MustCompile(`(?i)KEY|TOKEN|SECRET|PASSWORD|PASS`)
	envLine     = regexp.MustCompile(`^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$`)
	exposeLine  = regexp.MustCompile(`(?im)^\s*EXPOSE\s+(.+)$`)
)

// IsSecretName says which variables are shown as password fields.
func IsSecretName(name string) bool { return secretWords.MatchString(name) }

func rankOf(rel string) int {
	dir, name := filepath.Split(filepath.ToSlash(rel))
	n := strings.Count(strings.Trim(dir, "/"), "/")
	if dir != "" {
		n++
	}
	score := n * 10
	if !composeStd.MatchString(name) {
		score += 3
	}
	if composeBad.MatchString(strings.TrimSuffix(strings.TrimSuffix(name, ".yaml"), ".yml")) {
		score += 5
	}
	return score
}

// findComposeFiles lists the compose files below root, at most four levels
// deep, the best first. Links are not followed.
func findComposeFiles(root string) []string {
	var found []string
	var walk func(dir, rel string, depth int)
	walk = func(dir, rel string, depth int) {
		entries, err := os.ReadDir(dir)
		if err != nil {
			return
		}
		for _, e := range entries {
			if len(found) >= maxComposeFiles*2 {
				return
			}
			name := e.Name()
			r := name
			if rel != "" {
				r = rel + "/" + name
			}
			if e.Type()&os.ModeSymlink != 0 {
				continue
			}
			if e.IsDir() {
				if depth < maxComposeDepth && !skipDirs[name] {
					walk(filepath.Join(dir, name), r, depth+1)
				}
				continue
			}
			if !e.Type().IsRegular() {
				continue
			}
			if composeAny.MatchString(name) {
				found = append(found, r)
			}
		}
	}
	walk(root, "", 0)
	sort.SliceStable(found, func(i, j int) bool {
		ri, rj := rankOf(found[i]), rankOf(found[j])
		if ri != rj {
			return ri < rj
		}
		return found[i] < found[j]
	})
	return found
}

// readSmall reads a regular file of at most max bytes (not through a link).
func readSmall(path string, max int64) (string, bool) {
	fi, err := os.Lstat(path)
	if err != nil || !fi.Mode().IsRegular() || fi.Size() > max {
		return "", false
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return "", false
	}
	return string(b), true
}

// parseEnvFile reads KEY=value lines (comments and blanks ignored).
func parseEnvFile(text string) map[string]string {
	out := map[string]string{}
	sc := bufio.NewScanner(strings.NewReader(text))
	for sc.Scan() {
		line := sc.Text()
		if t := strings.TrimSpace(line); t == "" || strings.HasPrefix(t, "#") {
			continue
		}
		m := envLine.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		v := strings.TrimSpace(m[2])
		switch {
		case len(v) >= 2 && (v[0] == '"' || v[0] == '\'') && strings.IndexByte(v[1:], v[0]) >= 0:
			v = v[1 : 1+strings.IndexByte(v[1:], v[0])]
		default:
			if i := strings.Index(v, " #"); i >= 0 {
				v = strings.TrimSpace(v[:i])
			}
		}
		out[m[1]] = v
	}
	return out
}

// envExampleFor reads the example variables next to a compose file.
func envExampleFor(dir string) (name string, vars map[string]string) {
	for _, n := range []string{".env.example", ".env.sample", ".env.template"} {
		if text, ok := readSmall(filepath.Join(dir, n), maxEnvBytes); ok {
			return n, parseEnvFile(text)
		}
	}
	return "", nil
}

// composeVars finds the variables a compose file refers to.
func composeVars(text string, example map[string]string, hasExample bool) []Var {
	seen := map[string]*Var{}
	var order []string
	note := func(name, op, def string) {
		v := seen[name]
		if v == nil {
			v = &Var{Name: name}
			seen[name] = v
			order = append(order, name)
		}
		if strings.HasSuffix(op, "?") {
			v.Required = true
		}
		if strings.HasSuffix(op, "-") && v.Default == "" {
			v.Default = def
		}
	}
	for _, line := range strings.Split(text, "\n") {
		t := strings.TrimSpace(line)
		if strings.HasPrefix(t, "#") {
			continue
		}
		line = strings.ReplaceAll(line, "$$", "")
		for _, m := range varBrace.FindAllStringSubmatch(line, -1) {
			note(m[1], m[2], m[3])
		}
		stripped := varBrace.ReplaceAllString(line, "")
		for _, m := range varPlain.FindAllStringSubmatch(stripped, -1) {
			note(m[1], "", "")
		}
	}
	// Variables of the example file that the compose file does not name are
	// still offered: services read them through env_file.
	if hasExample {
		for k := range example {
			if _, ok := seen[k]; !ok {
				seen[k] = &Var{Name: k}
				order = append(order, k)
			}
		}
	}
	sort.Strings(order)
	out := make([]Var, 0, len(order))
	for _, n := range order {
		v := *seen[n]
		if d, ok := example[n]; ok {
			v.Default = d
		}
		v.Secret = IsSecretName(n)
		if v.Secret {
			v.HasDefault = v.Default != ""
			v.Default = ""
		}
		out = append(out, v)
	}
	return out
}

// subst resolves ${VAR}, ${VAR:-default} and $VAR with values.
func subst(s string, values map[string]string) string {
	s = varBrace.ReplaceAllStringFunc(s, func(m string) string {
		sm := varBrace.FindStringSubmatch(m)
		if v, ok := values[sm[1]]; ok && (v != "" || !strings.HasPrefix(sm[2], ":")) {
			return v
		}
		if strings.HasSuffix(sm[2], "-") {
			return sm[3]
		}
		return ""
	})
	return varPlain.ReplaceAllStringFunc(s, func(m string) string { return values[m[1:]] })
}

// parsePort reads one published port of the short syntax
// ([ip:]host:container[/proto]) after the variables are replaced.
func parsePort(raw string, values map[string]string) (p Port, ok bool) {
	p.Raw = raw
	s := subst(raw, values)
	if i := strings.LastIndexByte(s, '/'); i >= 0 {
		p.Proto = s[i+1:]
		s = s[:i]
	}
	parts := strings.Split(s, ":")
	switch len(parts) {
	case 1:
		// Only the container port: published on a random port.
		n, err := strconv.Atoi(parts[0])
		if err != nil {
			return p, false
		}
		p.Container = n
		return p, true
	case 2, 3:
	default:
		return p, false
	}
	if len(parts) == 3 {
		p.IP = parts[0]
		parts = parts[1:]
	}
	h, err1 := strconv.Atoi(parts[0])
	c, err2 := strconv.Atoi(parts[1])
	if err1 != nil || err2 != nil || h < 1 || h > 65535 {
		return p, false
	}
	p.Host, p.Container = h, c
	p.Editable = !strings.Contains(raw, "$") // a port made by a variable is changed through the variable
	return p, true
}

func portsOf(service string, v any, values map[string]string) []Port {
	var out []Port
	for i, item := range asList(v) {
		var p Port
		ok := false
		switch x := item.(type) {
		case string:
			p, ok = parsePort(x, values)
		case map[string]any:
			// The long syntax: target, published, protocol, host_ip.
			t, _ := strconv.Atoi(subst(asString(x["target"]), values))
			h, _ := strconv.Atoi(subst(asString(x["published"]), values))
			if t > 0 {
				p = Port{Container: t, Host: h, Proto: asString(x["protocol"]), IP: asString(x["host_ip"])}
				p.Raw = strconv.Itoa(h) + ":" + strconv.Itoa(t)
				p.Long = true
				ok = true
			}
		}
		p.Service, p.Index = service, i
		if !ok && p.Raw == "" {
			if s, isStr := item.(string); isStr {
				p.Raw = s
			}
		}
		out = append(out, p)
	}
	return out
}

// readCompose parses one compose file; ok is false when it is not a
// compose file (no services) or not readable.
func readCompose(root, rel string, portBusy func(int) bool) (cf ComposeFile, ok bool) {
	full := filepath.Join(root, filepath.FromSlash(rel))
	text, readable := readSmall(full, maxComposeBytes)
	if !readable {
		return cf, false
	}
	doc, err := parseYAML(text)
	top := asMap(doc)
	svcs := asMap(top["services"])
	if err != nil || len(svcs) == 0 {
		return cf, false
	}
	envName, example := envExampleFor(filepath.Dir(full))
	cf.Path = rel
	cf.EnvFile = envName
	cf.Vars = composeVars(text, example, envName != "")
	cf.Project = projectOf(asString(top["name"]), filepath.Dir(full))
	cf.Services, cf.Profiles = servicesOf(svcs, defaults(cf.Vars, example), portBusy)
	return cf, true
}

// defaults are the values the variables have before the owner chooses any.
func defaults(vars []Var, example map[string]string) map[string]string {
	values := map[string]string{}
	for _, v := range vars {
		if v.Default != "" {
			values[v.Name] = v.Default
		}
	}
	maps.Copy(values, example)
	return values
}

// projectOf is the default project name: the file's own, else its folder's.
func projectOf(name, dir string) string {
	if name != "" && !strings.Contains(name, "$") {
		if p := SanitizeProject(name); p != "" {
			return p
		}
	}
	return SanitizeProject(filepath.Base(dir))
}

// servicesOf reads the services of a compose file, by name, and the profiles
// they name.
func servicesOf(svcs map[string]any, values map[string]string, portBusy func(int) bool) (out []ComposeService, profiles []string) {
	named := map[string]bool{}
	names := make([]string, 0, len(svcs))
	for n := range svcs {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		sm := asMap(svcs[n])
		s := ComposeService{Name: n, Image: asString(sm["image"]), Build: sm["build"] != nil}
		for _, pr := range asList(sm["profiles"]) {
			if ps := asString(pr); ps != "" {
				s.Profiles = append(s.Profiles, ps)
				named[ps] = true
			}
		}
		s.Ports = portsOf(n, sm["ports"], values)
		markBusy(s.Ports, portBusy)
		out = append(out, s)
	}
	profiles = []string{}
	for p := range named {
		profiles = append(profiles, p)
	}
	sort.Strings(profiles)
	return out, profiles
}

// markBusy marks the ports of this computer that are taken.
func markBusy(ports []Port, portBusy func(int) bool) {
	for i := range ports {
		if ports[i].Host > 0 && portBusy != nil {
			ports[i].Busy = portBusy(ports[i].Host)
		}
	}
}

// readDockerfile looks for a Dockerfile at the top of the repository.
func readDockerfile(root string) *DockerfileInfo {
	text, ok := readSmall(filepath.Join(root, "Dockerfile"), maxComposeBytes)
	if !ok {
		return nil
	}
	info := &DockerfileInfo{Path: "Dockerfile", Ports: []int{}}
	for _, m := range exposeLine.FindAllStringSubmatch(text, -1) {
		for _, f := range strings.Fields(m[1]) {
			f = strings.SplitN(f, "/", 2)[0]
			if n, err := strconv.Atoi(f); err == nil && n > 0 && n < 65536 {
				info.Ports = append(info.Ports, n)
			}
		}
	}
	return info
}

// SanitizeProject makes a compose project name: lower case letters,
// digits, dashes and underscores, starting with a letter or digit.
func SanitizeProject(s string) string {
	s = strings.ToLower(s)
	var b strings.Builder
	for _, r := range s {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '-', r == '_':
			b.WriteRune(r)
		default:
			b.WriteByte('-')
		}
	}
	out := strings.Trim(b.String(), "-_")
	if len(out) > 60 {
		out = strings.Trim(out[:60], "-_")
	}
	return out
}

// detect reads a repository folder.
func detect(root string, portBusy func(int) bool) (composes []ComposeFile, df *DockerfileInfo) {
	for _, rel := range findComposeFiles(root) {
		if len(composes) >= maxComposeFiles {
			break
		}
		if cf, ok := readCompose(root, rel, portBusy); ok {
			composes = append(composes, cf)
		}
	}
	if len(composes) > 0 {
		composes[0].Best = true
		return composes, nil
	}
	return nil, readDockerfile(root)
}

// systemPortBusy says whether something already listens on the port of
// this computer.
func systemPortBusy(port int) bool {
	if port < 1 || port > 65535 {
		return false
	}
	for _, host := range []string{"127.0.0.1", "0.0.0.0"} {
		l, err := net.Listen("tcp", net.JoinHostPort(host, strconv.Itoa(port)))
		if err != nil {
			return true
		}
		_ = l.Close() // only asked whether it could listen
	}
	// Some systems let a second program bind beside a listener: a
	// connection that is answered tells it is taken.
	if c, err := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)), 300*time.Millisecond); err == nil {
		_ = c.Close() // only asked whether it is answered
		return true
	}
	return false
}
