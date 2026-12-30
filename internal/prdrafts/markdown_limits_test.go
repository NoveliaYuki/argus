package prdrafts

import (
	"regexp"
	"strings"
	"testing"
)

// Both modes of the renderer.
var renderModes = map[string]func(string) string{"plain": RenderMarkdown, "github": RenderMarkdownGitHub}

const cutNote = `<p class="md-cut">`

// scalingSize is the full size of the scaling tests: the largest body, and
// less under the race detector, which slows the renderer about tenfold.
func scalingSize() int {
	if raceDetector {
		return 32 << 10
	}
	return MaxBodySize
}

// filled is head and then unit again and again, size bytes at most.
func filled(size int, head, unit string) string {
	return head + strings.Repeat(unit, max(0, size-len(head))/len(unit))
}

// longRef defines "[a]" with an address of n characters.
func longRef(n int) string {
	const start = "http://x.example/"
	return "[a]: " + start + strings.Repeat("a", n-len(start)) + "\n\n"
}

// share is n for the largest body and in proportion for a smaller one.
func share(n, size int) int { return n * size / MaxBodySize }

// Definitions and what uses them over and over.
var reusedReferences = map[string]func(size int) string{
	"refused address": func(size int) string {
		return longRef(share(120000, size)) + strings.Repeat("[a] ", share(30000, size))
	},
	"refused address of images": func(size int) string {
		return longRef(share(120000, size)) + strings.Repeat("![a] ", share(28000, size))
	},
	"title": func(size int) string {
		title := strings.Repeat("t ", share(60000, size))
		return "[a]: http://x.example/ \"" + title + "\"\n\n" + strings.Repeat("[a] ", share(30000, size))
	},
	"address in a paragraph":  func(size int) string { return filled(size, longRef(share(8190, size)), "[a]") },
	"address in table cells":  func(size int) string { return filled(size, longRef(share(8190, size))+"h|h\n-|-\n", "[a]|[a]\n") },
	"address in list items":   func(size int) string { return filled(size, longRef(share(8190, size)), "- [a]\n") },
	"address in one item":     func(size int) string { return filled(size, longRef(share(8190, size))+"- ", "[a]") },
	"address in a footnote":   func(size int) string { return filled(size, longRef(share(8190, size))+"x[^1]\n\n[^1]: b ", "[a]") },
	"address in a heading":    func(size int) string { return filled(size, longRef(share(8190, size))+"# ", "[a]") },
	"references to footnotes": func(size int) string { return filled(size, "[^1]: x\n\n", "[^1] ") },
	"images without text":     func(size int) string { return filled(size, longRef(share(8190, size)), "![](u)") },
}

// The two tests of time run their cases one at a time: timed side by side
// they would be each other's load.
func TestReusedReferencesLinearTime(t *testing.T) {
	for name, gen := range reusedReferences {
		for mode, render := range renderModes {
			t.Run(name+"/"+mode, func(t *testing.T) {
				out := assertLinearTo(t, name, scalingSize(), gen, render)
				if len(out) > mdMaxOutput+(1<<20) {
					t.Errorf("output of %d bytes", len(out))
				}
				checkClosed(t, out)
			})
		}
	}
}

// checkClosed fails when an element the renderer opened is left open or is
// closed twice.
func checkClosed(t *testing.T, out string) {
	t.Helper()
	for _, tag := range []string{"p", "a", "em", "strong", "span", "sup", "ul", "li", "table", "thead", "tbody", "tr", "td", "div", "section"} {
		opened := strings.Count(out, "<"+tag+">") + strings.Count(out, "<"+tag+" ")
		if closed := strings.Count(out, "</"+tag+">"); opened != closed {
			t.Errorf("<%s> opened %d times, closed %d times", tag, opened, closed)
		}
	}
}

func TestOutputLimitInsideBlocks(t *testing.T) {
	t.Parallel()
	ref := longRef(8190)
	uses := strings.Repeat("*[a]* ", 1100)
	cases := map[string]string{
		"paragraph":  ref + uses,
		"heading":    ref + "# " + uses,
		"table cell": ref + "h|h\n-|-\n" + uses + "|x\n",
		"table rows": ref + "h|h\n-|-\n" + strings.Repeat("[a]|x\n", 1100),
		"table head": ref + strings.Repeat("[a] ", 1100) + "|h\n-|-\nx|x\n",
		"list item":  ref + "- " + uses,
		"list items": ref + strings.Repeat("- [a]\n", 1100),
		"quote":      ref + "> " + uses,
	}
	for name, in := range cases {
		for mode, render := range renderModes {
			t.Run(name+"/"+mode, func(t *testing.T) {
				t.Parallel()
				out := render(in + "\n\nthe end")
				if !strings.HasSuffix(out, cutNote+"The rest of the description is too long to show.</p>\n") || strings.Contains(out, "the end") {
					t.Errorf("not cut; it ends with %q", out[len(out)-60:])
				}
				if len(out) > mdMaxOutput+(16<<10) {
					t.Errorf("output of %d bytes", len(out))
				}
				checkClosed(t, out)
			})
		}
	}
}

func TestOutputLimitInsideGitHubBlocks(t *testing.T) {
	t.Parallel()
	for name, in := range map[string]string{
		"raw HTML":   filled(MaxBodySize-20, "<div>", "<img>") + "\n\nthe end",
		"suggestion": filled(MaxBodySize-20, "~~~suggestion\n", "\n") + "~~~\n\nthe end",
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			out := RenderMarkdownGitHub(in)
			if len(out) > mdMaxOutput+(16<<10) || !strings.Contains(out, cutNote) || strings.Contains(out, "the end") {
				t.Errorf("%s: output of %d bytes that ends with %q", name, len(out), out[len(out)-60:])
			}
		})
	}
}

// Raw HTML elements that are open where the limit falls are closed before the
// cut notice.
func TestOutputLimitClosesRawHTML(t *testing.T) {
	t.Parallel()
	const size = MaxBodySize - 100
	for name, in := range map[string]string{
		"in one block":   filled(size, "<details><summary>s</summary><a href=#x>", "<img>") + "</a></details>\n\nthe end",
		"in a paragraph": filled(size, "x <a href=#x><kbd>", "<img>") + "</kbd></a> the end",
		"across blocks":  filled(size, "<details>\n\n~~~suggestion\n", "\n") + "~~~\n\nthe end\n\n</details>",
		"in a list item": filled(size, "- <a href=#x>b ", "<img>") + "\n\nthe end",
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			out := RenderMarkdownGitHub(in)
			if !strings.Contains(out, cutNote) || strings.Contains(out, "the end") {
				t.Fatalf("%s: not cut", name)
			}
			for _, tag := range []string{"details", "summary", "a", "kbd", "li", "ul", "p", "table"} {
				opened := strings.Count(out, "<"+tag+">") + strings.Count(out, "<"+tag+" ")
				if closed := strings.Count(out, "</"+tag+">"); opened != closed {
					t.Errorf("%s: <%s> opened %d times, closed %d times", name, tag, opened, closed)
				}
			}
			if last := out[strings.LastIndex(out, cutNote):]; strings.Count(last, "</") != 1 {
				t.Errorf("%s: the cut notice is inside an element: %q", name, last)
			}
		})
	}
}

func TestBalanced(t *testing.T) {
	for in, want := range map[string]string{
		"<p><a href=\"#x\">t</p>\n":             "<p><a href=\"#x\">t</a></p>\n",
		"<details><ul><li><br><input x></ul>":   "<details><ul><li><br><input x></li></ul></details>",
		"</b><div></div><details>&lt;a&gt; t\n": "</b><div></div><details>&lt;a&gt; t\n</details>",
	} {
		if got := balanced(in); got != want {
			t.Errorf("%q\n got %q\nwant %q", in, got, want)
		}
	}
}

func TestOutputLimitWithFootnotes(t *testing.T) {
	// The text and each of the two notes stay under the limit, not together.
	uses := strings.Repeat("[a] ", 400)
	in := longRef(8190) + uses + "x[^1] y[^2]\n\n[^1]: " + uses + "\n\n[^2]: " + uses + "\n"
	out := RenderMarkdownGitHub(in)
	if len(out) > mdMaxOutput+(16<<10) || !strings.Contains(out, cutNote) {
		t.Errorf("output of %d bytes, cut: %v", len(out), strings.Contains(out, cutNote))
	}
	checkClosed(t, out)
}

// A token whose parts are harmless alone, after the place where the output
// reaches its limit: the block is shown as plain redacted text, as it is
// under the limit.
func TestOutputLimitRedactsTheWholeBlock(t *testing.T) {
	in := longRef(8190) + strings.Repeat("[a] ", 1100) + "ghp\\_*inventedvalue*"
	want := "<p>" + strings.Repeat("a ", 1100) + "[redacted]</p>\n"
	for mode, render := range renderModes {
		if out := render(in); out != want {
			t.Errorf("%s: %d bytes that end with %q", mode, len(out), out[max(0, len(out)-60):])
		}
	}
}

func TestReferencesRedact(t *testing.T) {
	// A made-up token that is one only once its escape or entity is read, so
	// that redacting the source alone does not find it.
	const secret = "inventedvalue"
	split := []string{"ghp&#95;" + secret, "ghp\\_" + secret}
	for _, tok := range split {
		inputs := []string{
			"[a]: https://example.com/?t=" + tok + "\n\n[a] [b][a] ![c][a] [a]",
			"[a]: https://example.com/ \"" + tok + "\"\n\n[a] [b][a] ![c][a] [a]",
			"[a]: <https://example.com/" + tok + "> '" + tok + "'\n\n[a][] | [a]\n-|-\n[a]|x",
			"[" + tok + "]: https://example.com/\n\n[" + tok + "] [b][" + tok + "] ![" + tok + "]",
			"[a]: #" + tok + "\n\n[a]",
			"x[^1]\n\n[^1]: [a]\n\n[a]: https://example.com/" + tok,
		}
		for _, in := range inputs {
			for mode, render := range renderModes {
				out := render(in)
				plain := htmlUnescape(regexp.MustCompile(`<[^>]*>`).ReplaceAllString(out, ""))
				if strings.Contains(out, "invented") || strings.Contains(plain, "invented") {
					t.Errorf("%s: secret visible for %.200q", mode, in)
				}
			}
		}
		if out := RenderMarkdown(inputs[0]); strings.Count(out, `<a href="https://example.com/?t=[redacted]"`) != 3 {
			t.Errorf("the address is not kept redacted: %s", out)
		}
		if out := RenderMarkdown(inputs[1]); strings.Count(out, ` title="[redacted]"`) != 3 {
			t.Errorf("the title is not kept redacted: %s", out)
		}
	}
}

func TestFootnoteLabelRedacts(t *testing.T) {
	// The label of a footnote goes into ids and addresses, not into the text.
	for _, label := range []string{`ghp\_inventedvalue`, "ghp&#95;inventedvalue", "ghp&#x5f;inventedvalue"} {
		out := RenderMarkdownGitHub("x[^" + label + "]\n\n[^" + label + "]: body")
		if !strings.Contains(out, `class="footnotes"`) || !strings.Contains(out, `id="user-content-fn-note-redacted-1"`) {
			t.Errorf("%s: no numbered footnote in %s", label, out)
		}
		if strings.Contains(strings.ToLower(out), "inventedvalue") {
			t.Errorf("%s: secret visible in %s", label, out)
		}
	}
}

// unended is before, many openers of an element that is removed with its
// content, and one closing tag that never ends.
func unended(before, name, tail string) func(size int) string {
	return func(size int) string {
		end := "</" + name + strings.Repeat(tail, size/2)
		return filled(size-len(end), before, "<"+name+">") + end
	}
}

func TestUnendedClosingTagLinearTime(t *testing.T) {
	// A long tail shows a second reading of the closing tag at a small size,
	// so every element is tried; the search for it shows only at the full one
	// (TestHTMLMemoSearchesOnce counts the searches).
	for name := range ghDropContent {
		t.Run(name, func(t *testing.T) {
			assertLinearTo(t, name, 32<<10, unended("a ", name, "a"), RenderMarkdownGitHub)
		})
	}
	for _, before := range []string{"a ", "<div>"} { // in a paragraph, in an HTML block
		t.Run("full size after "+before, func(t *testing.T) {
			assertLinearTo(t, "no tail", scalingSize(), unended(before, "script", ""), RenderMarkdownGitHub)
			assertLinearTo(t, "blanks", scalingSize(), unended(before, "script", " "), RenderMarkdownGitHub)
		})
	}
}

func TestHTMLMemoSearchesOnce(t *testing.T) {
	const text = "....x....x...."
	memo, searches := htmlMemo{}, 0
	for from := range len(text) {
		want := strings.Index(text[from:], "x")
		got := memo.search("x", from, func() int { searches++; return want })
		if got != want {
			t.Errorf("from %d: %d, want %d", from, got, want)
		}
	}
	if searches != 3 { // for the first, for the second and for none
		t.Errorf("%d searches, want 3", searches)
	}
}

// The second call gets another text, so that only a remembered answer can
// agree with the first one.
func TestClosingTagRemembersItsSearch(t *testing.T) {
	const tagged, bare = "a <script>b</script c", "a <script>b -------- c"
	for name, c := range map[string]struct {
		first, then string
		at, end     int
	}{
		"the found place": {tagged, bare, 11, -1},
		"that none comes": {bare, tagged, -1, -1},
	} {
		memo := htmlMemo{}
		memo.closingTag(c.first, 0, "script")
		if at, end := memo.closingTag(c.then, 5, "script"); at != c.at || end != c.end {
			t.Errorf("%s is searched again: %d and %d, want %d and %d", name, at, end, c.at, c.end)
		}
	}
}

func TestUnendedClosingTag(t *testing.T) {
	for in, want := range map[string]string{
		"a <script>b</script c":                      "<p>a b&lt;/script c</p>\n",
		"a <script>b<script>c</script d</script>e":   "<p>a bc&lt;/script de</p>\n",
		"a <script>b</script <script>c</script >d":   "<p>a b&lt;/script d</p>\n",
		"a <Style>b</STYLE>c<style>d</styles >e":     "<p>a ce</p>\n",
		"<div><script>b</script c<script>d</script>": "<div> c\n",
	} {
		if got := RenderMarkdownGitHub(in); got != want {
			t.Errorf("%q\n got %q\nwant %q", in, got, want)
		}
	}
}
