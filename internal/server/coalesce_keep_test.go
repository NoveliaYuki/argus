package server

import (
	"slices"
	"testing"

	"agentmonitor/internal/collector"
)

// A snapshot holds nothing of the pushed kinds: what waits of them still goes
// out, before it.
func TestSnapshotKeepsWaitingPushedKinds(t *testing.T) {
	kinds := []string{collector.EventWork, collector.EventPipeline, collector.EventMemory, collector.EventUsage,
		collector.EventSystem, collector.EventPushes, collector.EventJob}
	var c coalescer
	for i, k := range kinds {
		c.add(collector.Message{Event: k, Rev: uint64(i + 1)})
	}
	c.add(collector.Message{Event: collector.EventSnapshot, Rev: 100})
	var got []string
	for _, m := range c.take() {
		got = append(got, m.Event)
	}
	if want := append(slices.Clone(kinds), collector.EventSnapshot); !slices.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}
