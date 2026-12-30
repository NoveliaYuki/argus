package usagesys

import (
	"context"
	"maps"
	"strings"
	"testing"
	"time"
)

// The status document holds today's tokens of each job's session beside those
// of the bots' folders.
const jobsStatusJSON = `{"usage":{"today":{"by_bot":{
  "worker:J-7":{"input":1,"cache_write":2,"cache_read":9,"output":3,"calls":4},
  "worker:J-8":{"input":10,"cache_write":20,"cache_read":0,"output":30,"calls":1},
  "-Users-x-pond":{"input":500,"cache_write":0,"cache_read":0,"output":0,"calls":1}}}}}`

func TestTodaysJobsComeFromTheStatus(t *testing.T) {
	s, _ := newLive(t, map[string]string{"status.json": jobsStatusJSON})
	got := s.Usage(context.Background()).JobsToday
	if len(got) != 2 || got[0].Job != "J-8" || got[0].Budgeted() != 60 || got[1].Job != "J-7" || got[1].CacheRead != 9 || got[1].Calls != 4 {
		t.Fatalf("jobs of today, the most first: %+v", got)
	}
}

func TestTodaysJobsRefuseWhatIsNotAJob(t *testing.T) {
	for name, doc := range map[string]string{
		"no status":    ``,
		"a list":       `{"usage":{"today":{"by_bot":[{"worker:J-1":1}]}}}`,
		"a text":       `{"usage":"worker:J-1"}`,
		"odd entries":  `{"usage":{"today":{"by_bot":{"worker:J-1":7,"worker:J-2":{"input":"9"},"worker:J-3":{"input":-5},"worker:J-4":null}}}}`,
		"hostile ids":  `{"usage":{"today":{"by_bot":{"worker:__proto__":{"input":9},"worker:J-1\u202e":{"input":9},"worker:J-1 <img src=x>":{"input":9},"worker:J-12345678901234567890":{"input":9},"worker:../J-1":{"input":9},"J-1":{"input":9}}}}}`,
		"nothing used": `{"usage":{"today":{"by_bot":{"worker:J-1":{"cache_read":50,"calls":2}}}}}`,
	} {
		t.Run(name, func(t *testing.T) {
			files := map[string]string{}
			if doc != "" {
				files["status.json"] = doc
			}
			s, _ := newLive(t, files)
			v := s.Usage(context.Background())
			if v.JobsToday == nil || len(v.JobsToday) != 0 {
				t.Errorf("jobs: %+v", v.JobsToday)
			}
			if strings.Contains(asJSON(t, v), "__proto__") {
				t.Error("a hostile name went through")
			}
		})
	}
}

// Why the jobs are missing is said, and the rest of the answer stands.
func TestJobsThatCannotBeToldAreSaidSo(t *testing.T) {
	for name, c := range map[string]struct{ file, text, status, usage string }{
		"the status fails":       {file: "status.err", text: "the database is locked", status: "the database is locked"},
		"an unreadable cache":    {file: "status.json", text: `{"usage":{"today":{"by_bot":{}}},"unavailable":{"usage":"the usage cache is busy"}}`, usage: "the usage cache is busy"},
		"no job ran":             {file: "status.json", text: `{"usage":{"today":{"by_bot":{}}},"unavailable":{}}`},
		"another part is absent": {file: "status.json", text: `{"unavailable":{"memory":"not there"}}`},
	} {
		t.Run(name, func(t *testing.T) {
			s, _ := newLive(t, map[string]string{c.file: c.text, "usage-report-day,bot.json": rowsJSON,
				"usage-report-task.json": `{"rows":[{"task":"T-1","input":3}]}`, "auto-quota.json": `{"week_used":8}`})
			v := s.Usage(context.Background())
			if !strings.Contains(v.Errors["status"], c.status) || (c.status == "") != (v.Errors["status"] == "") || v.Errors["usage"] != c.usage {
				t.Errorf("errors: %v", v.Errors)
			}
			if len(v.JobsToday) != 0 || v.Error != "" || len(v.Rows) == 0 || len(v.Tasks) != 1 || v.Quota == nil || v.Quota.WeekUsed != 8 {
				t.Errorf("the rest of the answer: %s", asJSON(t, v))
			}
		})
	}
}

// The titles of the ranked tasks come with the answer, from the status that is
// read anyway.
func TestTaskTitlesComeFromTheStatus(t *testing.T) {
	s, _ := newLive(t, map[string]string{"status.json": `{"needs_owner":[{"task":"T-1","title":"One"}],"coordinators":[
	  {"active":[{"task":"T-2","title":"Two"}],"stalled":[{"task":"T-3","title":"Three"}],"waiting":[{"task":"T-4","title":"Four"}],
	   "planned":[{"task":"T-5","title":"Five"},{"task":"T-6"},{"task":"__proto__","title":"x"},7],"done_recent":[{"task":"T-7","title":"key ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789"}]}, "odd"]}`})
	got := s.Usage(context.Background()).Titles
	for id, want := range map[string]string{"T-1": "One", "T-2": "Two", "T-3": "Three", "T-4": "Four", "T-5": "Five"} {
		if got[id] != want {
			t.Errorf("%s: %q, want %q", id, got[id], want)
		}
	}
	if len(got) != 6 || strings.Contains(got["T-7"], "ghp_aBcDeF") {
		t.Errorf("titles: %v", got)
	}
}

// The titles of the log's links come with the System answer, from what is read
// anyway: a task by itself, a running or dead job by its task.
func TestSystemTitlesComeFromTheStatus(t *testing.T) {
	s, _ := newLive(t, map[string]string{
		"status.json": `{"coordinators":[{"active":[{"task":"T-2","title":"Two"}]}],"workers":{
		  "running":[{"job":"J-1","task":"T-2"},{"job":"J-2","task":"T-9"},{"job":"x","task":"T-2"}],
		  "recent_deaths":[{"job":"J-3","task":"T-2"}]}}`,
		"auto-status.json": `{"schema":1,"deaths_7d":[{"job":"J-4","task":"T-2","cause_class":"env","ended_at":"2026-12-20T09:00:00Z"}]}`,
	})
	got := s.System(context.Background()).Titles
	want := map[string]string{"T-2": "Two", "J-1": "Two", "J-3": "Two", "J-4": "Two"}
	if !maps.Equal(got, want) {
		t.Errorf("titles: %v, want %v", got, want)
	}
}

// The demo names what its log links.
func TestDemoSystemTitles(t *testing.T) {
	at := time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)
	v := DemoSystem(at, at)
	for _, id := range []string{"T-37", "T-39", "T-40", "T-41", "T-44", "J-212", "J-218"} {
		if v.Titles[id] == "" {
			t.Errorf("%s has no title: %v", id, v.Titles)
		}
	}
}
