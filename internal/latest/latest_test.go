package latest

import (
	"slices"
	"testing"
)

func TestOnlyNewerReadingsAreKept(t *testing.T) {
	var o Order
	a, b, c := o.Begin(), o.Begin(), o.Begin()
	var kept []uint64
	for _, n := range []uint64{b, a, c} {
		o.Keep(n, func() { kept = append(kept, n) })
	}
	if !slices.Equal(kept, []uint64{b, c}) {
		t.Fatalf("kept %v", kept)
	}
}
