package usagesys

import (
	"crypto/sha256"
	"encoding/binary"
	"strings"
	"sync"

	"agentmonitor/internal/redact"
)

// Most of what a reading holds was in the reading before: the same deaths,
// notifications and causes. Redacting them takes far longer than anything else
// done with them, so what redaction made of a text is remembered.

const (
	// cleanedTexts and cleanedBytes bound one half of the memory: how many
	// results it holds, and how many bytes of them.
	cleanedTexts = 8192
	cleanedBytes = 1 << 20
	// cleanedMost is the longest result that is remembered.
	cleanedMost = 8 << 10
)

// cleaner is redact.Line with a memory. It keeps no text as it came: a text is
// known by its hash, and what is kept is redacted. It has two halves; when the
// newer is full, the older is dropped, so it never holds more than twice
// cleanedTexts results of twice cleanedBytes.
type cleaner struct {
	clean func(s string, max int) string // redact.Line

	mu            sync.Mutex
	newer, older  map[[sha256.Size]byte]string
	newerHasBytes int
}

var cleaned = &cleaner{clean: redact.Line}

// line is redact.Line(s, max), worked out once.
func (c *cleaner) line(s string, max int) string {
	if s == "" {
		return ""
	}
	b := binary.AppendVarint(make([]byte, 0, len(s)+binary.MaxVarintLen64), int64(max))
	key := sha256.Sum256(append(b, s...))
	c.mu.Lock()
	out, ok := c.newer[key]
	if !ok {
		if out, ok = c.older[key]; ok {
			c.keepLocked(key, out)
		}
	}
	c.mu.Unlock()
	if ok {
		return out
	}
	// A copy: the result may be a part of s, which would keep all of s.
	out = strings.Clone(c.clean(s, max))
	if len(out) <= cleanedMost {
		c.mu.Lock()
		c.keepLocked(key, out)
		c.mu.Unlock()
	}
	return out
}

func (c *cleaner) keepLocked(key [sha256.Size]byte, out string) {
	if _, ok := c.newer[key]; ok {
		return
	}
	if c.newer == nil || len(c.newer) >= cleanedTexts || c.newerHasBytes+len(out) > cleanedBytes {
		c.older, c.newer, c.newerHasBytes = c.newer, map[[sha256.Size]byte]string{}, 0
	}
	c.newer[key] = out
	c.newerHasBytes += len(out)
}
