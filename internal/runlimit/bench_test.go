package runlimit

import (
	"context"
	"testing"
)

// The cost of one run beside the command itself: a new question, so no rest.
func BenchmarkDo(b *testing.B) {
	ctx := context.Background()
	key := []string{"bench"}
	run := func() ([]byte, error) { return nil, nil }
	for b.Loop() {
		if _, err := Do(ctx, key, 0, run); err != nil {
			b.Fatal(err)
		}
		mu.Lock()
		delete(asked, "bench")
		mu.Unlock()
	}
}
