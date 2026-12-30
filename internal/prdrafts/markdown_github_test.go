package prdrafts

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"
)

// The tags, attributes and classes the GitHub mode may write; checkSafeGH
// fails on anything else.
var (
	ghTagRe      = regexp.MustCompile(`<(/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[a-zA-Z_:][a-zA-Z0-9_.:-]*(?:="[^"]*")?)*)\s*>`)
	ghAttrRe     = regexp.MustCompile(`\s+([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:="([^"]*)")?`)
	ghOkClass    = regexp.MustCompile(`^(?:gh-[a-z0-9-]+|pl-[a-z0-9]+|markdown-alert(?:-(?:note|tip|important|warning|caution|title))?|markdown-heading|heading-element|anchor|highlight|highlight-[a-z0-9-]+|task-list-item|task-list-item-checkbox|contains-task-list|footnotes|data-footnote-backref|sr-only|md-align-(?:left|center|right)|md-cut)$`)
	ghOkTags     = setOf("section", "input", "h1", "h2", "h3", "h4", "h5", "h6", "br", "b", "i", "strong", "em", "a", "pre", "code", "tt", "div", "ins", "del", "sup", "sub", "p", "ol", "ul", "table", "thead", "tbody", "tfoot", "blockquote", "dl", "dt", "dd", "kbd", "q", "samp", "var", "hr", "ruby", "rt", "rp", "li", "tr", "td", "th", "s", "strike", "summary", "details", "caption", "figure", "figcaption", "abbr", "bdo", "cite", "dfn", "mark", "small", "span", "time", "wbr")
	ghOkAttrs    = setOf("class", "id", "href", "target", "rel", "title", "aria-label", "aria-hidden", "role", "data-icon", "type", "disabled", "checked", "start", "open", "align", "alt", "abbr", "axis", "border", "cellpadding", "cellspacing", "char", "charoff", "clear", "color", "cols", "colspan", "compact", "datetime", "dir", "headers", "height", "hspace", "lang", "noshade", "nowrap", "reversed", "rows", "rowspan", "rules", "scope", "span", "summary", "valign", "value", "vspace", "width", "itemprop")
	ghOkHref     = regexp.MustCompile(`^(?:https?://[^\s"<>]+|mailto:[^\s"<>]+|#[^\s"<>]+)$`)
	ghUserIDRe   = regexp.MustCompile(`^user-content-[^\s"'<>&]+$`)
	ghFreeLtRe   = regexp.MustCompile(`<[^a-zA-Z/]|<$`)
	ghOkIconName = setOf("link", "note", "tip", "important", "warning", "caution")
)

// checkSafeGH fails when out holds a tag, attribute, class, id or link the
// GitHub mode may not write.
func checkSafeGH(t *testing.T, in, out string) {
	t.Helper()
	rest := ghTagRe.ReplaceAllStringFunc(out, func(tag string) string {
		checkSafeTag(t, in, tag)
		return ""
	})
	if m := ghFreeLtRe.FindString(rest); m != "" || strings.Contains(rest, "<") {
		i := strings.Index(rest, "<")
		t.Errorf("input %.80q: a '<' that is not an allowed tag near %.60q", in, rest[i:])
	}
}

// checkSafeTag fails when the tag's name or one of its attributes is not
// allowed.
func checkSafeTag(t *testing.T, in, tag string) {
	t.Helper()
	m := ghTagRe.FindStringSubmatch(tag)
	name := strings.ToLower(m[2])
	if !ghOkTags[name] {
		t.Errorf("input %.80q: tag %q", in, tag)
	}
	for _, a := range ghAttrRe.FindAllStringSubmatch(m[3], -1) {
		an, v := strings.ToLower(a[1]), a[2]
		if !ghOkAttrs[an] {
			t.Errorf("input %.80q: attribute %q in %q", in, an, tag)
			continue
		}
		checkSafeValue(t, in, name, an, v)
	}
}

func checkSafeValue(t *testing.T, in, tag, attr, v string) {
	t.Helper()
	switch {
	case attr == "class":
		for _, c := range strings.Fields(v) {
			if !ghOkClass.MatchString(c) {
				t.Errorf("input %.80q: class %q", in, c)
			}
		}
	case attr == "id" && !ghUserIDRe.MatchString(v):
		t.Errorf("input %.80q: id %q", in, v)
	case attr == "href" && !ghOkHref.MatchString(v): // as written: escaped, so it cannot leave its quotes
		t.Errorf("input %.80q: href %q", in, v)
	case attr == "data-icon" && !ghOkIconName[v]:
		t.Errorf("input %.80q: icon %q", in, v)
	case attr == "type" && tag == "input" && v != "checkbox":
		t.Errorf("input %.80q: input type %q", in, v)
	}
}

func TestGitHubCorpus(t *testing.T) {
	src, err := os.ReadFile("testdata/github-corpus.md")
	if err != nil {
		t.Fatal(err)
	}
	out := RenderMarkdownGitHub(string(src))
	checkSafeGH(t, "corpus", out)
	want := map[string][]string{
		"heading with anchor": {`<div class="markdown-heading"><h2 class="heading-element">Headings with anchors</h2><a id="user-content-headings-with-anchors" class="anchor" aria-label="Permalink: Headings with anchors" href="#headings-with-anchors"><span class="gh-icon" data-icon="link"></span></a></div>`},
		"repeated heading":    {`id="user-content-a-repeated-heading"`, `id="user-content-a-repeated-heading-1"`},
		"link to an anchor":   {`<a href="#tables-with-alignment">jump to the tables</a>`},
		"emphasis":            {"<strong>bold</strong>", "<em>italic</em>", "<em><strong>both</strong></em>", "<del>strikethrough</del>", "<code>code span</code>"},
		"soft line break":     {"a soft line break here<br>\n"},
		"allowlisted inline":  {"<kbd>Ctrl</kbd>", "H<sub>2</sub>O", "x<sup>2</sup>", "<ins>inserted</ins>", "<mark>marked</mark>", `<abbr title="HyperText Markup Language">HTML</abbr>`, "<s>struck</s>", "<samp>sample</samp>", "<var>n</var>", "<q>quoted</q>", "a break<br>after"},
		"autolinks": {`<a href="https://example.com/docs" target="_blank" rel="noopener noreferrer nofollow">https://example.com/docs</a>`,
			`<a href="http://www.example.org"`, `<a href="mailto:someone@example.com" target="_blank" rel="noopener noreferrer nofollow">someone@example.com</a>`,
			`<a href="https://example.net/path"`},
		"table alignment": {`<th class="md-align-left">Left</th>`, `<th class="md-align-center">Center</th>`, `<td class="md-align-right">c</td>`},
		"task lists":      {`<ul class="contains-task-list">`, `<input type="checkbox" class="task-list-item-checkbox" disabled checked> done item`, `<input type="checkbox" class="task-list-item-checkbox" disabled> nested open item`},
		"ordered list":    {"<ol>\n<li>first"},
		"block quote":     {"<blockquote>\n<p>A quoted paragraph<br>\nover two lines.</p>\n</blockquote>"},
		"alerts": {
			`<div class="markdown-alert markdown-alert-note"><p class="markdown-alert-title"><span class="gh-icon" data-icon="note"></span>Note</p>` + "\n<p>Useful information that users should know.</p>\n</div>",
			`markdown-alert-tip`, `markdown-alert-important`, `markdown-alert-warning`, `markdown-alert-caution`},
		"footnote refs": {`<sup><a href="#user-content-fn-1" id="user-content-fnref-1" class="gh-fnref" aria-label="Footnote 1">1</a></sup>`,
			`<sup><a href="#user-content-fn-note" id="user-content-fnref-note" class="gh-fnref" aria-label="Footnote 2">2</a></sup>`,
			`id="user-content-fnref-1-2"`},
		"footnotes": {`<section class="footnotes" aria-label="Footnotes"><h2 class="sr-only">Footnotes</h2>`,
			`<li id="user-content-fn-1">` + "\n<p>The first footnote. " + `<a href="#user-content-fnref-1" class="data-footnote-backref" aria-label="Back to reference 1">↩</a></p>`,
			"A footnote with <strong>markdown</strong><br>\nand a second line."},
		"emoji":        {`<span class="gh-emoji" role="img" aria-label="rocket" title=":rocket:">🚀</span>`, `title=":tada:">🎉</span>`, `title=":+1:">👍</span>`, ":not_an_emoji: stays text"},
		"inline math":  {`<span class="gh-math-inline"><code class="gh-math-tex">\sqrt{3x-1}+(1+x)^2</code></span>`, `<code class="gh-math-tex">a^2+b^2=c^2</code>`},
		"prices":       {"It costs $5 and $10 (no math here)."},
		"display math": {`<div class="gh-math-block"><code class="gh-math-tex">\left( \sum_{k=1}^n`, `<div class="gh-math-block"><code class="gh-math-tex">\frac{1}{2\pi i}\oint_\gamma`},
		"details":      {"<details>\n<summary>Click to expand</summary>\n<p>Hidden <strong>markdown</strong> inside.</p>", "<details open>\n<summary>Open by default</summary>", "</details>"},
		"highlighted code": {`<div class="highlight highlight-source-go"><pre><span class="pl-k">package</span> main`,
			`<span class="pl-c">// main says hello.</span>`, `<span class="pl-k">func</span> <span class="pl-en">main</span>()`,
			`<span class="pl-s">&#34;hello&#34;</span>`, `<span class="pl-c1">42</span>`,
			`highlight-source-js`, `highlight-source-python`, `<span class="pl-ent">&#34;name&#34;</span>`, `highlight-source-yaml`,
			`<span class="pl-c1">echo</span>`, `highlight-text-html-basic`, `highlight-source-css`, `<span class="pl-k">SELECT</span>`},
		"plain code":   {`<div class="gh-snippet"><pre><code>plain fallback for an unknown language</code></pre></div>`, `<div class="gh-snippet"><pre><code>indented code block</code></pre></div>`},
		"diff block":   {`<div class="highlight highlight-source-diff"><pre> unchanged line` + "\n" + `<span class="pl-md">-removed line</span>` + "\n" + `<span class="pl-mi1">+added line</span>`},
		"suggestion":   {`<div class="gh-suggestion"><div class="gh-suggestion-head">Suggested change</div>`, `<td class="gh-suggestion-code">the suggested replacement line</td>`},
		"mermaid":      {`<div class="gh-mermaid"><pre class="gh-mermaid-src"><code>graph TD` + "\n" + `  A[Start] --&gt; B{Is it working?}`},
		"images":       {`<span class="gh-image" role="img" aria-label="Image (not loaded): A remote image"><span class="gh-image-alt">A remote image</span><span class="gh-image-note">images load from the network; this preview never fetches</span></span>`, `Image (not loaded): An HTML image`, `Image (not loaded): A picture with sources`},
		"allowed html": {"<dl>\n  <dt>Term</dt>\n  <dd>Definition</dd>\n</dl>", `<p align="center">Centred paragraph</p>`, `<div align="right">Right aligned block</div>`, "<ruby>漢<rp>(</rp><rt>kan</rt><rp>)</rp></ruby>"},
		"rule":         {"<hr>\n<p>The end.</p>"},
	}
	for name, parts := range want {
		for _, p := range parts {
			if !strings.Contains(out, p) {
				t.Errorf("%s: missing %q", name, p)
			}
		}
	}
	for _, bad := range []string{"<img", "<picture", "<source", "src=", "srcset", "[!NOTE]", "[^1]:", ":rocket:</"} {
		if strings.Contains(out, bad) {
			t.Errorf("output holds %q", bad)
		}
	}
	// The plain renderer of the same corpus stays plain: raw HTML as text.
	plain := RenderMarkdown(string(src))
	if !strings.Contains(plain, "&lt;kbd&gt;Ctrl&lt;/kbd&gt;") || strings.Contains(plain, "markdown-alert") || strings.Contains(plain, "gh-") {
		t.Errorf("the plain renderer changed")
	}
}

func TestGitHubBlocks(t *testing.T) {
	for _, c := range []struct{ name, in, want string }{
		{"alert needs content", "> [!NOTE]\n", "<blockquote>"},
		{"alert lower case", "> [!tip]\n> x", `markdown-alert-tip`},
		{"no nested alert", "- > [!NOTE]\n  > x", "<blockquote>"},
		{"unknown alert", "> [!DANGER]\n> x", "<blockquote>"},
		{"html block ends at a blank line", "<div>\n*not emphasis*\n</div>\n\n*emphasis*", "<div>\n*not emphasis*\n</div>\n<p><em>emphasis</em></p>"},
		{"comment removed", "<!-- hidden\nnote -->\nvisible", "<p>visible</p>"},
		{"inline comment removed", "a <!-- b --> c", "<p>a  c</p>"},
		{"script removed with content", "<script>\nalert(1)\n</script>\nafter", "<p>after</p>"},
		{"one-line math block", "$$x^2$$", `<div class="gh-math-block"><code class="gh-math-tex">x^2</code></div>`},
		{"multi-line math block", "$$\na+b\n$$", `<code class="gh-math-tex">a+b</code>`},
		{"unclosed math block", "$$\na+b", "<p>$$<br>\na+b</p>"},
		{"inline display math", "see $$e=mc^2$$ here", `<span class="gh-math-display"><code class="gh-math-tex">e=mc^2</code></span>`},
		{"escaped dollar", `\$x$ y`, "<p>$x$ y</p>"},
		{"dollar before a digit", "$a$5", "<p>$a$5</p>"},
		{"space after the opening dollar", "$ a$", "<p>$ a$</p>"},
		{"unused footnote", "[^x]: note\n\ntext", "<p>text</p>\n"},
		{"undefined footnote", "a[^nope]", "<p>a[^nope]</p>"},
		{"footnote then link", "[^1]: n\n\n[^1](https://example.com)", `<a href="https://example.com"`},
		{"emoji in code stays", "`:smile:`", "<code>:smile:</code>"},
		{"emoji next to words", "a:smile:b", `<span class="gh-emoji"`},
		{"heading with code", "## The `run` command", `id="user-content-the-run-command"`},
		{"heading punctuation", "## Hello, World! (v2)", `id="user-content-hello-world-v2"`},
		{"unicode heading", "## Ünïcødé ✓", `id="user-content-ünïcødé-"`},
		{"anchor link", "[x](#a-b)", `<a href="#a-b">x</a>`},
		{"relative link is text", "[x](docs/a.md)", "<p>x</p>"},
		{"fence info words", "```go title=\"x\"\nfunc f() {}\n```", `highlight-source-go`},
		{"mermaid is not highlighted", "```mermaid\nflowchart LR\n  a-->b\n```", `<code>flowchart LR` + "\n" + `  a--&gt;b</code>`},
		{"code is escaped", "```html\n<script>x</script>\n```", `&lt;<span class="pl-ent">script</span>&gt;`},
		{"picture keeps its fallback only", "<picture><source srcset=\"https://example.com/a.png\"><img alt=\"fallback\" src=\"https://example.com/b.png\"></picture>", "Image (not loaded): fallback"},
		{"name becomes a user id", `<a name="here"></a>`, `<a id="user-content-here"></a>`},
		{"class and style dropped", `<p class="topbar" style="color:red" id="x">t</p>`, `<p id="user-content-x">t</p>`},
		{"event attributes dropped", `<details ontoggle="x()" open><summary>s</summary></details>`, "<details open><summary>s</summary></details>"},
	} {
		out := RenderMarkdownGitHub(c.in)
		if !strings.Contains(out, c.want) {
			t.Errorf("%s: %q\n got %q\nwant %q", c.name, c.in, out, c.want)
		}
		checkSafeGH(t, c.in, out)
	}
}

var ghHostile = []string{
	`<script>alert(1)</script>`,
	`<SCRIPT SRC=https://example.com/x.js></SCRIPT>`,
	`<img src=x onerror=alert(1)>`,
	`<img src="javascript:alert(1)">`,
	`<a href="javascript:alert(1)">x</a>`,
	`<a href="JaVaScRiPt:alert(1)">x</a>`,
	`<a href="&#106;avascript:alert(1)">x</a>`,
	`<a href=" javascript:alert(1)">x</a>`,
	`<a href="data:text/html,<script>alert(1)</script>">x</a>`,
	`<a href="vbscript:x">x</a>`,
	`<a href="//example.com">x</a>`,
	`<a href="#x" onclick="alert(1)">x</a>`,
	`<div style="background:url(https://example.com/x)">x</div>`,
	`<div class="rail-backdrop topbar">x</div>`,
	`<p id="main">x</p>`,
	`<iframe src="https://example.com"></iframe>`,
	`<iframe srcdoc="<script>alert(1)</script>"></iframe>`,
	`<object data="x"></object><embed src="x">`,
	`<svg onload=alert(1)><script>alert(1)</script></svg>`,
	`<math><maction actiontype="statusline">x</maction></math>`,
	`<form action="https://example.com"><input name=q><button>go</button></form>`,
	`<input type="text" value="x">`,
	`<input type="checkbox" onclick="x">`,
	`<base href="https://example.com/">`,
	`<link rel="stylesheet" href="https://example.com/x.css">`,
	`<meta http-equiv="refresh" content="0;url=https://example.com">`,
	`<style>body{display:none}</style>`,
	`<template><script>alert(1)</script></template>`,
	`<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>`,
	`<textarea><img src=x onerror=alert(1)></textarea>`,
	`<title><img src=x onerror=alert(1)></title>`,
	`<details open ontoggle=alert(1)>`,
	`<video src=x onerror=alert(1)></video><audio src=x>`,
	`<p title="a" title="b" onmouseover="x">dup</p>`,
	`<a href="https://example.com" target="_self" rel="opener">x</a>`,
	`<td colspan="2 onmouseover=x">x</td>`,
	`<ol start="1&quot; onclick=&quot;x">x</ol>`,
	"<img\nsrc=x\nonerror=alert(1)>",
	`<img src=x onerror="alert(1)"/>`,
	`<p<img src=x onerror=alert(1)>>`,
	`<<script>>alert(1)<</script>>`,
	`<!--><img src=x onerror=alert(1)>-->`,
	`<![CDATA[<img src=x onerror=alert(1)>]]>`,
	`<?xml version="1.0"?><img src=x onerror=alert(1)>`,
	`<!DOCTYPE html><img src=x>`,
	`[x](javascript:alert(1))`,
	`[x](<javascript:alert(1)>)`,
	`![x](javascript:alert(1))`,
	`[x]: javascript:alert(1)` + "\n\n[x]",
	`<javascript:alert(1)>`,
	"```mermaid\n%%{init: {\"securityLevel\": \"loose\"}}%%\nflowchart LR\n  A[\"<img src=x onerror=alert(1)>\"] --> B\n  click A call alert(1)\n```",
	`$\href{javascript:alert(1)}{x}$`,
	"```\n</code></pre><script>alert(1)</script>\n```",
	"```js\n</pre><script>alert(1)</script>\n```",
	"```<script>\nx\n```",
	"# <img src=x onerror=alert(1)>",
	"> [!NOTE]\n> <script>alert(1)</script>",
	"[^<script>]: x\n\na[^<script>]",
	"[^1]: <img src=x onerror=alert(1)>\n\na[^1]",
	`:smile" onmouseover="x:`,
	"| <script>x</script> | b |\n|---|---|\n| <img src=x> | c |",
	"<details><summary><script>x</script></summary>\n\n*md*\n\n</details>",
	"<div\n<script>x</script>",
	"<a href='https://example.com/\" onclick=\"x'>x</a>",
}

func TestGitHubHostile(t *testing.T) {
	// checkSafeGH allows only the renderer's own tags and attributes, so
	// whatever of the attack is left can only be escaped text.
	for _, in := range append(append([]string{}, ghHostile...), hostile...) {
		checkSafeGH(t, in, RenderMarkdownGitHub(in))
	}
	// Removed elements take their content with them.
	for _, in := range []string{"<script>alert(1)</script>", "<style>body{}</style>", "<template><b>x</b></template>", "<iframe>frame text</iframe>"} {
		out := RenderMarkdownGitHub(in)
		if strings.Contains(out, "alert") || strings.Contains(out, "body{") || strings.Contains(out, "<b>") || strings.Contains(out, "frame text") {
			t.Errorf("%q: content kept: %s", in, out)
		}
	}
}

func TestGitHubRedacts(t *testing.T) {
	// Made-up tokens of well-known shapes; none of them is real.
	tok := "ghp_" + "Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7d"
	inputs := []string{
		"token " + tok,
		"<kbd>" + tok + "</kbd>",
		"<p title=\"" + tok + "\">x</p>",
		"<img alt=\"" + tok + "\" src=\"x\">",
		// Split by raw HTML or assembled from entities.
		"ghp_" + "Ab3dEf6hIj9k<b></b>Lm2nOp5qRs8tUv1wXy4zAb7d",
		"ghp_" + "Ab3dEf6hIj9k<span>Lm2nOp5qRs8tUv1wXy4zAb7d</span>",
		"<div>\nghp_" + "Ab3dEf6hIj9k<i></i>Lm2nOp5qRs8tUv1wXy4zAb7d\n</div>",
		"<div>\nghp&#95;" + "Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7d\n</div>",
		"<p title=\"ghp&#95;" + "Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7d\">x</p>",
		"ghp_" + "Ab3dEf6hIj9k<!-- -->Lm2nOp5qRs8tUv1wXy4zAb7d",
		"ghp_" + "Ab3dEf6hIj9k:smile:Lm2nOp5qRs8tUv1wXy4zAb7d",
		"$" + tok + "$",
		"$$\n" + tok + "\n$$",
		"```math\n" + tok + "\n```",
		"```mermaid\nflowchart LR\n  A[" + tok + "] --> B\n```",
		"```go\nconst t = \"" + tok + "\"\n```",
		"```suggestion\n" + tok + "\n```",
		"```diff\n+" + tok + "\n```",
		"## " + tok,
		"> [!WARNING]\n> " + tok,
		"[^1]: " + tok + "\n\na[^1]",
		"someone" + tok + "@example.com",
	}
	for _, in := range inputs {
		out := RenderMarkdownGitHub(in)
		plain := htmlUnescape(regexp.MustCompile(`<[^>]*>`).ReplaceAllString(out, ""))
		for _, secret := range []string{"Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7d", "Lm2nOp5qRs8tUv1wXy4zAb7d"} {
			if strings.Contains(out, secret) || strings.Contains(plain, secret) || strings.Contains(strings.ReplaceAll(plain, "\n", ""), "Ab3dEf6hIj9kLm2n") {
				t.Errorf("secret visible for input %q:\n%s", in, out)
			}
		}
		checkSafeGH(t, in, out)
	}
}

func TestGitHubLinearTime(t *testing.T) {
	t.Parallel()
	inputs := []string{
		strings.Repeat("<a b='", 60000),
		strings.Repeat(`<a b="`, 60000),
		strings.Repeat("<!--", 60000),
		strings.Repeat("<?", 60000),
		strings.Repeat("<![CDATA[", 30000),
		strings.Repeat("<!X", 60000),
		strings.Repeat("<div>\n", 40000),
		"<div>\n" + strings.Repeat("<script>", 30000),
		strings.Repeat("<script>", 30000),
		strings.Repeat("<a ", 60000),
		strings.Repeat("<a b ", 60000),
		strings.Repeat("$", 200000),
		strings.Repeat("$a", 100000),
		strings.Repeat("$$a", 70000),
		strings.Repeat("$`a", 70000),
		strings.Repeat("$$\n", 70000),
		strings.Repeat("$$a\n", 50000),
		strings.Repeat(":", 200000),
		strings.Repeat(":smile", 30000),
		strings.Repeat(":smile:", 30000),
		strings.Repeat("[^1]", 50000) + "\n\n[^1]: x",
		strings.Repeat("[^a]: x\n", 20000) + strings.Repeat("[^a]", 20000),
		strings.Repeat("# same\n", 30000),
		strings.Repeat("> [!NOTE]\n", 30000),
		strings.Repeat("a@b.c ", 40000),
		strings.Repeat("```mermaid\nx\n```\n", 15000),
		strings.Repeat("```math\nx\n```\n", 15000),
		"```go\n" + strings.Repeat("/*", 60000),
		"```go\n" + strings.Repeat("\"", 120000),
		"```python\n" + strings.Repeat("'''", 60000),
		"```sh\n" + strings.Repeat("${", 60000),
		"```sh\n" + strings.Repeat("     ", 40000) + "x",
		"```yaml\n" + strings.Repeat("a", 60000) + strings.Repeat(" ", 60000),
		"```css\n" + strings.Repeat("{a", 60000),
		"```html\n" + strings.Repeat("<a b=\"", 40000),
		"```js\n" + strings.Repeat("@a", 60000),
		"```c\n" + strings.Repeat("#include ", 30000),
	}
	plain := plainTimes(RenderMarkdownGitHub)
	for i, in := range inputs {
		size := MaxBodySize
		if raceDetector {
			size = 32 << 10
		}
		if len(in) > size {
			in = in[:size]
		}
		t.Run(fmt.Sprintf("%02d", i), func(t *testing.T) {
			t.Parallel()
			out := assertNoBlowup(t, in, RenderMarkdownGitHub, plain)
			if len(out) > mdMaxOutput+(1<<20) {
				t.Errorf("output of %d bytes", len(out))
			}
			checkSafeGH(t, in[:min(len(in), 200)], out)
		})
	}
}

func TestGitHubVeryLong(t *testing.T) {
	t.Parallel()
	gen := func(min int) string {
		var b strings.Builder
		for i := 0; b.Len() < min; i++ {
			fmt.Fprintf(&b, "## Part %d\n\nText with **bold**, `code`, :rocket:, $x_%d$ and https://example.com/%d.\n\n- [x] item\n\n| a | b |\n|:-|-:|\n| 1 | 2 |\n\n```go\nfunc f() int { return %d }\n```\n\n> [!TIP]\n> tip\n\n<details><summary>s</summary>\n\nx\n\n</details>\n\n", i, i, i, i)
		}
		return b.String()
	}
	out := assertLinear(t, "github", gen, RenderMarkdownGitHub)
	checkSafeGH(t, "long", out)
	if strings.Count(out, `class="markdown-alert markdown-alert-tip"`) < 100 || strings.Count(out, "highlight-source-go") < 100 {
		t.Errorf("long input not rendered fully")
	}
}

func TestHighlightLanguages(t *testing.T) {
	for _, c := range []struct{ lang, code, want string }{
		{"go", "func f() {}", `<span class="pl-k">func</span> <span class="pl-en">f</span>() {}`},
		{"Go", "x := nil", `<span class="pl-c1">nil</span>`},
		{"ts", "const a: string = 'x'", `<span class="pl-k">const</span> a: <span class="pl-c1">string</span> = <span class="pl-s">&#39;x&#39;</span>`},
		{"python", "@dataclass\nclass A: pass", `<span class="pl-en">@dataclass</span>`},
		{"bash", "echo $HOME # c", `<span class="pl-v">$HOME</span> <span class="pl-c"># c</span>`},
		{"json", `{"a": 1}`, `<span class="pl-ent">&#34;a&#34;</span>: <span class="pl-c1">1</span>`},
		{"yaml", "key: true", `<span class="pl-ent">key</span>: <span class="pl-c1">true</span>`},
		{"toml", "[section]\nk = 1", `<span class="pl-ent">[section]</span>`},
		{"rust", "fn main() { let x = 5; }", `<span class="pl-k">fn</span> <span class="pl-en">main</span>()`},
		{"sql", "select * from t", `<span class="pl-k">select</span> * <span class="pl-k">from</span> t`},
		{"html", `<a href="x">&amp;</a>`, `&lt;<span class="pl-ent">a</span> <span class="pl-e">href</span>=<span class="pl-s">&#34;x&#34;</span>&gt;<span class="pl-c1">&amp;amp;</span>`},
		{"css", "a { color: red; }", `<span class="pl-ent">a</span> { <span class="pl-c1">color</span>: <span class="pl-c1">red</span>; }`},
		{"c", "#include <stdio.h>", `<span class="pl-k">#include</span>`},
		{"dockerfile", "FROM alpine", `<span class="pl-k">FROM</span>`},
		{"go", "s := \"a\nb\"", `<span class="pl-s">&#34;a</span>` + "\n" + `b<span class="pl-s">&#34;</span>`},
		{"go", "/* a\nb */", `<span class="pl-c">/* a</span>` + "\n" + `<span class="pl-c">b */</span>`},
	} {
		got, ok := Highlight(c.lang, c.code)
		if !ok || !strings.Contains(got, c.want) {
			t.Errorf("%s %q:\n got %s\nwant %s", c.lang, c.code, got, c.want)
		}
	}
	if _, ok := Highlight("nolang", "x"); ok {
		t.Error("an unknown language is highlighted")
	}
	if _, ok := Highlight("go", strings.Repeat("x", maxHighlight+1)); ok {
		t.Error("too large code is highlighted")
	}
	// Every language keeps the text: removing the tags gives the code back.
	code := "a <b> & \"c\" 'd' `e` /* f */ // g\n# h -- i ${j} $k @l 12.5 #m {n: o}"
	for lang := range hlLangs {
		got, _ := Highlight(lang, code)
		if back := htmlUnescape(regexp.MustCompile(`<[^>]*>`).ReplaceAllString(got, "")); back != code {
			t.Errorf("%s changes the text: %q", lang, back)
		}
	}
}

func TestGemojiTable(t *testing.T) {
	g := gemoji()
	if len(g) < 1800 || g["+1"] != "👍" || g["smile"] != "😄" || g["tada"] != "🎉" || g["white_check_mark"] != "✅" {
		t.Errorf("gemoji table: %d names", len(g))
	}
}

func TestMermaidFrame(t *testing.T) {
	if !scriptSafe(mermaidJS) || !scriptSafe(mermaidFrameJS) {
		t.Fatal("a frame script cannot be inlined")
	}
	s := New(Options{})
	mux := http.NewServeMux()
	s.Register(muxHandler{mux})
	req := httptest.NewRequest("GET", MermaidFramePath, nil)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatalf("status %d", w.Code)
	}
	checkFrameHeaders(t, w.Header())
	checkFrameDocument(t, w.Body.String())
	// A second request with the ETag is answered with 304.
	req = httptest.NewRequest("GET", MermaidFramePath, nil)
	req.Header.Set("If-None-Match", w.Header().Get("ETag"))
	w2 := httptest.NewRecorder()
	mux.ServeHTTP(w2, req)
	if w2.Code != http.StatusNotModified {
		t.Errorf("conditional request: %d", w2.Code)
	}
}

func checkFrameHeaders(t *testing.T, h http.Header) {
	t.Helper()
	csp := h.Get("Content-Security-Policy")
	for _, want := range []string{"default-src 'none'", "connect-src 'none'", "img-src data:", "font-src data:", "frame-ancestors 'self'", "sandbox allow-scripts", "base-uri 'none'", "form-action 'none'",
		"script-src " + cspHash(mermaidJS) + " " + cspHash(mermaidFrameJS) + ";"} {
		if !strings.Contains(csp, want) {
			t.Errorf("frame CSP lacks %q: %s", want, csp)
		}
	}
	for _, bad := range []string{"http", "*", "'self' 'unsafe", "unsafe-eval", "allow-same-origin", "allow-popups", "allow-top-navigation", "allow-forms"} {
		if strings.Contains(csp, bad) {
			t.Errorf("frame CSP holds %q: %s", bad, csp)
		}
	}
	if h.Get("X-Frame-Options") != "SAMEORIGIN" || !strings.HasPrefix(h.Get("Content-Type"), "text/html") {
		t.Errorf("headers: %v", h)
	}
}

func checkFrameDocument(t *testing.T, body string) {
	t.Helper()
	if strings.Count(body, "<script>") != 2 || !strings.Contains(body, mermaidFrameJS) || len(body) < len(mermaidJS) {
		t.Errorf("frame document has %d scripts", strings.Count(body, "<script>"))
	}
	// Nothing in the document names a place to load from.
	head := body[:strings.Index(body, "<script>")]
	if strings.Contains(head, "src=") || strings.Contains(head, "href=") {
		t.Errorf("frame document loads something: %s", head)
	}
}

type muxHandler struct{ m *http.ServeMux }

func (h muxHandler) Handle(p string, x http.Handler) { h.m.Handle(p, x) }

func FuzzRenderMarkdownGitHub(f *testing.F) {
	for _, s := range ghHostile {
		f.Add(s)
	}
	for _, s := range []string{"> [!NOTE]\n> x", "a[^1]\n\n[^1]: n", ":smile: $x$ $$y$$", "<details><summary>s</summary>\n\nx\n</details>", "```go\nfunc f() {}\n```"} {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, in string) {
		checkSafeGH(t, in, RenderMarkdownGitHub(in))
	})
}
