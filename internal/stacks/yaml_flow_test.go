package stacks

import (
	"fmt"
	"reflect"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// parseLimit is how long one document may take in these tests. A reader
// that loops forever must fail a test, not hang the run; one that is only
// slow, on a loaded machine, must not. A reader that grows as it loops is
// caught sooner, by memoryGuard. How the reader's time grows with the
// document is measured in yaml_growth_test.go.
const parseLimit = time.Minute

// memoryGuard is the heap size at which a document that is still running
// counts as runaway growth.
const memoryGuard = 1 << 30

// runaway is set when a document did not finish: its goroutine cannot be
// stopped, so later documents of the same run are not started on top of it.
var runaway atomic.Bool

type parsed struct {
	v   any
	err error
	pan any
}

// parseQuickly runs parseYAML in a goroutine of its own and fails the test
// when it does not return within parseLimit, when the heap grows past
// memoryGuard meanwhile, or when it panics.
func parseQuickly(t *testing.T, text string) (any, error) {
	t.Helper()
	if runaway.Load() {
		t.Fatal("an earlier document is still running; not starting another one")
	}
	done := make(chan parsed, 1)
	go func() {
		var r parsed
		defer func() {
			if p := recover(); p != nil {
				r.pan = p
			}
			done <- r
		}()
		r.v, r.err = parseYAML(text)
	}()
	deadline := time.NewTimer(parseLimit)
	defer deadline.Stop()
	tick := time.NewTicker(20 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case r := <-done:
			if r.pan != nil {
				t.Fatalf("parseYAML(%q) panicked: %v", shorten(text), r.pan)
			}
			return r.v, r.err
		case <-tick.C:
			var m runtime.MemStats
			runtime.ReadMemStats(&m)
			if m.HeapAlloc > memoryGuard {
				runaway.Store(true)
				t.Fatalf("parseYAML(%q) is still running and its heap is %d MiB: it does not stop", shorten(text), m.HeapAlloc>>20)
			}
		case <-deadline.C:
			runaway.Store(true)
			t.Fatalf("parseYAML(%q) did not return within %v: it does not stop", shorten(text), parseLimit)
		}
	}
}

func shorten(s string) string {
	if len(s) > 40 {
		return fmt.Sprintf("%s... (%d bytes)", s[:40], len(s))
	}
	return s
}

func TestFlowRefusesBrokenDocuments(t *testing.T) {
	deep := strings.Repeat("[", 100000)
	cases := []struct {
		name string
		text string
		want string // a part of the message
	}{
		{"list closed by a brace", "k: [a}\n", "}"},
		{"map closed by a bracket", "k: {a: 1]\n", "]"},
		{"nested map closed by a bracket", "k: [a, {b: c]}\n", "]"},
		{"list closed by a brace after a comma", "k: [a, b,}\n", "}"},
		{"map closed by a bracket after a comma", "k: {a: 1,]\n", "]"},
		{"empty list closed by a brace", "k: [}\n", "}"},
		{"empty map closed by a bracket", "k: {]\n", "]"},
		{"nested list closed by a brace", "k: [[a}]\n", "}"},
		{"mismatch in a list of a block list", "- [a}\n- b\n", "}"},
		{"mismatch alone on its line", "[a}\n", "}"},
		{"mismatch over two lines", "k: [a,\n  b}\n", "}"},
		{"three open brackets", "[[[\n", "not closed"},
		{"three open brackets after a key", "k: [[[\n", "not closed"},
		{"one open brace", "{\n", "not closed"},
		{"one open bracket", "[\n", "not closed"},
		{"list not closed", "k: [a, b\n", "not closed"},
		{"map not closed", "k: {a: 1\n", "not closed"},
		{"map not closed after a comma", "k: {a: 1,\n", "not closed"},
		{"open quote in a list", "k: [\"a, b]\n", "not closed"},
		{"open single quote in a list", "k: ['a, b]\n", "not closed"},
		{"open quote in a map", "k: {\"a: 1}\n", "not closed"},
		{"open quote as a map value", "k: {a: \"b}\n", "not closed"},
		{"backslash at the end of a quote", "k: [a, \"b\\\n", "not closed"},
		{"extra closer", "k: [a]]\n", "unexpected"},
		{"extra brace", "k: {a: 1}}\n", "unexpected"},
		{"extra closer after an apostrophe", "k: [x'y, [a', b]]\n", "unexpected"},
		{"very deep nesting, not closed", "k: " + deep + "\n", ""},
		{"very deep nesting, closed", "k: " + deep + strings.Repeat("]", 100000) + "\n", "deeply"},
		{"very deep nesting, mismatched", "k: " + deep + strings.Repeat("}", 100000) + "\n", ""},
		{"deep maps", "k: " + strings.Repeat("{a: ", 5000) + "1" + strings.Repeat("}", 5000) + "\n", "deeply"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			v, err := parseQuickly(t, c.text)
			if err == nil {
				t.Fatalf("%q should be refused, got %#v", shorten(c.text), v)
			}
			if !strings.Contains(err.Error(), c.want) {
				t.Errorf("%q: error %q does not mention %q", shorten(c.text), err, c.want)
			}
		})
	}
}

// A lone closer is not a flow collection; the reader keeps it as the text
// it is (as it always did) and, above all, does not loop on it.
func TestFlowLoneClosersAreText(t *testing.T) {
	for _, c := range []struct{ text, want string }{
		{"]\n", "]"},
		{"}\n", "}"},
		{"k: ]\n", "]"},
		{"k: }\n", "}"},
	} {
		v, err := parseQuickly(t, c.text)
		if err != nil {
			t.Errorf("%q: %v", c.text, err)
			continue
		}
		if m := asMap(v); m != nil {
			v = m["k"]
		}
		if v != any(c.want) {
			t.Errorf("%q: got %#v, want %q", c.text, v, c.want)
		}
	}
}

// What the reader accepts keeps its result.
func TestFlowValidDocumentsKeepTheirResult(t *testing.T) {
	cases := []struct {
		text string
		want any
	}{
		{"k: []\n", map[string]any{"k": []any{}}},
		{"k: {}\n", map[string]any{"k": map[string]any{}}},
		{"k: [a, b]\n", map[string]any{"k": []any{"a", "b"}}},
		{"k: [a, b,]\n", map[string]any{"k": []any{"a", "b"}}},
		{"k: [a, , b]\n", map[string]any{"k": []any{"a", nil, "b"}}},
		{"k: {a[0]: 1}\n", map[string]any{"k": map[string]any{"a[0]": "1"}}},
		{"k: {[a]: 1}\n", map[string]any{"k": map[string]any{"[a]": "1"}}},
		{"k: [a b]\n", map[string]any{"k": []any{"a b"}}},
		{"k: [\"a]\", 'b}']\n", map[string]any{"k": []any{"a]", "b}"}}},
		{"k: {a: 1, b: [x, y], c: {d: ~}}\n", map[string]any{"k": map[string]any{
			"a": "1", "b": []any{"x", "y"}, "c": map[string]any{"d": nil}}}},
		{"k: {a, b: 2}\n", map[string]any{"k": map[string]any{"a": nil, "b": "2"}}},
		{"k: [[a], [b, [c]]]\n", map[string]any{"k": []any{[]any{"a"}, []any{"b", []any{"c"}}}}},
		{"k: [a,\n  b,  # note\n  c]\n", map[string]any{"k": []any{"a", "b", "c"}}},
		{"k: {a: \"x, y\",\n  b: 'it''s'}\n", map[string]any{"k": map[string]any{"a": "x, y", "b": "it's"}}},
		{"- [a, b]\n- {c: d}\n", []any{[]any{"a", "b"}, map[string]any{"c": "d"}}},
		{"k: [\"a\\\"]\"]\n", map[string]any{"k": []any{"a\"]"}}},
	}
	for _, c := range cases {
		v, err := parseQuickly(t, c.text)
		if err != nil {
			t.Errorf("%q: %v", c.text, err)
			continue
		}
		if !reflect.DeepEqual(v, c.want) {
			t.Errorf("%q: got %#v, want %#v", c.text, v, c.want)
		}
	}
}
