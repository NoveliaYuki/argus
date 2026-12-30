//go:build !windows

package main

import (
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"testing"
	"time"
)

// The Usage answer names a ledger source as the pages name the configured
// folder's owner, and gives that folder.
func TestUsageNamesSourcesFromTheConfiguration(t *testing.T) {
	dir := isolate(t)
	tool := filepath.Join(dir, "asys")
	rows := `{"rows":[{"day":"` + time.Now().UTC().Format("2006-01-02") + `","bot":"-srv-pond-keeper","output":5}]}`
	if err := os.WriteFile(tool, []byte("#!/bin/sh\ncase \"$*\" in *day,bot*) echo '"+rows+"';; *) echo '{\"schema\":1}';; esac\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	cfg := filepath.Join(dir, "live.json")
	if err := os.WriteFile(cfg, []byte(`{"version":1,"source":{"orcaCommand":"`+filepath.ToSlash(filepath.Join(dir, "no-such-orca"))+`","botsDir":"`+filepath.ToSlash(filepath.Join(dir, "bots"))+`"},`+
		`"bots":[{"id":"a","name":"Pond keeper","folder":"/srv/pond/keeper"}],"work":{"asys":{"bin":"`+filepath.ToSlash(tool)+`"}}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	base, stop := startWith(t, "-config", cfg)
	defer stop()
	v := getJSON(t, base+"api/v3/usage")
	got, _ := v["rows"].([]any)
	if len(got) != 1 || got[0].(map[string]any)["bot"] != "Pond keeper" {
		t.Errorf("rows: %v (%v)", v["rows"], v["error"])
	}
	if want := map[string]any{"Pond keeper": "/srv/pond/keeper"}; !reflect.DeepEqual(v["folders"], want) {
		t.Errorf("folders = %v, want %v", v["folders"], want)
	}
}

// Folders below the work folder of the configured home are one row of the
// workers.
func TestUsageSumsTheWorkers(t *testing.T) {
	dir := isolate(t)
	home := filepath.Join(dir, "worksys")
	if err := os.Mkdir(home, 0o755); err != nil {
		t.Fatal(err)
	}
	tool := filepath.Join(dir, "asys")
	day := time.Now().UTC().Format("2006-01-02")
	row := func(folder string) string {
		return `{"day":"` + day + `","bot":"` + regexp.MustCompile(`[^A-Za-z0-9]`).ReplaceAllString(folder, "-") + `","output":5}`
	}
	rows := `{"rows":[` + row(filepath.Join(home, "work", "atlas", "a1")) + `,` + row(filepath.Join(home, "work", "ledger", "b1")) + `]}`
	if err := os.WriteFile(tool, []byte("#!/bin/sh\ncase \"$*\" in *day,bot*) echo '"+rows+"';; *) echo '{\"schema\":1}';; esac\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	cfg := filepath.Join(dir, "live.json")
	if err := os.WriteFile(cfg, []byte(`{"version":1,"source":{"orcaCommand":"`+filepath.ToSlash(filepath.Join(dir, "no-such-orca"))+`","botsDir":"`+filepath.ToSlash(filepath.Join(dir, "bots"))+`"},`+
		`"bots":[{"id":"a","name":"Pond keeper"}],"work":{"asys":{"bin":"`+filepath.ToSlash(tool)+`","env":{"ASYS_HOME":"`+filepath.ToSlash(home)+`"}}}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	base, stop := startWith(t, "-config", cfg)
	defer stop()
	v := getJSON(t, base+"api/v3/usage")
	got, _ := v["rows"].([]any)
	if len(got) != 1 {
		t.Fatalf("rows: %v (%v)", v["rows"], v["error"])
	}
	if r := got[0].(map[string]any); r["bot"] != "Workers" || r["kind"] != "workers" || r["output"] != float64(10) {
		t.Errorf("row: %v", r)
	}
}
