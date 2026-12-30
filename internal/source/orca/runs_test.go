package orca

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"agentmonitor/internal/model"
	"agentmonitor/internal/source"
)

// The scheduled-run history: every ended run of a
// configured bot's job is reported with its status, end and reason, and at
// the first look the history is read page by page as far back as the
// invented Orca gives it (bounded). All data invented.

func TestRunHistoryIsReadPageByPage(t *testing.T) {
	f := restartFake(t)
	const job = "22222222-2222-4222-8222-0000000000a1"
	at := func(d time.Duration) int64 { return ms(base.Add(d)) }
	page := func(next string, runs ...string) []byte {
		cursor := ""
		if next != "" {
			cursor = fmt.Sprintf(`,"nextCursor":%q`, next)
		}
		return []byte(`{"ok":true,"result":{"runs":[` + strings.Join(runs, ",") + `]` + cursor + `}}`)
	}
	run := func(id, status string, ended time.Duration, extra string) string {
		return fmt.Sprintf(`{"id":%q,"status":%q,"createdAt":%d,"startedAt":%d,"finishedAt":%d%s}`, id, status, at(ended-time.Minute), at(ended-time.Minute), at(ended), extra)
	}
	h := time.Hour
	f.answers["automations runs --id "+job+" --json"] = page("p2",
		run("run-5", "completed", -21*h, ""),
		run("run-4", "skipped_precheck", -22*h, ""),
		run("run-3", "running", -23*h, ""))
	f.answers["automations runs --id "+job+" --cursor p2 --json"] = page("p3",
		run("run-2", "failed", -10*24*h, `,"error":{"message":"the disk was full"}`),
		run("run-1", "timed_out", -11*24*h, ""))
	f.answers["automations runs --id "+job+" --cursor p3 --json"] = page("",
		run("run-0", "skipped_precheck", -30*24*h, ""))

	s := newSource("orca", f)
	cfg := testSetup(t)
	var runs []model.JobRun
	now := base
	for i := 0; i < 12 && len(runs) < 5; i++ {
		obs, err := s.Read(context.Background(), source.Request{Now: now, Config: cfg})
		if err != nil {
			t.Fatal(err)
		}
		runs = obs.Bots["lumen-reviewer"].Runs
		now = now.Add(time.Minute)
	}
	got := map[string]string{}
	for _, r := range runs {
		got[r.ID] = fmt.Sprintf("%s %v %s %s", r.Status, r.Time.Sub(base), r.Job, r.Reason)
	}
	want := map[string]string{
		job + "/run-5": "finished -21h0m0s Nightly check ",
		job + "/run-4": "skipped -22h0m0s Nightly check ",
		job + "/run-2": "failed -240h0m0s Nightly check the disk was full",
		job + "/run-1": "failed -264h0m0s Nightly check timed out",
		job + "/run-0": "skipped -720h0m0s Nightly check ",
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("runs:\n%v\nwant:\n%v", got, want)
	}
	calls := strings.Join(f.Calls(), " | ")
	for _, c := range []string{"--cursor p2", "--cursor p3"} {
		if strings.Count(calls, c) != 1 {
			t.Errorf("the page %q was asked for %d times: %s", c, strings.Count(calls, c), calls)
		}
	}
	for _, c := range f.Calls() {
		if err := Allowed(strings.Fields(c)); err != nil {
			t.Errorf("ran a command outside the allowlist: %s", c)
		}
	}
}

func TestRunPagesAreBounded(t *testing.T) {
	f := restartFake(t)
	const job = "22222222-2222-4222-8222-0000000000a1"
	// An answer that always names another page.
	for i := 0; i < 50; i++ {
		key := "automations runs --id " + job + " --json"
		if i > 0 {
			key = fmt.Sprintf("automations runs --id %s --cursor c%d --json", job, i)
		}
		f.answers[key] = []byte(fmt.Sprintf(`{"ok":true,"result":{"runs":[{"id":"r%d","status":"completed","finishedAt":%d}],"nextCursor":"c%d"}}`,
			i, ms(base.Add(-time.Duration(i+1)*time.Hour)), i+1))
	}
	s := newSource("orca", f)
	cfg := testSetup(t)
	now := base
	for i := 0; i < 12; i++ {
		if _, err := s.Read(context.Background(), source.Request{Now: now, Config: cfg}); err != nil {
			t.Fatal(err)
		}
		now = now.Add(time.Minute)
	}
	if n := strings.Count(strings.Join(f.Calls(), "\n"), "--cursor"); n == 0 || n >= maxRunPages {
		t.Fatalf("asked for %d further pages, want some and fewer than %d", n, maxRunPages)
	}
}

func TestCursorAllowedOnlyAsAToken(t *testing.T) {
	ok := []string{"automations", "runs", "--id", "job-1", "--cursor", "eyJvZmZzZXQiOjYwfQ==", "--json"}
	if err := Allowed(ok); err != nil {
		t.Errorf("a page token was refused: %v", err)
	}
	for _, bad := range []string{"--all", "-x", "", "a b", "x;rm"} {
		args := []string{"automations", "runs", "--id", "job-1", "--cursor", bad, "--json"}
		if Allowed(args) == nil {
			t.Errorf("cursor %q was allowed", bad)
		}
	}
}
