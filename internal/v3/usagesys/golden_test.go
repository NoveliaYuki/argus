package usagesys

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"runtime"
	"sync"
	"testing"
	"time"

	"agentmonitor/internal/demoteam"
)

var goldenNow = time.Date(2031, 3, 14, 15, 9, 26, 0, time.UTC)

func hashed(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(b)
	return fmt.Sprintf("%x", sum[:12])
}

// ledger draws rows as agent-sys and the older ledger write them, under names
// that stand for bots, their worktrees, folders, jobs and refused names.
func ledger(r *rand.Rand, keyed bool) map[string]any {
	bots := []string{"-home-invented-bots-north", "-home-invented-bots-north--claude-worktrees-a", "north", "North", "harbor", "Harbor", "-srv-twin", "-opt-twin"}
	folders := []string{"-home-invented-Documents-Projects-atlas-web", "-home-invented-Projects-atlas-web", "-home-invented-Desktop-ledger", "-home-invented", "-home-invented----", "-home-invented-work-J-7", "-var-tmp-x", "atlas-web", "other folders", "Other folders", "project:one", "worker:J-12", "worker:token=hunter2hunter2", "token=hunter2hunter2", "-home-invented-aB3kD9fGh2JkLmN4pQrS5tUvW6xYz7AbC8", "", "~"}
	said := []string{"", "", "bot", "project", "other", "workers", "newer"}
	full := []string{"", "North", "Quill", "atlas-web", "Other folders", "-home-invented-Projects-atlas-web", "token=hunter2hunter2", "Harbor (harbor)"}
	rows := []any{}
	for range 1 + r.IntN(14) {
		names := bots
		if r.IntN(2) == 0 {
			names = folders
		}
		row := map[string]any{"bot": names[r.IntN(len(names))], "day": fmt.Sprintf("2031-03-%02d", 10+r.IntN(2)),
			"input": float64(r.IntN(9)), "output": float64(r.IntN(9)), "calls": float64(r.IntN(3))}
		if k := said[r.IntN(len(said))]; k != "" {
			row["kind"] = k
		}
		if n := full[r.IntN(len(full))]; n != "" {
			row["name"] = n
		}
		rows = append(rows, row)
	}
	if !keyed {
		return map[string]any{"rows": rows, "skipped": 1.0}
	}
	// The older keyed form is read in map order, so it holds one bot and day.
	row := rows[0].(map[string]any)
	return map[string]any{fmt.Sprintf("%s|%s", row["bot"], row["day"]): row, "none": map[string]any{}}
}

func TestDemoAndNamesGolden(t *testing.T) {
	t.Setenv("HOME", "/home/invented")
	got := ""
	got += "usage " + hashed(t, DemoUsage(goldenNow)) + "\n"
	early := time.Date(2031, 3, 10, 0, 30, 0, 0, time.UTC)
	got += "usage early " + hashed(t, DemoUsage(early)) + "\n"
	got += "weeks " + hashed(t, demoWeeks(goldenNow)) + "\n"
	var weeks []WeekView
	for back := range len(demoShapes) + 1 {
		weeks = append(weeks, demoWeek(goldenNow, demoteam.WeekStart(goldenNow, back).Format("2006-01-02")))
	}
	got += "week " + hashed(t, weeks) + "\n"
	got += "failures " + hashed(t, demoFailures(goldenNow)) + "\n"
	got += "failures early " + hashed(t, demoFailures(early)) + "\n"

	known := []Known{
		{ID: "north", Name: "North", Folder: "/home/invented/bots/north"},
		{ID: "harbor", Name: "Harbor"},
		{ID: "a", Name: "Twin", Folder: "/srv/twin", also: []string{"-srv-twin"}},
		{ID: "b", Name: "Twin", Folder: "/opt/twin"},
	}
	work := newWorkFolder("/home/invented/work")
	r := rand.New(rand.NewPCG(7, 8))
	docs := make([]map[string]any, 4000)
	for i := range docs {
		docs[i] = ledger(r, i%10 == 0)
	}
	named := make([]any, len(docs)*2)
	workers := min(max(runtime.GOMAXPROCS(0), 1), len(docs))
	var wg sync.WaitGroup
	for w := range workers {
		wg.Add(1)
		go func(start int) {
			defer wg.Done()
			for i := start; i < len(docs); i += workers {
				out, paths := nameSources(docs[i], known, work)
				named[i*2] = out
				named[i*2+1] = paths
			}
		}(w)
	}
	wg.Wait()
	got += "names " + hashed(t, named) + "\n"
	const want = "usage 31e84ebfe8bdbb244bbca309\nusage early 0718a12f97bbbbd3ba2bc925\nweeks b07def9e090abd12e6eb65af\nweek 2b8565449979565ab57c9b23\nfailures 6a740696379572306bc1fc2d\nfailures early 20e6b524ae3385da09f35bb0\nnames 2170c46225bd4facccca4c23\n"
	if got != want {
		t.Errorf("the answers changed:\n%s", got)
	}
}

func BenchmarkNameSources(b *testing.B) {
	doc := ledger(rand.New(rand.NewPCG(11, 12)), false)
	known := []Known{{ID: "north", Name: "North", Folder: "/home/invented/bots/north"}}
	work := newWorkFolder("/home/invented/work")
	for b.Loop() {
		nameSources(doc, known, work)
	}
}

func BenchmarkDemoUsage(b *testing.B) {
	for b.Loop() {
		DemoUsage(goldenNow)
	}
}
