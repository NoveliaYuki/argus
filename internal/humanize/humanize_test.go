package humanize

import (
	"testing"
	"time"
)

func TestNames(t *testing.T) {
	cases := []struct {
		in   []string
		want string
	}{
		{nil, ""},
		{[]string{"A"}, "A"},
		{[]string{"A", "B"}, "A and B"},
		{[]string{"A", "B", "C"}, "A, B and C"},
	}
	for _, c := range cases {
		if got := Names(c.in); got != c.want {
			t.Errorf("Names(%v) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestEvery(t *testing.T) {
	cases := map[time.Duration]string{
		0:                "never",
		time.Minute:      "every minute",
		30 * time.Minute: "every 30 minutes",
		2 * time.Hour:    "every 2 hours",
		24 * time.Hour:   "every day",
		90 * time.Second: "every 90 seconds",
	}
	for d, want := range cases {
		if got := Every(d); got != want {
			t.Errorf("Every(%v) = %q, want %q", d, got, want)
		}
	}
}

func TestSchedule(t *testing.T) {
	cases := map[string]string{
		"30 12 * * *":     "daily at 12:30",
		"0 7 * * 1-5":     "weekdays at 07:00",
		"0 7 * * mon-fri": "weekdays at 07:00",
		"15 9 * * 0,6":    "weekends at 09:15",
		"0 18 * * 1,3":    "Mondays and Wednesdays at 18:00",
		"0 18 * * 0":      "Sundays at 18:00",
		"0 18 * * 7":      "Sundays at 18:00",
		"0 8,20 * * *":    "daily at 08:00 and 20:00",
		"*/15 * * * *":    "every 15 minutes",
		"5 * * * *":       "hourly at :05",
		"0 */6 * * *":     "every 6 hours at :00",
		"0 3 1 * *":       "monthly on day 1 at 03:00",
		"* * * * *":       "every minute",
		"0 0 * * 0-6":     "daily at 00:00",
		"  30 12 * * *  ": "daily at 12:30",
		"every weekday":   "every weekday",
		"0 3 * 6 *":       "0 3 * 6 *",
		"61 3 * * *":      "61 3 * * *",
		"0 25 * * *":      "0 25 * * *",
		"0 3 1 * 1":       "0 3 1 * 1",
		"0 3 * * 5-1":     "0 3 * * 5-1",
		"":                "",
		"*/0 * * * *":     "*/0 * * * *",
		"0 */x * * *":     "0 */x * * *",
	}
	for in, want := range cases {
		if got := Schedule(in); got != want {
			t.Errorf("Schedule(%q) = %q, want %q", in, got, want)
		}
	}
}
