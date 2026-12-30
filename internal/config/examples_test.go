package config

import (
	"math"
	"strconv"
	"testing"
)

// luminance is the relative luminance (WCAG 2) of a colour "#rrggbb" or
// "#rgb".
func luminance(t *testing.T, c string) float64 {
	t.Helper()
	h := c[1:]
	if len(h) == 3 {
		h = string([]byte{h[0], h[0], h[1], h[1], h[2], h[2]})
	}
	v, err := strconv.ParseUint(h, 16, 32)
	if len(h) != 6 || err != nil {
		t.Fatalf("not a colour: %q", c)
	}
	lin := func(x uint64) float64 {
		s := float64(x) / 255
		if s <= 0.03928 {
			return s / 12.92
		}
		return math.Pow((s+0.055)/1.055, 2.4)
	}
	return 0.2126*lin(v>>16&0xff) + 0.7152*lin(v>>8&0xff) + 0.0722*lin(v&0xff)
}

func contrast(t *testing.T, a, b string) float64 {
	la, lb := luminance(t, a), luminance(t, b)
	if la < lb {
		la, lb = lb, la
	}
	return (la + 0.05) / (lb + 0.05)
}

// The built-in examples' team and project colours stay readable on the
// dark page: as box labels and chip text (small text, so at least 4.5:1)
// on the page and on a card, and no two of them alike.
func TestExampleColoursReadable(t *testing.T) {
	// web/app/tokens.css: --bg and --card of the dark theme.
	backgrounds := []string{"#0a0a0a", "#141414"}
	for _, name := range ExampleNames() {
		c, _ := Example(name)
		var colours []string
		for _, tm := range c.Teams {
			colours = append(colours, tm.Color)
		}
		for _, p := range c.Projects {
			colours = append(colours, p.Color)
			for _, part := range p.Parts {
				if part.Color != "" {
					colours = append(colours, part.Color)
				}
			}
		}
		seen := map[string]bool{}
		for _, col := range colours {
			if seen[col] {
				t.Errorf("%s: colour %s used twice", name, col)
			}
			seen[col] = true
			for _, bg := range backgrounds {
				if r := contrast(t, col, bg); r < 4.5 {
					t.Errorf("%s: %s on %s has a contrast of %.2f:1, want 4.5:1 or more", name, col, bg, r)
				}
			}
		}
	}
}
