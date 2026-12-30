package orca

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/source"
)

// tableRunner answers each command from memory and records nothing, so that
// a benchmark measures the source and not the fake.
type tableRunner map[string][]byte

func (r tableRunner) Run(_ context.Context, _ string, args []string) ([]byte, error) {
	if a, ok := r[strings.Join(args, " ")]; ok {
		return a, nil
	}
	return []byte(`{"ok":true,"result":{}}`), nil
}

func recorded(b *testing.B, file string) []byte {
	b.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", file))
	if err != nil {
		b.Fatal(err)
	}
	return data
}

func BenchmarkDecode(b *testing.B) {
	for _, c := range []struct {
		name, file string
		into       func() any
	}{
		{"status", "worktree-ps.json", func() any { return &psResult{} }},
		{"inbox", "inbox.json", func() any { return &inboxResult{} }},
		{"jobs", "automations-list.json", func() any { return &automationsResult{} }},
	} {
		data := recorded(b, c.file)
		b.Run(c.name, func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				if err := decode(data, c.into()); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}

// BenchmarkRead is a whole refresh: both commands answered, decoded and
// mapped to an observation.
func BenchmarkRead(b *testing.B) {
	cfg := testSetup(b)
	s := newSource("orca", tableRunner{
		"worktree ps --json --since 2d":                                     recorded(b, "worktree-ps.json"),
		"orchestration inbox --json --full --limit 60":                      recorded(b, "inbox.json"),
		"automations list --json":                                           recorded(b, "automations-list.json"),
		"automations runs --id 22222222-2222-4222-8222-000000000001 --json": recorded(b, "automations-runs.json"),
		"bot chats --bot Tide --json":                                       recorded(b, "bot-chats-tide.json"),
		"bot chats --bot Lumen-Builder --json":                              recorded(b, "bot-chats-lumen-builder.json"),
	})
	req := source.Request{Now: base, Config: cfg, Resume: true}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		req.Now = base.Add(time.Duration(i) * time.Millisecond)
		if _, err := s.Read(context.Background(), req); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkPlainSchedule(b *testing.B) {
	rules := []string{"FREQ=WEEKLY;BYDAY=MO,WE,FR;BYHOUR=9;BYMINUTE=15", "RRULE:FREQ=HOURLY;INTERVAL=2", "30 12 * * *"}
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		for _, r := range rules {
			plainSchedule(r)
		}
	}
}
