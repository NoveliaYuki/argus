//go:build !windows

package main

import (
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// The names of what is written by hand are redacted like its texts: a command
// that holds a token, used as the name of a check, leaves neither the main
// listener nor the remote one, and two that read the same keep both verdicts.
// The token is invented.
func TestATokenInANameLeavesNoRoute(t *testing.T) {
	dir := isolate(t)
	const one, two = "ghp_inventedOnlyForTheTest01", "ghp_inventedOnlyForTheTest02"
	byName := `{"run ` + one + `":"pass","run ` + two + `":"fail"}`
	said := `"result":{"` + one + `":"a label","checks":` + byName + `},"checks":` + byName
	state := filepath.Join(dir, "state.json")
	putFile(t, state, `{"schema":1,"needs_owner":[],`+said+`}`)
	tool := filepath.Join(dir, "asys")
	putFile(t, tool, `#!/bin/sh
case "$*" in
  "worker show J-7 "*) echo '{"schema":1,"job":"J-7","task":"T-5",`+said+`}' ;;
  "task show T-5 "*) echo '{"schema":1,"task":"T-5",`+said+`}' ;;
  *) echo '{"schema":1}' ;;
esac
`)
	if err := os.Chmod(tool, 0o755); err != nil {
		t.Fatal(err)
	}
	rport := freePort(t)
	cfg := filepath.Join(dir, "live.json")
	putFile(t, cfg, `{"version":1,"source":{"orcaCommand":"`+filepath.Join(dir, "no-such-orca")+`","botsDir":"`+filepath.Join(dir, "bots")+`"},`+
		`"bots":[{"id":"a","name":"North"}],"work":{"file":"`+state+`","asys":{"bin":"`+tool+`"}},`+
		`"access":{"tailnet":true,"tailnet_logins":["`+remoteLogin+`"],"tailnet_host":"`+remoteHost+`","tailnet_port":`+strconv.Itoa(rport)+`}}`)
	base, stop := startWith(t, "-config", cfg)
	defer stop()

	for _, path := range []string{"api/v3/job/J-7", "api/v3/task/T-5", "api/work"} {
		res, err := http.Get(base + path)
		if err != nil {
			t.Fatal(err)
		}
		b, err := io.ReadAll(res.Body)
		_ = res.Body.Close()
		if err != nil {
			t.Fatal(err)
		}
		code, far := remoteDo(t, "GET", rport, "/"+path, "", "")
		for where, got := range map[string]string{"main " + path: string(b), "remote " + path: far} {
			if strings.Contains(got, one) || strings.Contains(got, two) {
				t.Errorf("%s: the token is in a name: %s", where, got)
			}
			if !strings.Contains(got, `"run [redacted]":"pass"`) || !strings.Contains(got, `"run [redacted] (2)":"fail"`) {
				t.Errorf("%s: the two checks of one name: %s", where, got)
			}
		}
		if res.StatusCode != http.StatusOK || code != http.StatusOK {
			t.Errorf("%s: %d, remote %d", path, res.StatusCode, code)
		}
	}
}
