package demo

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"sort"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/source"
)

// The golden file holds a digest of the invented activity, so that the same
// seed and time keep showing the same. go test -run Golden -update writes
// it anew.
var update = flag.Bool("update", false, "write the golden file anew")

func TestGoldenActivity(t *testing.T) {
	var out strings.Builder
	start := time.Date(2026, 3, 2, 10, 0, 0, 0, time.UTC)
	names := config.ExampleNames()
	sort.Strings(names)
	alone := &config.Config{Version: 1, Bots: []config.Bot{{ID: "one"}}}
	pair := &config.Config{Version: 1, Bots: []config.Bot{{ID: "top"}, {ID: "under", Parent: "top"}}}
	cases := []*config.Config{{Version: 1}, alone, pair}
	for _, n := range names {
		c, _ := config.Example(n)
		cases = append(cases, c)
	}
	for i, c := range cases {
		for _, seed := range []int64{1, 77} {
			d := New(seed, start)
			h := sha256.New()
			counts := [5]int{}
			// Two hours, read every 37 seconds: every kind of episode
			// comes round.
			for s := -30; s < 7200; s += 37 {
				obs, err := d.Read(context.Background(), source.Request{Now: start.Add(time.Duration(s) * time.Second), Config: c})
				if err != nil {
					t.Fatal(err)
				}
				j, err := json.Marshal(obs)
				if err != nil {
					t.Fatal(err)
				}
				h.Write(j)
				counts[0] += len(obs.Mails)
				counts[1] += len(obs.Happenings)
				for _, b := range obs.Bots {
					counts[2] += len(b.Sessions)
					counts[3] += len(b.Jobs)
					counts[4] += len(b.Notes)
				}
			}
			fmt.Fprintf(&out, "case %d seed %d mails %d happenings %d sessions %d jobs %d notes %d %x\n", i, seed, counts[0], counts[1], counts[2], counts[3], counts[4], h.Sum(nil))
		}
	}
	const path = "testdata/activity.golden"
	if *update {
		err := os.MkdirAll("testdata", 0o755)
		if err == nil {
			err = os.WriteFile(path, []byte(out.String()), 0o600)
		}
		if err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if out.String() != string(want) {
		t.Fatalf("the invented activity changed:\n%s", out.String())
	}
}
