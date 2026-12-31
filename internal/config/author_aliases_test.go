package config

import (
	"encoding/json"
	"maps"
	"testing"
)

func TestAuthorAliasesLoadAndNormalize(t *testing.T) {
	data := []byte(`{
		"version": 1,
		"bots": [{"id": "top", "name": "Top"}],
		"authorAliases": {
			"OldNorth": "North",
			" OldHarbor ": " Harbor ",
			"": "Ignored",
			"   ": "Ignored",
			"Quill": "",
			"Ember": "   ",
			"Lumen": "Lumen"
		}
	}`)
	cfg, err := Parse(data)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}
	want := map[string]string{
		"OldNorth":  "North",
		"OldHarbor": "Harbor",
	}
	if !maps.Equal(cfg.AuthorAliases, want) {
		t.Fatalf("AuthorAliases = %v, want %v", cfg.AuthorAliases, want)
	}
	if !maps.Equal(cfg.NormalizedAuthorAliases(), want) {
		t.Fatalf("NormalizedAuthorAliases = %v, want %v", cfg.NormalizedAuthorAliases(), want)
	}
}

func TestAuthorAliasesEmptyOmitted(t *testing.T) {
	data := []byte(`{
		"version": 1,
		"bots": [{"id": "top", "name": "Top"}],
		"authorAliases": {"": "North", "Harbor": "  ", "Quill": "Quill"}
	}`)
	cfg, err := Parse(data)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}
	if cfg.AuthorAliases != nil {
		t.Fatalf("AuthorAliases = %v, want nil", cfg.AuthorAliases)
	}
	b, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	if _, ok := m["authorAliases"]; ok {
		t.Fatalf("expected authorAliases to be omitted, got %s", b)
	}
}

func TestAuthorAliasesValidationAndReload(t *testing.T) {
	bad := []byte(`{
		"version": 1,
		"bots": [{"id": "top", "name": "Top"}],
		"authorAliases": {"OldNorth": "North\nBad"}
	}`)
	if _, err := Parse(bad); err == nil {
		t.Fatal("expected error for newline in authorAliases value")
	}

	a := &Config{Version: Version, Bots: []Bot{{ID: "top"}}, AuthorAliases: map[string]string{"OldNorth": "North"}}
	b := &Config{Version: Version, Bots: []Bot{{ID: "top"}}, AuthorAliases: map[string]string{"OldHarbor": "Harbor"}}
	merged, restart := Merge(a, b)
	for _, r := range restart {
		if r == "authorAliases" {
			t.Fatalf("authorAliases should hot-reload without restart, got %v", restart)
		}
	}
	if !maps.Equal(merged.AuthorAliases, b.AuthorAliases) {
		t.Fatalf("merged AuthorAliases = %v, want %v", merged.AuthorAliases, b.AuthorAliases)
	}
}
