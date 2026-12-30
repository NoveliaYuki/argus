package redact

import (
	"slices"
	"strconv"
)

// Keys redacts the names of a JSON object, in place, with clean. A name may
// hold a secret like any text. Every value stays: where redaction makes names
// equal, or equal to one that is there, the later ones in the order of the
// names as written take " (2)", " (3)" and so on.
func Keys[V any](m map[string]V, clean func(string) string) {
	var changed []string
	for k := range m {
		if clean(k) != k {
			changed = append(changed, k)
		}
	}
	slices.Sort(changed)
	values := make([]V, len(changed))
	for i, k := range changed {
		values[i] = m[k]
		delete(m, k)
	}
	next := map[string]int{} // the number to try next for a name
	for i, k := range changed {
		name := clean(k)
		free, n := name, max(next[name], 2)
		for ; ; n++ {
			if _, taken := m[free]; !taken {
				break
			}
			free = name + " (" + strconv.Itoa(n) + ")"
		}
		next[name] = n
		m[free] = values[i]
	}
}
