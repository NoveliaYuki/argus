package stacks

import (
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/growth"
)

// readable is the time a read of the shorter of two documents takes at least:
// long enough to tell from the noise, short enough that some of its runs, and
// some of a document 4 times as long, meet no other work.
const readable = 2 * time.Millisecond

// growthTurns is how often the two are read in turn, at least.
const growthTurns = 10

// mostLines is the longest of the documents that add an item a line: 4 times
// this many stay within maxYAMLItems.
const mostLines = 24000

// measure times read on documents of n and 4n units and returns the fastest
// read of each, with n. n is doubled from 500 until a read takes readable, or
// reaches most: a document refused at once never does.
func measure(doc func(n int) string, most int, read func(string)) (s, b time.Duration, n int) {
	at := func(n int) func() time.Duration {
		text := doc(n)
		return growth.Timed(func() { read(text) })
	}
	for n = 500; n < most; n *= 2 {
		if f := at(n); min(f(), f(), f()) >= readable {
			break
		}
	}
	n = min(n, most)
	s, b = growth.Fastest(growthTurns, at(n), at(4*n), growth.InStep)
	return s, b, n
}

// readInOnePass fails when the reader's time does not grow in step with the
// documents doc makes. The shortest of them is read first under the guard
// against a reader that never ends; what it says of these documents is the
// other tests' matter.
func readInOnePass(t *testing.T, doc func(n int) string, most int) {
	t.Helper()
	_, _ = parseQuickly(t, doc(500))
	s, b, n := measure(doc, most, func(text string) { _, _ = parseYAML(text) })
	t.Logf("%d units: %v, 4 times as many: %v", n, s, b)
	if !growth.InStep(s, b) {
		t.Errorf("4 times the length took %v after %v: not read in one pass", b, s)
	}
}

// units is the document of head, n times unit and tail.
func units(head, unit, tail string) func(n int) string {
	return func(n int) string { return head + strings.Repeat(unit, n) + tail }
}

// The reader does not look at the growing text of a list again and again,
// whether the list closes or not.
func TestFlowReaderGrowsWithTheDocument(t *testing.T) {
	for _, c := range []struct {
		name, head, line, tail string
	}{
		{"a list over many lines", "k: [\n", "[],\n", "]\n"},
		{"a list that never closes", "k: [\n", "[],\n", ""},
		{"open list on every line", "", "k: [\n", ""},
		{"open list, then plain lines", "k: [\n", "a: b\n", ""},
		{"open map, then items", "k: {\n", "a, \n", ""},
		{"open quote, then plain lines", "k: [\"\n", "a: b\n", ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			readInOnePass(t, units(c.head, c.line, c.tail), mostLines)
		})
	}
}

// Nor at the text of a long line: the odd documents of
// TestReaderEndsOnOddInput, at the lengths measure chooses.
func TestReaderGrowsWithALongLine(t *testing.T) {
	const most = 64000
	for _, c := range []struct{ name, head, unit, tail string }{
		{"nested items", "", "- ", "x\n"},
		{"nested keys", "", "a: ", "x\n"},
		{"nested items with keys", "", "- a: ", "x\n"},
		{"anchors", "", "&x ", "y\n"},
		{"tags", "", "!t ", "y\n"},
		{"anchored keys", "", "a: &x\n ", "y\n"},
		{"anchors on a value", "a: ", "&x ", "\n"},
		{"bangs", "a: ", "!", "\n"},
		{"double quotes", "a: ", "\"", "\n"},
		{"single quotes", "a: ", "'", "\n"},
		{"backslashes", "a: ", "\\", "\n"},
		{"escapes in an open list", "a: [", "\"\\", "\n"},
		{"colons in a list", "a: [", ":", "]\n"},
		{"colons in a map", "a: {", ":", "}\n"},
		{"spaced colons in a map", "a: {", ": ", "}\n"},
		{"keys in a list", "a: [", "a:", "]\n"},
	} {
		t.Run(c.name, func(t *testing.T) {
			limit := most
			if strings.Contains(c.unit, "\n") {
				limit = mostLines
			}
			readInOnePass(t, units(c.head, c.unit, c.tail), limit)
		})
	}
}

// A reader that reads again for every line fails the measure.
func TestTheGrowthMeasureFailsAQuadraticReader(t *testing.T) {
	seen := 0
	again := func(text string) {
		for at := 0; at < len(text); {
			at += strings.IndexByte(text[at:], '\n') + 1
			seen += strings.Count(text[:at], "[")
		}
	}
	s, b, n := measure(units("", "[],\n", ""), mostLines, again)
	t.Logf("%d lines: %v, 4 times as many: %v", n, s, b)
	if growth.InStep(s, b) || seen == 0 {
		t.Errorf("a quadratic reader passed: %v then %v", s, b)
	}
}
