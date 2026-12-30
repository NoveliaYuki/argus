package redact

import (
	"maps"
	"testing"
)

func TestKeysThatBecomeEqualKeepEveryValue(t *testing.T) {
	want := map[string]any{
		Mask: "a", Mask + " (2)": "written so", Mask + " (3)": "b", Mask + " (4)": "c", "plain": "p",
	}
	for range 20 { // the order of a map changes from run to run
		m := map[string]any{
			"ghp_inventedAAAA": "a", "ghp_inventedBBBB": "b", "ghp_inventedCCCC": "c",
			Mask + " (2)": "written so", "plain": "p",
		}
		Keys(m, String)
		if !maps.Equal(m, want) {
			t.Fatalf("got %v, want %v", m, want)
		}
	}
}
