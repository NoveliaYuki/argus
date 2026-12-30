package source

import (
	"context"
	"strings"
	"testing"

	"agentmonitor/internal/config"
	"agentmonitor/internal/model"
)

type nop struct{}

func (nop) Name() string { return "nop" }
func (nop) Read(context.Context, Request) (*model.Observation, error) {
	return &model.Observation{}, nil
}

func TestRegistry(t *testing.T) {
	// Leave the registry as found, so the test also passes with -count=N.
	defer func() {
		mu.Lock()
		delete(registry, "test-nop")
		mu.Unlock()
	}()
	Register("test-nop", func(*config.Config) (Source, error) { return nop{}, nil })
	found := false
	for _, k := range Kinds() {
		found = found || k == "test-nop"
	}
	if !found {
		t.Fatal("kind not listed")
	}
	s, err := Open(&config.Config{Source: config.Source{Kind: "test-nop"}})
	if err != nil || s.Name() != "nop" {
		t.Fatalf("Open: %v %v", s, err)
	}
	if _, err := Open(&config.Config{Source: config.Source{Kind: "nope"}}); err == nil {
		t.Error("unknown kind opened")
	}
	if _, err := Open(&config.Config{}); err == nil || !strings.Contains(err.Error(), "demo") {
		t.Errorf("missing orca source: %v", err)
	}
	defer func() {
		if recover() == nil {
			t.Error("duplicate registration did not panic")
		}
	}()
	Register("test-nop", nil)
}
