package config

import (
	"encoding/json"
	"maps"
	"strings"
	"testing"
)

func TestAuthorMarksLoadAndNormalize(t *testing.T) {
	data := []byte(`{
		"version": 1,
		"bots": [{"id": "top", "name": "Top"}],
		"authorMarks": {
			"North": {"shape": "diamond", "tone": "pink"},
			" Harbor ": {"shape": " star ", "tone": " cyan "}
		}
	}`)
	cfg, err := Parse(data)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}
	want := map[string]AuthorMark{
		"North":  {Shape: "diamond", Tone: "pink"},
		"Harbor": {Shape: "star", Tone: "cyan"},
	}
	if !maps.Equal(cfg.AuthorMarks, want) {
		t.Fatalf("AuthorMarks = %v, want %v", cfg.AuthorMarks, want)
	}
	if !maps.Equal(cfg.NormalizedAuthorMarks(), want) {
		t.Fatalf("NormalizedAuthorMarks = %v, want %v", cfg.NormalizedAuthorMarks(), want)
	}
}

func TestAuthorMarksAllValidShapesAndTones(t *testing.T) {
	for _, shape := range AuthorMarkShapes {
		for _, tone := range AuthorMarkTones {
			data, err := json.Marshal(map[string]any{
				"version": 1,
				"bots":    []map[string]any{{"id": "top", "name": "Top"}},
				"authorMarks": map[string]any{
					"North": map[string]string{"shape": shape, "tone": tone},
				},
			})
			if err != nil {
				t.Fatal(err)
			}
			if _, err := Parse(data); err != nil {
				t.Fatalf("shape=%q tone=%q rejected: %v", shape, tone, err)
			}
		}
	}
}

func TestAuthorMarksEmptyOmitted(t *testing.T) {
	for _, tc := range []struct {
		name string
		raw  string
	}{
		{"absent", `{"version": 1, "bots": [{"id": "top", "name": "Top"}]}`},
		{"empty-object", `{"version": 1, "bots": [{"id": "top", "name": "Top"}], "authorMarks": {}}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg, err := Parse([]byte(tc.raw))
			if err != nil {
				t.Fatalf("Parse failed: %v", err)
			}
			if cfg.AuthorMarks != nil {
				t.Fatalf("AuthorMarks = %v, want nil", cfg.AuthorMarks)
			}
			b, err := json.Marshal(cfg)
			if err != nil {
				t.Fatal(err)
			}
			var m map[string]any
			if err := json.Unmarshal(b, &m); err != nil {
				t.Fatal(err)
			}
			if _, ok := m["authorMarks"]; ok {
				t.Fatalf("expected authorMarks to be omitted, got %s", b)
			}
		})
	}
}

func TestAuthorMarksValidationErrors(t *testing.T) {
	for _, tc := range []struct {
		name    string
		marks   string
		wantSub string
	}{
		{"empty-key", `{"": {"shape": "circle", "tone": "accent"}}`, "empty author name"},
		{"blank-key", `{"   ": {"shape": "circle", "tone": "accent"}}`, "empty author name"},
		{"bad-shape", `{"North": {"shape": "hexagon", "tone": "accent"}}`, "authorMarks.North.shape"},
		{"missing-shape", `{"North": {"tone": "accent"}}`, "authorMarks.North.shape"},
		{"bad-tone", `{"North": {"shape": "circle", "tone": "gold"}}`, "authorMarks.North.tone"},
		{"missing-tone", `{"North": {"shape": "circle"}}`, "authorMarks.North.tone"},
		{"newline-key", `{"North\nBad": {"shape": "circle", "tone": "accent"}}`, "one line"},
		{"extra-field", `{"North": {"shape": "circle", "tone": "accent", "extra": true}}`, "extra"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			data := `{"version": 1, "bots": [{"id": "top", "name": "Top"}], "authorMarks": ` + tc.marks + `}`
			_, err := Parse([]byte(data))
			if err == nil {
				t.Fatalf("expected error containing %q", tc.wantSub)
			}
			if !strings.Contains(err.Error(), tc.wantSub) {
				t.Fatalf("error = %q, want substring %q", err.Error(), tc.wantSub)
			}
		})
	}
}

func TestAuthorMarksWithAliasesAndReload(t *testing.T) {
	data := []byte(`{
		"version": 1,
		"bots": [{"id": "top", "name": "Top"}],
		"authorAliases": {"OldNorth": "North"},
		"authorMarks": {"North": {"shape": "hourglass", "tone": "pink"}}
	}`)
	cfg, err := Parse(data)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}
	if cfg.AuthorAliases["OldNorth"] != "North" || cfg.AuthorMarks["North"] != (AuthorMark{Shape: "hourglass", Tone: "pink"}) {
		t.Fatalf("unexpected aliases/marks: %v %v", cfg.AuthorAliases, cfg.AuthorMarks)
	}

	a := &Config{Version: Version, Bots: []Bot{{ID: "top"}}, AuthorMarks: map[string]AuthorMark{"North": {Shape: "circle", Tone: "accent"}}}
	b := &Config{Version: Version, Bots: []Bot{{ID: "top"}}, AuthorMarks: map[string]AuthorMark{"North": {Shape: "diamond", Tone: "pink"}}}
	merged, restart := Merge(a, b)
	for _, r := range restart {
		if r == "authorMarks" {
			t.Fatalf("authorMarks should hot-reload without restart, got %v", restart)
		}
	}
	if !maps.Equal(merged.AuthorMarks, b.AuthorMarks) {
		t.Fatalf("merged AuthorMarks = %v, want %v", merged.AuthorMarks, b.AuthorMarks)
	}

	eff := Effective(b, nil)
	if !maps.Equal(eff.AuthorMarks, b.AuthorMarks) {
		t.Fatalf("Effective AuthorMarks = %v, want %v", eff.AuthorMarks, b.AuthorMarks)
	}
}
