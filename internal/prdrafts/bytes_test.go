package prdrafts

// A check that a change to the renderers keeps their output to the byte. The
// hashes of what they write for the invented inputs below are in
// testdata/same-bytes.txt, one line per input. After a change of the output
// that is wanted, write them anew:
//
//	go test -run TestSameBytes ./internal/prdrafts/ -write-hashes

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"math/rand"
	"os"
	"sort"
	"strings"
	"testing"
)

const hashFile = "testdata/same-bytes.txt"

var writeHashes = flag.Bool("write-hashes", false, "write "+hashFile+" anew instead of comparing with it")

func TestSameBytes(t *testing.T) {
	t.Parallel()
	inputs := inventedInputs()
	names := make([]string, 0, len(inputs))
	for name := range inputs {
		names = append(names, name)
	}
	sort.Strings(names)
	want := map[string]string{}
	if !*writeHashes {
		want = readHashes(t)
	}
	if n := len(want); n > len(names) {
		t.Errorf("%s has %d inputs, the test %d", hashFile, n, len(names))
	}
	got := make([]string, len(names))
	t.Run("input", func(t *testing.T) {
		for i, name := range names {
			t.Run(name, func(t *testing.T) {
				t.Parallel()
				got[i] = renderedHashes(inputs[name])
				if !*writeHashes {
					sameBytes(t, want[name], got[i])
				}
			})
		}
	})
	if *writeHashes {
		saveHashes(t, names, got)
	}
}

func sameBytes(t *testing.T, want, got string) {
	t.Helper()
	switch {
	case want == "":
		t.Errorf("no hashes in %s", hashFile)
	case want != got:
		t.Errorf("other bytes in %s", changedParts(want, got))
	}
}

// readHashes returns the hashes of each input by its name.
func readHashes(t *testing.T) map[string]string {
	t.Helper()
	data, err := os.ReadFile(hashFile)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]string{}
	for _, l := range strings.Split(strings.TrimSpace(string(data)), "\n") {
		name, hashes, _ := strings.Cut(l, ": ")
		out[name] = hashes
	}
	return out
}

func saveHashes(t *testing.T, names, hashes []string) {
	t.Helper()
	text, err := hashLines(names, hashes)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(hashFile, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
}

// hashLines is the hash file's text. It refuses a list with a hole, which a
// -run filter leaves for every input it did not run.
func hashLines(names, hashes []string) (string, error) {
	var b strings.Builder
	for i, name := range names {
		if hashes[i] == "" {
			return "", fmt.Errorf("%s not written: %q did not run (run all of TestSameBytes)", hashFile, name)
		}
		b.WriteString(name + ": " + hashes[i] + "\n")
	}
	return b.String(), nil
}

func TestHashLinesRefusesAHole(t *testing.T) {
	if text, err := hashLines([]string{"a", "b"}, []string{"x=1", ""}); err == nil || text != "" {
		t.Errorf("written with a hole: %q, %v", text, err)
	}
	if text, err := hashLines([]string{"a"}, []string{"x=1"}); err != nil || text != "a: x=1\n" {
		t.Errorf("%q, %v", text, err)
	}
}

func shortHash(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:4])
}

// changedParts names the renderers whose hash differs.
func changedParts(want, got string) string {
	had := setOf(strings.Fields(want)...)
	var out []string
	for _, part := range strings.Fields(got) {
		if !had[part] {
			label, _, _ := strings.Cut(part, "=")
			out = append(out, label)
		}
	}
	return strings.Join(out, ", ")
}

// renderedHashes is the hash of what each group of renderers writes for src,
// as "label=hash" with a space between.
func renderedHashes(src string) string {
	var fences, code strings.Builder
	for _, lang := range []string{"go", "js", "diff", "suggestion", "mermaid", "math", "none"} {
		fences.WriteString(RenderMarkdownGitHub("~~~~~~~~~~"+lang+"\n"+src+"\n~~~~~~~~~~\n") + "\x00")
	}
	for _, lang := range lexerNames() {
		out, ok := Highlight(lang, src[:min(len(src), maxHighlight)])
		fmt.Fprint(&code, lang, ok, out, "\x00")
	}
	w := htmlWriter{inlineWriter{room: mdMaxOutput}}
	w.sanitize(src)
	list, err := ParseCommits([]byte(src))
	return strings.Join([]string{
		"markdown=" + shortHash(RenderMarkdown(src)),
		"github=" + shortHash(RenderMarkdownGitHub(src)),
		"fences=" + shortHash(fences.String()),
		"code=" + shortHash(code.String()),
		"diff=" + shortHash(highlightDiff(src)+"\x00"+asJSON(ParseDiff(src))),
		"html=" + shortHash(w.html.String()+"\x00"+w.vis.String()),
		"commits=" + shortHash(asJSON(list)+fmt.Sprint(err)),
	}, " ")
}

func asJSON(v any) string {
	data, err := json.Marshal(v)
	if err != nil {
		return err.Error()
	}
	return string(data)
}

// lexerNames is one fence word per lexer.
func lexerNames() []string {
	all := make([]string, 0, len(hlLangs))
	for name := range hlLangs {
		all = append(all, name)
	}
	sort.Strings(all)
	seen := map[*hlLang]bool{}
	var out []string
	for _, name := range all {
		if !seen[hlLangs[name]] {
			seen[hlLangs[name]] = true
			out = append(out, name)
		}
	}
	return out
}

// The pieces the invented inputs are put together from, by family.
var inventedPieces = map[string][]string{
	"markdown": {"a", "word", " ", " ", " ", "\n", "\n", "\n\n", "\t", "    ", "  ", "# ", "## ", "#", "- ", "* ", "+ ",
		"1. ", "2) ", "> ", ">", "[ ] ", "[x] ", "```", "~~~", "`", "``", "*", "**", "_", "__", "~", "~~", "[", "]",
		"(", ")", "![", "](", "]: ", "<", ">", "\"", "'", "\\", "&", "&amp;", "&#35;", "|", " | ", "---", ":--:", "===",
		"http://", "https://example.com/a_b", "www.", "example.org", "mailto:", "a@example.com", "@", ".", ",", ";",
		":", ":smile:", "$", "$$", "$`", "`$", "[^1]", "[^1]: ", "[!NOTE]", "[!WARNING]", "<!--", "-->", "<?", "?>",
		"<![CDATA[", "]]>", "<!D", "<div>", "</div>", "<a href=\"#x\">", "</a>", "<img alt='p' src=x>", "<br/>",
		"<script>", "</script>", "<details>", "<summary>", "é", "日本", "😀", "\x00", "\r\n", "\xff",
		"password=hunter2", "ghp_", "0123456789abcdefABCDEF"},
	"code": {"a", "Name", "A1", " ", " ", " ", "\n", "\n", "\t", "func ", "def ", "class ", "type ", "if ", "return ",
		"true", "nil", "select ", "FROM ", "echo ", "int ", "#include ", "#", "//", "/*", "*/", "--", ";", "<!--", "-->",
		"\"", "'", "`", "\"\"\"", "'''", "\\", "(", ")", "{", "}", "[", "]", "$", "${", "$1", "$?", "$ ", "@", "@dec.x",
		"0", "42", "3.14", ".5", "0xff", "10%", ".", ",", ":", ": ", "=", "-", "- ", "?", "!", "|", "&", "&&", "&lt;",
		"<", ">", "</", "<a ", "<?xml", "<!DOCTYPE ", "/>", " href=", "%", "é", "\r", "key: ", "[section]", ".cls", "#id",
		"@media ", "color", "rgb(", "data-x", "a-b"},
	"diff": {"diff --git ", "a/f.go b/f.go", "\n", "\n", "\n", "--- ", "+++ ", "a/x", "b/y", "/dev/null", "@@ ",
		"-1,3 +1,4", "-1 +1", "-0,0 +1", " @@", " ", "+", "-", "\\ No newline", "new file mode 100644",
		"deleted file mode 100644", "rename from ", "rename to ", "copy from ", "copy to ", "old mode 100644",
		"new mode 100755", "Binary files a and b differ", "GIT binary patch", "\"", "\\303\\251", "\\n", "\t", "x",
		"line", "\r", "é", "password=hunter2", "index 111..222"},
}

// inventedInputs are hand-written hostile inputs and many random ones, the
// same on every run.
func inventedInputs() map[string]string {
	out := map[string]string{}
	r := rand.New(rand.NewSource(286))
	families := []string{"markdown", "code", "diff"}
	for _, family := range families {
		pieces := inventedPieces[family]
		for n := 0; n < 200; n++ {
			var b strings.Builder
			for k := r.Intn(120); k >= 0; k-- {
				b.WriteString(pieces[r.Intn(len(pieces))])
			}
			out[fmt.Sprintf("invented %s %03d", family, n)] = b.String()
		}
	}
	for i, s := range hostileByHand() {
		out[fmt.Sprintf("by hand %02d", i)] = s
	}
	return out
}

func hostileByHand() []string {
	rep := strings.Repeat
	commit := `{"format":"pr-draft-commits/1","commits":[%s]}`
	entry := `{"id":"ABCDEF0123456789","subject":"s","author":"a","date":"2020-01-02T03:04:05+01:00"`
	return []string{
		rep("> ", 40) + "deep", rep("- ", 40) + "deep", rep("*a", 3000), rep("a*", 3000) + rep("~", 5),
		rep("[", 1500) + "x" + rep("](u)", 1500), rep("![", 100) + "x" + rep("](http://a.b)", 100),
		rep("[a](", 2000) + rep("<", 2000), rep("`", 50) + "a" + rep("``", 50), rep("**_", 200) + "a" + rep("_**", 200),
		"[r]: <http://a.example> 'T'\n\n[r] [x][r] [r][] ![r] [no][none]", "a\n===\nb\n---\n[x]: /y\n===\n",
		"|" + rep("a|", 70) + "\n|" + rep("-|", 70) + "\n|b|\n", "a|b\n-|:-:\n" + rep("1|2|3\n", 40),
		"http://a.b_c.d/x www.a.example/(y)). https://a.example&amp; www. http://.",
		"text[^n] again[^n]\n\n[^n]: note *here*\n    more\n\n    last\n[^m]: unused",
		"> [!TIP]\n> tip\n\n> [!NOTE]\n\n$$\nx^2\n$$\n\n$$\nnever\n\n$a$ $ b$ $c $ $`d`$ \\$ $$e$$",
		"<div>\n<img alt=\"x\">\n</div>\n\n<pre>\n*a*\n</pre>\n<custom-tag>\nx\n\n<!-- c\n\n-->",
		"<a href='http://a.example' name=n id=i onclick=x>l</a><ol type=1 start=x></ol><p/><a/><br></br><img><picture>",
		rep("<!--", 400), rep("<a b=\"", 300), "<a " + rep("b ", 300) + ">", rep("<script>", 50) + "x",
		"# t\n# t\n# t-1\n# t\n# \n# *é* 日本\n", rep("```mermaid\ng\n```\n", 55),
		fmt.Sprintf(commit, entry+`,"body":"b\r\n\r\nc"},`+entry+`}`), fmt.Sprintf(commit, ""),
		fmt.Sprintf(commit, `{}`), fmt.Sprintf(commit, `{"id":"abcdef0"}`), fmt.Sprintf(commit, `{"id":"abcdef0","subject":"a\nb"}`),
		fmt.Sprintf(commit, `{"id":"abcdef0","subject":"a"}`), fmt.Sprintf(commit, `{"id":"abcdef0","subject":"a","author":" "}`),
		fmt.Sprintf(commit, `{"id":"abcdef0","subject":"a","author":"b"}`), fmt.Sprintf(commit, `{"id":"abcdef0","subject":"a","author":"b","date":"x"}`),
		`{"format":"other"}`, `{"format":"pr-draft-commits/1"}`, `{} {}`, `{`, `[1]`,
	}
}
