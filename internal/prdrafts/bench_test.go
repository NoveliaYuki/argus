package prdrafts

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
)

// benchMarkdown is an invented description with every kind of block.
var benchMarkdown = strings.Repeat(`# Lantern settings

A paragraph with *emphasis*, **strong**, ~~struck~~, `+"`code`"+`, a [link](https://example.com/a "title"),
<kbd>k</kbd> a :smile: and https://example.org/path_(x). Math $a+b$ and a note[^n].

- [x] done
- [ ] open
  1. nested item
  2. another

> [!NOTE]
> A quoted line
continued lazily.

| Name | Value |
| :--- | ----: |
| one  | 1     |

`+"```"+`go
func main() { println("hello", 42) } // comment
`+"```"+`

<details><summary>More</summary>hidden</details>

    indented code

[^n]: The note.

---

`, 20)

// benchCode is invented source text for each lexer family measured.
var benchCode = map[string]string{
	"go":   strings.Repeat("// Name says hello.\nfunc Name(a int) string {\n\tif a == 0x1f {\n\t\treturn \"x\\\"y\" + `raw`\n\t}\n\treturn nil /* end */\n}\n", 200),
	"css":  strings.Repeat("@media screen { .card:hover > a { color: #ff0; width: 10%; margin: -1.5em auto } }\n/* c */\n", 200),
	"html": strings.Repeat("<!-- c --><div class=\"card\" data-id='1'>text &amp; more<br/></div>\n", 200),
	"sh":   strings.Repeat("$ name=${1:-x}; if [ -n \"$name\" ]; then echo '#' $# | grep -q a # note\nfi\n", 200),
	"yaml": strings.Repeat("- name: \"lantern\"\n  count: 3 # note\n  on: true\n[section]\n", 200),
}

func benchmarkHighlight(b *testing.B, lang string) {
	code := benchCode[lang]
	b.SetBytes(int64(len(code)))
	for b.Loop() {
		Highlight(lang, code)
	}
}

func BenchmarkHighlightGo(b *testing.B)    { benchmarkHighlight(b, "go") }
func BenchmarkHighlightCSS(b *testing.B)   { benchmarkHighlight(b, "css") }
func BenchmarkHighlightHTML(b *testing.B)  { benchmarkHighlight(b, "html") }
func BenchmarkHighlightShell(b *testing.B) { benchmarkHighlight(b, "sh") }
func BenchmarkHighlightYAML(b *testing.B)  { benchmarkHighlight(b, "yaml") }

func BenchmarkRenderMarkdown(b *testing.B) {
	for b.Loop() {
		RenderMarkdown(benchMarkdown)
	}
}

func BenchmarkRenderMarkdownGitHub(b *testing.B) {
	for b.Loop() {
		RenderMarkdownGitHub(benchMarkdown)
	}
}

func BenchmarkParseDiff(b *testing.B) {
	file := "diff --git a/f.go b/f.go\n--- a/f.go\n+++ b/f.go\n@@ -1,3 +1,4 @@\n context\n-old line\n+new line\n+another\n context\n"
	diff := strings.Repeat(file, 200)
	for b.Loop() {
		ParseDiff(diff)
	}
}

// BenchmarkList is one timed look at a folder of fifty unchanged drafts.
func BenchmarkList(b *testing.B) {
	root := b.TempDir()
	for i := range 50 {
		writeFiles(b, filepath.Join(root, fmt.Sprintf("d%02d", i)), map[string]string{MetaName: goodMeta, BodyName: goodBody, PatchName: goodDiff})
	}
	svc := New(Options{Dir: root})
	for b.Loop() {
		svc.List()
	}
}

// BenchmarkGet is one draft page, read and rendered and then from the cache.
func BenchmarkGet(b *testing.B) {
	root := b.TempDir()
	writeFiles(b, filepath.Join(root, "d"), map[string]string{MetaName: goodMeta, BodyName: goodBody, PatchName: goodDiff})
	svc := New(Options{Dir: root})
	for _, cached := range []bool{false, true} {
		b.Run(fmt.Sprintf("cached=%v", cached), func(b *testing.B) {
			for b.Loop() {
				if !cached {
					clear(svc.details)
				}
				if _, err := svc.Get("d"); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}

func BenchmarkParseMeta(b *testing.B) {
	data := []byte(goodMeta)
	for b.Loop() {
		if _, err := parseMeta("d", data); err != nil {
			b.Fatal(err)
		}
	}
}

// BenchmarkRefs is one reading of a clone's branches, the two git processes
// (a stand-in) included.
func BenchmarkRefs(b *testing.B) {
	id := strings.Repeat("1", 40)
	var refs strings.Builder
	for i := range 200 {
		fmt.Fprintf(&refs, "refs/heads/b%d\x00commit\x00%s\x00\x00\x001700000000\n", i, id)
	}
	c := clone{dir: standInGit(b, map[string]string{"for-each-ref": refs.String(), "log": id + "\x1f1700000000\x1fsubject\x00"})}
	for b.Loop() {
		if _, _, _, err := c.refs(context.Background()); err != nil {
			b.Fatal(err)
		}
	}
}
