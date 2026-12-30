// Package latest keeps an older reading from replacing a newer one, where
// readings of the same thing run side by side.
package latest

import "sync"

// Order counts the readings of one thing. The zero value is ready.
type Order struct {
	mu          sync.Mutex
	begun, kept uint64
}

// Begin is called before a reading starts and gives its number.
func (o *Order) Begin() uint64 {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.begun++
	return o.begun
}

// Keep runs apply with the result of reading n, unless a reading begun later
// was kept already. Calls of apply never overlap.
func (o *Order) Keep(n uint64, apply func()) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if n > o.kept {
		o.kept = n
		apply()
	}
}
