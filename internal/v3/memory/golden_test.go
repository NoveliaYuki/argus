package memory

import (
	"crypto/sha256"
	"fmt"
	"strings"
	"testing"
	"time"
)

// The demo search and the check of the live graph keep their answers, the
// first fault of an answer with several included.
func TestSearchAndGraphGolden(t *testing.T) {
	d := newDemoStore(time.Date(2031, 3, 14, 15, 9, 26, 0, time.UTC))
	h := sha256.New()
	for _, q := range []string{"", "  ...  ", "budget", "Budget TOKENS", "money", "crash lock", "the", "a", "owner words", "slow tests", "zzz", "rules release", "ship", "safe", "v", "2", "retry with back-off", strings.Repeat("x ", 100)} {
		for _, semantic := range []bool{false, true} {
			b, err := d.searchJSON(q, semantic)
			fmt.Fprintf(h, "%s %v\n", b, err)
		}
	}
	got := fmt.Sprintf("search %x\n", h.Sum(nil)[:12])
	h.Reset()
	many := func(one string, n int) string { return "[" + strings.TrimSuffix(strings.Repeat(one+",", n), ",") + "]" }
	for _, in := range []string{
		``, `[]`, `{`, `{}`, `{"schema":2}`, `{"schema":1}`,
		`{"schema":1,"nodes":{},"edges":[]}`, `{"schema":1,"nodes":[],"edges":1}`, `{"schema":1,"nodes":[]}`,
		`{"schema":1,"nodes":[1],"edges":[]}`, `{"schema":1,"nodes":[{"id":"x"}],"edges":[]}`,
		`{"schema":1,"nodes":[{"id":"abc"},{"id":"../x"}],"edges":[]}`,
		`{"schema":1,"nodes":` + many(`{"id":"../x"}`, MaxNodes+1) + `,"edges":[]}`,
		`{"schema":1,"nodes":[{"id":"../x"}],"edges":` + many(`{}`, MaxEdges+1) + `}`,
		`{"schema":1,"nodes":[{"id":"abc","title":"token=hunter2hunter2","confidence":"unsourced"}],"edges":[{"from":"abc","to":"abc"}],"namespaces":["a"],"generated_at":"password: hunter2hunter2","extra":1,"origin":"elsewhere"}`,
	} {
		b, err := checkGraph([]byte(in), "")
		fmt.Fprintf(h, "%s %v\n", b, err)
	}
	got += fmt.Sprintf("graph %x\n", h.Sum(nil)[:12])
	const want = "search 0dfa00398766cdb1330a7fb1\ngraph a525d584db1860ccf9205f86\n"
	if got != want {
		t.Errorf("the answers changed:\n%s", got)
	}
}

func BenchmarkDemoSearch(b *testing.B) {
	d := newDemoStore(time.Date(2031, 3, 14, 15, 9, 26, 0, time.UTC))
	for b.Loop() {
		if _, err := d.searchJSON("budget tokens", true); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkCheckGraph(b *testing.B) {
	in := []byte(`{"schema":1,"nodes":[` + strings.TrimSuffix(strings.Repeat(`{"id":"note-1","title":"An invented note"},`, 500), ",") + `],"edges":[]}`)
	for b.Loop() {
		if _, err := checkGraph(in, ""); err != nil {
			b.Fatal(err)
		}
	}
}
