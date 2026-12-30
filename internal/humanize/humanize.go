// Package humanize turns intervals, schedules and lists of names into the
// short plain words the interface shows.
package humanize

import (
	"fmt"
	"strconv"
	"strings"
	"time"
)

// Names joins names into a sentence part: "A", "A and B", "A, B and C".
func Names(names []string) string {
	switch len(names) {
	case 0:
		return ""
	case 1:
		return names[0]
	default:
		return strings.Join(names[:len(names)-1], ", ") + " and " + names[len(names)-1]
	}
}

// Every describes a fixed interval: "every minute", "every 30 minutes",
// "every 2 hours", "every day".
func Every(d time.Duration) string {
	switch {
	case d <= 0:
		return "never"
	case d%(24*time.Hour) == 0:
		return plural(int(d/(24*time.Hour)), "day")
	case d%time.Hour == 0:
		return plural(int(d/time.Hour), "hour")
	case d%time.Minute == 0:
		return plural(int(d/time.Minute), "minute")
	default:
		return plural(int(d/time.Second), "second")
	}
}

func plural(n int, unit string) string {
	if n == 1 {
		return "every " + unit
	}
	return fmt.Sprintf("every %d %ss", n, unit)
}

var dayNames = []string{"Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"}

var dayAbbrev = map[string]int{"sun": 0, "mon": 1, "tue": 2, "wed": 3, "thu": 4, "fri": 5, "sat": 6}

// Schedule turns a five-field cron expression into plain words, for example
// "30 12 * * *" into "daily at 12:30". Expressions it does not understand are
// returned unchanged (trimmed), so the caller always has something to show.
func Schedule(expr string) string {
	expr = strings.TrimSpace(expr)
	f := strings.Fields(expr)
	if len(f) != 5 || f[3] != "*" { // only expressions for every month
		return expr
	}
	if words, ok := everyOrAt(f[0], f[1], f[2], f[4]); ok {
		return words
	}
	return expr
}

// everyOrAt words the expressions that repeat through the day, and hands the
// ones with set times on; ok is false for one it does not understand.
func everyOrAt(minute, hour, dom, dow string) (words string, ok bool) {
	daily := dom == "*" && dow == "*"
	// "*/N * * * *"
	if strings.HasPrefix(minute, "*/") && hour == "*" && daily {
		n, ok := num(minute[2:], 1, 59)
		if !ok {
			return "", false
		}
		return Every(time.Duration(n) * time.Minute), true
	}
	if minute == "*" && hour == "*" && daily {
		return "every minute", true
	}
	m, ok := num(minute, 0, 59)
	if !ok {
		return "", false
	}
	// "M * * * *" and "M */N * * *"
	if daily && hour == "*" {
		return fmt.Sprintf("hourly at :%02d", m), true
	}
	if daily && strings.HasPrefix(hour, "*/") {
		n, ok := num(hour[2:], 1, 23)
		if !ok {
			return "", false
		}
		return fmt.Sprintf("%s at :%02d", Every(time.Duration(n)*time.Hour), m), true
	}
	return atTimes(m, hour, dom, dow)
}

// atTimes words minute m of the listed hours: daily, on days of the week or on
// a day of the month.
func atTimes(m int, hour, dom, dow string) (words string, ok bool) {
	hours, ok := list(hour, 0, 23, nil)
	if !ok {
		return "", false
	}
	at := make([]string, len(hours))
	for i, h := range hours {
		at[i] = fmt.Sprintf("%02d:%02d", h, m)
	}
	when := "at " + Names(at)
	switch {
	case dom == "*" && dow == "*":
		return "daily " + when, true
	case dom == "*":
		days, ok := list(dow, 0, 7, dayAbbrev)
		if !ok {
			return "", false
		}
		return dayWords(days) + " " + when, true
	case dow == "*":
		d, ok := num(dom, 1, 31)
		if !ok {
			return "", false
		}
		return fmt.Sprintf("monthly on day %d %s", d, when), true
	}
	return "", false
}

func dayWords(days []int) string {
	set := map[int]bool{}
	for _, d := range days {
		set[d%7] = true
	}
	if len(set) == 7 {
		return "daily"
	}
	if len(set) == 5 && !set[0] && !set[6] {
		return "weekdays"
	}
	if len(set) == 2 && set[0] && set[6] {
		return "weekends"
	}
	var names []string
	for _, d := range []int{1, 2, 3, 4, 5, 6, 0} {
		if set[d] {
			names = append(names, dayNames[d])
		}
	}
	return Names(names)
}

func num(s string, lo, hi int) (int, bool) {
	n, err := strconv.Atoi(s)
	if err != nil || n < lo || n > hi {
		return 0, false
	}
	return n, true
}

// list parses "1", "1,3", "1-5" or "mon-fri".
func list(s string, lo, hi int, names map[string]int) ([]int, bool) {
	var out []int
	value := func(p string) (int, bool) {
		if names != nil {
			if v, ok := names[strings.ToLower(p)]; ok {
				return v, true
			}
		}
		return num(p, lo, hi)
	}
	for _, part := range strings.Split(s, ",") {
		if a, b, isRange := strings.Cut(part, "-"); isRange {
			x, ok1 := value(a)
			y, ok2 := value(b)
			if !ok1 || !ok2 || y < x {
				return nil, false
			}
			for v := x; v <= y; v++ {
				out = append(out, v)
			}
			continue
		}
		v, ok := value(part)
		if !ok {
			return nil, false
		}
		out = append(out, v)
	}
	return out, len(out) > 0
}
