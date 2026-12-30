package stacks

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"path"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"

	"agentmonitor/internal/redact"
)

// "Build & start": the request checked against the repository, and the files
// it writes beside the clone.

func uniq(in []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, x := range in {
		if !seen[x] {
			seen[x] = true
			out = append(out, x)
		}
	}
	return out
}

// buildPlan is a checked request to build: the stack to save and the files to
// write, all of them decided before the first is written.
type buildPlan struct {
	st                  Stack
	secrets             []string
	override, generated string
	// The .env: its text, the clone, and the compose file's folder in it.
	envText, clone, envDir string
}

// run validates a request against what the repository holds now and starts
// the build.
func (s *Service) run(st Stack, req RunRequest) (*op, error) {
	root := s.folder(st.Name)
	composes, df := detect(root, s.opts.PortBusy)
	project, err := s.projectOf(st, req, composes)
	if err != nil {
		return nil, err
	}
	st.Project = project
	st.Ran = false
	p := buildPlan{st: st}
	switch {
	case !req.Dockerfile:
		err = s.plan(&p, req, root, composes)
	case len(composes) > 0 || df == nil:
		err = bad("There is no Dockerfile-only build here.")
	default:
		err = p.dockerfile(req.Port, root, df)
	}
	if err != nil {
		return nil, err
	}
	return s.apply(p)
}

// projectOf is the project name asked for: as typed, or the one of the saved
// stack or of a compose file that the key stands for.
func (s *Service) projectOf(st Stack, req RunRequest, composes []ComposeFile) (string, error) {
	if req.ProjectKey != "" {
		told := []string{st.Project}
		for _, c := range composes {
			told = append(told, c.Project)
		}
		i := slices.IndexFunc(told, func(name string) bool { return s.key("project", name) == req.ProjectKey })
		if i < 0 || told[i] == "" {
			return "", bad("That project name is no longer there; open the options again or type one.")
		}
		return told[i], nil
	}
	project := SanitizeProject(req.Project)
	if project == "" || project != strings.ToLower(strings.TrimSpace(req.Project)) {
		return "", bad("The project name may have lower case letters, digits, dashes and underscores.")
	}
	return project, nil
}

// apply builds what was checked. Every file is written in the stack's one
// operation, so a request refused because another action runs changes nothing
// on disk.
func (s *Service) apply(p buildPlan) (*op, error) {
	st := p.st
	return s.start(st.Name, "build", upTimeout, p.secrets, func(ctx context.Context, o *op) error {
		if err := s.write(p); err != nil {
			return fileError(err)
		}
		if err := s.compose(ctx, o, st, "up", "-d", "--build"); err != nil {
			return err
		}
		st.Ran = true
		if err := s.saveStack(st); err != nil {
			return fileError(err)
		}
		return nil
	})
}

// fileError is the error of a write of our own, which may name a file: its
// path is redacted a part at a time, as a refusal's is.
func fileError(err error) error { return errors.New(redactPath(err.Error())) }

// write puts the files of a plan on disk: first the .env, whose folder is
// looked at again and may be refused, then the stack and its compose files.
func (s *Service) write(p buildPlan) error {
	if p.envText != "" {
		if err := writeEnv(p.clone, p.envDir, p.envText); err != nil {
			return err
		}
	}
	if err := s.saveStack(p.st); err != nil {
		return err
	}
	if err := s.writeOrRemove(s.overridePath(p.st.Name), p.override); err != nil {
		return err
	}
	return s.writeOrRemove(s.generatedPath(p.st.Name), p.generated)
}

// dockerfile plans the build of a repository that has only a Dockerfile,
// published on port (0: not published).
func (p *buildPlan) dockerfile(port int, root string, df *DockerfileInfo) error {
	st := &p.st
	st.Dockerfile, st.Compose, st.Services, st.Profiles = true, "", nil, nil
	st.Port, st.ContainerPort = 0, 0
	if port != 0 {
		if port < 1 || port > 65535 {
			return bad("The port must be between 1 and 65535.")
		}
		st.Port = port
		st.ContainerPort = port
		if len(df.Ports) > 0 {
			st.ContainerPort = df.Ports[0]
		}
	}
	p.generated = generatedCompose(st.Project, root, st.Port, st.ContainerPort)
	return nil
}

// plan plans the build of one compose file of the repository.
func (s *Service) plan(p *buildPlan, req RunRequest, root string, composes []ComposeFile) error {
	paths := make([]string, len(composes))
	for i, c := range composes {
		paths[i] = c.Path
	}
	var keyOf func(string) string
	if req.Keyed {
		keyOf = func(path string) string { return s.key("compose", path) }
	}
	i := named(paths, req.Compose, keyOf, redactPath)
	if i < 0 {
		return bad("That compose file is not in the repository.")
	}
	cf := &composes[i]
	st := &p.st
	st.Dockerfile, st.Compose, st.Port, st.ContainerPort = false, cf.Path, 0, 0
	in := picker{s, req.Keyed, cf.Path}
	services, err := in.chosen("service", serviceNames(cf), req.Services)
	if err != nil {
		return err
	}
	profiles, err := in.chosen("profile", cf.Profiles, req.Profiles)
	if err != nil {
		return err
	}
	st.Services, st.Profiles = services, profiles
	if err := p.env(cf, root, in, req.Vars, req.Unchanged); err != nil {
		return err
	}
	return p.ports(cf, in, req.Ports)
}

func serviceNames(cf *ComposeFile) []string {
	out := make([]string, len(cf.Services))
	for i, sv := range cf.Services {
		out[i] = sv.Name
	}
	return out
}

// chosen are the real names of the services or profiles sent, each once.
func (p picker) chosen(kind string, names, sent []string) ([]string, error) {
	var out []string
	for _, x := range sent {
		i := p.pick(kind, names, x)
		switch {
		case i >= 0:
			out = append(out, names[i])
		case p.keyed:
			return nil, bad("A chosen %s is no longer in %s; open the options again.", kind, redactPath(p.path))
		default:
			return nil, bad("There is no %s %q in %s.", kind, redact.String(x), redactPath(p.path))
		}
	}
	return uniq(out), nil
}

// given are the values sent, by the variable's place in the compose file.
func (p picker) given(cf *ComposeFile, vars map[string]string, unchanged []string) (map[int]string, error) {
	names := make([]string, len(cf.Vars))
	for i, v := range cf.Vars {
		names[i] = v.Name
	}
	given := map[int]string{}
	for _, sent := range slices.Sorted(maps.Keys(vars)) {
		i := p.pick("var", names, sent)
		switch {
		case i >= 0 && varName.MatchString(names[i]):
			given[i] = vars[sent]
		case !p.keyed:
			return nil, bad("%q is not a variable of this repository.", redact.String(sent))
		// The variable went since the form was opened. The page sends them all,
		// so one left as it was, or empty, is passed over; a value somebody set
		// is not dropped unsaid.
		case vars[sent] != "" && !slices.Contains(unchanged, sent):
			return nil, bad("A variable you changed is no longer in %s; open the options again.", redactPath(p.path))
		}
	}
	return given, nil
}

// env plans the stack's own .env: only variables the repository names.
func (p *buildPlan) env(cf *ComposeFile, root string, in picker, vars map[string]string, unchanged []string) error {
	if len(vars) > maxVars {
		return bad("Too many variables.")
	}
	given, err := in.given(cf, vars, unchanged)
	if err != nil {
		return err
	}
	dir := filepath.Join(root, filepath.FromSlash(filepath.Dir(cf.Path)))
	_, example := envExampleFor(dir)
	var b strings.Builder
	b.WriteString(envMarker + "\n")
	for _, i := range slices.Sorted(maps.Keys(given)) {
		v, k := given[i], cf.Vars[i].Name
		if len(v) > maxVarBytes || strings.ContainsRune(v, 0) {
			return bad("The value of %s is too long or not text.", redact.String(k))
		}
		v, secret, err := valueOf(cf.Vars[i], v, example[k])
		if err != nil {
			return err
		}
		if v == "" {
			continue
		}
		if secret && len(v) >= 4 {
			p.secrets = append(p.secrets, v)
		}
		b.WriteString(k + "=" + envQuote(v) + "\n")
	}
	if b.Len() <= len(envMarker)+1 {
		return nil
	}
	p.envText, p.clone, p.envDir = b.String(), root, filepath.FromSlash(path.Dir(cf.Path))
	folder, _, err := envFolder(p.clone, p.envDir)
	if err != nil {
		return err
	}
	return folder.Close()
}

// valueOf is what a variable is set to when the page sent v, and whether that
// stays out of the output. A secret left empty takes the example file's value.
// A default that was told masked stands for the repository's own.
func valueOf(known Var, v, example string) (string, bool, error) {
	if v == "" && known.Secret {
		v = example
	}
	if def := known.Default; redact.String(def) != def {
		switch {
		case v == redact.String(def):
			return def, true, nil
		case strings.Contains(v, redact.Mask):
			return "", false, bad("The value of %s still has %s in it: type the whole value.", redact.String(known.Name), redact.Mask)
		}
	}
	return v, known.Secret, nil
}

// envFolder opens the folder of a .env, which no link may lead out of the
// clone, and reports the .env in it (nil: there is none). A .env that is not a
// file of its own is refused.
func envFolder(clone, dir string) (*os.Root, os.FileInfo, error) {
	top, err := os.OpenRoot(clone)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = top.Close() }() // only read from
	folder, err := top.OpenRoot(dir)
	if err != nil {
		return nil, nil, bad("The folder of the compose file is not inside the repository.")
	}
	fi, err := folder.Lstat(".env")
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return folder, nil, nil
	case err == nil && fi.Mode().IsRegular():
		return folder, fi, nil
	case err == nil:
		err = bad("The .env beside the compose file is a link or not a file; it is not written.")
	}
	_ = folder.Close() // the refusal is the error to tell
	return nil, nil, err
}

// ports plans the override file the program writes for changed ports.
func (p *buildPlan) ports(cf *ComposeFile, in picker, wanted []PortChange) error {
	changes := map[string]map[int]int{}
	for _, pc := range wanted {
		port, err := in.editable(cf, pc)
		if err != nil {
			return err
		}
		if pc.Host < 1 || pc.Host > 65535 {
			return bad("A port must be between 1 and 65535.")
		}
		if pc.Host == port.Host {
			continue
		}
		if changes[port.Service] == nil {
			changes[port.Service] = map[int]int{}
		}
		changes[port.Service][port.Index] = pc.Host
	}
	if len(changes) == 0 {
		return nil
	}
	text, err := overrideFor(cf, changes)
	p.override = text
	return err
}

// editable is the port a change names, refused when it is not there any more or
// cannot be changed through an override.
func (p picker) editable(cf *ComposeFile, pc PortChange) (*Port, error) {
	i := p.pick("service", serviceNames(cf), pc.Service)
	switch {
	case i < 0 && p.keyed:
		return nil, bad("A service whose port was changed is no longer in %s; open the options again.", redactPath(p.path))
	case i < 0:
		return nil, bad("That port of %s cannot be changed here.", redact.String(pc.Service))
	}
	sv := &cf.Services[i]
	port := p.port(sv, pc.Port)
	switch {
	case port == nil && !p.keyed && readAlike(sv.Ports, pc.Port):
		return nil, bad("Two ports of %s in %s read alike; open the options to choose one.", redact.String(sv.Name), redactPath(p.path))
	case port == nil:
		return nil, bad("That port of %s is no longer in %s; open the options again.", redact.String(sv.Name), redactPath(p.path))
	case !port.Editable || port.Long:
		return nil, bad("That port of %s cannot be changed here.", redact.String(sv.Name))
	}
	return port, nil
}

func (s *Service) writeOrRemove(path, text string) error {
	if text == "" {
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	return os.WriteFile(path, []byte(text), 0o600)
}

// envQuote writes a value in the .env syntax compose reads: single quotes
// keep everything literal; a value with a single quote uses double quotes.
func envQuote(v string) string {
	if !strings.ContainsAny(v, "'\n\r") {
		return "'" + v + "'"
	}
	r := strings.NewReplacer(`\`, `\\`, `"`, `\"`, `$`, `\$`, "\n", `\n`, "\r", `\r`)
	return `"` + r.Replace(v) + `"`
}

// writeEnv writes the stack's .env with mode 0600, through no link: into a new
// file of its own that then takes the name. A .env that was not written by
// this program is kept under another name first.
func writeEnv(clone, dir, text string) error {
	folder, old, err := envFolder(clone, dir)
	if err != nil {
		return err
	}
	defer func() { _ = folder.Close() }() // only a handle to the folder
	path := filepath.Join(clone, dir, ".env")
	if old != nil {
		b, err := readIn(folder, ".env")
		if err != nil {
			return err
		}
		if !bytes.HasPrefix(b, []byte(envMarker)) {
			if err := os.Rename(path, path+".before-agent-monitor"); err != nil {
				return err
			}
		}
	}
	tmp := ".env." + rand.Text() + ".tmp"
	if err := writeNew(folder, tmp, text); err != nil {
		return err
	}
	// A rename replaces what has the name, and follows no link there.
	if err := os.Rename(filepath.Join(clone, dir, tmp), path); err != nil {
		_ = folder.Remove(tmp) // the Rename error is the one to tell
		return err
	}
	return nil
}

func readIn(folder *os.Root, name string) ([]byte, error) {
	f, err := folder.Open(name)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }() // only read from
	return io.ReadAll(f)
}

// writeNew makes a file that must not exist yet, readable by the owner only.
func writeNew(folder *os.Root, name, text string) error {
	f, err := folder.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	err = f.Chmod(0o600) // whatever the umask is
	if err == nil {
		_, err = f.WriteString(text)
	}
	if err = errors.Join(err, f.Close()); err != nil {
		_ = folder.Remove(name) // the write's error is the one to tell
	}
	return err
}

func yq(s string) string { return strconv.Quote(s) }

// overrideFor writes the override file that publishes changed ports.
func overrideFor(cf *ComposeFile, changes map[string]map[int]int) (string, error) {
	var b strings.Builder
	b.WriteString("# written by agent-monitor: ports changed in the Add from repository panel\nservices:\n")
	var names []string
	for n := range changes {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		for _, sv := range cf.Services {
			if sv.Name != n {
				continue
			}
			fmt.Fprintf(&b, "  %s:\n    ports: !override\n", yq(n))
			for _, p := range sv.Ports {
				if p.Long {
					return "", bad("%s uses the long ports syntax; change its port in the repository's own file.", redact.String(n))
				}
				raw := p.Raw
				if h, ok := changes[n][p.Index]; ok {
					raw = ""
					if p.IP != "" {
						raw = p.IP + ":"
					}
					raw += strconv.Itoa(h) + ":" + strconv.Itoa(p.Container)
					if p.Proto != "" {
						raw += "/" + p.Proto
					}
				}
				fmt.Fprintf(&b, "      - %s\n", yq(raw))
			}
		}
	}
	return b.String(), nil
}

// generatedCompose is the compose file of a Dockerfile-only build.
func generatedCompose(project, root string, host, container int) string {
	var b strings.Builder
	b.WriteString("# written by agent-monitor: a single service built from the repository's Dockerfile\n")
	fmt.Fprintf(&b, "name: %s\nservices:\n  app:\n    build:\n      context: %s\n    restart: unless-stopped\n", yq(project), yq(root))
	if host > 0 {
		fmt.Fprintf(&b, "    ports:\n      - %s\n", yq(strconv.Itoa(host)+":"+strconv.Itoa(container)))
	}
	return b.String()
}
