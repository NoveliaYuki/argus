package memory

import (
	"maps"
	"testing"
)

func TestGraphMarksLiveAndDemo(t *testing.T) {
	marks := map[string]AuthorMark{
		"North":    {Shape: "diamond", Tone: "pink"},
		" Harbor ": {Shape: " star ", Tone: " cyan "},
		"":         {Shape: "circle", Tone: "accent"},
		"Quill":    {Shape: "   ", Tone: "warn"},
		"Lumen":    {Shape: "plus", Tone: "   "},
	}
	want := map[string]any{
		"North":  map[string]any{"shape": "diamond", "tone": "pink"},
		"Harbor": map[string]any{"shape": "star", "tone": "cyan"},
	}
	aliases := map[string]string{"OldNorth": "North"}
	wantAliases := map[string]any{"OldNorth": "North"}

	for _, tc := range []struct {
		name string
		svc  *Service
	}{
		{
			name: "demo",
			svc:  New(Options{Demo: true, AuthorAliases: aliases, AuthorMarks: marks}),
		},
		{
			name: "live",
			svc: func() *Service {
				s, _ := liveService(t, allCases, func(o *Options) {
					o.AuthorAliases = aliases
					o.AuthorMarks = marks
				})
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
			got, ok := g["marks"].(map[string]any)
			if !ok {
				t.Fatalf("expected marks object, got %T (%v)", g["marks"], g["marks"])
			}
			if len(got) != len(want) {
				t.Fatalf("marks = %v, want %v", got, want)
			}
			for k, w := range want {
				gm, ok := got[k].(map[string]any)
				if !ok || !maps.Equal(gm, w.(map[string]any)) {
					t.Fatalf("marks[%q] = %v, want %v", k, got[k], w)
				}
			}
			gotAliases, ok := g["aliases"].(map[string]any)
			if !ok || !maps.Equal(gotAliases, wantAliases) {
				t.Fatalf("aliases = %v, want %v", g["aliases"], wantAliases)
			}
		})
	}
}

func TestGraphMarksOmittedWhenEmpty(t *testing.T) {
	empty := map[string]AuthorMark{
		"":      {Shape: "circle", Tone: "accent"},
		"North": {Shape: " ", Tone: "accent"},
		"Quill": {Shape: "circle", Tone: " "},
	}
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
			svc:  New(Options{Demo: true, AuthorMarks: empty}),
		},
		{
			name: "live-blank",
			svc: func() *Service {
				s, _ := liveService(t, allCases, func(o *Options) { o.AuthorMarks = empty })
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
			if _, present := g["marks"]; present {
				t.Fatalf("expected marks to be omitted, got %v", g["marks"])
			}
		})
	}
}
