package prdrafts

import (
	"fmt"
	"reflect"
	"strings"
	"testing"
)

const sampleDiff = `From 1234567 Mon Sep 17 00:00:00 2001
Subject: an invented change

diff --git a/docs/example.md b/docs/example.md
index 1111111..2222222 100644
--- a/docs/example.md
+++ b/docs/example.md
@@ -1,3 +1,3 @@
 # Notes
-first draft
+second draft
 closing words
diff --git a/cmd/new.go b/cmd/new.go
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/cmd/new.go
@@ -0,0 +1,2 @@
+package cmd
+// -- not a header
\ No newline at end of file
diff --git a/old name.txt b/new name.txt
similarity index 90%
rename from old name.txt
rename to new name.txt
index 4444444..5555555 100644
--- a/old name.txt
+++ b/new name.txt
@@ -2,4 +2,4 @@ section heading
 two
--- three looks like a header
+++ three looks like a header too
 four

diff --git a/gone.txt b/gone.txt
deleted file mode 100644
index 6666666..0000000
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
diff --git a/logo.png b/logo.png
index 7777777..8888888 100644
Binary files a/logo.png and b/logo.png differ
diff --git a/run.sh b/run.sh
old mode 100644
new mode 100755
`

func TestParseDiff(t *testing.T) {
	d := ParseDiff(sampleDiff)
	if len(d.Files) != 6 {
		t.Fatalf("got %d files: %+v", len(d.Files), d.Files)
	}
	type fileWant struct {
		path, old, status string
		add, del          int
		binary            bool
		mode              string
	}
	wants := []fileWant{
		{"docs/example.md", "", "modified", 1, 1, false, ""},
		{"cmd/new.go", "", "added", 2, 0, false, ""},
		{"new name.txt", "old name.txt", "renamed", 1, 1, false, ""},
		{"gone.txt", "", "deleted", 0, 1, false, ""},
		{"logo.png", "", "modified", 0, 0, true, ""},
		{"run.sh", "", "modified", 0, 0, false, "100644 → 100755"},
	}
	for i, w := range wants {
		f := d.Files[i]
		got := fileWant{f.Path, f.OldPath, f.Status, f.Additions, f.Deletions, f.Binary, f.Mode}
		if got != w {
			t.Errorf("file %d: got %+v, want %+v", i, got, w)
		}
	}
	if d.Additions != 4 || d.Deletions != 3 || d.Truncated {
		t.Errorf("totals: +%d -%d truncated %v", d.Additions, d.Deletions, d.Truncated)
	}
	h := d.Files[0].Hunks[0]
	if h.Header != "@@ -1,3 +1,3 @@" {
		t.Errorf("header %q", h.Header)
	}
	wantLines := []DiffLine{
		{" ", 1, 1, "# Notes"},
		{"-", 2, 0, "first draft"},
		{"+", 0, 2, "second draft"},
		{" ", 3, 3, "closing words"},
	}
	if !reflect.DeepEqual(h.Lines, wantLines) {
		t.Errorf("lines:\n got %+v\nwant %+v", h.Lines, wantLines)
	}
	nl := d.Files[1].Hunks[0].Lines
	if len(nl) != 3 || nl[1].Text != "// -- not a header" || nl[2].Kind != "\\" || nl[2].Text != "No newline at end of file" {
		t.Errorf("new file lines %+v", nl)
	}
	rl := d.Files[2].Hunks[0].Lines
	wantR := []DiffLine{
		{" ", 2, 2, "two"},
		{"-", 3, 0, "-- three looks like a header"},
		{"+", 0, 3, "++ three looks like a header too"},
		{" ", 4, 4, "four"},
		{" ", 5, 5, ""},
	}
	if !reflect.DeepEqual(rl, wantR) {
		t.Errorf("renamed lines:\n got %+v\nwant %+v", rl, wantR)
	}
}

func TestParseDiffPlainAndCRLF(t *testing.T) {
	src := "--- a/x.txt\r\n+++ b/x.txt\r\n@@ -1 +1 @@\r\n-a\r\n+b\r\n--- y.txt\t2026-01-01\n+++ y.txt\t2026-01-02\n@@ -1,2 +1 @@\n-c\n-d\n"
	d := ParseDiff(src)
	if len(d.Files) != 2 || d.Files[0].Path != "x.txt" || d.Files[1].Path != "y.txt" {
		t.Fatalf("files %+v", d.Files)
	}
	if got := d.Files[0].Hunks[0].Lines; got[0].Text != "a" || got[1].Text != "b" {
		t.Errorf("CR not removed: %+v", got)
	}
	if d.Files[1].Deletions != 2 {
		t.Errorf("deletions %d", d.Files[1].Deletions)
	}
}

func TestParseDiffQuotedPaths(t *testing.T) {
	src := "diff --git \"a/caf\\303\\251 \\\"x\\\".txt\" \"b/caf\\303\\251 \\\"x\\\".txt\"\nnew file mode 100644\n"
	d := ParseDiff(src)
	if len(d.Files) != 1 || d.Files[0].Path != `café "x".txt` || d.Files[0].Status != "added" {
		t.Fatalf("got %+v", d.Files)
	}
}

func TestParseDiffMalformed(t *testing.T) {
	inputs := []string{
		"",
		"not a diff at all\njust text",
		"@@ -1,3 +1,3 @@\n a\n", // hunk without a file, cut short
		"diff --git a/x b/x\n@@ -1,5 +1,5 @@\n a", // cut short
		"diff --git a/x b/x\n@@ garbage @@\n+a",
		"diff --git a/x b/x\n@@ -99999999999,1 +1 @@\n+a",
		"diff --git a/x b/x\n@@ -1,2 +1,2 @@\n a\nzzz\n b\n",
		"diff --git\n",
		"diff --git a/x b/x\nGIT binary patch\nliteral 5\nabc\n\ndiff --git a/y b/y\n--- a/y\n+++ b/y\n@@ -1 +1 @@\n-1\n+2\n",
		"\xff\xfe\x00 invalid utf-8\ndiff --git a/\xff b/\xff\n",
	}
	for _, in := range inputs {
		d := ParseDiff(in) // must not panic
		if d.Files == nil {
			t.Errorf("Files is nil for %q", in)
		}
	}
	d := ParseDiff(inputs[8])
	if len(d.Files) != 2 || !d.Files[0].Binary || d.Files[1].Additions != 1 {
		t.Errorf("binary patch skipped wrongly: %+v", d.Files)
	}
}

func TestParseDiffLimits(t *testing.T) {
	// Three files of 15000 added lines and a very long line; min scales
	// the number of lines (the full size is the one the limits are about).
	gen := func(min int) string {
		lines := 15000
		if min < MaxBodySize/2 {
			lines = 15000 / 4
		}
		var b strings.Builder
		for f := 0; f < 3; f++ {
			fmt.Fprintf(&b, "diff --git a/f%d b/f%d\n--- a/f%d\n+++ b/f%d\n@@ -1,0 +1,%d @@\n", f, f, f, f, lines)
			for i := 0; i < lines; i++ {
				b.WriteString("+line\n")
			}
		}
		b.WriteString("diff --git a/long b/long\n--- a/long\n+++ b/long\n@@ -0,0 +1 @@\n+" + strings.Repeat("x", 10000) + "\n")
		return b.String()
	}
	// Parsing must grow in step with the input, not with its square.
	assertLinear(t, "ParseDiff", gen, func(in string) string { ParseDiff(in); return "" })
	// The limits are of the full size: the timing may render the small one last.
	d := ParseDiff(gen(MaxBodySize))
	shown := 0
	for _, f := range d.Files {
		for _, h := range f.Hunks {
			shown += 1 + len(h.Lines)
		}
	}
	if !d.Truncated || shown > MaxDiffLines || d.Additions != 45001 {
		t.Errorf("truncated %v, shown %d, additions %d", d.Truncated, shown, d.Additions)
	}
	if !d.Files[1].Truncated || !d.Files[2].Truncated {
		t.Errorf("files not marked truncated")
	}
}

func TestParseDiffCutsALongLine(t *testing.T) {
	long := ParseDiff("--- a/l\n+++ b/l\n@@ -0,0 +1 @@\n+" + strings.Repeat("é", 5000) + "\n")
	if got := []rune(long.Files[0].Hunks[0].Lines[0].Text); len(got) != MaxDiffLineRunes || got[len(got)-1] != '…' {
		t.Errorf("long line not cut: %d runes", len(got))
	}
}

func TestParseDiffFileLimit(t *testing.T) {
	var many strings.Builder
	for i := 0; i < MaxDiffFiles+5; i++ {
		fmt.Fprintf(&many, "diff --git a/f%d b/f%d\nnew file mode 100644\n", i, i)
	}
	md := ParseDiff(many.String())
	if len(md.Files) != MaxDiffFiles || md.MoreFiles != 5 || !md.Truncated {
		t.Errorf("files %d, more %d", len(md.Files), md.MoreFiles)
	}
}

func TestParseDiffRedacts(t *testing.T) {
	tok := "ghp_" + "Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7d"
	d := ParseDiff("diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@ " + tok + "\n-token = \"" + tok + "\"\n+token = os.Getenv(\"T\")\n")
	h := d.Files[0].Hunks[0]
	if strings.Contains(h.Header, tok) || strings.Contains(h.Lines[0].Text, tok) || !strings.Contains(h.Lines[0].Text, "[redacted]") {
		t.Errorf("not redacted: %+v", h)
	}
}
