package usagesys

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
)

// The invented data below has the size a busy System page reads: 500 deaths,
// 50 notifications and 40 causes in the failures report.
const (
	benchDeaths = 500
	benchNotes  = 50
	benchCauses = 40
)

var benchWords = strings.Fields("the worker ended before its result was written because the build step " +
	"could not reach the cache and the retry gave the same answer so the run stopped here")

// benchText is a sentence of about n bytes, another for each seed.
func benchText(seed, n int) string {
	var b strings.Builder
	fmt.Fprintf(&b, "case %d:", seed)
	for i := seed; b.Len() < n; i++ {
		b.WriteString(" " + benchWords[(i*7)%len(benchWords)])
	}
	return b.String()
}

func benchDeath(i int) map[string]any {
	return map[string]any{"job": fmt.Sprintf("J-%d", 1000+i), "task": fmt.Sprintf("T-%d", 100+i%80),
		"agent": fmt.Sprintf("builder-%d", i%6), "status": "died", "cause": benchText(i, 220),
		"cause_class": CauseClasses[i%len(CauseClasses)], "ended_at": t0.Add(-time.Duration(i) * time.Minute).Format(time.RFC3339)}
}

// benchDocs are the three documents one System answer is made from.
func benchDocs() (status, auto, failures map[string]any) {
	var deaths, notes, causes []any
	for i := range benchDeaths {
		deaths = append(deaths, benchDeath(i))
	}
	for i := range benchNotes {
		notes = append(notes, map[string]any{"ts": t0.Add(-time.Duration(i) * time.Hour).Format(time.RFC3339),
			"kind": "stalled", "text": benchText(i, 240)})
	}
	for i := range benchCauses {
		causes = append(causes, map[string]any{"class": "env", "cause": benchText(1000+i, 220), "count": 3.0,
			"agents": map[string]any{"builder-1": 2.0, "builder-2": 1.0}, "example": benchText(2000+i, 300),
			"first": "2026-12-19T09:00:00Z", "last": "2026-12-20T09:00:00Z", "jobs": []any{"J-1001", "J-1002", "J-1003"}})
	}
	cadences := []any{}
	for _, name := range []string{"minute", "hourly", "daily", "weekly"} {
		cadences = append(cadences, map[string]any{"name": name, "last_run": t0.Format(time.RFC3339), "summary": "checked=12 closed=1 flagged=0"})
	}
	status = map[string]any{"workers": map[string]any{"recent_deaths": deaths[:20]}, "vault": map[string]any{}}
	auto = map[string]any{"reports": 1.0, "cadences": cadences, "notifications": notes, "deaths_7d": deaths}
	failures = map[string]any{"schema": 1.0, "total": 500.0, "by_class": map[string]any{"env": 500.0}, "causes": causes, "deaths": deaths}
	return status, auto, failures
}

func benchJSON(b *testing.B, v any) string {
	b.Helper()
	out, err := json.Marshal(v)
	if err != nil {
		b.Fatal(err)
	}
	return string(out)
}

// BenchmarkSystemParts is each part of one answer on its own.
func BenchmarkSystemParts(b *testing.B) {
	_, auto, failures := benchDocs()
	part := func(name string, f func()) {
		b.Run(name, func(b *testing.B) {
			for b.Loop() {
				f()
			}
		})
	}
	raw := []byte(benchJSON(b, auto))
	part("decode", func() {
		var v map[string]any
		if err := json.Unmarshal(raw, &v); err != nil {
			b.Fatal(err)
		}
	})
	part("deaths", func() { ParseDeaths(auto["deaths_7d"], t0, false) })
	part("notifications", func() { ParseNotifications(auto["notifications"]) })
	part("failures", func() { parseFailures(failures, true) })
	view := ParseDeaths(auto["deaths_7d"], t0, false)
	part("marshal", func() { benchJSON(b, view) })
}

// BenchmarkSystemCommand is one command that prints the answer of
// `auto status`: the cost of the run alone, without the work of asys itself.
func BenchmarkSystemCommand(b *testing.B) {
	_, auto, _ := benchDocs()
	bin, dir := fakeAsys(b, map[string]string{"auto-status.json": benchJSON(b, auto)})
	r, err := NewRunner(bin, map[string]string{"ASYS_HOME": dir}, time.Minute)
	if err != nil {
		b.Fatal(err)
	}
	for b.Loop() {
		// run1: without the rest between two runs of one question.
		if _, err := r.run1(context.Background(), []string{"auto", "status", "--json"}); err != nil {
			b.Fatal(err)
		}
	}
}
