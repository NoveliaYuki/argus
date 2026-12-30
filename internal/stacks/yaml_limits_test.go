package stacks

import (
	"fmt"
	"math/rand"
	"strings"
	"testing"
)

func TestFlowUnclosedOverManyLines(t *testing.T) {
	// A file of the largest size read (1 MiB) whose first flow list never
	// closes: the reader must not look at the growing text again and again.
	for _, c := range []struct{ name, text string }{
		{"open list on every line", strings.Repeat("k: [\n", 200000)},
		{"open list, then plain lines", "k: [\n" + strings.Repeat("a: b\n", 200000)},
		{"open map, then items", "k: {\n" + strings.Repeat("a, \n", 200000)},
		{"open quote, then plain lines", "k: [\"\n" + strings.Repeat("a: b\n", 200000)},
	} {
		t.Run(c.name, func(t *testing.T) {
			if _, err := parseQuickly(t, c.text); err == nil {
				t.Fatal("should be refused")
			}
		})
	}
}

// A list over many lines is read in one pass, whether it closes or not.
func TestFlowManyLinesAreQuick(t *testing.T) {
	const n = 90000
	body := strings.Repeat("[],\n", n)
	v, err := parseQuickly(t, "k: [\n"+body+"]\n")
	if err != nil {
		t.Fatal(err)
	}
	if got := len(asList(asMap(v)["k"])); got != n {
		t.Errorf("read %d items, want %d", got, n)
	}
	if _, err := parseQuickly(t, "k: [\n"+body); err == nil {
		t.Error("a list that never closes should be refused")
	}
}

func TestFlowHugeCollectionIsRefused(t *testing.T) {
	const n = 300000
	for _, c := range []struct{ name, text string }{
		{"list", "k: [" + strings.Repeat("a,", n) + "]\n"},
		{"empty items", "k: [" + strings.Repeat(",", n) + "]\n"},
		{"map", "k: {" + strings.Repeat("a: 1,", n) + "}\n"},
		{"nested lists", "k: [" + strings.Repeat("[a],", n) + "]\n"},
		{"block list", "k:\n" + strings.Repeat("- a\n", n)},
		{"block map", strings.Repeat("a: b\n", n)},
	} {
		t.Run(c.name, func(t *testing.T) {
			_, err := parseQuickly(t, c.text)
			if err == nil {
				t.Fatalf("%d items should be refused", n)
			}
			if !strings.Contains(err.Error(), "too many") {
				t.Errorf("error %q does not say it is too many", err)
			}
		})
	}
}

// Merging one big map into many others copies it each time: a small file
// must not grow into gigabytes that way.
func TestMergesCountTowardTheLimit(t *testing.T) {
	var b strings.Builder
	b.WriteString("x: &x {")
	for i := 0; i < 20000; i++ {
		fmt.Fprintf(&b, "k%d: 1, ", i)
	}
	b.WriteString("z: 1}\n")
	for i := 0; i < 1500; i++ {
		fmt.Fprintf(&b, "m%d:\n  <<: *x\n", i)
	}
	_, err := parseQuickly(t, b.String())
	if err == nil || !strings.Contains(err.Error(), "too many") {
		t.Fatalf("got %v, want a refusal for too many items", err)
	}
}

// A few merges of small maps, as compose files write them, still work.
func TestMergesOfSmallMapsStillWork(t *testing.T) {
	v, err := parseQuickly(t, "x: &x {a: 1, b: 2}\ny:\n  <<: *x\n  b: 3\nz:\n  <<:\n    - *x\n")
	if err != nil {
		t.Fatal(err)
	}
	m := asMap(v)
	if y := asMap(m["y"]); asString(y["a"]) != "1" || asString(y["b"]) != "3" {
		t.Errorf("y: %#v", y)
	}
	if z := asMap(m["z"]); asString(z["b"]) != "2" {
		t.Errorf("z: %#v", z)
	}
}

// Odd input for every part of the reader (block scalars, anchors, aliases,
// tags, flow maps, indentation): each document must end quickly, with a
// result or an error.
func TestReaderEndsOnOddInput(t *testing.T) {
	docs := []string{
		"", "\n", "---\n", "...\n", "- ", "-\n", "- -\n", "- - - -\n", "-\n-\n-\n", ":\n", ": x\n", "a:\n", "a: \n",
		"? a\n", "a: |\n", "a: >\n", "a: |\n\n\n\n", "a: >-\n  x\n\n\n", "a: |\nb: |\nc: |\n", "- |\n- |\n",
		"a: |\n  x\n y\n", "a: |\n    x\n  y\n   z\n", "a: |\n\tx\n",
		"a: &x\n", "a: &x\nb: *x\n", "&x\n", "&x &y\n", "&x &y z\n", "- &x\n- *x\n", "a: &x &y\n  b: 1\n",
		"a: &x [a, b]\nb: *x\n", "a: *x\n", "*x\n", "a: *\n", "a: &\n", "a: &x *x\n", "a: !\n", "a: !!\n", "a: !!str\n", "a: !t &x\n",
		"<<: *x\n", "a: &x {b: 1}\nc:\n  <<: *x\n", "<<: [*a, *b]\n", "<<:\n  - a\n",
		"\"\n", "'\n", "a: \"\n", "a: '\n", "a: \"x\n", "\"a\": 1\n", "\"a: 1\n", "'a': 1\n", "a: \"\\\n",
		"a: {b: &x [1], c: *x}\n", "a: {&x b: 1}\n", "a: {*x: 1}\n", "a: [&x, *x]\n", "a: [*x]\n", "a: [!t b]\n",
		"a: {b: |}\n", "a: [|, >]\n", "a: {:}\n", "a: {: 1}\n", "a: {,}\n", "a: {,,}\n", "a: [,]\n", "a: [,,]\n",
		"a: {b:}\n", "a: {b::c}\n", "a: {b: c: d}\n", "a: {b}\n", "a: {b c}\n", "a: {[a]: 1}\n", "a: {{a: 1}: 2}\n",
		"a: [a: 1]\n", "a: [a:b]\n", "a: [{]\n", "a: [}]\n", "a: {[}\n", "a: {]}\n", "a: {a: ]}\n", "a: {a: [}\n",
		"a: [ # c\n]\n", "a: [\n# c\n]\n", "a: [\n\n\n]\n", "a: {\n\n}\n", "a: [a,\n\n b]\n",
		"a:\n  - b\n  c: d\n", "a:\n- b\n c: d\n", "a:\n  b:\n c:\n", "  a: 1\nb: 2\n", "a: 1\n  b: 2\n",
		"a:\n  - b\n -c\n", "- a\n - b\n", "- a: 1\n  b: 2\n - c\n", "- - a\n  - b\n- c\n",
		"\t- a\n", " \t- a\n", "a:\t1\n", "a: 1 # c\n# c\n", "%YAML 1.2\n---\na: 1\n", "a: 1\n---\nb: 2\n",
		"\xef\xbb\xbfa: 1\n", "a: 1\r\nb: 2\r\n", "a: \x00\n", "\x00", "a: \xff\n",
		strings.Repeat("- ", 5000) + "x\n",
		strings.Repeat("a: ", 5000) + "x\n",
		strings.Repeat("- a: ", 5000) + "x\n",
		strings.Repeat("&x ", 5000) + "y\n",
		strings.Repeat("!t ", 5000) + "y\n",
		strings.Repeat("a: &x\n ", 3000) + "y\n",
		"a: " + strings.Repeat("&x ", 100000) + "\n",
		"a: " + strings.Repeat("!", 100000) + "\n",
		"a: " + strings.Repeat("\"", 100001) + "\n",
		"a: " + strings.Repeat("'", 100001) + "\n",
		"a: " + strings.Repeat("\\", 100001) + "\n",
		"a: [" + strings.Repeat("\"\\", 50000) + "\n",
		"a: [" + strings.Repeat(":", 100000) + "]\n",
		"a: {" + strings.Repeat(":", 100000) + "}\n",
		"a: {" + strings.Repeat(": ", 100000) + "}\n",
		"a: [" + strings.Repeat("a:", 100000) + "]\n",
	}
	for i := 0; i < 40; i++ {
		d := strings.Repeat("  ", i)
		docs = append(docs, strings.Repeat("a:\n", 1)+d+"b: |\n"+d+"  x\n"+d+"c: >\n")
	}
	for _, d := range docs {
		if _, err := parseQuickly(t, d); err != nil && err.Error() == "" {
			t.Errorf("%q: empty error", shorten(d))
		}
	}
}

// A fixed pseudo-random mix of the characters the reader treats as
// structure: whatever comes out, it comes out quickly and without a panic.
func TestReaderEndsOnRandomInput(t *testing.T) {
	const alphabet = "[]{}:,\"'&*!|>-#\n  \\ab1~<?%\t."
	rng := rand.New(rand.NewSource(44))
	for i := 0; i < 20000; i++ {
		n := 1 + rng.Intn(40)
		var b strings.Builder
		for j := 0; j < n; j++ {
			b.WriteByte(alphabet[rng.Intn(len(alphabet))])
		}
		doc := b.String()
		if _, err := parseQuickly(t, doc); err != nil && err.Error() == "" {
			t.Fatalf("%q: empty error", doc)
		}
	}
}
