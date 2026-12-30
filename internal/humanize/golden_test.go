package humanize

import (
	"crypto/sha256"
	"fmt"
	"testing"
)

// Every mix of the fields below keeps the words it had.
func TestScheduleGolden(t *testing.T) {
	minutes := []string{"*", "*/5", "*/0", "*/60", "0", "30", "61", "1,2", "1-3", "x"}
	hours := []string{"*", "*/2", "*/99", "12", "0,12", "9-11", "25", "a"}
	doms := []string{"*", "1", "32", "1,2", "x"}
	months := []string{"*", "5"}
	dows := []string{"*", "1", "mon", "1-5", "9", "0,6", "7", "x"}
	h := sha256.New()
	for _, m := range minutes {
		for _, hr := range hours {
			for _, d := range doms {
				for _, mo := range months {
					for _, w := range dows {
						expr := " " + m + " " + hr + " " + d + " " + mo + " " + w
						fmt.Fprintf(h, "%q %q\n", expr, Schedule(expr))
					}
				}
			}
		}
	}
	for _, expr := range []string{"", "  * * * *  ", "* * * * * *", "@daily"} {
		fmt.Fprintf(h, "%q %q\n", expr, Schedule(expr))
	}
	const want = "61a0e28296d14b708202f4a4d7a9d8b96ae4e048386b6f3ed89678a9e94a75b1"
	if got := fmt.Sprintf("%x", h.Sum(nil)); got != want {
		t.Errorf("the words changed: hash %s", got)
	}
}

func BenchmarkSchedule(b *testing.B) {
	for b.Loop() {
		Schedule("30 0,12 * * 1-5")
		Schedule("*/5 * * * *")
	}
}
