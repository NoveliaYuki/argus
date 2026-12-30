package containers

import (
	"context"
	"strings"
	"testing"
	"time"
)

// The key is made of the project's real name, not of the text the list tells.
func TestAContainerCarriesItsProjectsKey(t *testing.T) {
	const project = "550e8400-e29b-41d4-a716-446655440000"
	s := New(Options{ProjectKey: func(name string) string { return "key of " + name }})
	t.Cleanup(s.Close)
	got := s.build(context.Background(), &rtConn{key: "invented"}, []apiContainer{{
		ID: strings.Repeat("a", 64), State: "created",
		Labels: map[string]string{"com.docker.compose.project": project},
	}}, time.Now(), time.Now())
	if len(got) != 1 || got[0].ProjectKey != "key of "+project || strings.Contains(got[0].Project, project) {
		t.Errorf("told %+v", got)
	}
}
