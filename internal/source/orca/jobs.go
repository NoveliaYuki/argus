package orca

import (
	"context"
	"maps"
	"sort"
	"strconv"
	"strings"
	"time"

	"agentmonitor/internal/model"
)

// The scheduled jobs and their run histories.

type runInfo struct {
	forRun time.Time // the automation's lastRunAt when fetched
	status string
	ended  map[string]model.JobRun // the job's ended runs by run key (Job filled in by runsFor)
}

// maxRunPages bounds the pages of one run history read at the first look;
// maxRunsKept the ended runs kept per job (the newest).
const (
	maxRunPages = 20
	maxRunsKept = 2000
)

// trim keeps the newest maxRunsKept ended runs.
func (ri *runInfo) trim() {
	if len(ri.ended) <= maxRunsKept {
		return
	}
	keys := make([]string, 0, len(ri.ended))
	for k := range ri.ended {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool { return ri.ended[keys[i]].Time.After(ri.ended[keys[j]].Time) })
	for _, k := range keys[maxRunsKept:] {
		delete(ri.ended, k)
	}
}

// jobRun turns an ended run into what the source reports (not a run that
// still goes or waits).
func jobRun(r runEntry) (model.JobRun, bool) {
	jr := model.JobRun{Time: r.ended()}
	switch plainResult(string(r.Status)) {
	case "completed":
		jr.Status = model.RunFinished
	case "failed", "cancelled":
		jr.Status = model.RunFailed
		jr.Reason = r.reason()
		if jr.Reason == "" && plainResult(string(r.Status)) == "cancelled" {
			jr.Reason = "cancelled"
		}
	case "timed out":
		jr.Status = model.RunFailed
		jr.Reason = r.reason()
		if jr.Reason == "" {
			jr.Reason = "timed out"
		}
	case "skipped (nothing to do)":
		jr.Status = model.RunSkipped
	default:
		return jr, false
	}
	if jr.Time.IsZero() {
		return jr, false
	}
	jr.ID = r.key()
	return jr, true
}

// runsFor maps the ended runs known so far to the configured bots, each
// with its job's name and an id unique over all jobs.
func (s *Source) runsFor(ix *index) map[string][]model.JobRun {
	out := map[string][]model.JobRun{}
	if s.autos == nil {
		return out
	}
	for _, a := range s.autos.Automations {
		bot := ix.orcaID[norm(string(a.Bot.BotID))]
		ri := s.runs[string(a.ID)]
		if bot == "" || ri == nil {
			continue
		}
		name := strings.TrimSpace(string(a.Name))
		for _, jr := range ri.ended {
			jr.Job = name
			jr.ID = string(a.ID) + "/" + jr.ID
			out[bot] = append(out[bot], jr)
		}
	}
	return out
}

// fetchJobs reads the automations list when it is due and the run history
// of a job that ran since the last time, within budget commands. Jobs are
// matched to bots through the id in bot.json (or in Orca's bot roster). It
// runs in the slow lane without the source's lock, which it takes only to
// decide and to keep each answer.
func (s *Source) fetchJobs(ctx context.Context, p readPlan, ix *index, now time.Time, budget *int) {
	s.fetchJobList(ctx, p, ix, now, budget)
	if p.listNow {
		return
	}
	s.mu.Lock()
	want := s.runsToRead(ix, now, p.afterRun)
	s.mu.Unlock()
	for i, w := range want {
		if *budget <= 0 || i == maxRunsPerRead || !s.roomFor(ctx) {
			break
		}
		*budget--
		s.fetchRuns(ctx, w, now)
	}
}

// fetchJobList reads the automations list when the plan or its own schedule
// calls for it.
func (s *Source) fetchJobList(ctx context.Context, p readPlan, ix *index, now time.Time, budget *int) {
	s.mu.Lock()
	list := *budget > 0 && (p.listNow || (!p.afterRun && s.due("automations", now)))
	s.mu.Unlock()
	if !list || !s.roomFor(ctx) {
		return
	}
	*budget--
	var ar automationsResult
	err := s.runInto(ctx, argsAutomationsList(), &ar)
	s.mu.Lock()
	defer s.mu.Unlock()
	if err == nil {
		s.autos = &ar
		s.sawJobs(ix)
	}
	s.done("automations", now, s.slowEvery(automationsEvery), err)
	s.note(partJobs, "automations", now, err)
	if p.listNow && err == nil {
		// A job that ran, or whose run was still going, has its run
		// history read by the next reading, at once.
		s.runsNow = len(s.runsToRead(ix, now, true)) > 0
	}
}

// fetchRuns reads one job's run history and keeps it.
func (s *Source) fetchRuns(ctx context.Context, w wantedRuns, now time.Time) {
	var rr runsResult
	err := s.runInto(ctx, argsAutomationRuns(w.id), &rr)
	s.mu.Lock()
	first := s.runs[w.id] == nil
	s.mu.Unlock()
	pages := []runsResult{rr}
	if err == nil && first {
		pages = s.olderPages(ctx, w.id, pages)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err == nil {
		s.keepRuns(w, pages)
	}
	s.done("runs:"+w.id, now, s.slowEvery(automationsEvery), err)
	s.note(partJobs, "runs:"+w.id, now, err)
}

// olderPages reads, at the first look, the history as far back as Orca
// still gives it: page after page while an answer names a next
// one, at most maxRunPages, each with its own timeout, while the reading's
// deadline leaves room.
func (s *Source) olderPages(ctx context.Context, id string, pages []runsResult) []runsResult {
	cursor := string(pages[0].NextCursor)
	for n := 1; n < maxRunPages && cursor != "" && cursorRe.MatchString(cursor) && s.roomFor(ctx); n++ {
		var more runsResult
		if s.runInto(ctx, argsAutomationRunsPage(id, cursor), &more) != nil {
			break
		}
		pages = append(pages, more)
		if string(more.NextCursor) == cursor {
			break
		}
		cursor = string(more.NextCursor)
	}
	return pages
}

// keepRuns takes in a job's history, newest page first (s.mu held).
func (s *Source) keepRuns(w wantedRuns, pages []runsResult) {
	prev := s.runs[w.id]
	ri := &runInfo{forRun: w.lastRun, status: newestStatus(pages[0]), ended: map[string]model.JobRun{}}
	if prev != nil {
		// Runs Orca no longer lists stay known while the program runs.
		maps.Copy(ri.ended, prev.ended)
	}
	for _, page := range pages {
		for _, run := range page.Runs {
			if jr, ok := jobRun(run); ok {
				ri.ended[run.key()] = jr
			}
		}
	}
	ri.trim()
	s.runs[w.id] = ri
	if finalStatus(ri.status) && (prev == nil || !prev.forRun.Equal(ri.forRun) || !finalStatus(prev.status)) && w.bot != "" {
		// The run ended: its chat's last activity is the end of the bot's
		// work.
		s.chatsNow[w.bot] = true
	}
}

// sawJobs follows a new automations list: a job that ran since the last
// list has its own chat, which worktree ps does not list, so the bot's
// chats are read again at the next chance (its "since" counts from that
// run); jobs that are gone are forgotten.
func (s *Source) sawJobs(ix *index) {
	keep := map[string]bool{}
	for _, a := range s.autos.Automations {
		id := string(a.ID)
		keep[id] = true
		lastRun := a.LastRunAt.Time
		if bot := ix.orcaID[norm(string(a.Bot.BotID))]; bot != "" {
			if prev, seen := s.jobRunSeen[id]; seen && !prev.Equal(lastRun) {
				s.chatsNow[bot] = true
			}
		}
		s.jobRunSeen[id] = lastRun
	}
	for id := range s.runs {
		if !keep[id] {
			delete(s.runs, id)
		}
	}
	for id := range s.jobRunSeen {
		if !keep[id] {
			delete(s.jobRunSeen, id)
		}
	}
}

type wantedRuns struct {
	id      string
	lastRun time.Time
	bot     string // the configured bot the job belongs to
}

// runsToRead lists the jobs of configured bots whose run history is to be
// asked for: the job ran since the last answer, or its newest run was
// still going (and the history is due by its own schedule, unless now:
// the jobs' data just changed).
func (s *Source) runsToRead(ix *index, now time.Time, asap bool) []wantedRuns {
	if s.autos == nil {
		return nil
	}
	var out []wantedRuns
	for _, a := range s.autos.Automations {
		bot := ix.orcaID[norm(string(a.Bot.BotID))]
		if bot == "" {
			continue
		}
		id := string(a.ID)
		ri := s.runs[id]
		lastRun := a.LastRunAt.Time
		stale := ri == nil || !ri.forRun.Equal(lastRun) || !finalStatus(ri.status)
		if !lastRun.IsZero() && stale && jobIDRe.MatchString(id) && (s.due("runs:"+id, now) || (asap && s.healthy("runs:"+id))) {
			out = append(out, wantedRuns{id, lastRun, bot})
		}
	}
	return out
}

// noteRunsWanted remembers since when a run history is wanted (the safety
// net's slow slots read it).
func (s *Source) noteRunsWanted(ix *index, now time.Time) {
	switch {
	case len(s.runsToRead(ix, now, false)) == 0:
		s.runsWanted = time.Time{}
	case s.runsWanted.IsZero():
		s.runsWanted = now
	}
}

// jobsFor maps the automations known so far to the configured bots.
func (s *Source) jobsFor(ix *index) map[string][]model.Job {
	out := map[string][]model.Job{}
	if s.autos == nil {
		return out
	}
	summary := map[string]string{}
	for _, it := range s.autos.Items {
		summary[string(it.AutomationID)] = string(it.UsageSummary.LastRunStatus)
	}
	for _, a := range s.autos.Automations {
		bot := ix.orcaID[norm(string(a.Bot.BotID))]
		if bot == "" {
			continue
		}
		id := string(a.ID)
		result := summary[id]
		if ri := s.runs[id]; ri != nil && ri.status != "" {
			result = ri.status
		}
		enabled := a.Enabled == nil || *a.Enabled
		sched := string(a.RRule)
		if strings.TrimSpace(sched) == "" {
			sched = string(a.Schedule)
		}
		out[bot] = append(out[bot], model.Job{
			Name:       strings.TrimSpace(string(a.Name)),
			Schedule:   plainSchedule(sched),
			Enabled:    enabled,
			LastRun:    a.LastRunAt.Time,
			LastResult: plainResult(result),
			NextRun:    a.NextRunAt.Time,
		})
	}
	for _, jobs := range out {
		sort.SliceStable(jobs, func(i, j int) bool { return jobs[i].Name < jobs[j].Name })
	}
	return out
}

func newestStatus(rr runsResult) string {
	best, bestAt := "", time.Time{}
	for _, r := range rr.Runs {
		t := r.StartedAt.Time
		if t.IsZero() {
			t = r.CreatedAt.Time
		}
		if best == "" || t.After(bestAt) {
			best, bestAt = string(r.Status), t
		}
	}
	return best
}

// finalStatus reports whether a run status will not change any more.
func finalStatus(status string) bool {
	switch plainResult(status) {
	case "", "running", "queued", "pending", "scheduled", "waiting":
		return false
	}
	return true
}

// plainResult words a run status.
func plainResult(status string) string {
	st := norm(status)
	switch st {
	case "":
		return ""
	case "completed", "complete", "succeeded", "success", "ok":
		return "completed"
	case "failed", "failure", "error", "errored":
		return "failed"
	case "running", "dispatched", "launched", "started", "in_progress":
		return "running"
	case "skipped_precheck":
		return "skipped (nothing to do)"
	case "cancelled", "canceled":
		return "cancelled"
	case "timed_out", "timeout":
		return "timed out"
	}
	return strings.ReplaceAll(st, "_", " ")
}

var rruleDays = map[string]string{"MO": "1", "TU": "2", "WE": "3", "TH": "4", "FR": "5", "SA": "6", "SU": "0"}

// plainSchedule turns simple iCalendar rules (FREQ=DAILY;BYHOUR=9;...) into
// a cron expression that the collector words ("daily at 09:00"). Cron
// expressions and anything else pass through unchanged.
func plainSchedule(rule string) string {
	up := strings.ToUpper(strings.TrimSpace(rule))
	if i := strings.Index(up, "RRULE:"); i >= 0 {
		up = up[i+6:]
	}
	if !strings.HasPrefix(up, "FREQ=") {
		return rule
	}
	parts := rruleParts{}
	for _, p := range strings.Split(up, ";") {
		if k, v, ok := strings.Cut(p, "="); ok {
			parts[strings.TrimSpace(k)] = strings.TrimSpace(v)
		}
	}
	if cron, ok := parts.cron(); ok {
		return cron
	}
	return rule
}

// rruleParts are the parts of an iCalendar rule by name.
type rruleParts map[string]string

// num is a part as a number from 0 to 59, def when the rule leaves it out.
func (parts rruleParts) num(key, def string) (string, bool) {
	v := parts[key]
	if v == "" {
		return def, true
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 0 || n > 59 {
		return "", false
	}
	return strconv.Itoa(n), true
}

// cron is the rule as a cron expression, when it is simple enough for one.
func (parts rruleParts) cron() (string, bool) {
	minute, ok := parts.num("BYMINUTE", "0")
	if !ok {
		return "", false
	}
	interval := parts["INTERVAL"]
	once := interval == "" || interval == "1"
	switch parts["FREQ"] {
	case "MINUTELY":
		if once {
			return "* * * * *", true
		}
		return "*/" + interval + " * * * *", true
	case "HOURLY":
		if once {
			return minute + " * * * *", true
		}
		return minute + " */" + interval + " * * *", true
	case "DAILY", "WEEKLY":
		if once {
			return parts.byDay(minute)
		}
	}
	return "", false
}

// byDay is a daily or weekly rule, which must name its hour.
func (parts rruleParts) byDay(minute string) (string, bool) {
	hour, ok := parts.num("BYHOUR", "")
	if !ok || hour == "" {
		return "", false
	}
	dow := "*"
	if parts["FREQ"] == "WEEKLY" || parts["BYDAY"] != "" {
		var days []string
		for _, d := range strings.Split(parts["BYDAY"], ",") {
			n, ok := rruleDays[strings.TrimSpace(d)]
			if !ok {
				return "", false
			}
			days = append(days, n)
		}
		dow = strings.Join(days, ",")
	}
	return minute + " " + hour + " * * " + dow, true
}
