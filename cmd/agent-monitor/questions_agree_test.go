package main

import (
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
)

// The rail counts the work feed's questions and the Agents cards the diagram's
// (web/v3/waiting.js takes the feed's, and the diagram's only without it). These
// compare what the two answers list when one invented agent system gives both.

// listed is each question of a list as "task: question", in order.
func listed(task string, v any) []string {
	q, _ := v.(map[string]any)
	if q == nil {
		return nil
	}
	if id, _ := q["task"].(string); id != "" {
		task = id
	}
	words, _ := q["question"].(string)
	return []string{task + ": " + words}
}

func feedQuestions(t *testing.T, base string) (out []string) {
	t.Helper()
	for _, q := range arrOf(getJSON(t, base+"api/work")["needs_owner"]) {
		out = append(out, listed("", q)...)
	}
	slices.Sort(out)
	return out
}

func diagramQuestions(t *testing.T, base, query string) (out []string) {
	t.Helper()
	for _, l := range arrOf(getJSON(t, base+"api/v3/pipeline"+query)["lanes"]) {
		for _, x := range arrOf(l.(map[string]any)["tasks"]) {
			task, _ := x.(map[string]any)
			id, _ := task["task"].(string)
			out = append(out, listed(id, task["needs_owner"])...)
		}
	}
	slices.Sort(out)
	return out
}

func TestDemoFeedAndDiagramAskTheSame(t *testing.T) {
	isolate(t)
	base, stop := startWith(t)
	defer stop()
	feed := feedQuestions(t, base)
	if diagram := diagramQuestions(t, base, ""); len(feed) == 0 || !slices.Equal(feed, diagram) {
		t.Errorf("the feed asks %q, the diagram %q", feed, diagram)
	}
	// A task's page names the question it answers in the same words.
	for _, q := range feed {
		id, _, _ := strings.Cut(q, ":")
		if page := listed(id, getJSON(t, base+"api/v3/task/"+id)["needs_owner"]); !slices.Equal(page, []string{q}) {
			t.Errorf("the task's page asks %q, the feed %q", page, q)
		}
	}
	// The synthetic diagram of many tasks asks its own questions, none of the
	// feed's: its cards do not carry them while the feed answers.
	many := diagramQuestions(t, base, "?scale=4")
	if len(many) < 2 || slices.ContainsFunc(many, func(q string) bool { return slices.Contains(feed, q) }) {
		t.Errorf("?scale=4 asks %q, the feed %q", many, feed)
	}
}

// One system with a task of no coordinator, and two questions of one task in its
// status; its pipeline holds one question a task.
func TestLiveFeedAndDiagramAskOfTheSameTasks(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the invented asys is a shell script")
	}
	dir := isolate(t)
	tool := filepath.Join(dir, "asys")
	must(t, os.WriteFile(tool, []byte(`#!/bin/sh
case "$1" in
status) echo '{"schema":1,"needs_owner":[{"task":"T-1","coordinator":"North","question":"Left?"},{"task":"T-1","coordinator":"North","question":"Up?"},{"task":"T-2","coordinator":null,"question":"Whose?"}]}' ;;
pipeline) echo '{"schema":1,"lanes":[{"name":"North","kind":"coordinator","tasks":[{"task":"T-1","state":"needs_owner","needs_owner":{"question":"Left?"}}]},{"name":null,"kind":"coordinator","tasks":[{"task":"T-2","state":"needs_owner","needs_owner":{"question":"Whose?"}}]}]}' ;;
*) echo '{}' ;;
esac
`), 0o755))
	cfg := filepath.Join(dir, "live.json")
	must(t, os.WriteFile(cfg, []byte(`{"version":1,"source":{"orcaCommand":"`+filepath.Join(dir, "no-such-orca")+`","botsDir":"`+filepath.Join(dir, "bots")+`"},"bots":[{"id":"a","name":"A"}],`+
		`"work":{"command":["`+tool+`","status","--json"],"interval":1,"asys":{"bin":"`+tool+`"}}}`), 0o600))
	base, stop := startWith(t, "-config", cfg)
	defer stop()
	feed, diagram := feedQuestions(t, base), diagramQuestions(t, base, "")
	if want := []string{"T-1: Left?", "T-1: Up?", "T-2: Whose?"}; !slices.Equal(feed, want) {
		t.Errorf("the feed asks %q, want %q", feed, want)
	}
	if want := []string{"T-1: Left?", "T-2: Whose?"}; !slices.Equal(diagram, want) {
		t.Errorf("the diagram asks %q, want %q", diagram, want)
	}
}

// A feed read once an hour is read again as soon as a page is given a diagram
// that asks what it does not list.
func TestANewQuestionOfTheDiagramHasTheFeedReadAtOnce(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the invented asys is a shell script")
	}
	dir := isolate(t)
	tool, runs := filepath.Join(dir, "asys"), filepath.Join(dir, "runs")
	must(t, os.WriteFile(tool, []byte(`#!/bin/sh
case "$1" in
status) echo x >> '`+runs+`'; echo '{"schema":1,"needs_owner":[]}' ;;
pipeline) echo '{"schema":1,"lanes":[{"name":"North","kind":"coordinator","tasks":[{"task":"T-1","state":"needs_owner","needs_owner":{"question":"Left?"}}]}]}' ;;
*) echo '{}' ;;
esac
`), 0o755))
	cfg := filepath.Join(dir, "live.json")
	must(t, os.WriteFile(cfg, []byte(`{"version":1,"source":{"orcaCommand":"`+filepath.Join(dir, "no-such-orca")+`","botsDir":"`+filepath.Join(dir, "bots")+`"},"bots":[{"id":"a","name":"A"}],`+
		`"work":{"command":["`+tool+`","status","--json"],"interval":3600,"asys":{"bin":"`+tool+`"}}}`), 0o600))
	base, stop := startWith(t, "-config", cfg)
	defer stop()
	stream, err := http.Get(base + "api/stream")
	must(t, err)
	defer stream.Body.Close()
	go func() { _, _ = io.Copy(io.Discard, stream.Body) }()
	read := func() int {
		b, _ := os.ReadFile(runs)
		return strings.Count(string(b), "x")
	}
	// The readings of a stream just held are over when a second brings none.
	before := 0
	for end := time.Now().Add(10 * time.Second); time.Now().Before(end); time.Sleep(time.Second) {
		n := read()
		if n > 0 && n == before {
			break
		}
		before = n
	}
	diagramQuestions(t, base, "")
	for end := time.Now().Add(10 * time.Second); read() == before; time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("the feed was read %d times, and not again for the diagram's question", before)
		}
	}
}
