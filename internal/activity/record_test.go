package activity

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"agentmonitor/internal/model"
)

var recStart = time.Date(2026, 5, 4, 9, 0, 0, 0, time.UTC)

type recClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *recClock) Now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *recClock) Add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

func recEvent(id string, at time.Time, text string) model.Event {
	return model.Event{ID: id, Time: at, Kind: model.KindTask, Bot: "lead", To: []string{"dev"}, Teams: []string{"alpha"}, Mail: true, Text: text, Subject: "the dock"}
}

func openTest(t *testing.T, path string, clk *recClock, days int, maxBytes int64) (*Record, []model.Event) {
	t.Helper()
	r, lines := OpenRecord(RecordOptions{Path: path, Days: days, MaxBytes: maxBytes, Now: clk.Now})
	t.Cleanup(r.Close)
	return r, lines
}

func TestRecordKeepsLinesOverARestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "activity-log.jsonl")
	clk := &recClock{t: recStart}
	r, lines := openTest(t, path, clk, 30, 1<<20)
	if len(lines) != 0 {
		t.Fatalf("a new record gave back %d lines", len(lines))
	}
	if _, n := r.Notice(); n != "" || !r.Writing() {
		t.Fatalf("a new record: notice %q, writing %v", n, r.Writing())
	}
	// Lines arrive newer and older (a resumed reading dates its lines by
	// the source), and one twice.
	r.Add([]model.Event{recEvent("m1", recStart.Add(-time.Hour), "Lumen delivered a task to Lumen-Builder")})
	r.Add([]model.Event{recEvent("e2", recStart.Add(-2*time.Hour), "Lumen started working"), recEvent("m1", recStart.Add(-time.Hour), "Lumen delivered a task to Lumen-Builder")})
	r.Add([]model.Event{recEvent("h3", recStart, "Lumen wrote a work note")})
	r.Flush()
	r.Close()

	checkRecordFile(t, path)

	_, lines = openTest(t, path, clk, 30, 1<<20)
	if got := ids(lines); got != "e2,m1,h3" {
		t.Fatalf("after a restart the record gave back %s, want e2,m1,h3 (oldest first, each once)", got)
	}
	if l := lines[1]; l.Text != "Lumen delivered a task to Lumen-Builder" || l.Subject != "the dock" || !l.Mail || l.Bot != "lead" || l.To[0] != "dev" || l.Teams[0] != "alpha" || !l.Time.Equal(recStart.Add(-time.Hour)) {
		t.Errorf("line not kept as it was: %+v", l)
	}
}

// checkRecordFile checks the header, the line count and the mode of a new record.
func checkRecordFile(t *testing.T, path string) {
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(data, []byte(`{"format":"agent-monitor activity log","version":1,"started":"2026-05-04T09:00:00Z"}`+"\n")) || bytes.Count(data, []byte("\n")) != 4 {
		t.Fatalf("record file:\n%s", data)
	}
	if runtime.GOOS != "windows" {
		if fi, _ := os.Stat(path); fi.Mode().Perm() != 0o600 {
			t.Errorf("record mode %v, want 0600", fi.Mode().Perm())
		}
	}
}

func TestRecordDropsATornTailQuietly(t *testing.T) {
	path := filepath.Join(t.TempDir(), "activity-log.jsonl")
	clk := &recClock{t: recStart}
	r, _ := openTest(t, path, clk, 30, 1<<20)
	r.Add([]model.Event{recEvent("m1", recStart, "Lumen delivered a task to Lumen-Builder")})
	r.Flush()
	r.Close()
	// A crash in the middle of a write: half a line, no line break.
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0)
	_, werr := f.WriteString(`{"id":"m2","time":"2026-05-04T09:00:00Z","kind":"ta`)
	if err := errors.Join(err, werr, f.Close()); err != nil {
		t.Fatal(err)
	}

	r, lines := openTest(t, path, clk, 30, 1<<20)
	if got := ids(lines); got != "m1" {
		t.Fatalf("lines after a torn tail: %s", got)
	}
	if _, n := r.Notice(); n != "" {
		t.Errorf("a torn tail is no problem, but the notice says %q", n)
	}
	r.Add([]model.Event{recEvent("m3", recStart.Add(time.Second), "Lumen asked Lumen-Builder a question")})
	r.Flush()
	r.Close()
	_, lines = openTest(t, path, clk, 30, 1<<20)
	if got := ids(lines); got != "m1,m3" {
		t.Fatalf("lines after appending past a torn tail: %s", got)
	}
	if m, _ := filepath.Glob(path + ".corrupt-*"); len(m) != 0 {
		t.Errorf("a torn tail was set aside: %v", m)
	}
}

func TestRecordSetsACorruptFileAside(t *testing.T) {
	for name, content := range map[string]string{
		"garbage line": `{"format":"agent-monitor activity log","version":1}` + "\n" +
			`{"id":"m1","time":"2026-05-04T08:00:00Z","kind":"task","bot":"lead","to":["dev"],"teams":[],"mail":true,"text":"Lumen delivered a task to Lumen-Builder","subject":""}` + "\n" +
			"\x00\x00not json at all\n" +
			`{"id":"m2","time":"2026-05-04T08:30:00Z","kind":"task","bot":"lead","to":["dev"],"teams":[],"mail":true,"text":"Lumen delivered another task","subject":""}` + "\n",
		"no header": `{"id":"m1","time":"2026-05-04T08:00:00Z","kind":"task","bot":"lead","to":["dev"],"teams":[],"mail":true,"text":"Lumen delivered a task to Lumen-Builder","subject":""}` + "\n" +
			`{"id":"m2","time":"2026-05-04T08:30:00Z","kind":"task","bot":"lead","to":["dev"],"teams":[],"mail":true,"text":"Lumen delivered another task","subject":""}` + "\n",
		"bad line": `{"format":"agent-monitor activity log","version":1}` + "\n" +
			`{"id":"m1","time":"2026-05-04T08:00:00Z","kind":"task","bot":"lead","to":["dev"],"teams":[],"mail":true,"text":"Lumen delivered a task to Lumen-Builder","subject":""}` + "\n" +
			`{"id":"../x","time":"2026-05-04T08:10:00Z","kind":"task","bot":"lead","to":["dev"],"teams":[],"mail":true,"text":"x","subject":""}` + "\n" +
			`{"id":"m2","time":"2026-05-04T08:30:00Z","kind":"task","bot":"lead","to":["dev"],"teams":[],"mail":true,"text":"Lumen delivered another task","subject":""}` + "\n",
		"overlong line": `{"format":"agent-monitor activity log","version":1}` + "\n" +
			`{"id":"m1","time":"2026-05-04T08:00:00Z","kind":"task","bot":"lead","to":["dev"],"teams":[],"mail":true,"text":"Lumen delivered a task to Lumen-Builder","subject":""}` + "\n" +
			strings.Repeat("x", recordMaxLine+1) + "\n" +
			`{"id":"m2","time":"2026-05-04T08:30:00Z","kind":"task","bot":"lead","to":["dev"],"teams":[],"mail":true,"text":"Lumen delivered another task","subject":""}` + "\n",
		"too many bots": `{"format":"agent-monitor activity log","version":1}` + "\n" +
			`{"id":"m1","time":"2026-05-04T08:00:00Z","kind":"task","bot":"lead","to":["dev"],"teams":[],"mail":true,"text":"Lumen delivered a task to Lumen-Builder","subject":""}` + "\n" +
			`{"id":"m3","time":"2026-05-04T08:10:00Z","kind":"task","bot":"lead","to":[` + strings.Repeat(`"dev",`, recordMaxTo) + `"dev"],"text":"x"}` + "\n" +
			`{"id":"m2","time":"2026-05-04T08:30:00Z","kind":"task","bot":"lead","to":["dev"],"teams":[],"mail":true,"text":"Lumen delivered another task","subject":""}` + "\n",
		"a path as a bot": `{"format":"agent-monitor activity log","version":1}` + "\n" +
			`{"id":"m1","time":"2026-05-04T08:00:00Z","kind":"task","bot":"lead","to":["dev"],"teams":[],"mail":true,"text":"Lumen delivered a task to Lumen-Builder","subject":""}` + "\n" +
			`{"id":"m3","time":"2026-05-04T08:10:00Z","kind":"task","bot":"../../x","text":"x"}` + "\n" +
			`{"id":"m2","time":"2026-05-04T08:30:00Z","kind":"task","bot":"lead","to":["dev"],"teams":[],"mail":true,"text":"Lumen delivered another task","subject":""}` + "\n",
	} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "activity-log.jsonl")
			mustWrite(t, path, []byte(content))
			clk := &recClock{t: recStart}
			r, lines := openTest(t, path, clk, 30, 1<<20)
			level, notice := r.Notice()
			aside, _ := filepath.Glob(path + ".corrupt-*")
			if level != "warn" || !strings.Contains(notice, "set aside") || len(aside) != 1 {
				t.Fatalf("notice %s %q, set aside %v", level, notice, aside)
			}
			if old, _ := os.ReadFile(aside[0]); string(old) != content {
				t.Errorf("the file set aside is not the old file")
			}
			if got := ids(lines); got != "m1,m2" {
				t.Errorf("readable lines kept: %s, want m1,m2", got)
			}
			if !r.Writing() {
				t.Fatal("a new record should have started")
			}
			r.Add([]model.Event{recEvent("m3", recStart, "Lumen asked Lumen-Builder a question")})
			r.Flush()
			r.Close()
			r2, lines := openTest(t, path, clk, 30, 1<<20)
			if _, n := r2.Notice(); n != "" || ids(lines) != "m1,m2,m3" {
				t.Fatalf("the new record: notice %q, lines %s", n, ids(lines))
			}
		})
	}
}

func TestRecordUnreadableFolderIsNotFatal(t *testing.T) {
	path := filepath.Join(t.TempDir(), "missing-folder", "activity-log.jsonl")
	clk := &recClock{t: recStart}
	r, lines := openTest(t, path, clk, 30, 1<<20)
	if level, n := r.Notice(); level != "warn" || !strings.Contains(n, "cannot be written") || len(lines) != 0 || r.Writing() {
		t.Fatalf("notice %s %q, lines %d, writing %v", level, n, len(lines), r.Writing())
	}
	r.Add([]model.Event{recEvent("m1", recStart, "x")}) // does nothing, never blocks
	r.Flush()
	var nilRecord *Record
	nilRecord.Add([]model.Event{recEvent("m1", recStart, "x")})
	nilRecord.Flush()
	nilRecord.Close()
}

func TestRecordNewerFormatIsLeftAlone(t *testing.T) {
	path := filepath.Join(t.TempDir(), "activity-log.jsonl")
	content := `{"format":"agent-monitor activity log","version":2}` + "\n" + `{"whatever":"comes next"}` + "\n"
	mustWrite(t, path, []byte(content))
	clk := &recClock{t: recStart}
	r, lines := openTest(t, path, clk, 30, 1<<20)
	if level, n := r.Notice(); level != "warn" || !strings.Contains(n, "newer") || len(lines) != 0 || r.Writing() {
		t.Fatalf("notice %s %q, lines %d, writing %v", level, n, len(lines), r.Writing())
	}
	if got, _ := os.ReadFile(path); string(got) != content {
		t.Fatal("a record of a newer format was changed")
	}
}

func TestRecordRetention(t *testing.T) {
	path := filepath.Join(t.TempDir(), "activity-log.jsonl")
	clk := &recClock{t: recStart}
	r, _ := openTest(t, path, clk, 2, 1<<20)
	r.Add([]model.Event{
		recEvent("m1", recStart.Add(-72*time.Hour), "three days old"),
		recEvent("m2", recStart.Add(-36*time.Hour), "a day and a half old"),
		recEvent("m3", recStart.Add(-time.Hour), "an hour old"),
	})
	r.Flush()
	r.Close()
	// At the start, lines past the retention go (also from the file).
	r, lines := openTest(t, path, clk, 2, 1<<20)
	if got := ids(lines); got != "m2,m3" {
		t.Fatalf("after a restart: %s, want m2,m3", got)
	}
	if data, _ := os.ReadFile(path); bytes.Contains(data, []byte(`"m1"`)) {
		t.Error("a line past the retention stayed in the file")
	}
	// While running, appending trims once the oldest line is well past it.
	clk.Add(12*time.Hour + 30*time.Minute) // m2 is half an hour past the retention
	r.Add([]model.Event{recEvent("m4", clk.Now(), "new")})
	r.Flush()
	if data, _ := os.ReadFile(path); !bytes.Contains(data, []byte(`"m2"`)) {
		t.Error("trimmed before the line was an hour past the retention")
	}
	clk.Add(time.Hour) // and now an hour and a half
	r.Add([]model.Event{recEvent("m5", clk.Now(), "newer")})
	r.Flush()
	data, _ := os.ReadFile(path)
	if bytes.Contains(data, []byte(`"m2"`)) || !bytes.Contains(data, []byte(`"m3"`)) || !bytes.Contains(data, []byte(`"m5"`)) {
		t.Errorf("after the retention passed while running:\n%s", data)
	}
	// A reload shortens the retention; the next lines apply it.
	r.SetLimits(1, 1<<20)
	clk.Add(11 * time.Hour) // m3 is 25.5 hours old
	r.Add([]model.Event{recEvent("m6", clk.Now(), "newest")})
	r.Flush()
	if data, _ := os.ReadFile(path); bytes.Contains(data, []byte(`"m3"`)) {
		t.Error("a shorter retention after a reload was not applied while running")
	}
	r.Close()
	_, lines = openTest(t, path, clk, 1, 1<<20)
	if got := ids(lines); got != "m4,m5,m6" {
		t.Errorf("after a shorter retention: %s, want m4,m5,m6", got)
	}
}

func TestRecordSizeLimit(t *testing.T) {
	path := filepath.Join(t.TempDir(), "activity-log.jsonl")
	clk := &recClock{t: recStart}
	const limit = 8 << 10
	r, _ := openTest(t, path, clk, 30, limit)
	for i := 0; i < 200; i++ {
		r.Add([]model.Event{recEvent(fmt.Sprintf("m%03d", i), recStart.Add(time.Duration(i)*time.Second), "Lumen delivered a task to Lumen-Builder")})
	}
	r.Flush()
	fi, err := os.Stat(path)
	if err != nil || fi.Size() > limit {
		t.Fatalf("record size %d, limit %d (%v)", fi.Size(), limit, err)
	}
	r.Close()
	r, lines := openTest(t, path, clk, 30, limit)
	r.Close()
	if len(lines) < 20 || lines[len(lines)-1].ID != "m199" {
		t.Fatalf("kept %d lines ending with %s; the newest must stay", len(lines), ids(lines[len(lines)-1:]))
	}
	for i := 1; i < len(lines); i++ {
		if lines[i].Time.Before(lines[i-1].Time) {
			t.Fatal("lines out of order")
		}
	}
	// A smaller limit at the start trims the file at once.
	r, _ = openTest(t, path, clk, 30, limit/4)
	r.Close()
	if fi, _ := os.Stat(path); fi.Size() > limit/4 {
		t.Fatalf("record size %d after starting with the limit %d", fi.Size(), limit/4)
	}
	_, lines = openTest(t, path, clk, 30, limit/4)
	if len(lines) == 0 || lines[len(lines)-1].ID != "m199" {
		t.Fatal("the newest line went")
	}
}

func TestRecordHasOneWriter(t *testing.T) {
	path := filepath.Join(t.TempDir(), "activity-log.jsonl")
	clk := &recClock{t: recStart}
	first, _ := openTest(t, path, clk, 30, 1<<20)
	first.Add([]model.Event{recEvent("m1", recStart, "first")})
	first.Flush()

	second, lines := openTest(t, path, clk, 30, 1<<20)
	if runtime.GOOS != "windows" && runtime.GOOS != "darwin" && runtime.GOOS != "linux" && !strings.HasSuffix(runtime.GOOS, "bsd") {
		t.Skip("no lock on this system")
	}
	level, notice := second.Notice()
	if second.Writing() || level != "info" || !strings.Contains(notice, "Another server") {
		t.Fatalf("second: writing %v, notice %s %q", second.Writing(), level, notice)
	}
	if got := ids(lines); got != "m1" {
		t.Errorf("the second program shows %s, want m1", got)
	}
	second.Add([]model.Event{recEvent("m2", recStart, "second")})
	second.Flush()
	second.Close()
	first.Add([]model.Event{recEvent("m3", recStart, "third")})
	first.Flush()
	first.Close()
	// Once the first has gone, the next program writes.
	third, lines := openTest(t, path, clk, 30, 1<<20)
	if !third.Writing() || ids(lines) != "m1,m3" {
		t.Fatalf("third: writing %v, lines %s", third.Writing(), ids(lines))
	}
}

func TestRecordIsRedacted(t *testing.T) {
	path := filepath.Join(t.TempDir(), "activity-log.jsonl")
	clk := &recClock{t: recStart}
	r, _ := openTest(t, path, clk, 30, 1<<20)
	secret := "ghp_" + strings.Repeat("aB3dE5", 6)
	e := recEvent("m1", recStart, "Lumen delivered a task "+secret)
	e.Subject = "token " + secret
	r.Add([]model.Event{e})
	r.Flush()
	r.Close()
	data, _ := os.ReadFile(path)
	if bytes.Contains(data, []byte(secret)) || !bytes.Contains(data, []byte("[redacted]")) {
		t.Fatalf("record not redacted:\n%s", data)
	}
	// A secret put into the file by hand is redacted when read.
	mustWrite(t, path, []byte(`{"format":"agent-monitor activity log","version":1}`+"\n"+
		`{"id":"m1","time":"2026-05-04T08:00:00Z","kind":"task","bot":"lead","to":["dev"],"teams":[],"mail":true,"text":"Lumen said `+secret+`","subject":"`+secret+`"}`+"\n"))
	_, lines := openTest(t, path, clk, 30, 1<<20)
	if len(lines) != 1 || strings.Contains(lines[0].Text+lines[0].Subject, secret) {
		t.Fatalf("read back: %+v", lines)
	}
}

func TestRecordFailedTrimKeepsAppending(t *testing.T) {
	path := filepath.Join(t.TempDir(), "activity-log.jsonl")
	clk := &recClock{t: recStart}
	const limit = 4 << 10
	r, _ := openTest(t, path, clk, 30, limit)
	// The rewrite's new file cannot be made (a folder stands in its way).
	if err := os.MkdirAll(filepath.Join(path+".tmp", "blocker"), 0o700); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 60; i++ {
		r.Add([]model.Event{recEvent(fmt.Sprintf("m%03d", i), recStart.Add(time.Duration(i)*time.Second), "Lumen delivered a task to Lumen-Builder")})
		r.Flush()
	}
	data, _ := os.ReadFile(path)
	if !bytes.Contains(data, []byte(`"m000"`)) || !bytes.Contains(data, []byte(`"m059"`)) {
		t.Fatalf("lines were lost while the record could not be trimmed:\n%s", data)
	}
	// Once the way is free again, the next line trims it.
	if err := os.RemoveAll(path + ".tmp"); err != nil {
		t.Fatal(err)
	}
	r.Add([]model.Event{recEvent("m999", recStart.Add(time.Hour), "Lumen asked Lumen-Builder a question")})
	r.Flush()
	if fi, _ := os.Stat(path); fi.Size() > limit {
		t.Fatalf("record size %d after the trim could run, limit %d", fi.Size(), limit)
	}
	r.Close()
	_, lines := openTest(t, path, clk, 30, limit)
	if lines[len(lines)-1].ID != "m999" {
		t.Fatalf("the newest line went: %s", ids(lines))
	}
}

func TestHistoryAddsAnIDOnce(t *testing.T) {
	// A line the record gave back and the source still holds is one line.
	h := NewHistory(10, 5)
	if !h.Add(ev("m1", 1, "alpha")) || h.Add(ev("m1", 1, "alpha")) || h.Add(ev("m1", 1)) {
		t.Fatal("the same id was added twice")
	}
	h.Add(ev("m2", 2, "beta"))
	if got := ids(h.List()); got != "m2,m1" {
		t.Fatalf("history %s", got)
	}
}

func TestRecordKeepsTheNewestVersion(t *testing.T) {
	// A day's summary that counts on is a new version of its line: the
	// newest is the line, after a restart too, and a rewrite drops the old.
	path := filepath.Join(t.TempDir(), "activity-log.jsonl")
	clk := &recClock{t: recStart}
	r, _ := openTest(t, path, clk, 0, 1<<20)
	sum := func(n int, at time.Time) model.Event {
		return model.Event{ID: "kday", Time: at, Kind: model.KindChecks, Bot: "lead", Text: fmt.Sprintf("Lumen checked %d times, nothing to do", n)}
	}
	r.Add([]model.Event{sum(3, recStart.Add(-2*time.Hour))})
	r.Add([]model.Event{sum(3, recStart.Add(-2*time.Hour))}) // the same: left out
	r.Add([]model.Event{sum(4, recStart.Add(-time.Hour))})
	r.Flush()
	r.Close()
	data, _ := os.ReadFile(path)
	if n := bytes.Count(data, []byte(`"kday"`)); n != 2 {
		t.Fatalf("versions written: %d, want 2", n)
	}
	r, lines := openTest(t, path, clk, 0, 1<<20)
	if len(lines) != 1 || lines[0].Text != "Lumen checked 4 times, nothing to do" {
		t.Fatalf("after a restart: %+v", lines)
	}
	if got, ok := r.Holds("kday"); !ok || !got.Equal(recStart.Add(-time.Hour)) {
		t.Errorf("holds %v %v", got, ok)
	}
	r.Close()
	if data, _ := os.ReadFile(path); bytes.Count(data, []byte(`"kday"`)) != 1 {
		t.Errorf("the start's rewrite kept the old version:\n%s", data)
	}
}

func TestRecordWithoutAgeLimitAndItsStart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "activity-log.jsonl")
	clk := &recClock{t: recStart}
	// A record from before the start was written down: it has kept lines
	// since its oldest one.
	old := recStart.Add(-400 * 24 * time.Hour)
	mustWrite(t, path, []byte(`{"format":"agent-monitor activity log","version":1}`+"\n"+
		`{"id":"m1","time":"`+old.Format(time.RFC3339)+`","kind":"task","bot":"lead","to":["dev"],"teams":[],"mail":true,"text":"Lumen delivered a task to Lumen-Builder","subject":""}`+"\n"))
	r, lines := openTest(t, path, clk, 0, 1<<20) // days 0: by size only
	if len(lines) != 1 || !r.Started().Equal(old) {
		t.Fatalf("lines %d, started %v (want %v)", len(lines), r.Started(), old)
	}
	r.Close()
	if data, _ := os.ReadFile(path); !bytes.Contains(data, []byte(`"started":"`+old.Format(time.RFC3339)+`"`)) {
		t.Fatalf("the start was not written down:\n%s", data)
	}
	// With a retention of a year the 400-day-old line goes, the start stays.
	r, lines = openTest(t, path, clk, 365, 1<<20)
	if len(lines) != 0 || !r.Started().Equal(old) {
		t.Fatalf("after a year's retention: lines %d, started %v", len(lines), r.Started())
	}
	// A record of the first build (header only, no start written down)
	// began when its lock file was made.
	dir := t.TempDir()
	first := filepath.Join(dir, "activity-log.jsonl")
	mustWrite(t, first, []byte(`{"format":"agent-monitor activity log","version":1}`+"\n"))
	mustWrite(t, first+".lock", nil)
	began := recStart.Add(-9 * time.Hour)
	if err := os.Chtimes(first+".lock", began, began); err != nil {
		t.Fatal(err)
	}
	r3, _ := openTest(t, first, clk, 365, 1<<20)
	if !r3.Started().Equal(began) {
		t.Errorf("a header-only record started %v, want its lock file's time %v", r3.Started(), began)
	}
	// A new record starts now.
	r2, _ := openTest(t, filepath.Join(t.TempDir(), "new.jsonl"), clk, 365, 1<<20)
	if !r2.Started().Equal(recStart) {
		t.Errorf("a new record started %v, want now", r2.Started())
	}
}

func TestRecordOlderPagesEndAtTheStart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "activity-log.jsonl")
	clk := &recClock{t: recStart}
	r, _ := openTest(t, path, clk, 0, 8<<20)
	r.loc = time.UTC
	r.ix.loc = time.UTC
	// 600 lines over 30 days, 20 a day; three days without lines.
	for d := 0; d < 30; d++ {
		if d == 10 || d == 11 || d == 12 {
			continue
		}
		for i := 0; i < 20; i++ {
			at := recStart.Add(-time.Duration(d)*24*time.Hour - time.Duration(i)*time.Minute)
			r.Add([]model.Event{recEvent(fmt.Sprintf("m%02d%02d", d, i), at, "Lumen delivered a task to Lumen-Builder")})
		}
	}
	r.Flush()
	before := recStart.Add(time.Hour)
	seen := map[string]bool{}
	pages := 0
	for next := r.Range(before); next != nil; pages++ {
		page := r.Older(next.Before)
		days := map[string]bool{}
		for _, e := range page.Events {
			if seen[e.ID] {
				t.Fatalf("%s on two pages", e.ID)
			}
			seen[e.ID] = true
			days[e.Time.UTC().Format("2006-01-02")] = true
		}
		if len(days) != OlderDays && page.Next != nil {
			t.Errorf("page %d covers %d days that hold lines, want %d", pages, len(days), OlderDays)
		}
		next = page.Next
		if pages > 10 {
			t.Fatal("pages never end")
		}
	}
	if len(seen) != 27*20 || pages != 4 {
		t.Fatalf("%d lines on %d pages, want 540 on 4", len(seen), pages)
	}
}

func mustWrite(t *testing.T, path string, data []byte) {
	t.Helper()
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
}
