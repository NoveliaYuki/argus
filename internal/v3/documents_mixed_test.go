//go:build !windows

package v3

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

// A criterion written by hand as a line of text costs no other entry its
// evidence, and a report it names opens by the same rule as one named anywhere.
func TestACriterionInWordsCostsNoOtherItsReport(t *testing.T) {
	home := reportHome(t)
	other := filepath.Join(home, "work/borealis/notes.md")
	if err := os.MkdirAll(filepath.Dir(other), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(other, []byte("# Notes\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	bin, _, _ := fakeAsys(t, `case "$3" in
T-5) cat <<'EOF'
{"schema":1,"task":"T-5","project":"atlas","done_means":["The report is in work/atlas/specs/first-report.md, not in work/atlas/lane/leak.md or work/borealis/notes.md",{"n":2,"evidence":"runs/T-5/J-7/result-notes.md"},3,null,["work/atlas/lane/inside.md"],{"text":"no proof yet"},"and work/atlas/lane/full.md"]}
EOF
;;
T-6) echo '{"schema":1,"task":"T-6","project":"atlas","done_means":"All of it is in work/atlas/specs/first-report.md."}' ;;
*) echo "unknown $3" >&2; exit 1 ;;
esac`)
	o := liveOpts(bin)
	o.Home = home
	_, ts := newServer(t, o)
	for id, want := range map[string][]string{
		"T-5": {"work/atlas/specs/first-report.md", "runs/T-5/J-7/result-notes.md", "work/atlas/lane/full.md"},
		"T-6": {"work/atlas/specs/first-report.md"},
	} {
		_, m := get(t, ts.URL+"/api/v3/task/"+id)
		var got []string
		for _, n := range arr(m["documents"]) {
			got = append(got, n.(string))
		}
		if !slices.Equal(got, want) {
			t.Errorf("%s names as openable %q, want %q", id, got, want)
		}
		for _, name := range want {
			if code, m := askFor(t, ts.URL, id, name); code != 200 {
				t.Errorf("%s %s does not open: %d %v", id, name, code, m["error"])
			}
		}
	}
	for _, name := range []string{"work/atlas/lane/leak.md", "work/borealis/notes.md"} {
		if code, _ := askFor(t, ts.URL, "T-5", name); code != 404 {
			t.Errorf("%s, outside the task's folders, is answered %d", name, code)
		}
	}
}
