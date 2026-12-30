# Reports endpoints of the v3 pages

Read-only `GET` endpoints served by `internal/v3/usagesys` from the `asys report`
commands. They sit behind the same Host, Origin and fetch-metadata checks as
every other read, every response carries `Cache-Control: no-store`, and every
text is redacted and cut to a length like that of the Usage and System answers.

| Endpoint | Runs |
| --- | --- |
| `GET /api/v3/reports/weeks` | `asys report weeks --json` |
| `GET /api/v3/reports/weeks/{week}` | `asys report weeks --json --week {week}` |
| `GET /api/v3/reports/failures` | `asys report failures --json` |
| `GET /api/v3/reports/checks` | `asys report checks --json` |

`{week}` is a week's key: the date of its first day as the work system counts
weeks, like `2026-03-02`. Anything that is not a date answers 400.

## The head of every answer

```json
{ "schema": 1, "mode": "live", "state": "ok", "error": "", "generated_at": "2026-03-09T10:00:00Z", "reader": "owner" }
```

`reader` is whom agent-sys says it answered: `owner`, or another word where the
monitor's commands are not run as the owner. It is `null` where the answer does
not say, and where there is no answer. `GET /api/v3/reports/checks` also has
`now`, the server's clock at the answer.

`mode` is `live`, `demo` or `off` (no `work.asys`). The answer is 200 whatever
`state` says, and the payload is `null` unless it is `ok`:

| `state` | Meaning |
| --- | --- |
| `ok` | the payload is there |
| `unavailable` | not available yet: agent-sys has no such command, or is not connected |
| `refused` | agent-sys does not answer this caller; `error` says what it said |
| `unreadable` | another schema, not JSON, cut or too big, or without what was asked |
| `unknown` | not known: no answer in time, the command failed, or nothing is saved about the week |

Inside a payload, `null` means agent-sys did not say. It is never turned into 0,
and a list that is `null` is not an empty list. All times are UTC and end in `Z`;
a time that is missing, cannot be read or has another zone is `null`, never `""`.
All days are UTC days; the server turns nothing into local days.

## `weeks`

`{ head, "weeks_not_shown": 0, "weeks": [Week] }`, the newest first. The running
week is not in it. `GET weeks/{week}` answers `{ head, "week": Week }`, whose
`usage` also has `rows` and `tasks`.

```json
{
  "week": "2026-03-02",
  "week_start": "2026-03-02T00:00:00Z",
  "week_end": "2026-03-09T00:00:00Z",
  "saved_at": "2026-03-09T00:20:00Z",
  "origin": "saved",
  "usage": {
    "metric": "input+cache_write+output",
    "week_used": 447300000,
    "weekly_tokens": 390000000,
    "budget_state": "set",
    "percent": 114.7,
    "reached_100_at": "2026-03-06T19:00:00Z",
    "alerts_sent": [50, 75, 90, 100],
    "alert_marks": [50, 75, 90, 100],
    "complete": true,
    "top_bots": [{ "name": "North", "kind": "bot", "tokens": 158000000 }],
    "other_bots_tokens": 58000000,
    "top_tasks": [{ "task": "T-40", "title": "Speed up the search index build", "tokens": 71000000 }],
    "top_jobs": [{ "job": "J-110", "task": "T-40", "tokens": 47000000 }],
    "rows": [{ "day": "2026-03-02", "name": "North", "kind": "bot",
               "input": 900000, "cache_write": 17000000, "cache_read": 150000000, "output": 6000000, "calls": 320 }],
    "tasks": [{ "task": "T-40", "done_at": "2026-03-03T15:00:00Z",
                "input": 3000000, "cache_write": 46000000, "cache_read": 500000000, "output": 22000000, "calls": 1000 }]
  },
  "failures": {
    "from": "2026-03-02T00:00:00Z",
    "to": "2026-03-09T00:00:00Z",
    "total": 15,
    "by_class": { "env": 9, "model": 3, "tool": 2, "grader": 0, "unknown": 1 },
    "by_agent": { "claude": 13, "shell": 2 },
    "by_day": [{ "day": "2026-03-04", "total": 9, "by_class": { "env": 9 } }],
    "causes": [{ "class": "env", "cause": "time budget exceeded", "count": 9, "agents": { "claude": 9 },
                 "first": "2026-03-04T08:00:00Z", "last": "2026-03-04T21:00:00Z", "jobs": ["J-100"],
                 "example": "time budget exceeded (45 min)", "repair_task": "T-47" }],
    "causes_not_shown": 0
  },
  "checks": { "days": [{ "day": "2026-03-02", "at": "2026-03-02T06:00:00Z", "flagged": 5,
                         "by_kind": { "stalled": 1, "no_criteria": 4 } }] }
}
```

- `origin` is `saved` (written when the week ended, never changed) or `records`
  (worked out later).
- `budget_state` is `set`, `none` or `unknown`. With `unknown`, `weekly_tokens`,
  `percent` and `alerts_sent` are `null`. `reached_100_at` null with `set`: not
  reached.
- `complete: false`: only what was still on disk.
- `usage`, `failures` and `checks` are `null` where nobody knows anything.
- `name` is a bot, a project, `Workers` or `Other folders` (`kind` `bot`,
  `project`, `workers`, `other`). Colour and group by it.
- Workers are the jobs' own sessions (`worker:<job>`) and the folders below `work/`
  of the work system's home (`ASYS_HOME`),
  but for a bot's own, also one reached through a link. A folder beside `work/`
  whose name begins with `work-` (like `work-old`) counts as one of them: the
  ledger's name does not tell it from `work/`. Their rows are one name a day, here and in
  `GET /api/v3/usage` (`kind` `workers`). Without a home no folder is a worker's.
- `top_bots` has one entry for each `name` and `kind`, the most tokens first:
  the saved list counts every folder by itself. The answer for a single week
  ranks it again from its `rows`, as many entries as the saved list had (10
  where it was empty), and `other_bots_tokens` is what is left of the rows,
  whatever was saved: the two add up to the week's days. Workers with too few
  tokens for the list are among the others.
- A day without a row is 0 for usage and failures. In `checks.days` a day without
  a row means the check did not run.
- One exception for usage: in a week that is not whole (`complete: false`), a day
  before the week's first record is not known, not 0; the page shows a dash and
  no bar for it. With no record at all, no day of such a week is known.

## The running week

A row has the name and the `kind` a saved week gives it, from what agent-sys says
of it (`name`, `kind`); `GET /api/v3/usage` and the weeks share these rules:

- A job's session and a folder below `work/` are Workers, as above.
- A bot's own folder, or a worktree of it, is that bot's, whatever agent-sys
  calls it.
- `bot`: the bot's folders are one row a day. A bot the monitor knows, by its
  folder's name, its id or its shown name, has its configured name, in both views.
- `project`: the project's folders are one row a day.
- `other`: all of them are one row a day, `Other folders`.
- A name that may not be shown (a secret, say) is one of `Other folders`.

The project was renamed to `Argus`. What still comes under its old name,
`agent-monitor` in any letter case, is counted and shown as `Argus`, here and in
a saved week: with the bot of that name where one is among the answer's rows or
top bots, else as the project. Only the whole name counts (`agent-monitor-2` is
another one). Folders, paths and ids keep the old name.

A row without a `kind` (an older agent-sys), or with one the pages do not know,
is read by its folder. A folder below `work/` is its bot's (`kind` `bot`) where
it is a bot's own, else Workers. A saved week files a job's row as Workers too,
and a name that may not be shown is `Other folders` (`kind` `other`) as above.
Any other such row has no `kind` in the answer: `GET /api/v3/usage` names it by
its folder (a bot's with its configured name), a saved week by the name it
saved. `GET /api/v3/usage` keeps a job's row under its `worker:` name, with no
`kind`; the page counts it with the workers.

It is not a report: `GET /api/v3/usage` bounds it in `quota.week_start` and
`quota.week_end`, times like those above. `week_end` is exclusive, the first
moment after the week. Each is `null` where agent-sys does not say it (and
`quota` is `null` where there is no budget state at all). `quota.alert_marks`
are the levels of the week's alerts in percent, as in a report's `usage`; it is
`null` where agent-sys does not say them. The page then marks 50, 75, 90 and
100 %. It also marks every level of `alerts_sent`, whether the levels are said
or not.

The page takes the two only together, with the start before the end. Otherwise it
lets the week start where the newest saved week ended, if that was less than
seven days before the answer's `generated_at` (it need not be a Monday), and
else on the last Monday, 00:00 UTC; either way the week lasts seven days. It
counts every UTC day the week touches as a whole day.

`GET /api/v3/usage` also has `jobs_today`: today's tokens of each job's session,
from `asys status --json` (`usage.today.by_bot`, the `worker:<job>` entries). Each
is `{ "job": "J-118", "input", "cache_write", "cache_read", "output", "calls" }`,
the most counted tokens first; a job that used nothing the budget counts is left
out, and the list is empty, never `null`. An empty list means no job ran only
where `errors` has neither of these:

| `errors` | Meaning |
| --- | --- |
| `status` | `asys status --json` did not answer; the text says what failed |
| `usage` | the status answered and lists `usage` as unavailable; its text |

The rest of the answer stands in both cases.

`titles` names tasks by id, `{ "T-12": "..." }`, from the same status: those each
coordinator lists (open, or done in the last day) and those that need the owner.
A ranked task that is not in it is shown by its id alone.

`jobs_week` is the running week by job, from
`asys usage report --json --by job`, run at most once a minute whatever the page
asks:

```json
{ "jobs": [{ "job": "J-31", "task": "T-12", "coordinator": "North",
             "input": 0, "cache_write": 0, "cache_read": 0, "output": 0, "calls": 0 }],
  "rest": { "input": 0, "cache_write": 0, "cache_read": 0, "output": 0, "calls": 0 } }
```

`coordinator` is that of the job's task, `task` and `coordinator` are `""` where
they may not be shown. `jobs` has the most counted tokens first, at most 5000:
past that the largest are kept. `rest` is what no job holds: the report's row
`unknown` (the coordinators' own sessions, helpers, jobs the reader may not
see), rows that cannot be shown as a job and the jobs past the limit. `jobs` and
`rest` add up to the week.

The answer waits for this report only while it has not been read since the
server started, and then one second at most. A later one leaves
`jobs_week` null with `"jobs_pending": true`, or holds the last one of the same
week, and the pages are told (`usage`) when it has come.

The week is the report's own `since` and `until`: the jobs of another week than
the one running are never given. A report that says no `since` is given when it
has just been read and is not kept. A report that fails leaves the last good one
of the running week, with `as_of` (when it was read) and `errors.jobs_week`.

`jobs_week` is also `null` in two other cases. An agent-sys without this report
leaves `errors.jobs_week` out, and the page ranks today's jobs as above. A report
that did not answer, or has no list of rows, with none kept from before, is named
in `errors.jobs_week`, and the page says why.

The page lists the jobs under their coordinators, each coordinator's row holding
what its jobs add up to, and `rest` as "Not from a job". A coordinator with more
than 41 jobs has 40 rows and one for the others. The list has no total of its
own: it may be up to a minute older than the week's card.

## When the Usage page's answer is read

As the System page's is (below): a reading that was made already is given at
once. Where it is older than a few seconds, or a watched file changed since, the
ledger is read again beside the answer, once however many ask, and the server
pushes the `usage` event if the new reading says something else. Before the
first reading, which the server begins when it starts, after the System page's,
the answer waits. Refresh reads everything again before the event. When a
watched file changes while a page has asked in the last 75 seconds, the ledger,
and the report by job where the kept one is a minute old, are read before the
event is sent, or for one second of a slower reading.

`generated_at` is that of the reading given. Where a command fails, its part is
empty (no rows, tasks, jobs of today or quota; never what an earlier reading
gave) and `errors` (and `error`, for the rows) says why. Such a reading is kept
no longer than a good one. Only the week's jobs keep their last good report, as
said above.

This page does not ask for the status where it was just read, for itself or for
the System page: it takes that document for 10 seconds, but never one that was
begun before the last change of a watched file. The System page always asks.

## `failures`

`{ head, "failures": Failures }`: the last 7 days, the shape of a week's
`failures` and also:

```json
"deaths": [{ "job": "J-118", "task": "T-43", "agent": "claude", "status": "failed",
             "cause": "agent exited without a result", "cause_class": "model", "ended_at": "2026-03-09T09:10:00Z" }],
"deaths_not_shown": 0
```

A cause class is passed on by its own text; a page shows one it does not know as
it is. `repair_task` is `null` when none was opened.

## `checks`

`{ head, "checks": Checks }`, the daily check as it stands now.

```json
{
  "reviews_seen_at": "2026-03-09T09:20:00Z",
  "total": 1,
  "by_kind": { "stalled": 1 },
  "findings": [{ "kind": "stalled", "task": "T-35", "title": "Retry rules for uploads", "coordinator": "North",
                 "project": "ledger", "since": "2026-03-09T05:00:00Z", "detail": "no running worker" }],
  "findings_not_shown": 0,
  "unknown_total": 1,
  "unknown": [{ "task": "T-29", "title": "Map tile cache", "coordinator": "Harbor", "why": "repository not readable" }],
  "days": [{ "day": "2026-03-09", "at": "2026-03-09T06:00:00Z", "flagged": 1, "by_kind": { "stalled": 1 } }]
}
```

`title`, `coordinator`, `project` and `since` can be `null`.
`findings_not_shown` is `null` when `findings` is. A kind a page does
not know is shown by its text. `unknown` is finished work whose review could not
be judged; it is no warning. `days` covers the last 14 days.

## The System page's counts

`GET /api/v3/system` has one rule for `deaths`, however fast the command is:

- Where the last answer of the failures report has a total and classes and was
  asked at most 2 minutes ago, `deaths.total`, `deaths.by_class` and
  `deaths.items` are the report's. Deaths that `asys auto status` lists, that
  are not in the report's list and that ended since its `to` (else since it was
  asked) head the items; the counts stay the report's.
- Otherwise the counts and the items are those of the deaths `asys auto status`
  lists, and `deaths.total` is `null`. An answer without counts ends the use of
  an earlier report.

| Field | Meaning |
| --- | --- |
| `deaths.total` | the report's count; `null` where the counts are of the listed deaths only |
| `deaths.capped` | the listed counts may be too low: that list is full (200) |
| `deaths.report` | the `state` of the last answer; `unknown` where none has come yet and where it was `ok` without a total or classes. `ok` with `total` `null`: the report is older than 2 minutes |

`by_class` there keeps the page's classes `env`, `model`, `tool`, `grader`; all
others are `other`.

The answer waits for the failures report only while the system or the report
has not been read since the server started, and then at most one second. It
follows the rule with the answer before. When the late answer changes what would be
shown (counts, items, `capped` or `report`), also by failing, the server pushes
the `system` event and the page reads again.

## When the System page's answer is read

A reading that was made already is given at once. Where it is older than a few
seconds, or a watched file changed since, the system is read again beside the
answer, once however many ask, and the server pushes the `system` event if the
new reading says something else. Before the first reading, which the server
begins when it starts, the answer waits. When a watched file changes while a
page has asked in the last 75 seconds, the system is read before the event is
sent, or for one second of a slower reading.

`now` is the server's clock at the answer: an age of a time in the answer is
`now` less that time. `generated_at` is that of the reading given, and says only
how old the reading is. The cadences' `age_s` and `stale`
and the passes' `expires_in_s` are as of the answer. Where a command fails, what
it gave before stays, `generated_at` is that older reading's and `error` says
why.

## The System page's status fields

`titles` names tasks and jobs by id, for the tooltips of the log's links. It is
always an object, `{}` where nothing is named: the status does not answer, or
the monitor is not connected. It holds the
tasks the status lists, as `titles` of `GET /api/v3/usage`, and by its task's
title each running or dead job that is listed. An id that is not in it has the
title the Agents page has read, where it has.

`GET /api/v3/system` takes two further fields from `asys status --json`:

- `unavailable`: `[{ "name": "memory_probe", "text": "…" }]`, what the status
  says it cannot answer for, or a check of its own that fails, by name, at most
  20. The page words the texts plainly: no backticks, no check numbers, no
  command to run.
- `memory_probe`: `{ "ok": true, "at": "2026-03-05T06:02:00Z", "failed": [] }`,
  the last run of the daily memory test, or `null` where none is on record and
  where the answer is not of this shape. `failed` holds the numbers of the
  failed checks, at most 50. The daily check's card says it as "Memory test:
  passed, 5 Mar" or "failed, 5 Mar", with the day where the page is read and the
  year when it is not this one. A run older than two days is not green: "not run
  since 5 Mar", or "failed, not run since 5 Mar". The card says nothing for
  `null`, and is there with that line alone while the checks report is being
  read or where the server has none. The list of what is unavailable then leaves
  the memory test out, so the page says it once.

## When the commands run

Only when a request asks: no change and no timer runs one. An open page asks
again on the same pushed events as the Usage page (the list of weeks) and the
System page (all of them).

- The list, the failures and the checks are reused for a few seconds, like the
  other answers.
- A saved week is asked once per run of the server. One from the records is
  asked again after a day.
- Refresh (`POST /api/refresh`) makes the next request ask at once.
- Where `asys auto status --json` does not say `"reports": 1`, each question is
  asked at most once in ten minutes.

The demo source (and the built-in examples) serves invented answers for all four.
