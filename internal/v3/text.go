package v3

import (
	"fmt"
	"slices"
	"strings"
	"time"
)

// Task show and worker show for the demo: the task file's Markdown, the
// history, the review receipt, and a job's spec, journal, result and logs.

func (d *demoData) ts(t time.Time) string { return iso(t).(string) }

// historyEntry is one change of a task.
type historyEntry struct {
	at     time.Time
	actor  string
	change string
}

// historyJSON lists what happened to the task, oldest first; changes of one
// moment keep the order they are added in here.
func (lt *laidTask) historyJSON(d *demoData) []any {
	hs := lt.opening()
	hs = append(hs, lt.jobChanges()...)
	hs = append(hs, lt.stateChanges(d.now)...)
	slices.SortStableFunc(hs, func(a, b historyEntry) int { return a.at.Compare(b.at) })
	out := []any{}
	for _, e := range hs {
		out = append(out, obj{"ts": d.ts(e.at), "actor": e.actor, "change": e.change})
	}
	return out
}

// opening is the task's way from being written down to its first job.
func (lt *laidTask) opening() []historyEntry {
	lead := lt.lane
	hs := []historyEntry{{lt.since.Add(-6 * time.Minute), "owner", "created, state planned"}}
	if lt.parent != "" {
		hs = append(hs, historyEntry{lt.since.Add(-5 * time.Minute), "Orchestrator", "split off from " + lt.parent})
	}
	hs = append(hs, historyEntry{lt.since.Add(-4 * time.Minute), lead, "priority " + lt.prio + ": " + lt.reason})
	var firstStart time.Time
	for _, p := range lt.steps {
		if p.hasStart && (firstStart.IsZero() || p.started.Before(firstStart)) {
			firstStart = p.started
		}
	}
	if !firstStart.IsZero() {
		hs = append(hs, historyEntry{firstStart.Add(-30 * time.Second), lead, "state planned to active"})
	}
	return hs
}

// jobChanges are the ends of jobs worth a line: deaths, failures and reviews.
func (lt *laidTask) jobChanges() []historyEntry {
	var hs []historyEntry
	for _, p := range lt.steps {
		if p.status == "died" || p.status == "failed" {
			hs = append(hs, historyEntry{p.ended, "agent-sys", fmt.Sprintf("job %s %s: %s", p.job, p.status, p.cause)})
		}
		if p.kind == "review" && p.status == "succeeded" {
			hs = append(hs, historyEntry{p.ended, "agent-sys", "review by job " + p.job + " finished"})
		}
	}
	return hs
}

// stateChanges are the changes that brought the task to where it stands.
func (lt *laidTask) stateChanges(now time.Time) []historyEntry {
	var hs []historyEntry
	lead := lt.lane
	if n := lt.needs; n != nil && (lt.state == "needs_owner" || lt.answeredNow) {
		at := now.Add(-time.Duration(n.ago) * time.Second)
		hs = append(hs, historyEntry{at, lead, "asked the owner (" + n.reason + "): " + n.question})
		if lt.answeredNow {
			hs = append(hs, historyEntry{now.Add(-5 * time.Second), "owner", "answered in the demo; state needs_owner to active"})
		}
	}
	if w := lt.wait; w != nil && lt.state == "waiting" {
		hs = append(hs, historyEntry{now.Add(-time.Duration(w.ago) * time.Second), lead, "state active to waiting (" + w.kind + ")"})
	}
	if lt.stalled {
		hs = append(hs, historyEntry{now.Add(-10 * time.Minute), "agent-sys", "marked stalled: " + lt.stalledWhy})
	}
	if lt.state == "done" {
		hs = append(hs, historyEntry{lt.doneAt, lead, "state active to done"})
	}
	if lt.state == "cancelled" {
		hs = append(hs, historyEntry{lt.doneAt, "owner", "cancelled: " + lt.cancelWhy})
	}
	return hs
}

func (lt *laidTask) receiptJSON(d *demoData) any {
	if lt.badge == "" || lt.badge == "NONE" {
		return nil
	}
	var at time.Time
	var model string
	for _, p := range lt.steps {
		if p.kind == "review" && p.hasEnd {
			at, model = p.ended, p.model
		}
	}
	if at.IsZero() {
		at = d.now.Add(-30 * time.Minute)
	}
	fam, bfam := lt.reviewFam, lt.builderFam
	if fam == "" {
		fam = "openai"
	}
	if bfam == "" {
		bfam = "anthropic"
	}
	if model == "" {
		model = "gpt-large"
	}
	verdict := lt.verdict
	if verdict == "" {
		verdict = "APPROVE"
	}
	counts := obj{"blocking": 0, "major": 0, "minor": 1}
	if verdict == "FIX_NEEDED" {
		counts = obj{"blocking": 1, "major": 2, "minor": 3}
	}
	o := obj{"badge": lt.badge, "verdict": verdict, "reviewer_family": fam, "builder_family": bfam, "reviewer_model": model,
		"counts": counts, "created_at": d.ts(at), "same_family": fam == bfam}
	if lt.note != "" {
		o["note"] = lt.note
	}
	return o
}

func (lt *laidTask) doneMeansJSON() []any {
	out := []any{}
	for i, x := range lt.dm {
		var ev any
		if x.met {
			ev = x.ev
		}
		out = append(out, obj{"n": i + 1, "text": x.text, "met": x.met, "evidence": ev})
	}
	return out
}

func (d *demoData) taskShow(lt *laidTask) obj {
	o := lt.taskJSON(d.now)
	o["schema"] = 1
	o["generated_at"] = d.ts(d.now)
	o["owner_words"] = lt.owner
	if lt.delivered != "" {
		o["delivered"] = lt.delivered
	}
	o["done_means"] = lt.doneMeansJSON()
	o["checks"] = append([]string{}, lt.checks...)
	o["plan"] = strings.Join(lt.plan, "\n")
	o["history"] = lt.historyJSON(d)
	o["review_receipt"] = lt.receiptJSON(d)
	o["md"] = d.taskMD(lt)
	o["md_path"] = fmt.Sprintf("tasks/%s/%s.md", strings.ToLower(lt.lane), lt.id)
	return o
}

func yesno(b bool) string {
	if b {
		return "true"
	}
	return "false"
}

func linkTask(id string) string { return fmt.Sprintf("[%s](#/agents/task/%s)", id, id) }
func linkJob(id string) string  { return fmt.Sprintf("[%s](#/agents/job/%s)", id, id) }

// taskDoc writes a task's Markdown file, a method per section. From Needs you
// to the history the sections are written as the agent system's task files
// write them: a page leaves out what its cards show whole.
type taskDoc struct {
	strings.Builder
	d  *demoData
	lt *laidTask
}

func (b *taskDoc) printf(f string, a ...any) { fmt.Fprintf(&b.Builder, f, a...) }

func (d *demoData) taskMD(lt *laidTask) string {
	b := &taskDoc{d: d, lt: lt}
	b.frontMatter()
	b.brief()
	b.links()
	b.needsOwner()
	b.waiting()
	b.runs()
	b.review()
	b.history()
	return b.String()
}

func (b *taskDoc) frontMatter() {
	d, lt := b.d, b.lt
	after := "[]"
	if len(lt.after) > 0 {
		after = "[" + strings.Join(lt.after, ", ") + "]"
	}
	parent := "null"
	if lt.parent != "" {
		parent = lt.parent
	}
	kind := "task"
	if lt.mission {
		kind = "mission"
	}
	var started, done string = "null", "null"
	for _, p := range lt.steps {
		if p.hasStart && (started == "null" || d.ts(p.started) < started) {
			started = d.ts(p.started)
		}
	}
	if !lt.doneAt.IsZero() {
		done = d.ts(lt.doneAt)
	}
	b.printf("---\nid: %s\ntitle: %s\ncoordinator: %s\nproject: %s\nkind: %s\nstate: %s\npriority: %s\npriority_reason: %s\neffort: %s\ncap_tokens: %d\ncode_red: %s\nparent: %s\nafter: %s\ncreated: %s\nupdated: %s\nstarted: %s\ndone: %s\n---\n\n",
		lt.id, lt.title, lt.lane, lt.project, kind, lt.state, lt.prio, lt.reason, lt.effort, lt.cap, yesno(lt.codeRed), parent, after,
		d.ts(lt.since.Add(-6*time.Minute)), d.ts(d.now.Add(-time.Duration(lt.idleOrZero())*time.Second)), started, done)
}

// brief is what was asked: intent, done means, checks and plan.
func (b *taskDoc) brief() {
	lt := b.lt
	b.printf("# %s %s\n\n", lt.id, lt.title)
	b.printf("## Intent\n\n> %s\n\n", strings.ReplaceAll(lt.owner, "\n", "\n> "))
	b.printf("## Done means\n\n")
	for _, x := range lt.dm {
		if x.met {
			b.printf("- [x] %s\n  evidence: %s\n", x.text, x.ev)
		} else {
			b.printf("- [ ] %s\n", x.text)
		}
	}
	b.printf("\n## Checks before code\n\n```sh\n%s\n```\n\n", strings.Join(lt.checks, "\n"))
	b.printf("## Plan\n\n")
	for i, p := range lt.plan {
		b.printf("%d. %s\n", i+1, p)
	}
}

// links names the tasks this one starts after and the mission it belongs to.
func (b *taskDoc) links() {
	lt := b.lt
	if len(lt.after) > 0 || lt.parent != "" {
		b.printf("\n")
		if len(lt.after) > 0 {
			var ls []string
			for _, a := range lt.after {
				ls = append(ls, linkTask(a))
			}
			b.printf("Starts after %s. ", strings.Join(ls, ", "))
		}
		if lt.parent != "" {
			b.printf("Part of the mission %s. ", linkTask(lt.parent))
		}
		b.printf("How tasks are written: [the work-item format](https://example.com/handbook/work-items).\n")
	}
	b.printf("\n")
}

func (b *taskDoc) needsOwner() {
	n := b.lt.needs
	if n == nil || b.lt.state != "needs_owner" {
		return
	}
	b.printf("## Needs you\n> %s\n", n.question)
	why := fmt.Sprintf("(you said: %q)", n.quote)
	switch n.reason {
	case "unspecified":
		why = fmt.Sprintf("(not covered: %s)", n.about)
	case "owner-yes":
		why = fmt.Sprintf("(your yes for: %s)", n.about)
	}
	b.printf("- why you are asked: %s %s\n", n.reason, why)
	for _, o := range n.options {
		b.printf("- option: %s\n", o)
	}
	b.printf("- recommendation: %s\n\n", n.recommendation)
}

func (b *taskDoc) waiting() {
	x := b.lt.wait
	if x == nil || b.lt.state != "waiting" {
		return
	}
	m := b.lt.waitingJSON(b.d.now).(obj)
	b.printf("## Waiting\n- %s: %s\n- wakes on: %s\n- since: %s\n\n", x.kind, x.detail, m["wake"], m["since"])
}

func (b *taskDoc) runs() {
	if len(b.lt.steps) == 0 {
		return
	}
	b.printf("## Runs\n")
	for _, p := range b.lt.steps {
		model := p.model
		if model == "" {
			model = "-"
		}
		b.printf("- %s %s %s/%s %s", p.job, p.kind, p.agent, model, p.status)
		if p.hasStart {
			b.printf(" %s", b.d.ts(p.started))
		}
		note := p.note
		if p.cause != "" {
			note = p.cause
		}
		if note != "" {
			b.printf(": %s", note)
		}
		b.printf("\n")
	}
	b.printf("\n")
}

func (b *taskDoc) review() {
	lt := b.lt
	if lt.badge != "" && lt.badge != "NONE" {
		r := lt.receiptJSON(b.d).(obj)
		b.printf("## Review\n- badge: %s\n- %s: %v by %v/%v at %v\n", lt.badge, lt.review, r["verdict"], r["reviewer_family"], r["reviewer_model"], r["created_at"])
		if lt.note != "" {
			b.printf("- %s\n", lt.note)
		}
		b.printf("\n")
	} else if lt.noReview != "" {
		b.printf("## Review\n- No review: %s.\n\n", lt.noReview)
	}
}

// history ends the file, with the lessons after it.
func (b *taskDoc) history() {
	b.printf("## History\n\n")
	for _, e := range b.lt.historyJSON(b.d) {
		m := e.(obj)
		b.printf("- %s %s: %s\n", m["ts"], m["actor"], m["change"])
	}
	if len(b.lt.lessons) > 0 {
		b.printf("\n## Lessons\n\n")
		for _, l := range b.lt.lessons {
			b.printf("- %s\n", l)
		}
	}
}

func (lt *laidTask) idleOrZero() int {
	if lt.idle > 0 {
		return lt.idle
	}
	return 0
}

var journalNotes = map[string][]string{
	"research": {"read the task file and its done-means", "listed the files the change touches", "searched the handbook for the earlier decision", "compared two approaches and their cost", "wrote the findings to the task's notes", "checked the findings against the code", "summary ready"},
	"build":    {"read the task and the checks written before code", "created the branch", "wrote the first failing test", "implemented the change", "ran the unit tests", "fixed a lint error", "ran the full checks", "committed the work", "wrote the result"},
	"review":   {"read the task and the diff", "checked each done-means line against the diff", "ran the checks on a clean copy", "looked for missing tests", "wrote the verdict", "filed the findings"},
	"fix":      {"read the review findings", "reproduced the first finding", "changed the code", "added a test for the finding", "ran the checks again", "committed the fix"},
	"test":     {"started the test suite", "unit tests running", "integration tests running", "collected the report"},
	"plan":     {"read the owner's words", "split the work into parts", "chose coordinators for the parts", "wrote the child tasks"},
	"docs":     {"read the change", "drafted the page", "checked every command in the page", "committed the page"},
	"deploy":   {"read the runbook", "checked the target is healthy", "applied the change to the first node", "watched the dashboard", "applied the change to the rest"},
}

func (d *demoData) jobShow(p *placed, lt *laidTask) obj {
	var cause, class any
	if p.cause != "" {
		cause, class = p.cause, p.class
	}
	var parentJob any
	if p.parentJob != "" {
		parentJob = p.parentJob
	}
	var branch any
	if p.kind == "build" || p.kind == "fix" || p.kind == "docs" {
		branch = p.branchSlug
	}
	o := obj{
		"schema": 1, "generated_at": d.ts(d.now),
		"job": p.job, "task": p.taskID, "kind": p.kind, "agent": p.agent, "model": p.model, "status": p.status,
		"started": iso(p.started), "ended": iso(p.ended), "duration_s": p.durS,
		"cause": cause, "cause_class": class, "last_note": p.note,
		"attempt": p.attempt, "parent_job": parentJob, "branch": branch,
		"title": lt.title, "coordinator": lt.lane,
		"spec_md":  d.jobSpec(p, lt),
		"journal":  d.journal(p),
		"result":   d.jobResult(p, lt),
		"log_tail": d.logTail(p, lt),
	}
	if p.status == "running" {
		o["beat_age_s"] = p.beat
	}
	return o
}

func (d *demoData) jobSpec(p *placed, lt *laidTask) string {
	goal := map[string]string{
		"research": "Find out what is needed and write down what you found; change no code.",
		"build":    "Build the change the task describes on its own branch, test first.",
		"review":   "Read the change as a stranger and decide whether each done-means line is met.",
		"fix":      "Fix what the review found, nothing more.",
		"test":     "Run the full checks of the task and report the result.",
		"plan":     "Split the owner's words into tasks for the coordinators.",
		"docs":     "Write the documentation the task asks for.",
		"deploy":   "Apply the change following the runbook and watch it.",
	}[p.kind]
	var b strings.Builder
	fmt.Fprintf(&b, "# %s · %s\n\nTask: %s: %s\n\nAgent: `%s`", p.job, p.kind, linkTask(lt.id), lt.title, p.agent)
	if p.model != "" {
		fmt.Fprintf(&b, ", model `%s`", p.model)
	}
	fmt.Fprintf(&b, ", attempt %d\n\n## Goal\n\n%s\n\n## Inputs\n\n- the task file %s\n", p.attempt, goal, linkTask(lt.id))
	if p.parentJob != "" {
		fmt.Fprintf(&b, "- the notes of the earlier attempt %s\n", linkJob(p.parentJob))
	}
	if p.kind == "build" || p.kind == "fix" || p.kind == "docs" {
		fmt.Fprintf(&b, "- the branch `%s`\n", p.branchSlug)
	}
	b.WriteString("\n## Constraints\n\n- change only what the task needs\n- never touch secrets; ask the vault through the orchestrator\n- write a result before you stop\n\n## Done when\n\n")
	for _, x := range lt.dm {
		fmt.Fprintf(&b, "- %s\n", x.text)
	}
	return b.String()
}

func (d *demoData) journal(p *placed) []any {
	notes := journalNotes[p.kind]
	if len(notes) == 0 {
		notes = journalNotes["build"]
	}
	if !p.hasStart {
		return []any{}
	}
	end := d.now
	if p.hasEnd {
		end = p.ended
	}
	n := len(notes)
	switch p.status {
	case "died", "failed":
		n = max(2, n*2/3)
	case "running":
		n = max(2, n*3/5)
	}
	out := []any{}
	total := end.Sub(p.started)
	for i := 0; i < n; i++ {
		at := p.started.Add(total * time.Duration(i) / time.Duration(n))
		note := notes[i]
		if i == n-1 && p.note != "" {
			note = p.note
		}
		out = append(out, obj{"ts": d.ts(at), "note": note})
	}
	if p.cause != "" {
		out = append(out, obj{"ts": d.ts(end), "note": p.status + ": " + p.cause})
	}
	return out
}

func (d *demoData) jobResult(p *placed, lt *laidTask) any {
	switch p.status {
	case "succeeded", "failed":
	default:
		return nil
	}
	sha := fmt.Sprintf("%07x", hashN(p.job+"sha")&0xfffffff)
	res := obj{"summary": p.note, "commits": []any{}, "checks": []any{}}
	switch p.kind {
	case "build", "fix", "docs":
		res["commits"] = []any{obj{"sha": sha, "subject": strings.ToUpper(lt.title[:1]) + lt.title[1:]}}
		if p.kind == "fix" {
			res["commits"] = []any{obj{"sha": sha, "subject": "Fix the review findings: " + lt.title}}
		}
	}
	checks := []any{}
	switch p.kind {
	case "build", "fix", "test":
		st := "passed"
		if p.status == "failed" {
			st = "failed"
		}
		checks = []any{obj{"cmd": "make test", "status": st, "seconds": 20 + hashN(p.job)%90}, obj{"cmd": "make lint", "status": "passed", "seconds": 8}}
	case "review":
		checks = []any{obj{"cmd": "make test (clean copy)", "status": "passed", "seconds": 41}}
	}
	res["checks"] = checks
	if p.status == "failed" {
		res["summary"] = p.cause
	}
	if p.report != "" {
		res["report"] = p.report
	}
	return res
}

var logLines = map[string][]string{
	"build":    {"$ git switch -c %BRANCH%", "Switched to a new branch '%BRANCH%'", "$ make test", "=== RUN   TestSettingsLoad", "--- PASS: TestSettingsLoad (0.01s)", "=== RUN   TestSettingsSave", "--- PASS: TestSettingsSave (0.03s)", "=== RUN   TestRetryBackoff", "--- PASS: TestRetryBackoff (0.42s)", "PASS", "ok  \texample/app/settings\t0.612s", "$ make lint", "lint: 0 issues", "$ git add -A && git commit -m \"wip\"", "[%BRANCH% 3fa91c2] wip", " 4 files changed, 118 insertions(+), 9 deletions(-)"},
	"fix":      {"$ git switch %BRANCH%", "Already on '%BRANCH%'", "reproducing finding 1 from the review", "--- FAIL: TestEdgeCase (0.00s)", "    edge_test.go:41: got 0, want 1", "patching handler.go", "$ make test", "--- PASS: TestEdgeCase (0.00s)", "PASS", "ok  \texample/app\t0.388s", "$ git commit -am \"Fix the review finding\"", " 2 files changed, 17 insertions(+), 3 deletions(-)"},
	"research": {"reading docs/handbook/overview.md", "reading src/export/job.go", "grep -rn \"retry\" src | wc -l", "27", "reading memory note: Retries need a ceiling", "comparing: fixed delay vs exponential back-off", "exponential back-off with a ceiling of 5 min fits the limits", "writing notes/findings.md (1.8 KB)"},
	"review":   {"$ git diff main...%BRANCH% --stat", " 6 files changed, 204 insertions(+), 31 deletions(-)", "checking done-means 1: met, test added", "checking done-means 2: met, command output attached", "checking done-means 3: reading the diff for the new setting", "$ make test", "ok  \texample/app\t0.9s", "no blocking findings", "writing the review verdict"},
	"test":     {"$ make test-all", "unit: 412 passed, 0 failed", "integration: 38 passed, 0 failed", "e2e: starting browser", "e2e: login flow ok", "e2e: settings flow ok", "e2e: 12 passed, 0 failed", "report written to reports/test.json"},
	"plan":     {"reading the owner's words", "splitting into 4 parts", "part 1 -> North (atlas-web)", "part 2 -> Harbor (ledger)", "part 3 -> Quill (mobile-app)", "part 4 -> Ember (infra-kit)", "writing 4 task files"},
	"docs":     {"reading the change", "drafting docs/guide.md", "running every command of the page", "all commands ran", "$ git commit -m \"Document the change\""},
	"deploy":   {"$ ./runbook check-health", "node-1 ok", "node-2 ok", "applying to node-1", "node-1 healthy after 20s", "applying to node-2", "node-2 healthy after 22s", "done"},
}

var logFiller = []string{
	"tool call: read_file src/export/job.go (%d lines)",
	"tool call: grep -rn \"retry\" src (%d matches)",
	"tool call: edit src/export/client.go (+%d lines)",
	"model: %d tokens in the last call, no errors",
	"tool call: run make test (%d tests, exit 0)",
	"note: checked line %d of the task's done-means against the change",
	"tool call: read_file docs/handbook/overview.md (%d lines)",
}

var causeStderr = map[string]string{
	"oom":         "fatal error: runtime: out of memory\nsignal: killed",
	"token_cap":   "agent-sys: token cap reached for the task; the job was stopped",
	"timeout":     "agent-sys: no heartbeat for 20 minutes; the job was stopped",
	"tool_denied": "hook: denied `git push` (this job may not push)\nagent exited without a result",
	"killed":      "signal: killed",
	"crash":       "panic: runtime error: invalid memory address or nil pointer dereference\n[signal SIGSEGV: segmentation violation]",
	"env":         "write /var/cache/store/blob: no space left on device",
}

func (d *demoData) logTail(p *placed, lt *laidTask) obj {
	base := logLines[p.kind]
	if len(base) == 0 {
		base = logLines["build"]
	}
	if !p.hasStart {
		return obj{"stdout": "", "stderr": ""}
	}
	n := 36 + hashN(p.job)%24
	switch p.status {
	case "running":
		n = 20 + hashN(p.job)%10
	}
	end := d.now
	if p.hasEnd {
		end = p.ended
	}
	span := end.Sub(p.started)
	var out strings.Builder
	for i := 0; i < n; i++ {
		at := p.started.Add(span * time.Duration(i) / time.Duration(n))
		line := strings.ReplaceAll(base[i%len(base)], "%BRANCH%", p.branchSlug)
		if i >= len(base) {
			f := logFiller[(i+hashN(p.job))%len(logFiller)]
			line = fmt.Sprintf(f, 1+hashN(p.job+f+fmt.Sprint(i))%97)
		}
		fmt.Fprintf(&out, "%s %s\n", at.Format("15:04:05"), line)
	}
	var errs strings.Builder
	switch p.status {
	case "died", "failed":
		fmt.Fprintf(&errs, "%s %s\n", end.Format("15:04:05"), strings.ReplaceAll(causeStderr[p.class], "\n", "\n"+end.Format("15:04:05")+" "))
		if causeStderr[p.class] == "" {
			fmt.Fprintf(&errs, "%s %s\n", end.Format("15:04:05"), p.cause)
		}
	default:
		if hashN(p.job)%3 == 0 {
			fmt.Fprintf(&errs, "%s warning: retrying the request once (429)\n", p.started.Add(span/3).Format("15:04:05"))
		}
	}
	return obj{"stdout": out.String(), "stderr": errs.String()}
}
