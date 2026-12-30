package activity

import (
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"agentmonitor/internal/model"
)

// BenchmarkOpenRecord: opening a record of 5,000 lines.
func BenchmarkOpenRecord(b *testing.B) {
	at := time.Date(2026, 5, 4, 9, 0, 0, 0, time.UTC)
	o := RecordOptions{Path: filepath.Join(b.TempDir(), "log.jsonl"), Days: 30, Location: time.UTC, Now: func() time.Time { return at }}
	r, _ := OpenRecord(o)
	for i := range 5000 {
		r.Add([]model.Event{{ID: fmt.Sprint("m", i), Time: at.Add(-time.Duration(i) * time.Minute), Kind: model.KindMail, Bot: "boss", To: []string{"lead"}, Teams: []string{"core"}, Mail: true, Text: "Conductor sent a message to Lumen"}})
	}
	r.Close()
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		r, lines := OpenRecord(o)
		if len(lines) == 0 {
			b.Fatal("no lines")
		}
		r.Close()
	}
}
