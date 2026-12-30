package stacks

import (
	"cmp"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"agentmonitor/internal/redact"
)

// Two things of a repository may read alike once redacted, so the detection
// answer gives each a key of its own that the page sends back. A key names the
// same thing as long as that thing is there, after a new reading or a restart,
// and tells nothing of its name.

// saltFile holds the secret the keys are made with, beside the clones. No
// stack's name starts with a dot.
const saltFile = ".key-salt"

// key is the handle of one thing: its kind and what names it.
func (s *Service) key(kind string, parts ...string) string {
	s.saltOnce.Do(func() { s.salt = s.readSalt() })
	mac := hmac.New(sha256.New, s.salt)
	_, _ = mac.Write([]byte(kind + "\x00" + strings.Join(parts, "\x00"))) // never fails
	return hex.EncodeToString(mac.Sum(nil)[:8])
}

// readSalt is the secret kept in saltFile, made and written with the first key
// that is asked for. That is also so with the feature off, where the list of
// containers asks one for a redacted or cut name and the page keeps it.
func (s *Service) readSalt() []byte {
	path := filepath.Join(s.opts.Dir, saltFile)
	b, err := os.ReadFile(path)
	if err == nil && len(b) >= sha256.Size {
		return b
	}
	b = make([]byte, sha256.Size)
	_, _ = rand.Read(b) // never fails
	err = os.MkdirAll(s.opts.Dir, 0o700)
	if err == nil {
		err = os.WriteFile(path, b, 0o600)
	}
	if err != nil {
		s.opts.Log.Printf("stacks: keys last until the program ends: %v", err)
	}
	return b
}

// ProjectKey tells two compose projects apart where their names are not told as
// they are, redacted or cut: the list of stacks and the list of containers send
// it beside such a name. It is "" for a name that is told as it is.
func (s *Service) ProjectKey(name string) string {
	if redact.Project(name) == name {
		return ""
	}
	return s.key("project", name)
}

// Saved is the choice saved for a stack, by the keys of the things chosen.
type Saved struct {
	Compose  string   `json:"compose,omitempty"`
	Project  string   `json:"project,omitempty"`
	Services []string `json:"services,omitempty"`
	Profiles []string `json:"profiles,omitempty"`
}

// keyDetection gives each thing of d its key. It is called before d is
// redacted: the keys are made of the real names.
func keyDetection(d *Detection, key func(kind string, parts ...string) string) {
	for i := range d.Composes {
		c := &d.Composes[i]
		c.Key, c.ProjectKey = key("compose", c.Path), key("project", c.Project)
		c.ProfileKeys = make([]string, len(c.Profiles))
		for j, name := range c.Profiles {
			c.ProfileKeys[j] = key("profile", c.Path, name)
		}
		for j := range c.Services {
			sv := &c.Services[j]
			sv.Key = key("service", c.Path, sv.Name)
			for k, name := range portNames(sv.Ports) {
				sv.Ports[k].Key = key("port", c.Path, sv.Name, name)
			}
		}
		for j := range c.Vars {
			c.Vars[j].Key = key("var", c.Path, c.Vars[j].Name)
		}
	}
	d.Saved = nil
	st := d.Stack
	if st == nil {
		return
	}
	d.Saved = &Saved{Project: key("project", st.Project)}
	if st.Compose != "" {
		d.Saved.Compose = key("compose", st.Compose)
	}
	for _, name := range st.Services {
		d.Saved.Services = append(d.Saved.Services, key("service", st.Compose, name))
	}
	for _, name := range st.Profiles {
		d.Saved.Profiles = append(d.Saved.Profiles, key("profile", st.Compose, name))
	}
}

// portNames names the ports of one service by what a new reading keeps, never
// by their place: the port in the container and its protocol, and, where two
// ports share those, also the text as written.
func portNames(ports []Port) []string {
	out := make([]string, len(ports))
	shared := map[string]int{}
	for i, p := range ports {
		out[i] = portBase(p)
		shared[out[i]]++
	}
	written := map[string]int{}
	for i, p := range ports {
		if shared[out[i]] < 2 {
			continue
		}
		out[i] += " " + p.Raw
		// The same line twice: the two are the same port.
		if written[out[i]]++; written[out[i]] > 1 {
			out[i] += " #" + strconv.Itoa(written[out[i]])
		}
	}
	return out
}

// portBase is a port's number in the container and its protocol, as in 80/tcp.
func portBase(p Port) string {
	return strconv.Itoa(p.Container) + "/" + cmp.Or(p.Proto, "tcp")
}

// readAlike says whether sent, a name and no key, could stand for more than one
// of the ports.
func readAlike(ports []Port, sent string) bool {
	n := 0
	for i, name := range portNames(ports) {
		if portBase(ports[i]) == sent || redact.String(name) == sent {
			n++
		}
	}
	return n > 1
}

// named is the index of the one of names that sent stands for, -1 when none
// does or it cannot be told which. With keyOf, sent is a key. Without it, sent
// is a name as it is, or as told says it where only one is told so.
func named(names []string, sent string, keyOf, told func(string) string) int {
	if keyOf != nil {
		return slices.IndexFunc(names, func(n string) bool { return keyOf(n) == sent })
	}
	if i := slices.Index(names, sent); i >= 0 {
		return i
	}
	found := -1
	for i, n := range names {
		if told(n) == sent {
			if found >= 0 {
				return -1
			}
			found = i
		}
	}
	return found
}

// picker finds the things of one compose file that a request names: by their
// keys when the request is keyed.
type picker struct {
	s     *Service
	keyed bool
	path  string // of the compose file
}

// port is the port of sv that sent names, nil when there is none.
func (p picker) port(sv *ComposeService, sent string) *Port {
	var keyOf func(string) string
	if p.keyed {
		keyOf = func(n string) string { return p.s.key("port", p.path, sv.Name, n) }
	}
	i := named(portNames(sv.Ports), sent, keyOf, redact.String)
	if i < 0 {
		return nil
	}
	return &sv.Ports[i]
}

// pick is named for one kind of the compose file's names.
func (p picker) pick(kind string, names []string, sent string) int {
	var keyOf func(string) string
	if p.keyed {
		keyOf = func(n string) string { return p.s.key(kind, p.path, n) }
	}
	return named(names, sent, keyOf, redact.String)
}
