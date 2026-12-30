//go:build !windows

package main

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

// The server is wired with the work system's home: a report that a job names,
// in its task's project folder there, is opened through it.
func TestAJobsReportIsOpenedByTheServer(t *testing.T) {
	dir := isolate(t)
	home := filepath.Join(dir, "worksys")
	if err := os.MkdirAll(filepath.Join(home, "work", "atlas"), 0o755); err != nil {
		t.Fatal(err)
	}
	putFile(t, filepath.Join(home, "work", "atlas", "report.md"), "# An invented report\n")
	putFile(t, filepath.Join(home, "work", "beside.md"), "# Of no project\n")
	tool := filepath.Join(dir, "asys")
	putFile(t, tool, `#!/bin/sh
case "$*" in
  "worker show J-7 "*) echo '{"schema":1,"id":"J-7","task":"T-5","result":{"summary":"report.md work/beside.md"}}' ;;
  "task show T-5 "*) echo '{"schema":1,"task":"T-5","project":"atlas"}' ;;
  *) echo '{"schema":1}' ;;
esac
`)
	if err := os.Chmod(tool, 0o755); err != nil {
		t.Fatal(err)
	}
	cfg := filepath.Join(dir, "live.json")
	putFile(t, cfg, `{"version":1,"source":{"orcaCommand":"`+filepath.Join(dir, "no-such-orca")+`","botsDir":"`+filepath.Join(dir, "bots")+`"},`+
		`"bots":[{"id":"a","name":"North","folder":"/srv/north"}],"work":{"asys":{"bin":"`+tool+`","env":{"ASYS_HOME":"`+home+`"}}}}`)
	base, stop := startWith(t, "-config", cfg)
	defer stop()

	d := getJSON(t, base+"api/v3/document/J-7?name=report.md")
	if d["title"] != "An invented report" || d["md"] != "# An invented report\n" || d["source"] != "live" {
		t.Errorf("the report: %v", d)
	}
	res, err := http.Get(base + "api/v3/document/J-7?name=work/beside.md")
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusNotFound {
		t.Errorf("a file of no project: %d", res.StatusCode)
	}
}
