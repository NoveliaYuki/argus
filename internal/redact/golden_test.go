package redact

import (
	"crypto/sha256"
	"fmt"
	"math/rand/v2"
	"testing"
)

// What counts as random must not shift: invented runs of every mix of classes
// and lengths keep their verdicts.
func TestLooksRandomGolden(t *testing.T) {
	alphabets := []string{"abcdefgh", "abcDEF", "abc012", "aB3", "aB3-_/+.", "0123456789abcdef", "ABC", "a-", "aaaaaaaaaaB1"}
	r := rand.New(rand.NewPCG(5, 6))
	h := sha256.New()
	yes := 0
	for i := range 40000 {
		a := alphabets[i%len(alphabets)]
		tok := make([]byte, r.IntN(48))
		for j := range tok {
			tok[j] = a[r.IntN(len(a))]
		}
		s := string(tok) + []string{"", "=", "=="}[i%3]
		v := looksRandom(s)
		if v {
			yes++
		}
		fmt.Fprintf(h, "%s %t\n", s, v)
	}
	const want = "7788 77bf3c8cc2a6bc5ce9bf280b396e87184837e624197d13ab862736f94a528a46"
	if got := fmt.Sprintf("%d %x", yes, h.Sum(nil)); got != want {
		t.Errorf("the verdicts changed: %s", got)
	}
}

func BenchmarkLooksRandom(b *testing.B) {
	for b.Loop() {
		looksRandom("aB3kD9fGh2JkLmN4pQrS5tUvW6xYz7AbC8")
		looksRandom("internal/collector/records-reader")
	}
}
