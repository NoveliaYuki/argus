package prdrafts

import (
	"fmt"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"agentmonitor/internal/growth"
)

func TestMarkdownBlocks(t *testing.T) {
	cases := []struct{ name, in, want string }{
		{"paragraph", "Hello world", "<p>Hello world</p>\n"},
		{"atx headings", "# One\n## Two ##\n###### Six", "<h1>One</h1>\n<h2>Two</h2>\n<h6>Six</h6>\n"},
		{"not a heading", "#hashtag", "<p>#hashtag</p>\n"},
		{"setext", "Title\n=====\nSub\n---", "<h1>Title</h1>\n<h2>Sub</h2>\n"},
		{"rule", "a\n\n---\n\n***\nb", "<p>a</p>\n<hr>\n<hr>\n<p>b</p>\n"},
		{"fenced code", "```go\nfmt.Println(\"hi\")\n```", "<pre><code>fmt.Println(&#34;hi&#34;)\n</code></pre>\n"},
		{"tilde fence keeps backticks", "~~~\n```\n~~~", "<pre><code>```\n</code></pre>\n"},
		{"unclosed fence runs to the end", "```\na\n\nb", "<pre><code>a\n\nb\n</code></pre>\n"},
		{"indented code", "    x := 1\n    y := 2", "<pre><code>x := 1\ny := 2\n</code></pre>\n"},
		{"block quote", "> quoted\n> more", "<blockquote>\n<p>quoted<br>\nmore</p>\n</blockquote>\n"},
		{"lazy quote", "> quoted\nlazy", "<blockquote>\n<p>quoted<br>\nlazy</p>\n</blockquote>\n"},
		{"nested quote", "> a\n>> b", "<blockquote>\n<p>a</p>\n<blockquote>\n<p>b</p>\n</blockquote>\n</blockquote>\n"},
		{"tight list", "- one\n- two", "<ul>\n<li>one\n</li>\n<li>two\n</li>\n</ul>\n"},
		{"loose list", "- one\n\n- two", "<ul>\n<li>\n<p>one</p>\n</li>\n<li>\n<p>two</p>\n</li>\n</ul>\n"},
		{"ordered start", "3. three\n4. four", "<ol start=\"3\">\n<li>three\n</li>\n<li>four\n</li>\n</ol>\n"},
		{"nested list", "- a\n  - b\n- c", "<ul>\n<li>a\n<ul>\n<li>b\n</li>\n</ul>\n</li>\n<li>c\n</li>\n</ul>\n"},
		{"task list", "- [x] done\n- [ ] open", "<ul class=\"contains-task-list\">\n" +
			"<li class=\"task-list-item\"><input type=\"checkbox\" class=\"task-list-item-checkbox\" disabled checked> done\n</li>\n" +
			"<li class=\"task-list-item\"><input type=\"checkbox\" class=\"task-list-item-checkbox\" disabled> open\n</li>\n</ul>\n"},
		{"table", "| Step | State |\n| :--- | ---: |\n| build | done |",
			"<table>\n<thead>\n<tr>\n<th class=\"md-align-left\">Step</th>\n<th class=\"md-align-right\">State</th>\n</tr>\n</thead>\n" +
				"<tbody>\n<tr>\n<td class=\"md-align-left\">build</td>\n<td class=\"md-align-right\">done</td>\n</tr>\n</tbody>\n</table>\n"},
		{"table pads and cuts rows", "a | b\n--|--\n1\n1 | 2 | 3",
			"<table>\n<thead>\n<tr>\n<th>a</th>\n<th>b</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>1</td>\n<td></td>\n</tr>\n<tr>\n<td>1</td>\n<td>2</td>\n</tr>\n</tbody>\n</table>\n"},
		{"escaped pipe in cell", "a | b\n--|--\nx \\| y | z",
			"<table>\n<thead>\n<tr>\n<th>a</th>\n<th>b</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>x | y</td>\n<td>z</td>\n</tr>\n</tbody>\n</table>\n"},
		{"paragraph before table", "intro\na | b\n--|--", "<p>intro</p>\n<table>\n<thead>\n<tr>\n<th>a</th>\n<th>b</th>\n</tr>\n</thead>\n</table>\n"},
		{"reference link", "[docs][d]\n\n[d]: https://example.com/docs \"The docs\"",
			"<p><a href=\"https://example.com/docs\" target=\"_blank\" rel=\"noopener noreferrer nofollow\" title=\"The docs\">docs</a></p>\n"},
		{"raw html block is text", "<div onclick=\"x()\">hi</div>", "<p>&lt;div onclick=&#34;x()&#34;&gt;hi&lt;/div&gt;</p>\n"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := RenderMarkdown(c.in); got != c.want {
				t.Errorf("RenderMarkdown(%q)\n got: %q\nwant: %q", c.in, got, c.want)
			}
		})
	}
}

func TestMarkdownInline(t *testing.T) {
	const a = ` target="_blank" rel="noopener noreferrer nofollow"`
	cases := []struct{ name, in, want string }{
		{"emphasis", "*em* _em_ **strong** __strong__", "<em>em</em> <em>em</em> <strong>strong</strong> <strong>strong</strong>"},
		{"nested emphasis", "***both***", "<em><strong>both</strong></em>"},
		{"intraword underscore", "snake_case_name", "snake_case_name"},
		{"strikethrough", "~~gone~~ ~also~", "<del>gone</del> <del>also</del>"},
		{"code span", "use `go test` now", "use <code>go test</code> now"},
		{"code span with backticks", "`` a ` b ``", "<code>a ` b</code>"},
		{"unmatched backticks", "a ``` b", "a ``` b"},
		{"code keeps markup literal", "`*not em* <b>`", "<code>*not em* &lt;b&gt;</code>"},
		{"link", "[link](https://example.com/a?b=1&c=2)", `<a href="https://example.com/a?b=1&amp;c=2"` + a + `>link</a>`},
		{"link with title", `[x](http://example.com "T")`, `<a href="http://example.com"` + a + ` title="T">x</a>`},
		{"link in angle brackets", "[x](<https://example.com/a b>)", "x"},
		{"mailto link", "[mail](mailto:team@example.com)", `<a href="mailto:team@example.com"` + a + `>mail</a>`},
		{"relative link is text", "[rel](docs/README.md)", "rel"},
		{"anchor link is text", "[top](#top)", "top"},
		{"autolink", "<https://example.com/x>", `<a href="https://example.com/x"` + a + `>https://example.com/x</a>`},
		{"email autolink", "<team@example.com>", `<a href="mailto:team@example.com"` + a + `>team@example.com</a>`},
		{"bare url", "see https://example.com/path.", `see <a href="https://example.com/path"` + a + `>https://example.com/path</a>.`},
		{"www url", "at www.example.com/x)", `at <a href="http://www.example.com/x"` + a + `>www.example.com/x</a>)`},
		{"url with parens", "(https://example.com/a_(b))", `(<a href="https://example.com/a_(b)"` + a + `>https://example.com/a_(b)</a>)`},
		{"url with underscores", "_https://example.com/a_b_", `<em><a href="https://example.com/a_b"` + a + `>https://example.com/a_b</a></em>`},
		{"no nested links", "[a [b](https://example.com/b)](/a)", `[a <a href="https://example.com/b"` + a + `>b</a>](/a)`},
		{"image placeholder", "![a cat](https://example.com/cat.png)", `<span class="md-image" title="Image not loaded">a cat</span>`},
		{"image without alt", "![](https://example.com/cat.png)", `<span class="md-image" title="Image not loaded">image</span>`},
		{"link around image", "[![badge](https://example.com/b.svg)](https://example.com)", `<a href="https://example.com"` + a + `><span class="md-image" title="Image not loaded">badge</span></a>`},
		{"hard break", "a  \nb\\\nc", "a<br>\nb<br>\nc"},
		{"soft break is a line break", "a\nb", "a<br>\nb"},
		{"escapes", `\*not\* \[x\] \<b\>`, "*not* [x] &lt;b&gt;"},
		{"entities", "&copy; &amp; &#35; &#x41; &bogus;", "© &amp; # A &amp;bogus;"},
		{"raw inline html", "a <b onmouseover=\"x\">b</b>", "a &lt;b onmouseover=&#34;x&#34;&gt;b&lt;/b&gt;"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			want := "<p>" + c.want + "</p>\n"
			if got := RenderMarkdown(c.in); got != want {
				t.Errorf("RenderMarkdown(%q)\n got: %q\nwant: %q", c.in, got, want)
			}
		})
	}
}

func TestSafeURL(t *testing.T) {
	good := []string{"https://example.com", "http://example.com/a?b#c", "HTTPS://EXAMPLE.COM/", "mailto:a@example.com"}
	bad := []string{"", "javascript:alert(1)", "JaVaScRiPt:alert(1)", "java\tscript:alert(1)", " javascript:alert(1)",
		"data:text/html;base64,PHNjcmlwdD4=", "vbscript:x", "file:///etc/hosts", "//example.com", "/relative", "#top",
		"https:example.com", "https://", "http://user:pw@example.com", "https://exa mple.com", "https://example.com/\x00",
		"mailto:", "mailto:a@b\"onmouseover=x", "ftp://example.com"}
	for _, u := range good {
		if !SafeURL(u) {
			t.Errorf("SafeURL(%q) = false, want true", u)
		}
	}
	for _, u := range bad {
		if SafeURL(u) {
			t.Errorf("SafeURL(%q) = true, want false", u)
		}
	}
}

// allowedTag matches one tag the renderer may write, with its attributes.
var allowedTag = regexp.MustCompile(`^<(?:` +
	`/?(?:p|h[1-6]|strong|em|del|code|pre|blockquote|ul|ol|li|table|thead|tbody|tr|th|td|a|span)` +
	`|br|hr` +
	`|ul class="contains-task-list"` +
	`|ol(?: class="contains-task-list")?(?: start="[0-9]{1,10}")?` +
	`|li class="task-list-item"` +
	`|input type="checkbox" class="task-list-item-checkbox" disabled(?: checked)?` +
	`|t[hd] class="md-align-(?:left|center|right)"` +
	`|span class="md-image" title="Image not loaded"` +
	`|p class="md-cut"` +
	`|a href="(?:https?://|mailto:)[^"<>\s]*" target="_blank" rel="noopener noreferrer nofollow"(?: title="[^"<>]*")?` +
	`)>`)

// checkSafe fails when the output has anything but the renderer's own tags
// or a link to an address that is not allowed.
func checkSafe(t testing.TB, in, out string) {
	t.Helper()
	for i := 0; i < len(out); i++ {
		if out[i] != '<' {
			continue
		}
		m := allowedTag.FindString(out[i:min(len(out), i+9000)])
		if m == "" {
			end := min(len(out), i+80)
			t.Fatalf("unexpected markup at %d: %q\ninput: %.200q", i, out[i:end], in)
		}
		if strings.HasPrefix(m, "<a href=") {
			href := m[len(`<a href="`):]
			href = href[:strings.IndexByte(href, '"')]
			if !SafeURL(htmlUnescape(href)) {
				t.Fatalf("unsafe link %q\ninput: %.200q", href, in)
			}
		}
		// Event handler attributes can only hide inside a tag; attribute
		// values are escaped, so look at the tag without them.
		if eventAttr.MatchString(attrValue.ReplaceAllString(strings.ToLower(m), `=""`)) {
			t.Fatalf("event attribute in %q", m)
		}
		i += len(m) - 1
	}
	low := strings.ToLower(out)
	for _, bad := range []string{"<script", "<img", "<iframe", "<style", "<svg", "<object", "<embed", "<form", `href="javascript:`} {
		if strings.Contains(low, bad) {
			t.Fatalf("output contains %q:\n%.400s", bad, out)
		}
	}
}

var (
	eventAttr = regexp.MustCompile(`\son[a-z]+=`)
	attrValue = regexp.MustCompile(`="[^"]*"`)
)

func htmlUnescape(s string) string {
	return strings.NewReplacer("&amp;", "&", "&#39;", "'", "&#34;", `"`, "&lt;", "<", "&gt;", ">").Replace(s)
}

var hostile = []string{
	"<script>alert(1)</script>",
	"<SCRIPT SRC=//evil.example/x.js></SCRIPT>",
	"<img src=x onerror=alert(1)>",
	`<a href="javascript:alert(1)">x</a>`,
	"[click](javascript:alert(1))",
	"[click](JAVASCRIPT:alert(1))",
	"[click](java&#x09;script:alert(1))",
	"[click](javascript&#58;alert(1))",
	"[click](&#106;avascript:alert(1))",
	"[click](\\javascript:alert(1))",
	"[click]( javascript:alert(1) )",
	"[click](<javascript:alert(1)>)",
	"[click](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)",
	"[click](vbscript:msgbox)",
	"<javascript:alert(1)>",
	"[x]: javascript:alert(1)\n\n[x]",
	`[x](https://example.com "a\" onmouseover=\"alert(1)")`,
	`[x](https://example.com/" onmouseover="alert(1))`,
	"![x](https://example.com/a.png\" onerror=\"alert(1))",
	"![x\" onerror=\"alert(1)](https://example.com/a.png)",
	"<iframe src=https://example.com></iframe>",
	"<style>body{display:none}</style>",
	"<svg onload=alert(1)>",
	"<div style=\"background:url(https://example.com/t.png)\">",
	"<!-- comment --><b>bold</b>",
	"<![CDATA[x]]>",
	"`<script>`",
	"```html\n<script>alert(1)</script>\n```",
	"| <script> | b |\n|---|---|\n| <img src=x> | [x](javascript:y) |",
	"- [x] <script>\n- [ ] onload=alert(1)",
	"> <script>alert(1)</script>",
	"www.example.com/<script>",
	"https://example.com/\"onmouseover=\"alert(1)",
	"[a](https://example.com/'onmouseover='x')",
	"&lt;script&gt;alert(1)&lt;/script&gt;",
	"&#60;script&#62;",
	"\\<script>",
	"[<script>](https://example.com)",
	"*<em>*",
}

func TestMarkdownHostile(t *testing.T) {
	for _, in := range hostile {
		out := RenderMarkdown(in)
		checkSafe(t, in, out)
	}
	// Spot checks of how hostile input is shown.
	if got := RenderMarkdown("<script>alert(1)</script>"); got != "<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>\n" {
		t.Errorf("script shown as %q", got)
	}
	if got := RenderMarkdown("[click](javascript:alert(1))"); got != "<p>click</p>\n" {
		t.Errorf("javascript link shown as %q", got)
	}
	if got := RenderMarkdown("<img src=x onerror=alert(1)>"); strings.Contains(got, "<img") || !strings.Contains(got, "&lt;img") {
		t.Errorf("img shown as %q", got)
	}
}

func TestMarkdownEmptyItemBeforeText(t *testing.T) {
	cases := map[string]string{
		"-\nx":      "<ul>\n<li></li>\n</ul>\n<p>x</p>\n",
		"*\n\nx":    "<ul>\n<li></li>\n</ul>\n<p>x</p>\n",
		"- a\n-\nx": "<ul>\n<li>a\n</li>\n<li></li>\n</ul>\n<p>x</p>\n",
		"> 1.\n> x": "<blockquote>\n<ol>\n<li></li>\n</ol>\n<p>x</p>\n</blockquote>\n",
	}
	for in, want := range cases {
		done := make(chan string, 1)
		go func() { done <- RenderMarkdown(in) }()
		select {
		case got := <-done:
			if got != want {
				t.Errorf("%q\n got %q\nwant %q", in, got, want)
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("%q does not finish", in)
		}
	}
}

func TestMarkdownNestedAndUnclosed(t *testing.T) {
	t.Parallel()
	inputs := []string{
		strings.Repeat(">", 5000) + " deep",
		strings.Repeat("- ", 3000) + "deep",
		strings.Repeat("  ", 2000) + "- x",
		strings.Repeat("*", 100000),
		strings.Repeat("*a ", 50000),
		strings.Repeat("**a", 50000),
		strings.Repeat("_a ", 50000),
		strings.Repeat("~~a", 50000),
		strings.Repeat("[", 100000),
		strings.Repeat("[a](", 50000),
		strings.Repeat("[a](<", 50000),
		strings.Repeat("[]((", 50000),
		strings.Repeat("[](a()", 40000),
		strings.Repeat("![", 100000),
		strings.Repeat("]", 100000),
		strings.Repeat("`", 100000),
		strings.Repeat("` ``", 50000),
		strings.Repeat("a`", 100000) + strings.Repeat("``", 1000),
		strings.Repeat("<", 100000),
		strings.Repeat("<a", 100000),
		strings.Repeat("<http://a", 30000),
		strings.Repeat("(www.", 50000),
		strings.Repeat("_www.", 50000),
		strings.Repeat("www.a.b", 30000),
		"https://example.com/" + strings.Repeat(")", 100000),
		"https://example.com/" + strings.Repeat("&a;", 60000),
		strings.Repeat("&#x", 80000),
		strings.Repeat("\\", 200000),
		strings.Repeat("| a ", 64) + "|\n" + strings.Repeat("|---", 64) + "|\n" + strings.Repeat("|\n", 100000),
		strings.Repeat("```\n", 60000),
		strings.Repeat("# \n", 80000),
		strings.Repeat("[x]: https://example.com\n", 10000) + strings.Repeat("[x] ", 10000),
		strings.Repeat("*[a*](https://example.com)", 8000),
		strings.Repeat("- [ ] ", 40000),
		strings.Repeat("1. ", 80000),
		strings.Repeat("> - ", 50000),
	}
	plain := plainTimes(RenderMarkdown)
	for i, in := range inputs {
		// Quadratic work on 32 KiB already takes many seconds, so the
		// smaller size under the race detector still catches it.
		size := MaxBodySize
		if raceDetector {
			size = 32 << 10
		}
		if len(in) > size {
			in = in[:size]
		}
		t.Run(fmt.Sprintf("%02d", i), func(t *testing.T) {
			t.Parallel()
			out := assertNoBlowup(t, in, RenderMarkdown, plain)
			if len(out) > mdMaxOutput+(1<<20) {
				t.Errorf("output of %d bytes", len(out))
			}
			checkSafe(t, in[:min(len(in), 200)], out)
		})
	}
}

// assertNoBlowup protects pathological inputs from a renderer that takes
// quadratic or worse time on them. A wall-clock budget fails on a busy
// machine, so the input is compared with a benign one of the same length
// rendered in the same process (plain, from plainTimes): a blow-up multiplies
// the work by thousands, ordinary nesting costs a small factor of it. The
// input is rendered again while it is over the limit. A very generous
// absolute limit still catches a hang.
const noBlowupFactor = 50

func assertNoBlowup(t *testing.T, in string, render func(string) string, plain func(length int) time.Duration) string {
	t.Helper()
	var out string
	baseline := plain(len(in))
	_, took := growth.Fastest(1,
		func() time.Duration { return baseline },
		growth.Timed(func() { out = render(in) }),
		func(plain, took time.Duration) bool { return took <= noBlowupFactor*(plain+5*time.Millisecond) })
	t.Logf("ratio %.1f (%v against %v)", float64(took)/float64(baseline+time.Millisecond), took, baseline)
	if took > growth.Hang {
		t.Errorf("input %.30q... took %v", in, took)
	}
	if took > noBlowupFactor*(baseline+5*time.Millisecond) {
		t.Errorf("input %.30q... took %v, %.0fx a plain input of the same size (%v): not linear", in, took, float64(took)/float64(baseline), baseline)
	}
	return out
}

// plainTimes says how long render takes on a benign input of a length, the
// best of 3, measured once for each length: nearly all inputs of a test are
// cut to the same one.
func plainTimes(render func(string) string) func(length int) time.Duration {
	var seen sync.Map
	return func(length int) time.Duration {
		once, _ := seen.LoadOrStore(length, sync.OnceValue(func() time.Duration {
			base := strings.Repeat("Some plain words, a line of ordinary text.\n\n", length/44+1)[:length]
			timed := growth.Timed(func() { render(base) })
			return min(timed(), timed(), timed())
		}))
		return once.(func() time.Duration)()
	}
}

// assertLinear protects what a wall-clock budget was there for: that
// rendering a body grows in step with its size (a quadratic renderer would
// take 16 times as long for 4 times the input, a linear one 4 times). It
// renders a quarter-size and a full-size input in this process and compares
// the fastest of several runs of each (growth.Fastest), where an absolute
// budget would fail on a busy machine.
func assertLinear(t *testing.T, name string, gen func(min int) string, render func(string) string) string {
	t.Helper()
	return assertLinearTo(t, name, MaxBodySize+1000, gen, render)
}

// linearTurns is how often the two sizes are rendered in turn, at least.
// These runs are long, so load slows both alike.
const linearTurns = 3

// assertLinearTo is assertLinear for a full size of its own. It returns the
// output of the full size.
func assertLinearTo(t *testing.T, name string, size int, gen func(size int) string, render func(string) string) string {
	t.Helper()
	smallIn, bigIn := gen(size/4), gen(size)
	var out string
	small, big := growth.Fastest(linearTurns,
		growth.Timed(func() { render(smallIn) }),
		growth.Timed(func() { out = render(bigIn) }),
		growth.InStep)
	if big > growth.Hang {
		t.Errorf("%s: took %v", name, big)
	}
	if !growth.InStep(small, big) {
		t.Errorf("%s: 4x the input took %.1fx as long (%v then %v): not linear", name, float64(big)/float64(small), small, big)
	}
	return out
}

func TestMarkdownVeryLong(t *testing.T) {
	t.Parallel()
	gen := func(min int) string {
		var b strings.Builder
		for b.Len() < min {
			b.WriteString("## Section\n\nSome *text* with `code`, a [link](https://example.com) and https://example.com/x.\n\n- [x] item\n- [ ] item\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```\ncode\n```\n\n> quote\n\n")
		}
		return b.String()
	}
	out := assertLinear(t, "markdown", gen, RenderMarkdown)
	checkSafe(t, "long", out)
	if !strings.Contains(out, "<h2>Section</h2>") || strings.Count(out, "<table>") < 100 {
		t.Errorf("long input not rendered fully")
	}
}

func TestMarkdownRedacts(t *testing.T) {
	// Made-up tokens of well-known shapes; none of them is real.
	tok := "ghp_" + "Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7d"
	key := "sk-" + "proj-Zq8Xv2Lm5Nb7Kc4Jd1Hf6Gs9Ta3Wy0Ue"
	inputs := []string{
		"token " + tok,
		"# " + tok,
		"*" + tok + "*",
		"`" + tok + "`",
		"```\n" + tok + "\n```",
		"[" + tok + "](https://example.com)",
		"[x](https://example.com/?t=" + tok + ")",
		"[x](https://example.com \"" + tok + "\")",
		"![" + tok + "](https://example.com/a.png)",
		"| a |\n|---|\n| " + tok + " |",
		"- [ ] " + tok,
		"> " + tok,
		"https://example.com/" + tok,
		"<https://example.com/" + tok + ">",
		"Authorization: Bearer " + tok,
		"key: " + key,
		// Split by markup or assembled from escapes and entities.
		"ghp_" + "Ab3dEf6hIj9k*Lm2nOp5qRs8t*Uv1wXy4zAb7d",
		"ghp&#95;" + "Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7d",
		"ghp\\_" + "Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7d",
		"sk&#45;" + "proj-Zq8Xv2Lm5Nb7Kc4Jd1Hf6Gs9Ta3Wy0Ue",
		"-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ\n-----END OPENSSH PRIVATE KEY-----", //gitleaks:allow
	}
	for _, in := range inputs {
		out := RenderMarkdown(in)
		plain := htmlUnescape(regexp.MustCompile(`<[^>]*>`).ReplaceAllString(out, ""))
		for _, secret := range []string{"Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7d", "Ab3dEf6hIj9k", "Zq8Xv2Lm5Nb7Kc4Jd1Hf6Gs9Ta3Wy0Ue", "b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ"} {
			if strings.Contains(out, secret) || strings.Contains(plain, secret) {
				t.Errorf("secret visible for input %q:\n%s", in, out)
			}
		}
		if !strings.Contains(out, "[redacted]") {
			t.Errorf("no [redacted] for input %q:\n%s", in, out)
		}
		checkSafe(t, in, out)
	}
	// Ordinary invented text stays as it is.
	normal := "Branch `docs/example-change`, commit abc1234, file internal/server/server.go, see https://example.com/org/repo/pull/12."
	if out := RenderMarkdown(normal); strings.Contains(out, "[redacted]") {
		t.Errorf("ordinary text was redacted: %s", out)
	}
}

func FuzzRenderMarkdown(f *testing.F) {
	for _, s := range hostile {
		f.Add(s)
	}
	for _, s := range []string{"# h\n\n- [x] a\n  - b\n\n> q\n\n| a | b |\n|:-|-:|\n| 1 | 2 |", "*a **b** c*", "[a]: https://example.com\n[a]", "`a` ``b`` ```c```", "~~a~~ ~b~", "https://example.com/a)b www.example.com."} {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, in string) {
		checkSafe(t, in, RenderMarkdown(in))
	})
}
