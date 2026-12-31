package memory

import (
	"maps"
	"sync"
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

func TestUpdateConfigHotReload(t *testing.T) {
	initialMarks := map[string]AuthorMark{"North": {Shape: "triangle", Tone: "accent"}}
	nextMarks := map[string]AuthorMark{"North": {Shape: "pentagon", Tone: "pink"}}
	initialAliases := map[string]string{"OldNorth": "North"}
	nextAliases := map[string]string{"LegacyNorth": "North"}

	for _, tc := range []struct {
		name string
		svc  *Service
	}{
		{
			name: "demo",
			svc:  New(Options{Demo: true, AuthorAliases: initialAliases, AuthorMarks: initialMarks}),
		},
		{
			name: "live",
			svc: func() *Service {
				s, _ := liveService(t, allCases, func(o *Options) {
					o.AuthorAliases = initialAliases
					o.AuthorMarks = initialMarks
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
			wantInit := map[string]any{"shape": "triangle", "tone": "accent"}
			gotMarks, _ := g["marks"].(map[string]any)
			if gm, _ := gotMarks["North"].(map[string]any); !maps.Equal(gm, wantInit) {
				t.Fatalf("initial marks[North] = %v, want %v", gotMarks["North"], wantInit)
			}

			if tc.svc.UpdateConfig(initialAliases, initialMarks) {
				t.Fatal("UpdateConfig reported change for identical aliases and marks")
			}

			// Exercise concurrent graph reads and hot config updates under -race.
			var wg sync.WaitGroup
			wg.Add(2)
			go func() {
				defer wg.Done()
				for range 8 {
					_, _ = tc.svc.Graph(t.Context())
				}
			}()
			var changed bool
			go func() {
				defer wg.Done()
				changed = tc.svc.UpdateConfig(nextAliases, nextMarks)
			}()
			wg.Wait()
			if !changed {
				t.Fatal("UpdateConfig did not report change")
			}

			code, g = get(t, ts.URL+"/api/v3/memory/graph")
			if code != 200 {
				t.Fatalf("status %d", code)
			}
			wantNext := map[string]any{"shape": "pentagon", "tone": "pink"}
			gotMarks, _ = g["marks"].(map[string]any)
			if gm, _ := gotMarks["North"].(map[string]any); !maps.Equal(gm, wantNext) {
				t.Fatalf("reloaded marks[North] = %v, want %v", gotMarks["North"], wantNext)
			}
			gotAliases, _ := g["aliases"].(map[string]any)
			if !maps.Equal(gotAliases, map[string]any{"LegacyNorth": "North"}) {
				t.Fatalf("reloaded aliases = %v", gotAliases)
			}

			if !tc.svc.UpdateConfig(nil, nil) {
				t.Fatal("UpdateConfig did not report change when clearing")
			}
			code, g = get(t, ts.URL+"/api/v3/memory/graph")
			if code != 200 {
				t.Fatalf("status %d", code)
			}
			if _, ok := g["marks"]; ok {
				t.Fatalf("expected marks to be omitted after clear, got %v", g["marks"])
			}
			if _, ok := g["aliases"]; ok {
				t.Fatalf("expected aliases to be omitted after clear, got %v", g["aliases"])
			}
		})
	}
}
