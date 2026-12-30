package usagesys

import (
	"slices"
	"testing"
	"time"
)

// The demo's finished tasks lie over the whole card of 14 days, with at most two
// days in a row empty, on every weekday and early or late in the day.
func TestDemoFinishedTasksCoverTheCard(t *testing.T) {
	monday := time.Date(2031, 3, 10, 0, 0, 0, 0, time.UTC)
	for day := range 7 {
		for _, clock := range []time.Duration{10 * time.Minute, 12 * time.Hour, 23*time.Hour + 50*time.Minute} {
			now := monday.AddDate(0, 0, day).Add(clock)
			v := DemoUsage(now)
			done := []string{}
			for _, task := range v.Tasks {
				if task.DoneAt != "" {
					done = append(done, task.DoneAt[:10])
				}
			}
			empty, longest := 0, 0
			for _, d := range v.Days {
				empty++
				if slices.Contains(done, d) {
					empty = 0
				}
				longest = max(longest, empty)
			}
			if longest > 2 {
				slices.Sort(done)
				t.Errorf("%s: %d days in a row without a finished task: %v", now.Format("Mon 15:04"), longest, slices.Compact(done))
			}
		}
	}
}
