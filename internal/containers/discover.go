package containers

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"sort"
	"strings"
)

// Runtime names shown to the user.
const (
	RuntimeDockerDesktop = "Docker Desktop"
	RuntimeOrbStack      = "OrbStack"
	RuntimeColima        = "Colima"
	RuntimePodman        = "Podman"
	RuntimeDocker        = "Docker"
	RuntimeUnknown       = "Container runtime"
)

// Env is what discovery may look at. Tests replace every part, so they never
// see the real computer's sockets or programs.
type Env struct {
	GOOS     string
	Home     string
	TempDir  string
	Getenv   func(string) string
	Stat     func(string) (fs.FileInfo, error)
	Readlink func(string) (string, error)
	Glob     func(string) ([]string, error)
}

// SystemEnv returns the real environment of this computer.
func SystemEnv() Env {
	home, _ := os.UserHomeDir()
	return Env{
		GOOS:     runtime.GOOS,
		Home:     home,
		TempDir:  os.TempDir(),
		Getenv:   os.Getenv,
		Stat:     os.Stat,
		Readlink: os.Readlink,
		Glob:     filepath.Glob,
	}
}

func (e Env) getenv(k string) string {
	if e.Getenv == nil {
		return ""
	}
	return e.Getenv(k)
}

func (e Env) exists(p string) bool {
	if e.Stat == nil || p == "" {
		return false
	}
	_, err := e.Stat(p)
	return err == nil
}

func (e Env) home(rel ...string) string {
	if e.Home == "" {
		return ""
	}
	return filepath.Join(append([]string{e.Home}, rel...)...)
}

// Candidate is one socket that may lead to a container runtime.
type Candidate struct {
	Runtime string // display name
	Path    string // unix socket file
}

// Candidates lists the sockets to try, in order. A configured socket is the
// only candidate. Otherwise a unix:// DOCKER_HOST comes first, then the usual
// places of OrbStack, Docker Desktop, Colima and Podman. Network addresses
// (tcp://) are never used: the monitor stays local.
func Candidates(e Env, configured string) []Candidate {
	if configured != "" {
		return []Candidate{{Runtime: runtimeForPath(e, configured), Path: configured}}
	}
	var out []Candidate
	seen := map[string]bool{}
	add := func(rt, p string) {
		if p == "" || seen[p] {
			return
		}
		seen[p] = true
		if rt == "" {
			rt = runtimeForPath(e, p)
		}
		out = append(out, Candidate{Runtime: rt, Path: p})
	}
	if h := e.getenv("DOCKER_HOST"); strings.HasPrefix(h, "unix://") {
		add("", strings.TrimPrefix(h, "unix://"))
	}
	colimaHome, xdgConfig := e.colimaPlaces()
	runtimeDir := e.getenv("XDG_RUNTIME_DIR")
	// Every Colima profile has its own socket: the default one first, then
	// the others by name.
	colimaProfiles := func() {
		for _, p := range colimaSockets(e, colimaHome, xdgConfig) {
			add(RuntimeColima, p)
		}
	}
	switch e.GOOS {
	case "darwin":
		add(RuntimeOrbStack, e.home(".orbstack", "run", "docker.sock"))
		add(RuntimeDockerDesktop, e.home(".docker", "run", "docker.sock"))
		add(RuntimeColima, filepath.Join(colimaHome, "default", "docker.sock"))
		add(RuntimeColima, filepath.Join(xdgConfig, "colima", "default", "docker.sock"))
		colimaProfiles()
		add(RuntimePodman, e.home(".local", "share", "containers", "podman", "machine", "podman.sock"))
		add(RuntimePodman, e.home(".local", "share", "containers", "podman", "machine", "podman-machine-default", "podman.sock"))
		for _, p := range e.glob(filepath.Join(e.TempDir, "podman", "*-api.sock")) {
			add(RuntimePodman, p)
		}
		// Usually a link to one of the sockets above: then it is that
		// runtime, not a second one.
		if !e.linksToOneOf("/var/run/docker.sock", seen) {
			add("", "/var/run/docker.sock")
		}
	case "windows":
		// Runtimes on Windows use named pipes, which this program does not
		// speak; only a configured socket or a unix:// DOCKER_HOST is used.
	default:
		if runtimeDir != "" {
			add(RuntimeDocker, filepath.Join(runtimeDir, "docker.sock"))
		}
		add("", "/var/run/docker.sock")
		if !e.linksToOneOf("/run/docker.sock", seen) {
			add("", "/run/docker.sock")
		}
		add(RuntimeDockerDesktop, e.home(".docker", "desktop", "docker.sock"))
		if runtimeDir != "" {
			add(RuntimePodman, filepath.Join(runtimeDir, "podman", "podman.sock"))
		}
		add(RuntimePodman, "/run/podman/podman.sock")
		add(RuntimeColima, filepath.Join(colimaHome, "default", "docker.sock"))
		colimaProfiles()
	}
	return out
}

// profileName is what a Colima profile may be called here: the name goes
// into a command the page shows ("colima start bench").
var profileName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$`)

func (e Env) colimaPlaces() (colimaHome, xdgConfig string) {
	colimaHome = e.getenv("COLIMA_HOME")
	if colimaHome == "" {
		colimaHome = e.home(".colima")
	}
	xdgConfig = e.getenv("XDG_CONFIG_HOME")
	if xdgConfig == "" {
		xdgConfig = e.home(".config")
	}
	return colimaHome, xdgConfig
}

// colimaDirs are the folders that hold Colima's profiles.
func colimaDirs(colimaHome, xdgConfig string) []string {
	var dirs []string
	for _, d := range []string{colimaHome, filepath.Join(xdgConfig, "colima")} {
		if d != "" && filepath.IsAbs(d) && !slices.Contains(dirs, d) {
			dirs = append(dirs, d)
		}
	}
	return dirs
}

// byProfile sorts profile names: "default" first, then by name.
func byProfile(a, b string) int {
	if (a == "default") != (b == "default") {
		if a == "default" {
			return -1
		}
		return 1
	}
	return strings.Compare(a, b)
}

// colimaSockets lists the socket of every Colima profile (names of files
// only: nothing is opened), the default profile first, then by name.
func colimaSockets(e Env, colimaHome, xdgConfig string) []string {
	var out []string
	for _, d := range colimaDirs(colimaHome, xdgConfig) {
		for _, p := range e.globAll(filepath.Join(d, "*", "docker.sock")) {
			if profileName.MatchString(filepath.Base(filepath.Dir(p))) {
				out = append(out, p)
			}
		}
	}
	slices.SortStableFunc(out, func(a, b string) int {
		return byProfile(filepath.Base(filepath.Dir(a)), filepath.Base(filepath.Dir(b)))
	})
	return out
}

// ColimaProfiles names the Colima profiles of this computer (a profile
// folder with its settings file or its socket), the default one first. It
// only looks at names of files; it never runs colima.
func ColimaProfiles(e Env) []string {
	colimaHome, xdgConfig := e.colimaPlaces()
	seen := map[string]bool{}
	var out []string
	for _, d := range colimaDirs(colimaHome, xdgConfig) {
		for _, f := range []string{"colima.yaml", "docker.sock"} {
			for _, p := range e.globAll(filepath.Join(d, "*", f)) {
				name := filepath.Base(filepath.Dir(p))
				if profileName.MatchString(name) && !seen[name] {
					seen[name] = true
					out = append(out, name)
				}
			}
		}
	}
	slices.SortStableFunc(out, byProfile)
	return out
}

// colimaProfile is the Colima profile a socket belongs to
// ("~/.colima/bench/docker.sock" belongs to "bench"), or "".
func colimaProfile(e Env, p string) string {
	if filepath.Base(p) != "docker.sock" {
		return ""
	}
	dir := filepath.Dir(p)
	name, parent := filepath.Base(dir), filepath.Dir(dir)
	if !profileName.MatchString(name) {
		return ""
	}
	colimaHome, xdgConfig := e.colimaPlaces()
	if pb := filepath.Base(parent); parent == colimaHome || parent == filepath.Join(xdgConfig, "colima") || pb == ".colima" || pb == "colima" {
		return name
	}
	return ""
}

// linksToOneOf: p is a symbolic link to one of the sockets already listed.
func (e Env) linksToOneOf(p string, listed map[string]bool) bool {
	if e.Readlink == nil {
		return false
	}
	t, err := e.Readlink(p)
	if err != nil || t == "" {
		return false
	}
	if !filepath.IsAbs(t) {
		t = filepath.Join(filepath.Dir(p), t)
	}
	return listed[filepath.Clean(t)]
}

// globAll lists the names that match a pattern, sorted.
func (e Env) globAll(pattern string) []string {
	if e.Glob == nil {
		return nil
	}
	m, _ := e.Glob(pattern)
	sort.Strings(m)
	return m
}

// ConfinedEnv is an invented computer inside root, for tests of the whole
// program (AGENT_MONITOR_CONTAINERS_ROOT): the home folder is root/home,
// the temporary folder root/tmp, no environment variable is seen, and
// nothing outside root exists (also not through a symbolic link) but the
// configured socket, named by its exact path. So discovery can only ever find
// sockets the test made there; the real runtimes of the computer are never
// looked at.
func ConfinedEnv(root, configured string) Env {
	root = filepath.Clean(root)
	realRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		realRoot = root
	}
	inside := func(p string) bool {
		if p == configured && p != "" {
			return true
		}
		if !filepath.IsAbs(p) {
			return false
		}
		r, err := filepath.EvalSymlinks(p)
		if err != nil {
			// Not there (or a broken link): judge the name itself.
			r = filepath.Clean(p)
			return r == root || strings.HasPrefix(r, root+string(filepath.Separator)) ||
				r == realRoot || strings.HasPrefix(r, realRoot+string(filepath.Separator))
		}
		return r == realRoot || strings.HasPrefix(r, realRoot+string(filepath.Separator))
	}
	return Env{
		GOOS:    runtime.GOOS,
		Home:    filepath.Join(root, "home"),
		TempDir: filepath.Join(root, "tmp"),
		Getenv:  func(string) string { return "" },
		Stat: func(p string) (fs.FileInfo, error) {
			if !inside(p) {
				return nil, fs.ErrNotExist
			}
			return os.Stat(p)
		},
		Readlink: func(p string) (string, error) {
			if !inside(p) {
				return "", fs.ErrNotExist
			}
			return os.Readlink(p)
		},
		Glob: func(pattern string) ([]string, error) {
			if !inside(filepath.Dir(pattern)) {
				return nil, nil
			}
			m, err := filepath.Glob(pattern)
			out := m[:0]
			for _, p := range m {
				if inside(p) {
					out = append(out, p)
				}
			}
			return out, err
		},
	}
}

func (e Env) glob(pattern string) []string {
	if e.Glob == nil || e.TempDir == "" {
		return nil
	}
	m, _ := e.Glob(pattern)
	sort.Strings(m)
	return m
}

// runtimeForPath guesses the runtime from a socket path (following one
// symbolic link, as /var/run/docker.sock usually is one).
func runtimeForPath(e Env, p string) string {
	names := []string{p}
	if e.Readlink != nil {
		if t, err := e.Readlink(p); err == nil {
			names = append([]string{t}, names...)
		}
	}
	for _, n := range names {
		l := strings.ToLower(filepath.ToSlash(n))
		switch {
		case strings.Contains(l, "orbstack"):
			return RuntimeOrbStack
		case strings.Contains(l, "colima"):
			return RuntimeColima
		case strings.Contains(l, "podman"):
			return RuntimePodman
		case strings.Contains(l, "/.docker/"):
			return RuntimeDockerDesktop
		}
	}
	if strings.Contains(strings.ToLower(p), "docker") {
		return RuntimeDocker
	}
	return RuntimeUnknown
}

// Installed lists the runtimes that look installed, most likely first. It
// only looks for files (programs, app bundles, data folders); it never runs
// anything.
func Installed(e Env) []string {
	bins := binDirs(e)
	var out []string
	if e.hasApp("OrbStack") || e.hasBin(bins, "orbctl", "orb") {
		out = append(out, RuntimeOrbStack)
	}
	if e.hasApp("Docker") || (e.GOOS == "linux" && e.exists("/opt/docker-desktop")) {
		out = append(out, RuntimeDockerDesktop)
	}
	if e.hasBin(bins, "colima") {
		out = append(out, RuntimeColima)
	}
	if e.hasBin(bins, "podman") || e.hasApp("Podman Desktop") {
		out = append(out, RuntimePodman)
	}
	if e.GOOS == "linux" && e.hasBin(bins, "dockerd") {
		out = append(out, RuntimeDocker)
	}
	return out
}

// hasBin tells whether a program of one of the names is in one of dirs.
func (e Env) hasBin(dirs []string, names ...string) bool {
	for _, d := range dirs {
		for _, n := range names {
			if e.GOOS == "windows" {
				n += ".exe"
			}
			if e.exists(filepath.Join(d, n)) {
				return true
			}
		}
	}
	return false
}

// hasApp tells whether a macOS application of that name is installed.
func (e Env) hasApp(name string) bool {
	return e.GOOS == "darwin" && (e.exists(filepath.Join("/Applications", name+".app")) || e.exists(e.home("Applications", name+".app")))
}

func binDirs(e Env) []string {
	var dirs []string
	seen := map[string]bool{}
	add := func(d string) {
		if d != "" && !seen[d] && filepath.IsAbs(d) {
			seen[d] = true
			dirs = append(dirs, d)
		}
	}
	for _, d := range filepath.SplitList(e.getenv("PATH")) {
		add(d)
	}
	if e.GOOS != "windows" {
		// A LaunchAgent or a systemd unit starts with a short PATH, so also
		// look where package managers put programs.
		for _, d := range []string{"/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/opt/local/bin", "/home/linuxbrew/.linuxbrew/bin"} {
			add(d)
		}
		add(e.home(".local", "bin"))
	}
	return dirs
}

// Advice is what the page says while no runtime answers.
type Advice struct {
	Title string `json:"title"`
	Text  string `json:"text"`
	Hint  string `json:"hint"`
}

const fillsIn = "This page fills in by itself as soon as one starts."

// adviceDown explains that no runtime answers and how to start the one
// that is installed.
func adviceDown(e Env, configured string, installed []string, denied string) Advice {
	a := Advice{Title: "No container runtime is running", Hint: fillsIn}
	switch {
	case denied != "":
		a.Title = "The container runtime cannot be reached"
		a.Text = denied + " is running, but the server may not use its socket (permission denied). Give your user access to the socket and this page fills in by itself."
		a.Hint = ""
	case configured != "":
		// Name the runtime when the socket's place gives it away and it is
		// installed; otherwise speak of the configured socket.
		rt := runtimeForPath(e, configured)
		for _, in := range installed {
			if in == rt {
				a.Text = startHint(e.GOOS, rt)
			}
		}
		if a.Text == "" {
			a.Text = "Nothing answers on the configured socket (containers.socket). Start the runtime and this page fills in by itself."
		}
	case len(ColimaProfiles(e)) > 0:
		// Colima's profiles are there but none runs: name each one and the
		// command that starts it.
		var lines []string
		for _, p := range ColimaProfiles(e) {
			cmd := "colima start " + p
			if p == "default" {
				cmd = "colima start"
			}
			lines = append(lines, "Colima profile '"+p+"' is stopped: "+cmd)
		}
		a.Text = strings.Join(lines, "\n")
	case len(installed) > 0:
		a.Text = startHint(e.GOOS, installed[0])
	case e.GOOS == "windows":
		a.Title = "No container runtime found"
		a.Text = "On Windows, the server reaches a container runtime only through a socket file. Set containers.socket in the configuration to use one."
		a.Hint = "Everything else works as usual."
	default:
		a.Text = "No container runtime was found. Install Docker Desktop, OrbStack, Colima or Podman, or set containers.socket in the configuration."
	}
	// Say "fills in by itself" once: most texts already end with it.
	if strings.Contains(a.Text, "fills in by itself") {
		a.Hint = ""
	}
	return a
}

func startHint(goos, rt string) string {
	switch rt {
	case RuntimeColima:
		return "Colima is installed but not running. Start it (colima start) and this page fills in by itself."
	case RuntimeOrbStack:
		return "OrbStack is installed but not running. Open OrbStack (or run orb start) and this page fills in by itself."
	case RuntimeDockerDesktop:
		return "Docker Desktop is installed but not running. Open Docker Desktop and this page fills in by itself."
	case RuntimePodman:
		if goos == "linux" {
			return "Podman is installed but its socket is not running. Start it (systemctl --user start podman.socket) and this page fills in by itself."
		}
		return "Podman is installed but its machine is not running. Start it (podman machine start) and this page fills in by itself."
	default:
		return "Docker is installed but not running. Start it (sudo systemctl start docker) and this page fills in by itself."
	}
}
