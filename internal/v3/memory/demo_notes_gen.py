#!/usr/bin/env python3
"""Generates demo_notes.json: invented memory notes (names are made up).

Usage: python3 demo_notes_gen.py demo_notes.json   (run it here; the output is what the demo mode serves)
"""
import hashlib, json, re, sys

# key, scope, kind, title, owner, date, confidence, status, source, quote, topic, task, superseded_by(key), review, expires, body
N = []
def n(key, scope, kind, title, owner, date, conf, source, body, quote=None, topic=None, task=None, sup=None, status="active", review=None, expires=None):
    N.append(dict(key=key, scope=scope, kind=kind, title=title, owner=owner, date=date, confidence=conf, source=source,
                  body=body.strip("\n"), quote=quote, topic=topic, task=task, sup=sup, status=status, review=review, expires=expires))

n("pol-done", "common/policy", "decision", "Every task states what done means before work starts", "orchestrator", "2026-10-02", "stated", "T-3",
"""A task file must list a falsifiable **Done means** checklist before a worker is started. Each item names the evidence that will prove it (a command, a file, a screenshot).

Why: three tasks in September were reported done with nothing to compare against, and two came back.

- Items are written in the owner's words where the owner gave them.
- Evidence goes under the item when it is met.
- A task without items stays `planned`.""",
quote="If I can't tell whether it's finished, it isn't.", topic="review", review="2027-04-02")
n("pol-family", "common/policy", "decision", "A review comes from a different model family than the build", "orchestrator", "2026-10-09", "stated", "T-7",
"""Reviews of code written by one model family are done by another family. When only one family is available the badge stays **Provisional** and the receipt says `same_family: true`.

See {{exp-review-families}} for the numbers behind this rule.""",
quote="Don't let the same brain check its own homework.", topic="review", review="2027-04-09")
n("pol-urgent", "common/policy", "decision", "Urgent needs a named trigger, never a feeling", "orchestrator", "2026-10-16", "estimated", "T-11",
"""A task is `urgent` only with a priority reason that names the trigger: a deadline with a date, a broken release, a security finding, or an owner's direct word. "Feels important" is `important` at most. Routine hygiene says so: `routine: hygiene`.""",
quote="Urgent is when something breaks if we wait.", topic="priority")
n("pol-budget-old", "common/policy", "decision", "Weekly budget alerts at 80 and 100 percent", "orchestrator", "2026-10-20", "estimated", "T-14",
"""The owner is told when the week's tokens pass 80 % and again at 100 %. Superseded: two alerts left too little time to react.""",
quote="Warn me before it's over, not when.", topic="budget", sup="pol-budget", status="superseded")
n("pol-budget", "common/policy", "decision", "Weekly budget alerts at 50, 75, 90 and 100 percent", "orchestrator", "2026-11-14", "stated", "T-33",
"""Alerts go out at **50, 75, 90 and 100 %** of the weekly token budget, once each per week. At 100 % new routine work waits; urgent work continues and says so in its task file.

Replaces {{pol-budget-old}}. The ledger in {{led-2026-11}} shows why: the week of 9 November went from 70 % to 105 % in two days.""",
quote="Tell me at half, not when it's gone.", topic="budget", review="2027-02-14")
n("pol-merge", "common/policy", "lesson", "A worker never merges its own branch", "orchestrator", "2026-11-03", "stated", "T-21",
"""Workers push to their own branch and report. Merging is the coordinator's step, after the review badge is **Verified** or the owner accepts a **Provisional** one.

A worker that merged its own build in October took the test queue down for forty minutes ({{fail-lock}}).""", topic="review")
n("pol-provisional", "common/policy", "decision", "Routine tasks may close on a provisional review", "orchestrator", "2026-11-22", "estimated", "T-36",
"""Routine and hygiene tasks may be accepted with a **Provisional** badge, with the reason in the task's Review section. Important and urgent tasks may not.""",
quote="For housekeeping a quick look is fine.", topic="review", review="2027-01-22")

n("hb-task-format", "common/handbook", "artefact", "The task file format", "harbor", "2026-10-05", "stated", "T-2",
"""A task is one Markdown file with front matter and fixed sections.

```yaml
id: T-12
title: Build the account settings page
coordinator: North
priority: important
priority_reason: "advances outcome: settings for every user"
effort: medium
cap_tokens: 400000
after: [T-9]
```

Sections, in order: **Intent**, **Done means**, **Checks before code**, **Plan**, **Needs you**, **Waiting**, **Runs**, **Review**, **History**, **Lessons**. The Lessons are copied into memory when the task is done (see {{t12-lesson-form}}).""", topic="tasks")
n("hb-run-layout", "common/handbook", "artefact", "Run folder layout", "harbor", "2026-10-05", "stated", "T-2",
"""Every job gets a folder under `runs/<task>/<job>/`:

| File | Holds |
| --- | --- |
| `spec.md` | what the worker was asked |
| `journal.jsonl` | one line per note the worker wrote |
| `result.json` | summary, commits, checks |
| `stdout.log`, `stderr.log` | scrubbed output |

Nothing outside the folder is part of the job's result.""", topic="tasks")
n("hb-argv", "common/handbook", "lesson", "Build argument lists, never shell strings", "harbor", "2026-10-12", "stated", "T-5",
"""Every tool the monitor or a worker runs gets an argument list and a timeout. User text is one argument, validated, and never starts with `-`. This closed the only injection finding of the autumn review ({{fail-arg}}).""", topic="security")
n("hb-ui", "common/handbook", "decision", "Navigation tabs live on the left bar only", "quill", "2026-12-20", "stated", "",
"""The monitor's sections are the left bar: Agents, Memory, Usage, System, Containers, PR previews. Anything that is part of a task (workers, reviews, questions) is shown on the Agents page and in the task document, not as a tab.""",
quote="Keep the navigation on the left, and nothing else in it.", topic="ui", review="2027-06-20")
n("hb-glossary", "common/handbook", "artefact", "Glossary of the work system", "quill", "2026-10-30", "estimated", "T-17",
"""**Task**: one unit of owner-visible work. **Job**: one run of a worker for a task (build, review, fix, test, research). **Lane**: a coordinator's row on the pipeline. **Pass**: a short-lived permission for one sensitive action. **Receipt**: the signed record of a review.""", topic="tasks")
n("hb-retry", "common/handbook", "lesson", "A failed job is retried once, with the cause in its spec", "north", "2026-11-09", "stated", "T-24",
"""A job that dies is retried once and the second spec starts with the cause of the first death ({{fail-timeouts}}). A second death stops the task and asks for help. Retrying blind produced the three-hour loop in the report {{fail-postmortem}}.""", topic="timeouts")
n("hb-index", "common/handbook", "state", "Handbook index was rebuilt", "harbor", "2026-12-19", "measured", "J-210",
"""The handbook index was rebuilt on 2026-12-19 and lists 14 pages. Expires after the next weekly sweep.""", expires="2026-12-26", topic="tasks")

n("exp-review-families", "common/experiments", "result", "Cross-family review finds more must-fix items", "quill", "2026-10-08", "measured", "T-6",
"""Over 40 reviewed tasks, a different-family reviewer raised **2.3 must-fix findings per task** against **0.9** for same-family review.

| Reviewer | Tasks | Must-fix per task |
| --- | --- | --- |
| same family | 18 | 0.9 |
| other family | 22 | 2.3 |

Primary metric measured from the review receipts; no task was counted twice.""", topic="review")
n("exp-cache", "common/experiments", "result", "Cache reads cut fresh input by 61 percent on long reviews", "harbor", "2026-11-04", "measured", "T-22",
"""Reviews of diffs above 800 lines read the repository files from the cache on 61 % of input tokens after the second step. Fresh input per review fell from 182k to 71k tokens. The cost of cache writes was repaid by the third step.""", topic="budget")
n("exp-plan-size", "common/experiments", "result", "Shorter plans did not lower the failure rate", "north", "2026-11-11", "estimated", "T-26",
"""Cutting the Plan section from about twelve lines to five changed nothing visible: 7 of 31 tasks failed a first check with the short plan against 8 of 33 before. Not conclusive; the sample is small.""", topic="tasks")
n("exp-parallel-old", "common/experiments", "result", "Two builders in parallel are faster than three", "north", "2026-11-18", "estimated", "T-19",
"""Two parallel build jobs on one task finished in a median of 14 minutes, three in 17 (more merge friction). Superseded after the lock fix, see {{exp-parallel}}.""", topic="performance", sup="exp-parallel", status="superseded")
n("exp-parallel", "common/experiments", "result", "Three builders in parallel are faster once the lock is fixed", "north", "2026-12-08", "measured", "T-19",
"""After the stale-lock fix ({{fail-lock}}) three parallel build jobs finished in a median of **11 minutes** against 14 for two. Measured over 19 tasks.""", topic="performance")
n("exp-card", "common/experiments", "artefact", "Experiment card template", "quill", "2026-10-06", "stated", "T-4",
"""```
question:        one sentence
primary metric:  how it is measured, from which files
sample:          how many tasks, over which dates
result:          the number, with the sample size
decision:        what changes because of it
```
A card without a primary metric is not filed.""", topic="review")
n("exp-summaries", "common/experiments", "state", "Experiment running: summaries every ten steps", "harbor", "2026-12-18", "unsourced", "",
"""Workers on four tasks write a one-paragraph summary every ten steps to see whether restarts after a death cost less. Results are due on 2026-12-28.""", expires="2026-12-28", topic="timeouts")

for i, (m, tok, usd) in enumerate([("2026-08", "41.2M", "212"), ("2026-09", "58.9M", "301"), ("2026-10", "72.4M", "371"), ("2026-11", "95.8M", "492")]):
    key = "led-" + m
    day = f"{m}-28" if m != "2026-11" else "2026-11-30"
    body = f"""Monthly spend ledger for {m} (record per task, integer micro-dollars in the file; summed here).

| Bot | Tokens | Share |
| --- | --- | --- |
| North | {int(float(tok[:-1])*0.38)}M | 38 % |
| Harbor | {int(float(tok[:-1])*0.31)}M | 31 % |
| Quill | {int(float(tok[:-1])*0.22)}M | 22 % |
| Orchestrator | {int(float(tok[:-1])*0.09)}M | 9 % |

Total **{tok} tokens**, about **${usd}**."""
    if m == "2026-11":
        body += "\n\nThe week of 9 November broke the old alert rule: {{pol-budget-old}} would have warned too late."
    n(key, "common/ledger", "artefact", f"Spend ledger {m}", "orchestrator", day, "measured", "ledger", body, topic="budget")
n("led-sum", "common/ledger", "result", "Autumn spend rose 36 percent a month", "orchestrator", "2026-12-02", "estimated", "T-10",
"""From August to November monthly tokens grew from 41.2M to 95.8M (+132 %, about +36 % a month). Cache reads made up most of the growth ({{exp-cache}}), so the cost grew slower than the tokens.""", topic="budget")

n("fail-timeouts", "topics/failure-modes", "lesson", "Most worker deaths in November were timeouts, not bugs", "north", "2026-11-25", "stated", "T-26",
"""Of 23 deaths between 1 and 24 November, **14 were timeouts** on a tool call that never answered, 6 were out-of-disk, 3 were model errors. A single retry with the cause in the spec fixes the timeouts ({{hb-retry}}).""", topic="timeouts")
n("fail-disk", "topics/failure-modes", "lesson", "A full disk looks like a model error", "harbor", "2026-11-06", "stated", "T-23",
"""When the scratch folder is full the worker's model calls fail with a vague "request failed". Check free space first; the cause class is **environment**, not **model**.

```sh
df -h "$ASYS_HOME"
```""", topic="disk")
n("fail-lock", "topics/failure-modes", "lesson", "A stale lock blocks the whole test queue", "north", "2026-10-28", "stated", "T-19",
"""A worker killed while holding the queue lock left the lock file behind, and every suite waited behind it for forty minutes. Locks now carry the owner's pid and start time; a lock whose owner is gone is removed by the next waiter.""", topic="locks", task="T-19")
n("fail-arg", "topics/failure-modes", "lesson", "An option that starts with a dash is an injection", "harbor", "2026-10-13", "stated", "T-5",
"""A task title that began with `--` reached a tool as an option. Validate every user value and refuse leading dashes ({{hb-argv}}).""", topic="security")
n("fail-postmortem", "topics/failure-modes", "result", "Postmortem: the three-hour retry loop", "quill", "2026-11-12", "measured", "T-27",
"""A build job died, was retried with the same spec, died again, and was retried again for three hours (9 attempts, 1.4M tokens). Root cause: no cause in the retry spec, no cap on attempts. Fixes: {{hb-retry}} and a hard cap of two attempts.""", topic="timeouts", task="T-27")
n("fail-old-log", "topics/failure-modes", "lesson", "Read logs with tail, not the whole file", "quill", "2026-10-22", "estimated", "T-16",
"""Reading a 90 MB log into the model's context killed a worker. Superseded: the monitor now gives workers only the scrubbed tail of 200 lines, see {{fail-logs}}.""", topic="disk", sup="fail-logs", status="superseded")
n("fail-logs", "topics/failure-modes", "lesson", "Workers see 200 scrubbed log lines, never the file", "quill", "2026-11-19", "stated", "T-30",
"""The log tail given to a worker is capped at 200 lines per stream and passes the redaction step first. A worker that needs more asks for a range by line numbers.""", topic="disk", task="T-30")

n("rel-checklist", "topics/release-process", "artefact", "Release checklist", "harbor", "2026-11-02", "stated", "T-20",
"""1. All tasks of the release are `done` with a Verified badge.
2. `go build ./... && go vet ./... && go test ./...` is green on the release branch.
3. The changelog names every task id.
4. Tag, then build the packages.
5. Write the release note and ask the owner to open the page once.""", topic="release")
n("rel-freeze", "topics/release-process", "decision", "No merges in the last two hours before a release", "north", "2026-11-16", "estimated", "T-28",
"""Merges stop two hours before a release is cut; only fixes for a failed release check may enter, each with its own review.""",
quote="Nothing new while we're shipping.", topic="release", review="2027-03-16")
n("rel-rollback", "topics/release-process", "lesson", "Keep the previous package until the new one has run a day", "harbor", "2026-12-01", "stated", "T-20",
"""When release 0.9.2 failed on one machine the 0.9.1 package had been deleted. Keep the previous package for 24 hours.""", topic="release")
n("rel-notes", "topics/release-process", "state", "Release 2.4 notes are drafted", "north", "2026-12-19", "stated", "T-44",
"""The notes for 2.4 are drafted in the release task and wait for the freeze to lift.""", expires="2026-12-23", topic="release", task="T-44")

n("test-first", "topics/testing", "decision", "Write the checks before the code", "orchestrator", "2026-10-14", "stated", "T-8",
"""The task's **Checks before code** are written first, and run once to see them fail. A check that has never failed is not trusted.""",
quote="Show me it fails first.", topic="review", review="2027-04-14")
n("test-fake-tool", "topics/testing", "lesson", "Test tools with a fake executable written by the test", "harbor", "2026-10-26", "stated", "T-18",
"""Tests that run a tool write a small script to a temporary folder and assert on the exact argument list it received. They never run the real tool, so a test can never change real state.""", topic="security")
n("test-flaky", "topics/testing", "lesson", "Wait on a condition, never sleep a fixed time", "north", "2026-11-07", "stated", "T-25",
"""Four browser checks failed one run in twenty because they slept 300 ms. Replaced by waiting on the thing itself (an element, a request) with a ten second ceiling.""", topic="timeouts")
n("test-queue", "topics/testing", "result", "One full suite at a time is faster than two", "north", "2026-11-23", "measured", "T-19",
"""On the shared machine, two full suites at once took 31 minutes each against 12 minutes when queued. The queue runs one heavy suite at a time.""", topic="performance")
n("test-coverage", "topics/testing", "artefact", "Where the checks live", "quill", "2026-12-04", "estimated", "T-8",
"""Unit tests next to the code; browser checks in `test/browser/`, one file per area; the contract tests that compare the demo fixtures with the real tool's output run in the nightly sweep.""", topic="tasks")

n("onb-first-day", "topics/onboarding", "artefact", "What a new bot reads on its first day", "orchestrator", "2026-10-03", "stated", "T-3",
"""Bootstrap gives a bot its own active decisions and lessons, the open state notes and the last day of its scopes and `common/policy`. Read {{pol-done}} and {{hb-task-format}} before the first task.""", topic="tasks")
n("onb-owner-words", "topics/onboarding", "lesson", "Quote the owner, don't paraphrase", "orchestrator", "2026-11-08", "stated", "T-40",
"""The Intent section keeps the owner's words verbatim. A paraphrase in T-40 changed what "faster" meant and the work was redone.""", topic="tasks", task="T-40")

n("north-split", "agents/north", "lesson", "Split a task when its plan needs more than two builders", "north", "2026-11-13", "estimated", "T-26",
"""Tasks that needed three or more builders produced merge conflicts in 5 of 8 cases. Split them into children with one owner each.""", topic="tasks")
n("north-review-wait", "agents/north", "lesson", "Start the review as soon as the build job ends", "north", "2026-11-27", "stated", "T-32",
"""Waiting for the next sweep to start the review added a median of 9 minutes. The coordinator starts the review job when the build job reports success.""", topic="performance")
n("north-state", "agents/north", "state", "North is waiting on the payment provider", "north", "2026-12-20", "stated", "T-41",
"""The checkout work follows the owner's answer on T-41.""", expires="2026-12-24", topic="tasks", task="T-41")
n("north-decision", "agents/north", "decision", "North takes atlas-web and the settings work", "north", "2026-10-04", "stated", "T-3",
"""North's lane is the `atlas-web` project, settings and accounts. Harbor owns `ledger`.""", quote="North for the web app, Harbor for the ledger.", topic="tasks")

n("harbor-ci", "agents/harbor", "lesson", "Re-run a failed check once before blaming the code", "harbor", "2026-11-05", "stated", "T-24",
"""A third of red checks on `ledger` went green on the second run. Re-run once and note it; a second red is a real failure.""", topic="timeouts")
n("harbor-migr", "agents/harbor", "result", "Ledger migration finished with no row lost", "harbor", "2026-11-29", "measured", "T-13",
"""The migration moved 48,212 rows; counts before and after match, a sample of 500 rows was compared field by field. Duration 6 minutes 40 seconds.""", topic="release", task="T-13")
n("harbor-cap", "agents/harbor", "decision", "Large tasks get a token cap of 400k", "harbor", "2026-10-21", "estimated", "T-15",
"""Large effort tasks carry `cap_tokens: 400000`. A job that reaches the cap stops and asks for more.""", quote="Cap it, I'll raise it if needed.", topic="budget")
n("harbor-state", "agents/harbor", "state", "Harbor waits on the staging database", "harbor", "2026-12-18", "stated", "J-203",
"""The next migration dry run waits for the staging database to be refilled; wake date 2026-12-21.""", expires="2026-12-22", topic="disk")

n("quill-docs", "agents/quill", "lesson", "Docs tasks need an example the reviewer can run", "quill", "2026-11-17", "estimated", "",
"""A docs task is verified by running its example. Without a runnable example the review had nothing to check and passed pages with wrong flags.""", topic="review")
n("quill-glossary", "agents/quill", "decision", "Plain words in the owner's pages", "quill", "2026-12-10", "stated", "T-42",
"""Pages the owner reads use plain words: "waiting", not "blocked_by"; "needs you", not "escalated". Ids appear in monospace next to the plain title.""", quote="Write it so I don't need the glossary.", topic="ui", review="2027-03-10")
n("quill-state", "agents/quill", "state", "Quill is rewriting the setup guide", "quill", "2026-12-17", "unsourced", "",
"""The setup guide is half rewritten; screenshots wait for the new look.""", expires="2026-12-31", topic="ui")

n("orch-sweep", "agents/orchestrator", "lesson", "The hourly sweep should do one thing per task", "orchestrator", "2026-11-20", "stated", "",
"""When the sweep tried to review, retry and notify in one pass a crash lost all three. One action per task per sweep; the next sweep continues.""", topic="timeouts")
n("orch-missions", "agents/orchestrator", "decision", "A mission is split by project, not by skill", "orchestrator", "2026-10-10", "estimated", "T-9",
"""A mission that touches two projects becomes two tasks, one per coordinator, joined by `after` when the order matters.""", quote="One person per project, not one per trade.", topic="tasks")

n("t12-lesson-form", "topics/settings-ui", "lesson", "T-12: a settings form needs its empty state first", "north", "2026-12-12", "stated", "T-12",
"""Building the empty state first showed that the save button had no disabled state. Cheap to fix at that point. As the task file's Lessons section asks ({{hb-task-format}}).""", topic="tasks", task="T-12")
n("t12-result", "topics/settings-ui", "result", "T-12: settings page, first build", "north", "2026-12-14", "measured", "T-12",
"""First build merged to the task branch: 3 commits, 41 files changed, all 6 checks green. The page works with either payment provider.""", task="T-12")
n("t12-state", "topics/settings-ui", "state", "T-12: the provider shown in settings is not chosen", "north", "2026-12-20", "stated", "T-12",
"""The settings page names no provider until the owner's answer on T-41.""", expires="2026-12-25", task="T-12")
n("t27-lesson", "topics/failure-modes", "lesson", "T-27: cap attempts, not only tokens", "quill", "2026-11-12", "stated", "T-27",
"""The retry loop stayed under the token cap per job but ran nine times. A cap on attempts is separate from the cap on tokens ({{fail-postmortem}}).""", topic="timeouts", task="T-27")
n("t27-result", "topics/failure-modes", "result", "T-27: attempts are capped at two", "quill", "2026-11-14", "measured", "T-27",
"""The coordinator refuses a third attempt and asks the owner. Verified with a fake worker that always dies.""", task="T-27")
n("t31-lesson", "topics/release-process", "lesson", "T-13: compare counts and a sample after a migration", "harbor", "2026-11-29", "stated", "T-13",
"""Counts alone would have missed a swapped column. The sample comparison caught it in the dry run.""", topic="release", task="T-13")
n("t31-artefact", "topics/release-process", "artefact", "T-13: migration runbook", "harbor", "2026-11-26", "stated", "T-13",
"""1. Snapshot. 2. Dry run on a copy. 3. Compare counts. 4. Compare 500 random rows. 5. Switch. 6. Keep the snapshot for a week.""", topic="release", task="T-13")
n("t9-lesson", "topics/task-planning", "lesson", "T-9: write the dependency in `after`, not in prose", "orchestrator", "2026-10-30", "stated", "T-9",
"""T-12 started before T-9 finished because the dependency was only in the Intent text. Use `after: [T-9]` so the pipeline waits ({{orch-missions}}).""", topic="tasks", task="T-9")
n("t9-result", "topics/task-planning", "result", "T-9: accounts split into two tasks", "orchestrator", "2026-10-28", "measured", "T-9",
"""The account mission became T-12 (North) and T-13 (Harbor), joined by `after`.""", task="T-9")

n("pol-budget-first", "common/policy", "decision", "Weekly budget alert at 100 percent only", "orchestrator", "2026-09-30", "stated", "T-1",
"""The first rule: one alert when the week's tokens reach 100 %. Superseded the first time the week ended over budget with no warning ({{pol-budget-old}}).""",
quote="I want a warning before the end.", topic="budget", sup="pol-budget-old", status="superseded")
n("rel-staging", "topics/release-process", "state", "Release 0.9.2 staging check is running", "harbor", "2026-12-02", "stated", "J-205",
"""The staging check for 0.9.2 runs until the end of the day.""", expires="2026-12-03", status="expired", topic="release")
n("t10-result", "topics/budget", "result", "T-10: spend report matches the ledger", "orchestrator", "2026-12-02", "measured", "T-10",
"""The new usage report and the monthly ledger agree to the token for August to November ({{led-sum}}).""", task="T-10", topic="budget")
n("t10-lesson", "topics/budget", "lesson", "T-10: compare two sources before trusting either", "orchestrator", "2026-12-03", "stated", "T-10",
"""Two independent sums (the transcripts and the ledger) disagreed by 0.4 % until one read a day boundary in UTC and the other in local time.""", task="T-10", topic="budget")


EXTRA = {'pol-urgent': '\n\nHow to apply: when a coordinator is unsure, it writes the trigger it can name. If it cannot name one, the task is `important`. The Orchestrator checks the reason when the task is created and again when it moves to `active`; a task whose trigger has passed drops back one level.', 'pol-family': '\n\nHow to apply: the coordinator chooses the review model when it starts the review job. The receipt records `builder_family`, `reviewer_family` and `same_family`; the task document shows the badge and, for a provisional one, why.', 'pol-merge': "\n\nHow to apply: the worker's last act is a result with the branch name and the checks it ran. If the owner has asked for a merge, the coordinator does it as its own step and writes the commit in the task's History.", 'pol-provisional': '\n\nHow to apply: a provisional close is a normal state, not a failure. The task file\'s Review section says what was not checked (for example "no second family available") so that a later sweep can upgrade the badge when a reviewer is free.', 'hb-argv': '\n\nHow to apply: when you add a tool, write its argument list as a fixed slice with the checked values in their own slots. A test with a fake executable asserts the exact list ({{test-fake-tool}}).', 'hb-glossary': "\n\nMore terms: **Lane** is one coordinator's row on the pipeline; **Badge** is the review result on a task (Verified, Stale, Fix needed, Provisional); **Cause class** says whether a death came from the environment, the model or a tool.", 'exp-cache': "\n\nWhat we changed because of it: reviews now read the repository through the cache from their first step, and the workers' prompts keep the repository listing at the top so that it is cached.", 'exp-plan-size': '\n\nDecision: leave the plan length to the coordinator. A five-line plan is fine for small tasks; large tasks keep the longer form because their children are cut from it.', 'exp-parallel': '\n\nCaveat: the tasks measured were all in `atlas-web`, where builds do not share generated files. Re-measure on `ledger` before copying the setting.', 'exp-card': '\n\nFiled cards live in this namespace; running ones are `state` notes with a due date, finished ones become `result` notes and the state note expires.', 'led-sum': '\n\nWhat it means for the budget: at the November rate the weekly budget lasts about six days of normal work, which is why the alerts moved to 50 / 75 / 90 / 100 percent.', 'fail-disk': '\n\nWhat to do: free the scratch folder (runs older than 14 days are safe to remove after their task is done), then retry once. Record the cause as `environment` so that the death is not counted against the model.', 'fail-lock': "\n\nThe fix is in the queue tool: the lock file holds the owner's pid and start time, and a waiter removes a lock whose owner is gone. See the task for the test that kills a holder on purpose.", 'fail-arg': '\n\nThe same rule applies to search text typed by the owner: the Memory page refuses a query that starts with a dash, because the tool would read it as an option.', 'fail-postmortem': '\n\nTimeline: first death at 09:12, retried at 09:14 with the same spec, died again, and so on until the owner noticed at 12:20. Lesson for the next postmortem: put the number of attempts at the top of the task file.', 'rel-checklist': "\n\nNote: step 5 is the owner's page check. It takes a minute and found two layout problems in autumn that no test saw.", 'rel-freeze': "\n\nExceptions are written in the release task with the reviewer's badge. In November there was one exception (a failed packaging check).", 'rel-rollback': '\n\nThe packages are small. Keeping three versions costs less than one failed release, so the sweep deletes versions older than the third.', 'test-first': "\n\nA failing run is saved in the task's journal as evidence. The review reads it to see that the check could fail.", 'test-fake-tool': '\n\nExample: a test writes `#!/bin/sh` and `printf \'%s|\' "$@" > args` to a temporary folder, runs the code against it, and compares the recorded arguments with the expected list.', 'test-flaky': '\n\nCeiling: ten seconds for anything the page does, one minute for a build. A wait that times out prints what it was waiting for.', 'onb-first-day': "\n\nAfter that: read your own scope's lessons, then `common/handbook`. Do not read other bots' `agents/` folders unless a task names them.", 'north-split': '\n\nTest for splitting: if two children could not run at the same time without touching the same files, they are not two children; keep them in one task with one builder.', 'north-review-wait': '\n\nMeasured over the last 40 tasks: median wait before a review dropped from 9 minutes to under one.', 'harbor-ci': '\n\nThe note in the task\'s journal says "green on re-run" so that a trend of flaky checks shows up in the weekly sweep.', 'harbor-migr': '\n\nThe runbook used is {{t31-artefact}}. The snapshot was kept for a week and then removed.', 'quill-docs': '\n\nExample of a runnable example: a shell block that the review copies into a temporary folder and runs. If it fails, the page is not Verified.', 'orch-sweep': '\n\nConsequence: a task may need two or three sweeps to move from build to done. That is fine; the pipeline shows the step it is on.', 'orch-missions': "\n\nWhy: one coordinator per project keeps its lessons in one place (`agents/<name>`), and the mission's parent task shows both children on the pipeline.", 't12-result': '\n\nFiles of note: the settings form, the empty state, the save handler and the new route.', 't27-result': '\n\nThe fake worker is in the test folder and exits with code 1 on every start; the coordinator\'s log shows "attempt 3 refused".', 'hb-retry': '\n\nWhat goes into the retry spec: the first spec, the cause line from the death, and the last journal note. Nothing else.'}
for x in N:
    if x['key'] in EXTRA: x['body'] += EXTRA[x['key']]

def hexid(key):
    return hashlib.sha1(key.encode()).hexdigest()[:4]
def slug(t):
    t=re.sub(r"[^a-z0-9]+","-",t.lower()).strip("-")
    return t[:40].strip("-")
ids={}
for x in N:
    ids[x["key"]] = x["date"].replace("-","") + "-" + slug(x["title"]) + "-" + hexid(x["key"])
seen=set()
for k,v in ids.items():
    assert v not in seen, v
    seen.add(v)
def sub(t):
    return re.sub(r"\{\{([a-z0-9-]+)\}\}", lambda m: ids[m.group(1)], t)
out=[]
for x in N:
    out.append(dict(id=ids[x["key"]], title=x["title"], kind=x["kind"], scope=x["scope"], namespace=x["scope"], owner=x["owner"], date=x["date"],
        source=x["source"], quote=x["quote"], confidence=x["confidence"], status=x["status"],
        superseded_by=ids[x["sup"]] if x["sup"] else None, review_date=x["review"], expires=x["expires"],
        task=x["task"], topic=x["topic"], body=sub(x["body"])))
for x in out:
    assert len(x["body"])<=4000 and len(x["title"])<=120
    if x["kind"]=="decision": assert x["quote"], x["id"]
json.dump(out, open(sys.argv[1],"w"), indent=1, ensure_ascii=False)
open(sys.argv[1],"a").write("\n")
print(len(out), "notes")
from collections import Counter
print(Counter(x["kind"] for x in out)); print(sorted(Counter(x["namespace"] for x in out).items()))
