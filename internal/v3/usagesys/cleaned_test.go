package usagesys

import (
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"agentmonitor/internal/redact"
)

func counting() (*cleaner, *atomic.Int64) {
	var n atomic.Int64
	return &cleaner{clean: func(s string, max int) string { n.Add(1); return redact.Line(s, max) }}, &n
}

func TestATextIsCleanedOnceAndAsRedactionDoesIt(t *testing.T) {
	c, n := counting()
	texts := []string{"", "  plain words  ", "password=hunter2hunter2 in a cause", "two\nlines of it",
		"token ghp_inventedonlyforthetest", strings.Repeat("word ", 400)}
	for range 3 {
		for _, s := range texts {
			for _, max := range []int{0, 20, 300} {
				if got, want := c.line(s, max), redact.Line(s, max); got != want {
					t.Fatalf("%q at %d: %q, want %q", s, max, got, want)
				}
			}
		}
	}
	if got := n.Load(); got != int64((len(texts)-1)*3) {
		t.Errorf("redacted %d times for %d texts at 3 lengths", got, len(texts)-1)
	}
}

func (c *cleaner) held() (texts, bytes int, all string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	var b strings.Builder
	for _, half := range []map[[32]byte]string{c.newer, c.older} {
		for _, s := range half {
			texts, bytes = texts+1, bytes+len(s)
			b.WriteString(s + "\n")
		}
	}
	return texts, bytes, b.String()
}

func TestWhatIsKeptOfATextIsRedacted(t *testing.T) {
	c, _ := counting()
	for i := range 100 {
		c.line(fmt.Sprintf("password=hunter2hunter%d", i), 100)
	}
	if texts, _, all := c.held(); texts != 100 || strings.Contains(all, "hunter2") {
		t.Errorf("%d texts: %.200s", texts, all)
	}
}

// plain keeps texts as they are: the bounds do not depend on the rules, which
// take long over this much.
func plain() *cleaner { return &cleaner{clean: func(s string, _ int) string { return s }} }

func TestTheMemoryOfCleanedTextsIsBounded(t *testing.T) {
	c := plain()
	for i := range 3 * cleanedTexts {
		c.line(fmt.Sprint(i), 100)
	}
	if texts, _, _ := c.held(); texts > 2*cleanedTexts {
		t.Errorf("%d texts held", texts)
	}
	long := strings.Repeat("word ", cleanedMost/5-2)
	for i := range 3 * cleanedBytes / len(long) {
		c.line(fmt.Sprint(i, " ", long), 0)
	}
	if _, bytes, _ := c.held(); bytes > 2*cleanedBytes {
		t.Errorf("%d bytes held", bytes)
	}
	before, _, _ := c.held()
	c.line(strings.Repeat("a word ", cleanedMost), 0)
	if after, _, _ := c.held(); after != before {
		t.Errorf("a result too long to keep was kept: %d, then %d", before, after)
	}
}

// A text asked for again and again outlasts the halves that are dropped.
func TestATextInUseStaysRemembered(t *testing.T) {
	var n atomic.Int64
	c := &cleaner{clean: func(s string, _ int) string { n.Add(1); return s }}
	c.line("in use", 0)
	for i := range 3 * cleanedTexts {
		c.line(fmt.Sprint("passing ", i), 0)
		if i%100 == 0 {
			c.line("in use", 0)
		}
	}
	if got := n.Load(); got != 3*cleanedTexts+1 {
		t.Errorf("redacted %d times", got)
	}
}

func TestTheMemoryServesManyAtOnce(t *testing.T) {
	c, _ := counting()
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range 500 {
				if got := c.line(fmt.Sprint("text ", i%50), 40); got != fmt.Sprint("text ", i%50) {
					t.Errorf("got %q", got)
					return
				}
			}
		}()
	}
	wg.Wait()
}
