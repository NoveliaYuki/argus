package memory

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

const stampGraph = `{"schema":1,"generated_at":"2026-12-22T10:00:00Z","nodes":[{"id":"20261222-a-note-0001","title":"A"},{"id":"20261222-b-note-0002","title":"B"}],"edges":[],"namespaces":[]}`

func stampsOf(t *testing.T, store string) map[string]string {
	t.Helper()
	out, err := checkGraph([]byte(stampGraph), store)
	if err != nil {
		t.Fatal(err)
	}
	var g struct {
		Nodes []struct{ ID, Stamp string }
	}
	if err := json.Unmarshal(out, &g); err != nil {
		t.Fatal(err)
	}
	m := map[string]string{}
	for _, n := range g.Nodes {
		m[n.ID] = n.Stamp
	}
	return m
}

// A body-only edit changes no field of the graph but moves the stamp of that
// note (its file's time and size), and only that note's.
func TestBodyOnlyEditMovesTheNoteStamp(t *testing.T) {
	store := t.TempDir()
	if err := os.MkdirAll(filepath.Join(store, "topics"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(store, ".git"), 0o755); err != nil {
		t.Fatal(err)
	}
	a := filepath.Join(store, "topics", "20261222-a-note-0001.md")
	if err := os.WriteFile(a, []byte("one"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(store, "topics", "20261222-b-note-0002.md"), []byte("one"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(store, ".git", "ignored.md"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	before := stampsOf(t, store)
	if again := stampsOf(t, store); again["20261222-a-note-0001"] != before["20261222-a-note-0001"] {
		t.Fatal("the stamp moved with nothing changed")
	}
	if err := os.WriteFile(a, []byte("two, longer"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(a, time.Now().Add(time.Hour), time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	after := stampsOf(t, store)
	if after["20261222-a-note-0001"] == before["20261222-a-note-0001"] {
		t.Error("a body-only edit did not move the stamp")
	}
	if after["20261222-b-note-0002"] != before["20261222-b-note-0002"] {
		t.Error("the stamp of an untouched note moved")
	}
	// Same size and time, other body: not seen (the file stamp is time and size).
	if none := stampsOf(t, ""); none["20261222-a-note-0001"] == "" {
		t.Error("no stamp without a store")
	}
}

func TestInvalidateDropsTheGraph(t *testing.T) {
	s := New(Options{})
	s.graph = []byte("x")
	s.Invalidate()
	if s.graph != nil {
		t.Error("graph kept")
	}
}
