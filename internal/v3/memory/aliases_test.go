package memory

import (
	"maps"
	"testing"
)

func TestGraphAliasesLiveAndDemo(t *testing.T) {
	aliases := map[string]string{
		"OldNorth":    "North",
		" OldHarbor ": " Harbor ",
		"":            "Ignored",
		"Quill":       "   ",
		"Ember":       "Ember",
	}
	want := map[string]any{
		"OldNorth":  "North",
		"OldHarbor": "Harbor",
	}

	for _, tc := range []struct {
		name string
		svc  *Service
	}{
		{
			name: "demo",
			svc:  New(Options{Demo: true, AuthorAliases: aliases}),
		},
		{
			name: "live",
			svc: func() *Service {
				s, _ := liveService(t, allCases, func(o *Options) { o.AuthorAliases = aliases })
				return s
			}(),
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ts := serve(tc.svc)
			defer ts.Close()
			code, g := get(t, ts.URL+"/api/v3/memory/graph")
			if code != 200 {
				t.Fatalf("status %d", code)
			}
			got, ok := g["aliases"].(map[string]any)
			if !ok {
				t.Fatalf("expected aliases object, got %T (%v)", g["aliases"], g["aliases"])
			}
			if !maps.Equal(got, want) {
				t.Fatalf("aliases = %v, want %v", got, want)
			}
		})
	}
}

func TestGraphAliasesOmittedWhenEmpty(t *testing.T) {
	empty := map[string]string{"": "North", "Harbor": " ", "Quill": "Quill"}
	for _, tc := range []struct {
		name string
		svc  *Service
	}{
		{
			name: "demo-nil",
			svc:  New(Options{Demo: true}),
		},
		{
			name: "demo-blank",
			svc:  New(Options{Demo: true, AuthorAliases: empty}),
		},
		{
			name: "live-blank",
			svc: func() *Service {
				s, _ := liveService(t, allCases, func(o *Options) { o.AuthorAliases = empty })
				return s
			}(),
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ts := serve(tc.svc)
			defer ts.Close()
			code, g := get(t, ts.URL+"/api/v3/memory/graph")
			if code != 200 {
				t.Fatalf("status %d", code)
			}
			if _, present := g["aliases"]; present {
				t.Fatalf("expected aliases to be omitted, got %v", g["aliases"])
			}
		})
	}
}
