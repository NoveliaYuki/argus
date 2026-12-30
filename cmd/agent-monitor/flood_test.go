//go:build !windows

package main

import (
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// Ten changes a second while every run is slow: never two runs of one question
// at once nor more than three in all beside the work feed's, and the last
// change is what is served.
func TestAFloodOfChangesKeepsFewRunsAndEndsRight(t *testing.T) {
	r := newHomeRig(t)
	putFile(t, filepath.Join(r.dir, "asys"), `#!/bin/sh
d="$(dirname "$0")"
n="$(cat "$d/home/state/agentsys.db")"
echo "start $*" >> "$d/runs"
sleep 0.4
echo "end $*" >> "$d/runs"
printf '{"schema":1,"n":"%s"}' "$n"
`)
	r.settle(1500 * time.Millisecond)
	var wg sync.WaitGroup
	get := func(path string) string {
		resp, err := http.Get(r.base + path)
		if err != nil {
			return err.Error()
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return string(b)
	}
	db := filepath.Join(r.home, "state", "agentsys.db")
	for i := 1; i <= 40; i++ {
		putFile(t, db, "v"+strconv.Itoa(i))
		for _, p := range []string{"api/v3/pipeline", "api/v3/usage", "api/v3/system", "api/work"} {
			wg.Add(1)
			go func() { defer wg.Done(); get(p) }()
		}
		time.Sleep(100 * time.Millisecond)
	}
	// The pipeline asked right after the last change has its value.
	if got := get("api/v3/pipeline"); !strings.Contains(got, `"v40"`) {
		t.Errorf("after the flood: %.200s", got)
	}
	wg.Wait()
	b, _ := os.ReadFile(filepath.Join(r.dir, "runs"))
	now, most, all, worst := map[string]int{}, 0, 0, 0
	for _, line := range strings.Split(strings.TrimSpace(string(b)), "\n") {
		what, question, _ := strings.Cut(line, " ")
		step := 1
		if what == "end" {
			step = -1
		}
		now[question] += step
		if question != "status --json" { // the feed takes none of the places
			all += step
		}
		most, worst = max(most, all), max(worst, now[question])
	}
	if worst > 1 || most > 3 {
		t.Errorf("%d runs of one question at once, %d in all", worst, most)
	}
}
