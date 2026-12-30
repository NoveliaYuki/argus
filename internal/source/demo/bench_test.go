package demo

import (
	"context"
	"testing"
	"time"

	"agentmonitor/internal/config"
	"agentmonitor/internal/source"
)

func BenchmarkRead(b *testing.B) {
	cfg, ok := config.Example(config.ExampleStudio)
	if !ok {
		b.Fatal("no studio example")
	}
	start := time.Date(2026, 3, 2, 10, 0, 0, 0, time.UTC)
	d := New(cfg.Seed(), start)
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		now := start.Add(time.Duration(i%3600) * time.Second)
		if _, err := d.Read(context.Background(), source.Request{Now: now, Config: cfg}); err != nil {
			b.Fatal(err)
		}
	}
}
