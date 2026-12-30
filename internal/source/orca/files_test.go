package orca

import (
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/model"
)

// All note text here is invented.

func write(t *testing.T, path, s string, mod time.Time) {
	t.Helper()
	if err := os.WriteFile(path, []byte(s), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, mod, mod); err != nil {
		t.Fatal(err)
	}
}

func appendTo(t *testing.T, path, s string, mod time.Time) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteString(s); err != nil {
		t.Fatal(err)
	}
	must(t, f.Close())
	if err := os.Chtimes(path, mod, mod); err != nil {
		t.Fatal(err)
	}
}

func kinds(hs []model.Happening) []string {
	var out []string
	for _, h := range hs {
		k := h.Kind
		if h.Name != "" {
			k += ":" + h.Name
		}
		out = append(out, k)
	}
	return out
}

func TestOnlyAllowedFiles(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{".env", "secret.md", "notes.txt", "memory.md", "ledger.md", "id_rsa", "bot.json.bak"} {
		write(t, filepath.Join(dir, name), "x", base)
		if _, err := statFile(dir, name); err == nil {
			t.Errorf("statFile(%q) was allowed", name)
		}
		if _, _, err := openFile(dir, name); err == nil {
			t.Errorf("openFile(%q) was allowed", name)
		}
	}
	// tasks.md, bugs.md and SOUL.md may be looked at, never opened.
	for _, name := range []string{fileTasks, fileBugs, fileInstructions} {
		write(t, filepath.Join(dir, name), "x", base)
		if _, err := statFile(dir, name); err != nil {
			t.Errorf("statFile(%q) = %v", name, err)
		}
		if _, _, err := openFile(dir, name); err == nil {
			t.Errorf("openFile(%q) was allowed", name)
		}
	}
	// A link is never followed.
	target := filepath.Join(dir, "elsewhere.md")
	write(t, target, "## secret note\n", base)
	if err := os.Symlink(target, filepath.Join(dir, fileDigest)); err != nil {
		if runtime.GOOS == "windows" {
			t.Skip("symbolic links not available")
		}
		t.Fatal(err)
	}
	if _, _, err := openFile(dir, fileDigest); err == nil {
		t.Error("a linked digest.md was opened")
	}
}

func TestBotJSON(t *testing.T) {
	dir := t.TempDir()
	w := &folderWatch{dir: dir}
	if _, ok := w.botIdentity(); ok {
		t.Error("identity without bot.json")
	}
	write(t, filepath.Join(dir, fileBot), `{"id":"abc-1","name":" Lumen ","agent":"example-agent","members":[]}`, base)
	id, ok := w.botIdentity()
	if !ok || id.Name != "Lumen" || id.ID != "abc-1" {
		t.Errorf("identity = %+v %v", id, ok)
	}
	write(t, filepath.Join(dir, fileBot), `not json`, base.Add(time.Second))
	if _, ok := w.botIdentity(); ok {
		t.Error("broken bot.json gave an identity")
	}
	write(t, filepath.Join(dir, fileBot), `{"name":"`+strings.Repeat("x", maxBotJSON)+`"}`, base.Add(2*time.Second))
	if _, ok := w.botIdentity(); ok {
		t.Error("oversized bot.json was accepted")
	}
}

// checkAppendedNotes appends to a digest already looked at, the last heading
// half written, and then the rest of it.
func checkAppendedNotes(t *testing.T, w *folderWatch, digest string) {
	t.Helper()
	// Appended notes, one of them half written.
	t1 := base.Add(time.Minute)
	appendTo(t, digest, "## 10:00 Cleaned up\nDeleted `old-branch` and removed /tmp/example/stale-dir/ too.\nRemoved it.\n## Half", t1)
	hs := w.scan("lumen")
	if got, want := kinds(hs), []string{"note", "deleted:old-branch", "deleted:stale-dir"}; !reflect.DeepEqual(got, want) {
		t.Errorf("happenings = %v, want %v", got, want)
	}
	for _, h := range hs {
		if !h.Time.Equal(t1) || h.Bot != "lumen" {
			t.Errorf("happening %+v", h)
		}
	}
	if !reflect.DeepEqual(w.notes, []string{"Cleaned up", "Moved two tasks to done.", "Set up the board"}) {
		t.Errorf("notes = %q", w.notes)
	}

	// The rest of the half-written line arrives, then its body.
	t2 := base.Add(2 * time.Minute)
	appendTo(t, digest, " done\n", t2)
	if got := kinds(w.scan("lumen")); !reflect.DeepEqual(got, []string{"note"}) {
		t.Errorf("completed heading = %v", got)
	}
	if !reflect.DeepEqual(w.notes, []string{"Half done", "Cleaned up", "Moved two tasks to done."}) {
		t.Errorf("notes = %q", w.notes)
	}
	appendTo(t, digest, "Body of the half note.\n", base.Add(3*time.Minute))
	if hs := w.scan("lumen"); len(hs) != 0 {
		t.Errorf("a body line alone = %v", kinds(hs))
	}
}

func TestDigestAndFiles(t *testing.T) {
	dir := t.TempDir()
	digest := filepath.Join(dir, fileDigest)
	write(t, digest, "# Work notes\n\n## 2026-03-01 08:00 — Set up the board\nFirst line.\n\n## 2026-03-01 09:00\n- Moved two tasks to done.\n", base.Add(-time.Hour))
	write(t, filepath.Join(dir, fileTasks), "- [ ] one\n", base.Add(-time.Hour))
	w := &folderWatch{dir: dir}

	// First sight: the latest notes come from the tail, without events.
	if hs := w.scan("lumen"); len(hs) != 0 {
		t.Fatalf("first scan reported %v", kinds(hs))
	}
	if want := []string{"Moved two tasks to done.", "Set up the board"}; !reflect.DeepEqual(w.notes, want) {
		t.Errorf("notes at first sight = %q, want %q", w.notes, want)
	}
	if fi, _ := os.Stat(digest); w.offset != fi.Size() {
		t.Errorf("baseline offset %d, size %d", w.offset, fi.Size())
	}

	checkAppendedNotes(t, w, digest)

	// Nothing changed: nothing reported, nothing read.
	if hs := w.scan("lumen"); len(hs) != 0 {
		t.Errorf("unchanged = %v", kinds(hs))
	}

	// Task list, bug list and instructions: change detection only.
	write(t, filepath.Join(dir, fileTasks), "- [x] one\n", base.Add(4*time.Minute))
	write(t, filepath.Join(dir, fileBugs), "new\n", base.Add(4*time.Minute))
	write(t, filepath.Join(dir, fileInstructions), "be kind\n", base.Add(4*time.Minute))
	got := kinds(w.scan("lumen"))
	if want := []string{"tasks", "bugs", "instructions"}; !reflect.DeepEqual(got, want) {
		t.Errorf("file changes = %v, want %v", got, want)
	}

	// A rewritten (shorter) digest: a new first look, no events.
	write(t, digest, "## Fresh start\n", base.Add(5*time.Minute))
	if hs := w.scan("lumen"); len(hs) != 0 {
		t.Errorf("rewrite = %v", kinds(hs))
	}
	if !reflect.DeepEqual(w.notes, []string{"Fresh start"}) {
		t.Errorf("notes after rewrite = %q", w.notes)
	}

	// Removed, then created again: everything in it is new.
	must(t, os.Remove(digest))
	if hs := w.scan("lumen"); len(hs) != 0 {
		t.Errorf("removal = %v", kinds(hs))
	}
	write(t, digest, "## Again\n", base.Add(6*time.Minute))
	if got := kinds(w.scan("lumen")); !reflect.DeepEqual(got, []string{"note"}) {
		t.Errorf("recreated = %v", got)
	}
}

func TestDigestLargeAppend(t *testing.T) {
	dir := t.TempDir()
	digest := filepath.Join(dir, fileDigest)
	write(t, digest, "## Start\n", base)
	w := &folderWatch{dir: dir}
	w.scan("b")
	var sb strings.Builder
	for sb.Len() < 2*maxAppend {
		sb.WriteString("## Entry\nSome invented words for padding the note.\n")
	}
	appendTo(t, digest, sb.String(), base.Add(time.Minute))
	hs := w.scan("b")
	if len(hs) == 0 || len(hs) > maxNewNotes {
		t.Errorf("large append gave %d happenings", len(hs))
	}
	if len(w.notes) != maxNotes {
		t.Errorf("notes kept: %d", len(w.notes))
	}
	fi, _ := os.Stat(digest)
	if w.offset != fi.Size() {
		t.Errorf("offset %d, size %d", w.offset, fi.Size())
	}
}

// firstLook scans a fresh watch of a folder holding digest as digest.md.
func firstLook(t *testing.T, digest string) (*folderWatch, []model.Happening) {
	t.Helper()
	dir := t.TempDir()
	write(t, filepath.Join(dir, fileDigest), digest, base)
	w := &folderWatch{dir: dir}
	return w, w.scan("b")
}

func TestDigestFirstLook(t *testing.T) {
	big := strings.Repeat("Padding words of an invented note.\n", maxTail/35+10)
	for _, c := range []struct {
		name, text string
		notes      []string
		offset     int // -1: the whole file
	}{
		{"empty file", "", nil, -1},
		{"no entries", "# Work notes\n\nSome intro text.\n", nil, -1},
		{"shorter than the bound", "# Notes\n## 2026-03-01 08:00 First\nbody\n## Second\n## 2026-03-02\n- Third from its body\n", []string{"Third from its body", "Second", "First"}, -1},
		{"newest three only", "## One\n## Two\n## Three\n## Four\n## Five\n", []string{"Five", "Four", "Three"}, -1},
		{"entry cut by the bound", "## Old entry beyond the bound\n" + big + "## Kept\nbody\n", []string{"Kept"}, -1},
		{"heading cut by the bound", "## Cut heading " + strings.Repeat("x", maxTail) + "\n## Kept\n", []string{"Kept"}, -1},
		{"heading just inside the bound", "## Old\n" + strings.Repeat("y", 100) + "\n## Edge " + strings.Repeat("z", maxTail-9) + "\n", []string{"Edge " + strings.Repeat("z", maxTail-9)}, -1},
		{"one long line beyond the bound", strings.Repeat("w", maxTail+50), nil, -1},
		{"half-written last line", "## Done\nbody\n## Half", []string{"Done"}, len("## Done\nbody\n")},
		{"deletions are not reported", "## Tidy\nDeleted `old-branch`.\n", []string{"Tidy"}, -1},
		{"date-only heading with its body", "## Done\n## 2026-03-01 09:00\n- Swept the queue\n", []string{"Swept the queue", "Done"}, -1},
		{"date-only heading, body half-written", "## Done\n## 2026-03-01 09:00\n- Swept", []string{"Done"}, len("## Done\n## 2026-03-01 09:00\n")},
	} {
		t.Run(c.name, func(t *testing.T) {
			w, hs := firstLook(t, c.text)
			if len(hs) != 0 {
				t.Errorf("first look reported %v", kinds(hs))
			}
			if !reflect.DeepEqual(w.notes, c.notes) {
				t.Errorf("notes = %q, want %q", w.notes, c.notes)
			}
			want := int64(c.offset)
			if c.offset < 0 {
				want = int64(len(c.text))
			}
			if w.offset != want {
				t.Errorf("offset = %d, want %d", w.offset, want)
			}
		})
	}
}

func TestDigestFirstLookReadsOnlyTheTail(t *testing.T) {
	dir := t.TempDir()
	var sb strings.Builder
	for i := 0; sb.Len() < 4*maxTail; i++ {
		fmt.Fprintf(&sb, "## Entry %d\nAn invented line.\n", i)
	}
	write(t, filepath.Join(dir, fileDigest), sb.String(), base)
	size := int64(sb.Len())
	chunk, next, cut, err := readLines(dir, 0, size, maxTail)
	if err != nil || !cut || next != size {
		t.Fatalf("readLines: next %d, cut %v, err %v", next, cut, err)
	}
	if len(chunk) > maxTail {
		t.Errorf("read %d bytes, bound %d", len(chunk), maxTail)
	}
	if text := string(chunk); !strings.HasPrefix(text, "## Entry") && !strings.HasPrefix(text, "An invented") {
		t.Errorf("tail does not start at a line: %.20q", text)
	}
	w := &folderWatch{dir: dir}
	if hs := w.scan("b"); len(hs) != 0 {
		t.Errorf("first look reported %v", kinds(hs))
	}
	last := strings.Count(sb.String(), "## Entry") - 1
	want := []string{fmt.Sprintf("Entry %d", last), fmt.Sprintf("Entry %d", last-1), fmt.Sprintf("Entry %d", last-2)}
	if !reflect.DeepEqual(w.notes, want) {
		t.Errorf("notes = %q, want %q", w.notes, want)
	}
}

func TestDigestAfterFirstLook(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, fileDigest)
	write(t, path, "## Old one\n## Old two\n## Half", base)
	w := &folderWatch{dir: dir}
	w.scan("b")

	// Growth after the start: the half heading completes, a new entry
	// arrives; both are new notes and events.
	appendTo(t, path, " finished\nbody\n## New\nmore\n", base.Add(time.Minute))
	if got := kinds(w.scan("b")); !reflect.DeepEqual(got, []string{"note", "note"}) {
		t.Errorf("growth = %v", got)
	}
	if want := []string{"New", "Half finished", "Old two"}; !reflect.DeepEqual(w.notes, want) {
		t.Errorf("notes = %q, want %q", w.notes, want)
	}

	// Truncated: a new first look, no events.
	write(t, path, "## Kept\n", base.Add(2*time.Minute))
	if hs := w.scan("b"); len(hs) != 0 {
		t.Errorf("truncation = %v", kinds(hs))
	}
	if !reflect.DeepEqual(w.notes, []string{"Kept"}) {
		t.Errorf("notes after truncation = %q", w.notes)
	}

	// Replaced by a file of the same size: a new first look, no events.
	write(t, path, "## Swap\n", base.Add(3*time.Minute))
	if hs := w.scan("b"); len(hs) != 0 {
		t.Errorf("replacement = %v", kinds(hs))
	}
	if !reflect.DeepEqual(w.notes, []string{"Swap"}) {
		t.Errorf("notes after replacement = %q", w.notes)
	}

	// Replaced by a smaller file that then grows past the old size: the
	// shrink was noticed, so only the growth counts.
	write(t, path, "## A\n", base.Add(4*time.Minute))
	w.scan("b")
	appendTo(t, path, "## Bb\n## Ccc\n", base.Add(5*time.Minute))
	if got := kinds(w.scan("b")); !reflect.DeepEqual(got, []string{"note", "note"}) {
		t.Errorf("growth after replacement = %v", got)
	}
	if want := []string{"Ccc", "Bb", "A"}; !reflect.DeepEqual(w.notes, want) {
		t.Errorf("notes = %q, want %q", w.notes, want)
	}

	// Removed: notes go; recreated: everything in it is new.
	must(t, os.Remove(path))
	w.scan("b")
	if len(w.notes) != 0 {
		t.Errorf("notes after removal = %q", w.notes)
	}
	write(t, path, "## Back\n", base.Add(6*time.Minute))
	if got := kinds(w.scan("b")); !reflect.DeepEqual(got, []string{"note"}) {
		t.Errorf("recreated = %v", got)
	}
}

func TestDigestDateOnlyHeadings(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, fileDigest)
	write(t, path, "## Done\n## 2026-03-01 09:00\n- Swept", base)
	w := &folderWatch{dir: dir}
	w.scan("b")

	// Unchanged: nothing reported, the half line waits.
	if hs := w.scan("b"); len(hs) != 0 || !reflect.DeepEqual(w.notes, []string{"Done"}) {
		t.Errorf("unchanged = %v %q", kinds(hs), w.notes)
	}
	// The body line completes: it becomes the note of that old entry,
	// without an event (the entry was there before the first look).
	appendTo(t, path, " the queue\n", base.Add(time.Minute))
	if hs := w.scan("b"); len(hs) != 0 {
		t.Errorf("completed body = %v", kinds(hs))
	}
	if want := []string{"Swept the queue", "Done"}; !reflect.DeepEqual(w.notes, want) {
		t.Errorf("notes = %q, want %q", w.notes, want)
	}
	// A new date-only entry, its body in a later write.
	appendTo(t, path, "## 2026-03-02 10:00\n", base.Add(2*time.Minute))
	if got := kinds(w.scan("b")); !reflect.DeepEqual(got, []string{"note"}) {
		t.Errorf("new heading = %v", got)
	}
	appendTo(t, path, "\nFixed the dock.\nMore words.\n", base.Add(3*time.Minute))
	if hs := w.scan("b"); len(hs) != 0 {
		t.Errorf("body = %v", kinds(hs))
	}
	if want := []string{"Fixed the dock.", "Swept the queue", "Done"}; !reflect.DeepEqual(w.notes, want) {
		t.Errorf("notes = %q, want %q", w.notes, want)
	}
	// Later lines do not add notes.
	appendTo(t, path, "Even more.\n", base.Add(4*time.Minute))
	w.scan("b")
	if len(w.notes) != 3 || w.notes[0] != "Fixed the dock." {
		t.Errorf("notes = %q", w.notes)
	}
}

func TestDigestFirstLookWithoutFile(t *testing.T) {
	// No digest.md at the first look: when it appears, all of it is new.
	dir := t.TempDir()
	w := &folderWatch{dir: dir}
	if hs := w.scan("b"); len(hs) != 0 || len(w.notes) != 0 {
		t.Errorf("first look without a file = %v %q", kinds(hs), w.notes)
	}
	write(t, filepath.Join(dir, fileDigest), "## First\n## Second\n", base)
	if got := kinds(w.scan("b")); !reflect.DeepEqual(got, []string{"note", "note"}) {
		t.Errorf("appeared = %v", got)
	}
}

func TestDigestFirstLookFailsQuietly(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("file modes do not deny reading on Windows")
	}
	if os.Geteuid() == 0 {
		t.Skip("root reads anything")
	}
	dir := t.TempDir()
	path := filepath.Join(dir, fileDigest)
	write(t, path, "## Old\n", base)
	if err := os.Chmod(path, 0); err != nil {
		t.Fatal(err)
	}
	w := &folderWatch{dir: dir}
	if hs := w.scan("b"); len(hs) != 0 || len(w.notes) != 0 {
		t.Errorf("unreadable first look = %v %q", kinds(hs), w.notes)
	}
	// Readable again: still the first look, so nothing old is reported.
	if err := os.Chmod(path, 0o600); err != nil {
		t.Fatal(err)
	}
	if hs := w.scan("b"); len(hs) != 0 {
		t.Errorf("retried first look reported %v", kinds(hs))
	}
	if !reflect.DeepEqual(w.notes, []string{"Old"}) {
		t.Errorf("notes = %q", w.notes)
	}
}

func TestDeletedNames(t *testing.T) {
	for in, want := range map[string][]string{
		"Deleted `feature/old-thing`.":                       {"old-thing"},
		"removed the stale branch fix-123":                   {"fix-123"},
		`Removed "C:\temp\example\report.txt"`:               {"report.txt"},
		"Removed it and deleted them.":                       nil,
		"Deleted the old worktree 'try-2' and removed /a/b/": {"try-2", "b"},
		"nothing here": nil,
	} {
		if got := deletedNames(in); !reflect.DeepEqual(got, want) {
			t.Errorf("deletedNames(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestExcerpt(t *testing.T) {
	for _, c := range [][3]string{
		{"2026-03-01 08:00 — Set up the board", "", "Set up the board"},
		{"2026-03-01", "First line", "First line"},
		{"[09:30] Checked", "", "Checked"},
		{"Plain heading", "x", "Plain heading"},
	} {
		if got := excerpt(c[0], c[1]); got != c[2] {
			t.Errorf("excerpt(%q, %q) = %q, want %q", c[0], c[1], got, c[2])
		}
	}
}
