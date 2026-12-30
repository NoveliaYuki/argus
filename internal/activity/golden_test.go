package activity

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/model"
)

// updateGolden writes the golden files anew. They hold what this package
// answered before its functions were cut: write them again only for a change
// of behaviour that is meant.
var updateGolden = flag.Bool("update-golden", false, "write the golden files anew")

const goldenHeader = `{"format":"agent-monitor activity log","version":1,"started":"2026-04-01T08:00:00Z"}` + "\n"

// goldenLine is one good line of a record.
func goldenLine(id, at, text string) string {
	return fmt.Sprintf(`{"id":%q,"time":%q,"kind":"task","bot":"lead","to":["dev"],"teams":["alpha"],"mail":true,"text":%q,"subject":"the dock"}`, id, at, text) + "\n"
}

// recordCase is a record file as a start may find it.
type recordCase struct {
	name     string
	content  string // "": no file
	days     int
	maxBytes int64
	lockAge  time.Duration // a lock file made this long ago (0: none)
}

func recordCases() []recordCase {
	good := goldenHeader + goldenLine("m1", "2026-05-03T08:00:00Z", "one") + goldenLine("m2", "2026-05-04T08:00:00Z", "two")
	bad := func(old, new string) string {
		return goldenHeader + strings.Replace(goldenLine("m9", "2026-05-04T07:00:00Z", "nine"), old, new, 1) + goldenLine("m1", "2026-05-04T08:00:00Z", "one")
	}
	var many strings.Builder
	many.WriteString(goldenHeader)
	for i := range 40 {
		many.WriteString(goldenLine(fmt.Sprintf("m%02d", i), fmt.Sprintf("2026-04-%02dT08:%02d:00Z", 1+i%28, i), "line"))
	}
	long := strings.Repeat("x", recordMaxLine+100)
	return []recordCase{
		{name: "no file"},
		{name: "empty file", content: "\n"},
		{name: "good", content: good},
		{name: "torn tail", content: good + `{"id":"m3","ti`},
		{name: "garbage line", content: good + "\x00not json\n\n" + goldenLine("m3", "2026-05-04T08:30:00Z", "three")},
		{name: "no header", content: goldenLine("m1", "2026-05-03T08:00:00Z", "one") + goldenLine("m2", "2026-05-04T08:00:00Z", "two")},
		{name: "no header, with a lock", content: goldenLine("m1", "2026-05-03T08:00:00Z", "one"), lockAge: 100 * time.Hour},
		{name: "header without start", content: `{"format":"agent-monitor activity log","version":1}` + "\n" + goldenLine("m1", "2026-05-03T08:00:00Z", "one")},
		{name: "header without start, with a lock", content: `{"format":"agent-monitor activity log","version":1}` + "\n", lockAge: time.Hour},
		{name: "header without start or lines", content: `{"format":"agent-monitor activity log","version":1}` + "\n"},
		{name: "newer format", content: `{"format":"agent-monitor activity log","version":9}` + "\n" + goldenLine("m1", "2026-05-03T08:00:00Z", "one")},
		{name: "too long a line", content: good + long + "\n" + goldenLine("m3", "2026-05-04T08:30:00Z", "three")},
		{name: "too long a tail", content: good + long},
		{name: "bad id", content: bad(`"id":"m9"`, `"id":"../x"`)},
		{name: "no time", content: bad(`"time":"2026-05-04T07:00:00Z"`, `"time":"0001-01-01T00:00:00Z"`)},
		{name: "bad kind", content: bad(`"kind":"task"`, `"kind":"TASK!"`)},
		{name: "bad bot", content: bad(`"bot":"lead"`, `"bot":"a b"`)},
		{name: "no text", content: bad(`"text":"nine"`, `"text":""`)},
		{name: "bad receiver", content: bad(`["dev"]`, `["../dev"]`)},
		{name: "too many receivers", content: bad(`["dev"]`, `[`+strings.Repeat(`"dev",`, recordMaxTo)+`"dev"]`)},
		{name: "bad team", content: bad(`["alpha"]`, `["ALPHA"]`)},
		{name: "unknown field", content: bad(`"mail":true`, `"mail":true,"run":"rm"`)},
		// Written as JSON writes it (%q of a control byte is not JSON).
		{name: "a secret and control bytes", content: goldenHeader + strings.Replace(goldenLine("m1", "2026-05-04T08:00:00Z", "TEXT"), "TEXT", `token=sk-abcdefghijklmnopqrstuvwxyz123456 \u001b[31m red`, 1)},
		{name: "newer versions of a line", content: good + goldenLine("m1", "2026-05-04T08:10:00Z", "one again")},
		{name: "past the retention", content: good + goldenLine("m0", "2026-03-01T08:00:00Z", "old"), days: 2},
		{name: "past the size", content: many.String(), maxBytes: 2000},
	}
}

// answers opens the case's record, adds a line, closes it and tells all it
// answered and left on disk.
func (tc recordCase) answers(t *testing.T, out *bytes.Buffer) {
	t.Helper()
	dir := t.TempDir()
	path := filepath.Join(dir, "log.jsonl")
	clk := &recClock{t: recStart}
	if tc.content != "" {
		mustWrite(t, path, []byte(tc.content))
	}
	if tc.lockAge > 0 {
		mustWrite(t, path+".lock", nil)
		made := recStart.Add(-tc.lockAge)
		if err := os.Chtimes(path+".lock", made, made); err != nil {
			t.Fatal(err)
		}
	}
	o := RecordOptions{Path: path, Days: tc.days, MaxBytes: tc.maxBytes, Now: clk.Now, Location: time.UTC}
	r, lines := OpenRecord(o)
	fmt.Fprintf(out, "## %s\n", tc.name)
	tell(t, out, r, lines)
	// A second server on the same record.
	other, more := OpenRecord(o)
	fmt.Fprintf(out, "second server\n")
	tell(t, out, other, more)
	other.Close()
	r.Add([]model.Event{recEvent("n1", recStart, "added now"), recEvent("bad id", recStart, "never written")})
	r.Flush()
	page := r.Older(recStart.Add(-time.Hour))
	b, err := json.Marshal(page)
	if err != nil {
		t.Fatal(err)
	}
	fmt.Fprintf(out, "older %s\n", b)
	r.Close()
	files, err := filepath.Glob(path + "*")
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range files {
		data, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		if len(data) > 8000 {
			data = fmt.Appendf(nil, "%d bytes, starting %.300s", len(data), data)
		}
		fmt.Fprintf(out, "file %s: %q\n", filepath.Base(f), data)
	}
}

func tell(t *testing.T, out *bytes.Buffer, r *Record, lines []model.Event) {
	t.Helper()
	level, notice := r.Notice()
	b, err := json.Marshal(lines)
	if err != nil {
		t.Fatal(err)
	}
	fmt.Fprintf(out, "notice %q %q\nwriting %v, started %s\nlines %s\n", level, notice, r.Writing(), r.Started().UTC().Format(time.RFC3339), b)
}

// TestRecordAnswersTheSame keeps what a record of every shape answers.
func TestRecordAnswersTheSame(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the system words its errors otherwise")
	}
	var out bytes.Buffer
	for _, tc := range recordCases() {
		tc.answers(t, &out)
	}
	compareGolden(t, "record.golden", out.Bytes())
}

// TestSubjectsAnswerTheSame keeps how mails with every kind of subject are
// worded.
func TestSubjectsAnswerTheSame(t *testing.T) {
	phrases := map[string]string{"TASK": "delivered a task to {to}", "REVIEW": "asked {to} to review a change",
		"REVIEW DONE": "finished a review for {to}", "NEEDS REVIEW": "needs a review from {to}", "DEPLOY": "shipped to {to}", " ": "nothing"}
	starts := []string{"", "Re: ", "AW:", "Fwd: ", "WG: re: ", "  ", "["}
	words := []string{"", "TASK", "TASKS", "TASK-FORCE", "TASK--x", "TASK_1", "REVIEW", "REVIEW DONE", "REVIEW  \t DONE", "REVIEWDONE", "NEEDS REVIEW", "NEEDS", "DEPLOY", "task"}
	ends := []string{"", "]", "] tidy", ":", ": tidy", " - tidy", "–tidy", " — tidy", " tidy", ".tidy", "-", "- ", ") x"}
	var out bytes.Buffer
	for _, s := range starts {
		for _, w := range words {
			for _, e := range ends {
				m := model.Mail{From: "a", To: "b", Subject: s + w + e, Type: model.MailQuestion}
				kind, text, subject := Mail(m, phrases, func(id string) string { return id })
				fmt.Fprintf(&out, "%q %s %q %q\n", m.Subject, kind, text, subject)
			}
		}
	}
	compareGolden(t, "subjects.golden", out.Bytes())
}

func compareGolden(t *testing.T, name string, got []byte) {
	t.Helper()
	path := filepath.Join("testdata", name)
	if *updateGolden {
		if err := os.MkdirAll("testdata", 0o755); err != nil {
			t.Fatal(err)
		}
		mustWrite(t, path, got)
		return
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(want, got) {
		return
	}
	w, g := strings.Split(string(want), "\n"), strings.Split(string(got), "\n")
	for i := 0; i < len(w) && i < len(g); i++ {
		if w[i] != g[i] {
			t.Fatalf("%s line %d differs\nwant %.600s\ngot  %.600s", name, i+1, w[i], g[i])
		}
	}
	t.Fatalf("%s: got %d lines, want %d", name, len(g), len(w))
}
