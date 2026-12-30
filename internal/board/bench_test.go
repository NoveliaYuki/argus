package board

import (
	"fmt"
	"path/filepath"
	"strings"
	"testing"
)

// benchFolder is a board folder of 100 cards with an events file.
func benchFolder(b *testing.B) string {
	b.Helper()
	dir := b.TempDir()
	var ev strings.Builder
	for i := range 100 {
		id := fmt.Sprintf("PND-%03d", i+1)
		writeFile(b, filepath.Join(dir, "pond", id+".md"), strings.Replace(goodCard, "PND-001", id, 1))
		fmt.Fprintf(&ev, `{"time":"2026-12-11T21:00:00Z","card":%q,"project":"pond","from":"todo","to":"in-progress","who":"Ferret","action":"pick","seq":%d}`+"\n", id, i+1)
	}
	writeFile(b, filepath.Join(dir, EventsFile), ev.String())
	return dir
}

// BenchmarkFirstScan: a board of 100 cards read from nothing.
func BenchmarkFirstScan(b *testing.B) {
	dir := benchFolder(b)
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		newScanner(dir).scan(testBots)
	}
}

// BenchmarkParseCard: one card's text to a card.
func BenchmarkParseCard(b *testing.B) {
	b.ReportAllocs()
	for b.Loop() {
		p, err := parseCard(goodCard)
		if err != nil {
			b.Fatal(err)
		}
		if _, err := buildCard(p, "pond", "PND-001", parseTime("2026-12-11T21:00:00Z")); err != nil {
			b.Fatal(err)
		}
	}
}
