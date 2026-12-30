package suites

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// updateGolden writes the golden files anew. They hold what this package
// answered before its functions were cut: write them again only for a change
// of behaviour that is meant.
var updateGolden = flag.Bool("update-golden", false, "write the golden files anew")

func sameAsGolden(t *testing.T, name string, got []byte) {
	t.Helper()
	path := filepath.Join("testdata", name)
	if *updateGolden {
		must(t, os.MkdirAll("testdata", 0o755))
		must(t, os.WriteFile(path, got, 0o644))
		return
	}
	want, err := os.ReadFile(path)
	must(t, err)
	if !bytes.Equal(got, want) {
		t.Errorf("%s differs:\n%s", name, got)
	}
}

func must(t testing.TB, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// manyEntries is a list of n invented entries of one project.
func manyEntries(prefix, project, result string, n int) string {
	var out []string
	for i := range n {
		out = append(out, fmt.Sprintf(`{"id":"%s%d","project":%q,"result":%q,"finished":%d,"log":"%s%d.log"}`,
			prefix, i, project, result, 1700000000+i, prefix, i))
	}
	return strings.Join(out, ",")
}

func goldenQueues() []struct{ name, queue string } {
	full := `{"version":1,"max_parallel":2,"projects":["Pond","reed","",` + strings.Repeat(`"x",`, 70) + `"late"],
"running":[{"id":"r1","project":"pond","commit":"ABCDEF0123456789","started":"2026-04-01T10:00:00Z","log":"r1.log","reason":"Publish"},
 {"id":"r1","project":"pond"},{"id":"bad id","project":"pond"}],
"waiting":[{"id":"w1","project":"Reed","note":"draft 7","card":"RD-1","queued":1700000000},
 {"id":"w2","project":"reed","card":"../x","reason":"nonsense","why":{"kind":"count","text":"ten merges"}},{"id":"r1"}],
"history":[{"id":"h1","project":"pond","result":"red","finished":"2026-04-01T09:00:00Z","started":"2026-04-01T08:00:00Z","card":"PD-2","commit":"token sk-abcdefghijklmnopqrstuvwxyz123456","log":"h1.log"},
 {"id":"h2","project":"Pond","result":"green","finished":"2026-04-01T07:00:00Z"},
 {"id":"h3","project":"reed","result":"cancelled","finished":"2026-04-01T11:00:00Z"},
 {"id":"h4","project":"reed","result":"GREEN","started":"2026-04-01T06:00:00Z"},
 {"id":"h5","project":"moss","result":"odd","queued":"2026-04-01T05:00:00Z"},
 {"kind":"Power","id":"p1"},{"id":"h1","project":"pond"},{"id":""}]}`
	return []struct{ name, queue string }{
		{"full", full},
		{"empty", `{"version":1}`},
		{"not json", `{{{`},
		{"another version", `{"version":2}`},
		{"a wrong type", `{"version":1,"running":7}`},
		{"parallel below", `{"version":1,"max_parallel":-1}`},
		{"parallel above", `{"version":1,"max_parallel":1000}`},
		{"too many", `{"version":1,"running":[` + manyEntries("r", "pond", "", MaxRunning+2) + `],"waiting":[` + manyEntries("w", "pond", "", MaxWaiting+2) +
			`],"history":[` + manyEntries("h", "pond", "green", HistoryPerProject+5) + `,` + manyEntries("i", "reed", "red", MaxHistoryRead) + `]}`},
		{"a long history of many", `{"version":1,"history":[` + manyEntries("a", "a", "green", 50) + `,` + manyEntries("b", "b", "green", 50) + `,` +
			manyEntries("c", "c", "red", 50) + `,` + manyEntries("d", "d", "green", 50) + `,` + manyEntries("e", "e", "green", 50) + `]}`},
		{"too large", `{"version":1,"x":"` + strings.Repeat("y", MaxQueueBytes) + `"}`},
	}
}

func TestReadingAnswersTheSame(t *testing.T) {
	var out bytes.Buffer
	now := time.Date(2026, 4, 2, 0, 0, 0, 0, time.UTC)
	tell := func(name string, set Settings) {
		v, logs := read(set, now)
		b, err := json.Marshal(v)
		must(t, err)
		text := strings.ReplaceAll(string(b), filepath.Dir(set.Dir), "")
		if len(text) > 4000 {
			text = fmt.Sprintf("%s ... %d running %d waiting %d history, projects %v, red %v, reds %v", text[:600],
				len(v.Running), len(v.Waiting), len(v.History), v.Projects, v.Red, v.Reds)
		}
		var l []string
		for _, id := range slices.Sorted(maps.Keys(logs)) {
			l = append(l, id+"="+logs[id])
		}
		if len(l) > 20 {
			l = append(l[:20], fmt.Sprintf("of %d", len(l)))
		}
		fmt.Fprintf(&out, "## %s\n%s\nlogs %v\n", name, text, l)
	}
	dir := filepath.Join(t.TempDir(), "queue")
	set := Settings{Dir: dir}
	tell("no folder", set)
	must(t, os.Mkdir(dir, 0o755))
	tell("no file", set)
	path := filepath.Join(dir, QueueFile)
	for _, c := range goldenQueues() {
		must(t, os.WriteFile(path, []byte(c.queue), 0o644))
		tell(c.name, set)
	}
	must(t, os.WriteFile(path, []byte(`{"version":1}`), 0o644))
	tell("with a tool", Settings{Dir: dir, Command: "/x/tool"})
	must(t, os.Remove(path))
	must(t, os.Mkdir(path, 0o755))
	tell("a folder for the file", set)
	tell("a file for the folder", Settings{Dir: filepath.Join(path, "..", "..", "queue", QueueFile)})
	sameAsGolden(t, "reading.golden", out.Bytes())
}

func TestCheckingAnswersTheSame(t *testing.T) {
	s := New(nil, nil, nil)
	ready := View{Waiting: []Entry{{ID: "w1"}, {ID: "w2"}}, Running: []Entry{{ID: "r1"}}}
	var actions []Action
	for _, verb := range []string{"reorder", "cancel", "drop", ""} {
		for _, id := range []string{"w1", "r1", "gone", "../x", ""} {
			for _, place := range []Action{{}, {Before: "w2"}, {After: "w2"}, {Top: true}, {Bottom: true}, {Before: "w2", Top: true},
				{Before: "w1"}, {After: "r1"}, {After: "../x"}, {Before: "gone"}, {Before: "w2", After: "w2"}} {
				place.Action, place.ID = verb, id
				actions = append(actions, place)
			}
		}
	}
	var out bytes.Buffer
	for _, set := range []Settings{{}, {Dir: "/q"}, {Command: "/x"}, {Dir: "/q", Command: "/x"}} {
		s.set, s.view = set, ready
		for _, a := range actions {
			b := a
			err := s.check(&b)
			var r refusal
			switch {
			case err == nil:
				fmt.Fprintf(&out, "%q %+v: allowed %v\n", set.Dir+" "+set.Command, a, Args(b))
			case errors.As(err, &r):
				fmt.Fprintf(&out, "%q %+v: %d %s\n", set.Dir+" "+set.Command, a, r.status, r.msg)
			default:
				t.Fatal(err)
			}
		}
	}
	sameAsGolden(t, "checking.golden", out.Bytes())
}

func BenchmarkRead(b *testing.B) {
	dir := b.TempDir()
	q := `{"version":1,"waiting":[` + manyEntries("w", "pond", "", 100) + `],"history":[` + manyEntries("h", "pond", "green", 250) + `,` +
		manyEntries("i", "reed", "red", 250) + `]}`
	must(b, os.WriteFile(filepath.Join(dir, QueueFile), []byte(q), 0o644))
	now := time.Now()
	b.ReportAllocs()
	for b.Loop() {
		read(Settings{Dir: dir}, now)
	}
}
