package stacks

import (
	"strings"

	"agentmonitor/internal/redact"
)

// The detection answer, the list of stacks and the refusals hold text of the
// repository's files and may hold secrets, so every such string passes redact.
// The stack's name, its running operation and the keys are the program's own
// handles and stay. The page sends keys back for what it was told, and default
// values as it was told them: run.go reads them so.

// redactIn replaces each string with what may be told of it.
func redactIn(all ...*string) {
	for _, s := range all {
		*s = redact.String(*s)
	}
}

func redactEach(list []string) {
	for i := range list {
		redactIn(&list[i])
	}
}

// redactPath redacts a path a part at a time: taken whole, an ordinary long
// path with digits in it reads as one random string.
func redactPath(p string) string {
	parts := strings.Split(p, "/")
	redactEach(parts)
	return strings.Join(parts, "/")
}

// redactDetection keys and redacts d in place: it must be an answer's own copy.
func redactDetection(d *Detection, key func(kind string, parts ...string) string) {
	keyDetection(d, key)
	d.Folder = redactPath(d.Folder)
	redactIn(&d.URL, &d.Ref)
	for i := range d.Composes {
		c := &d.Composes[i]
		c.Path = redactPath(c.Path)
		redactIn(&c.Project, &c.EnvFile)
		redactEach(c.Profiles)
		for j := range c.Services {
			redactService(&c.Services[j])
		}
		for j := range c.Vars {
			redactIn(&c.Vars[j].Name, &c.Vars[j].Default)
		}
	}
	if d.Dockerfile != nil {
		redactIn(&d.Dockerfile.Path)
	}
	if d.Stack != nil {
		redactStack(d.Stack)
	}
}

// redactStack changes st in place: it must be an answer's own copy.
func redactStack(st *Stack) {
	st.Compose = redactPath(st.Compose)
	redactIn(&st.URL, &st.Ref, &st.Project)
	redactEach(st.Services)
	redactEach(st.Profiles)
}

func redactService(s *ComposeService) {
	redactIn(&s.Name, &s.Image)
	redactEach(s.Profiles)
	for i := range s.Ports {
		p := &s.Ports[i]
		redactIn(&p.Service, &p.Proto, &p.IP, &p.Raw)
	}
}
