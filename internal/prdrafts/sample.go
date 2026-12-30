package prdrafts

import (
	"fmt"
	"strings"
	"sync"
	"time"
)

// The built-in sample draft. With no drafts folder configured the section
// shows it (marked as a sample) so the look can be seen before anything is
// set up. It is invented and lives only in the program; it goes through the
// same markdown renderer and diff parser as a real draft.

// SampleID is the id of the built-in sample draft.
const SampleID = "built-in-sample"

const sampleVersion = "sample-1"

const sampleBody = "## What changed\n\n" +
	"A short **example** description with `code`, a [link](https://example.com/docs) and a list:\n\n" +
	"- [x] checks passed\n" +
	"- [ ] browser views (not checked)\n\n" +
	"| Gate | Result |\n| --- | --- |\n| lint | pass |\n\n" +
	"> A quoted note.\n\n" +
	"```go\nfmt.Println(\"hello\")\n```\n\n" +
	"### Notes for the reviewer\n\n" +
	"1. The *Files changed* tab shows every kind of change: edited, new, deleted, renamed, binary and mode-only files.\n" +
	"2. A very large file stays collapsed until you open it.\n"

// builtInSampleDiff is an invented diff with one file of every kind.
func builtInSampleDiff() string {
	var b strings.Builder
	b.WriteString("diff --git a/docs/example.md b/docs/example.md\n" +
		"index 1111111..2222222 100644\n" +
		"--- a/docs/example.md\n+++ b/docs/example.md\n" +
		"@@ -1,3 +1,3 @@\n # Example\n-old line\n+new line\n unchanged\n" +
		"@@ -20,4 +20,5 @@ ## Settings\n context line\n-a setting that was removed\n+a setting that was added\n+one more line\n" +
		" " + strings.Repeat("a long line that scrolls sideways inside the panel ", 8) + "\n" +
		" last context line\n")
	b.WriteString("diff --git a/docs/new-page.md b/docs/new-page.md\n" +
		"new file mode 100644\nindex 0000000..3333333\n" +
		"--- /dev/null\n+++ b/docs/new-page.md\n" +
		"@@ -0,0 +1,3 @@\n+# A new page\n+\n+Written for this example.\n")
	b.WriteString("diff --git a/docs/old-page.md b/docs/old-page.md\n" +
		"deleted file mode 100644\nindex 4444444..0000000\n" +
		"--- a/docs/old-page.md\n+++ /dev/null\n" +
		"@@ -1,2 +0,0 @@\n-# An old page\n-It is no longer needed.\n")
	b.WriteString("diff --git a/notes/draft.md b/notes/final.md\n" +
		"similarity index 90%\nrename from notes/draft.md\nrename to notes/final.md\n" +
		"index 5555555..6666666 100644\n" +
		"--- a/notes/draft.md\n+++ b/notes/final.md\n" +
		"@@ -1,2 +1,2 @@\n-# Draft notes\n+# Final notes\n Kept as it was.\n")
	b.WriteString("diff --git a/assets/logo.png b/assets/logo.png\n" +
		"index 7777777..8888888 100644\n" +
		"Binary files a/assets/logo.png and b/assets/logo.png differ\n")
	b.WriteString("diff --git a/scripts/check.sh b/scripts/check.sh\n" +
		"old mode 100644\nnew mode 100755\n")
	const big = 480
	fmt.Fprintf(&b, "diff --git a/testdata/sample-table.csv b/testdata/sample-table.csv\n"+
		"new file mode 100644\nindex 0000000..9999999\n"+
		"--- /dev/null\n+++ b/testdata/sample-table.csv\n@@ -0,0 +1,%d @@\n+id,name,value\n", big)
	for i := 1; i < big; i++ {
		fmt.Fprintf(&b, "+%d,item %d,%d\n", i, i, (i*37)%1000)
	}
	return b.String()
}

var (
	sampleOnce   sync.Once
	sampleDetail Detail
)

func sampleSummary(created time.Time) Summary {
	c := created.UTC().Truncate(time.Second)
	return Summary{
		ID:       SampleID,
		Readable: true,
		Title:    "docs: [v0.1.0] - example pull request preview",
		Repo:     "example/sample",
		Base:     "main",
		Head:     "docs/example",
		Commit:   "abc1234",
		State:    "ready",
		Created:  &c,
		Changed:  c,
		Version:  sampleVersion,
	}
}

// sample returns the built-in sample draft (rendered once).
func (s *Service) sample() Detail {
	sampleOnce.Do(func() {
		d := ParseDiff(builtInSampleDiff())
		sampleDetail = Detail{BodyHTML: RenderMarkdown(sampleBody), BodyGitHub: RenderMarkdownGitHub(sampleBody), Diff: &d}
	})
	d := sampleDetail
	d.Draft = sampleSummary(s.started)
	return d
}
