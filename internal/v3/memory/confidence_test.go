package memory

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The demo notes carry every value of confidence the pages know; "stated" is the usual one.
func TestDemoConfidenceValues(t *testing.T) {
	ts := serve(New(Options{Demo: true}))
	defer ts.Close()
	_, g := get(t, ts.URL+"/api/v3/memory/graph")
	count := map[string]int{}
	for _, n := range g["nodes"].([]any) {
		count[n.(map[string]any)["confidence"].(string)]++
	}
	for _, v := range []string{"measured", "estimated", "stated", "unsourced"} {
		if count[v] == 0 {
			t.Errorf("no demo note is %s: %v", v, count)
		}
		if v != "stated" && count[v] >= count["stated"] {
			t.Errorf("%s is as usual as stated: %v", v, count)
		}
	}
	if len(count) != 4 {
		t.Errorf("demo confidence values: %v", count)
	}
}

// The demo's unsourced notes are one or two, and none of them states a source.
func TestDemoUnsourcedNotesStateNoSource(t *testing.T) {
	ts := serve(New(Options{Demo: true}))
	defer ts.Close()
	_, g := get(t, ts.URL+"/api/v3/memory/graph")
	unsourced := 0
	for _, v := range g["nodes"].([]any) {
		n := v.(map[string]any)
		if n["confidence"] != "unsourced" {
			continue
		}
		unsourced++
		_, note := get(t, ts.URL+"/api/v3/memory/note/"+n["id"].(string))
		if note["source"] != "" || note["confidence"] != "unsourced" {
			t.Errorf("%s is unsourced and states %q (%v)", n["id"], note["source"], note["confidence"])
		}
	}
	if unsourced < 1 || unsourced > 2 {
		t.Errorf("%d demo notes are unsourced, want one or two", unsourced)
	}
}

// A note filed as unsourced that states a source is stated, in the map (its
// source read from the note's file) and in the note; one that states none
// stays unsourced.
func TestLiveUnsourcedWithASourceIsStated(t *testing.T) {
	const sourced, bare = "20261222-with-a-source-0001", "20261222-without-one-0002"
	node := func(id string) string {
		return `{"id":"` + id + `","title":"A","confidence":"unsourced","status":"active"}`
	}
	note := func(id, source string) string {
		return `{"id":"` + id + `","source":` + source + `,"confidence":"unsourced","body":"text"}`
	}
	cases := `case "$2" in
graph) printf '%s' '{"schema":1,"nodes":[` + node(sourced) + `,` + node(bare) + `],"edges":[],"namespaces":[]}' ;;
read) case "$3" in
  ` + sourced + `) printf '%s' '` + note(sourced, `"owner chat, at night"`) + `' ;;
  ` + bare + `) printf '%s' '` + note(bare, `"n/a"`) + `' ;;
  esac ;;
esac
`
	store := t.TempDir()
	dir := filepath.Join(store, "common", "policy")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	for id, source := range map[string]string{sourced: `"owner chat, at night"`, bare: `"n/a"`} {
		file := "---\nid: \"" + id + "\"\nsource: " + source + "\nconfidence: \"unsourced\"\n\nsource: not front matter\n"
		if err := os.WriteFile(filepath.Join(dir, id+".md"), []byte(file), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	s, _ := liveService(t, cases, func(o *Options) { o.Store = store })
	ts := serve(s)
	defer ts.Close()
	_, g := get(t, ts.URL+"/api/v3/memory/graph")
	got := map[string]any{}
	for _, v := range g["nodes"].([]any) {
		n := v.(map[string]any)
		got[n["id"].(string)] = n["confidence"]
		if _, ok := n["source"]; ok {
			t.Error("the map gives a source away")
		}
	}
	for id, want := range map[string]string{sourced: "stated", bare: "unsourced"} {
		if got[id] != want {
			t.Errorf("map: %s is %v, want %s", id, got[id], want)
		}
		if _, n := get(t, ts.URL+"/api/v3/memory/note/"+id); n["confidence"] != want {
			t.Errorf("note: %s is %v, want %s", id, n["confidence"], want)
		}
	}
}

// Without the note's file (no store, or a store that lacks it) the map and the
// note say the word as written, whichever is asked first, though the note's
// answer gives a source.
func TestLiveUnsourcedWithoutTheFileSaysOneWord(t *testing.T) {
	const id = "20261222-with-a-source-0001"
	cases := `case "$2" in
graph) printf '%s' '{"schema":1,"nodes":[{"id":"` + id + `","title":"A","confidence":"unsourced","status":"active"}],"edges":[],"namespaces":[]}' ;;
read) printf '%s' '{"id":"` + id + `","source":"T-3","confidence":"unsourced","body":"text"}' ;;
esac
`
	for name, store := range map[string]string{"no store": "", "a store without the file": t.TempDir()} {
		s, _ := liveService(t, cases, func(o *Options) { o.Store = store })
		ts := serve(s)
		note := func(when string) {
			_, n := get(t, ts.URL+"/api/v3/memory/note/"+id)
			if n["confidence"] != "unsourced" || n["source"] != "T-3" {
				t.Errorf("%s, note %s: %v with source %v", name, when, n["confidence"], n["source"])
			}
		}
		note("before the map")
		_, g := get(t, ts.URL+"/api/v3/memory/graph")
		if got := g["nodes"].([]any)[0].(map[string]any)["confidence"]; got != "unsourced" {
			t.Errorf("%s, map: %v", name, got)
		}
		note("after the map")
		s.Invalidate()
		note("after the map is dropped")
		ts.Close()
	}
}

// The front matter ends at a blank line or at a closing "---": a "source" line
// after either is the note's text.
func TestFrontMatterSourceEnds(t *testing.T) {
	for file, want := range map[string]string{
		"---\nid: \"a\"\nsource: \"T-1\"\n\ntext\n":           "T-1",
		"---\nsource: T-1\n---\ntext\n":                       "T-1",
		"---\r\nid: \"a\"\r\n---\r\nsource: the body\r\n":     "",
		"---\nid: \"a\"\n---\nsource: the body\n":             "",
		"---\nid: \"a\"\n\nsource: the body\n":                "",
		"---\n---\nsource: the body\n":                        "",
		"id: \"a\"\nsource: \"not front matter at all\"\n":    "",
		"---\nid: \"a\"\nsource: \"T-1\"\n---\nsource: x\n\n": "T-1",
	} {
		path := filepath.Join(t.TempDir(), "n.md")
		if err := os.WriteFile(path, []byte(file), 0o644); err != nil {
			t.Fatal(err)
		}
		if got := frontMatterSource(path); got != want {
			t.Errorf("%q: %q, want %q", file, got, want)
		}
	}
}

// Words that name nothing are no source.
func TestShownConfidence(t *testing.T) {
	for _, source := range []string{"", " ", "-", "None", "n/a", "not known", "TBD", "unsourced"} {
		if got := shownConfidence("unsourced", source); got != "unsourced" {
			t.Errorf("source %q: %s", source, got)
		}
	}
	for _, source := range []string{"T-1", "J-196", "ledger", "чат"} {
		if got := shownConfidence("unsourced", source); got != "stated" {
			t.Errorf("source %q: %s", source, got)
		}
		if got := shownConfidence("measured", source); got != "measured" {
			t.Errorf("measured with %q: %s", source, got)
		}
	}
}

// A value of confidence reaches the pages as the program wrote it, also one nothing here knows
// (an unsourced note that states a source is the one exception, below).
func TestLiveConfidencePassesAsWritten(t *testing.T) {
	for _, v := range []string{"measured", "estimated", "stated", "rumoured"} {
		s, _ := liveService(t, strings.ReplaceAll(allCases, `"confidence":"measured"`, `"confidence":"`+v+`"`), nil)
		ts := serve(s)
		_, g := get(t, ts.URL+"/api/v3/memory/graph")
		if got := g["nodes"].([]any)[0].(map[string]any)["confidence"]; got != v {
			t.Errorf("graph says %v for %s", got, v)
		}
		if _, n := get(t, ts.URL+"/api/v3/memory/note/20261220-rule-3f2a"); n["confidence"] != v {
			t.Errorf("note says %v for %s", n["confidence"], v)
		}
		ts.Close()
	}
}
