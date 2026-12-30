# Data sources

The monitor reads its picture from one data source, chosen in the
configuration (`"source": {"kind": ...}`):

- `demo`: invented activity for the configured bots, computed from the clock
  and a seed (`internal/source/demo`). No files, no commands.
- `orca` (the default): live data from the Orca desktop app
  (`internal/source/orca`), described here.

Both implement `source.Source` (see `ARCHITECTURE.md`). The collector calls
`Read` only while at least one browser is connected (and once for a
`/api/snapshot` request when nobody is), so nothing below runs while nobody
watches. The orca source also implements `source.Trigger`: while a page
watches, the operating system tells it when anything it reads changes
(file-change notifications of Orca's session, mail and profile databases
and of every bot's folder), the collector then asks it whether a reading
is worth taking, and it reads only what changed ("Reading on change"
below). The source has no timers of its own; its only goroutines are the
file-change watch, which exists only while a page watches, and the
commands of one reading running side by side.

## The orca source

### Commands

Only these commands are ever run, with exactly these arguments. The list is
enforced in code (`orca.Allowed`) before any process starts; anything else
is refused, and the tests prove it for commands such as `automations run`,
`orchestration send`, `bot reply` and extra flags like `--all`,
`--environment` or `--pairing-code`.

| Command | When |
|---|---|
| `orca worktree ps --json --since 2d` | the full status (essential): at the first reading and at the first reading after a pause (no page watched in between); for a change once 15 s have passed since the last full one, or while a bot works; and in a safety-net slot two slots after the last full one |
| `orca worktree ps --json --since <n>m` | the narrow status: when Orca's session database changed; `<n>` reaches past the last full reading (at least 2 minutes) and the answer is merged over the full one |
| `orca orchestration inbox --json --full --limit 10` | the newest 10 messages, when Orca's orchestration database changed; merged into the messages known |
| `orca orchestration inbox --json --full --limit 60` | the mail (essential): the newest 60 at the first reading and at the first reading after a pause, in a safety-net slot two slots after the last look, and right after a reading of the newest 10 that knew none of them (more may have come at once) |
| `orca automations list --json` | when a profile database changed (see "Reading on change"; about three times a minute), and every 2 minutes (or every fourth slot, when that is longer) in a safety-net slot |
| `orca automations runs --id <id> --json` | only when a job of a configured bot ran since the last look, or its run still goes: at once after a list read for a change found it, else in a safety-net slot |
| `orca automations runs --id <id> --cursor <token> --json` | only at the first look at a job after a start, when an answer names a further page of its run history (`nextCursor`): page after page, at most 20 (see "More history from what Orca keeps") |
| `orca bot chats --bot <name> --json` | at the start for every known bot once, in the first reading, four side by side (one that fails or is not reached in it: in the next reading, a failed one after 5 s, doubling); at once when a list or run history read for a change shows that the bot's job ran or its run ended (a run has its own chat, which `worktree ps` does not list); then in safety-net slots: each bot every hour, after each run of its scheduled job, and one round sooner (after 1 minute) when a mail handle appears that cannot be resolved (once per handle; not when the reading that found it had just read every bot's chats) |
| `orca bot list --json` | only when `worktree ps` does not list the bots, every 5 minutes |

The safety net has one slot every `source.refreshSeconds` (default 15 s;
1 to 600, applied at once on a reload): while nothing changes, at most one
command runs per slot, the most overdue of the full status, the inbox
(each due two slots after it was last read) and the slow commands (which
never come round more often than every fourth slot). So the full status
and the mail are each re-read about every two slots (three when a slow
command took one), an idle minute costs at most 60 / `refreshSeconds`
commands (four at the default), whatever is due, and a reading on a change
runs only its own command. The interval only bounds how long a change can
stay unseen when no notification tells of it; changes that are notified
are read at once whatever it is. Its cost is measured below ("CPU with a
page open").

When Orca's data files cannot be found (another platform, another Orca
version, or `source.dataDir` pointing elsewhere), every reading takes both
essential commands on a fixed 1.5-second cadence instead.

The program is started directly (never through a shell), with no standard
input, its own 8-second timeout, at most 32 MiB of output (more is an error)
and the first line of its error output (redacted) in messages. `<name>` and
`<id>` must look like a bot name or an id (no leading `-`), so they cannot
add flags.

The 2-day window of `worktree ps` covers the collector's 24-hour mail
memory, so the senders of recent mail can be found.

### Output shapes

Every `--json` answer is an envelope:

```json
{ "id": "…", "ok": true, "result": { … }, "_meta": { "runtimeId": "…" } }
```

`ok: false` (with an `error`) or output that is not JSON counts as a failed
reading. Unknown fields are ignored and missing ones are empty, so other
orca versions degrade gracefully. Times are milliseconds since 1970
(numbers) except in the inbox, which uses RFC 3339 strings.

**`worktree ps`** (`result`):

```json
{
  "worktrees": [
    {
      "worktreeId": "folder:lumen", "parentWorktreeId": null,
      "bot": "Lumen", "botHome": true, "workspaceKind": "folder-workspace",
      "status": "inactive", "lastActivityAt": 1772445000000,
      "agents": [
        {
          "paneKey": "structured-agent-session:…", "parentPaneKey": null,
          "orcaSessionId": "…", "address": "orca_session_id:…",
          "state": "done", "agentType": "example-agent",
          "stateStartedAt": 1772445000000, "updatedAt": 1772445000000,
          "prompt": "…", "lastAssistantMessage": "…",
          "toolName": null, "toolInput": null, "taskTitle": null, "displayName": null,
          "subagentObservation": "live",
          "subagents": [ { "id": "…", "state": "working", "startedAt": 1772445000000,
                           "agentType": "example-helper", "description": "…" } ],
          "children": [],
          "mainAgent": { "state": "done", "stateStartedAt": 1772445000000 },
          "activity": { "status": "done", "title": "…" }
        }
      ]
    }
  ],
  "otherBots": [ { "id": "<uuid>", "name": "Lumen", "agent": "example-agent", "paused": false,
                   "specialty": "…", "chats": { "count": 4, "home": true } } ],
  "totalCount": 9
}
```

- `bot` is the bot's name, or `null` for a workspace that belongs to no bot
  (for example the owner's own coding sessions).
- Observed agent `state` values: `working` (a turn runs) and `done`.
  Observed `subagentObservation`: `live` and `unverifiable`.
- `otherBots` lists every bot of the Orca host (all of them, not only the
  ones without a workspace in the window).
- `toolInput` is a string (for example a shell command) or `null`.
- `prompt` is what the session was asked (cut to 200 characters by orca);
  every bot's home session has the prompt "Getting set up". Only its first
  words are looked at (suggestion runs, below).
- `--since` keeps the workspaces with an agent active in the window (a
  bot's finished turn shows up in a 2-minute window, although the
  workspace's own `lastActivityAt` can be hours older). Real answers also
  carry `truncated` (false in every observed case) and `totalCount`.

**`orchestration inbox`** (`result`): `{"count": n, "messages": [...]}`,
newest first. A message:

```json
{
  "id": "msg_…", "from_handle": "orca_session_id:<uuid>", "to_handle": "orca_session_id:<uuid>",
  "subject": "TASK: …", "body": "…", "type": "question",
  "thread_id": null, "payload": "{\"botRequest\":{\"from\":\"Lumen\",…}}",
  "created_at": "2026-03-02T09:50:00Z", "delivered_at": "…",
  "run_id": "run_unbound", "priority": "normal", "read": 1, "sequence": 5
}
```

- Observed `type` values: `question` (the sender waits for the answer;
  bots use it for most hand-downs, including `TASK:` and `REVIEW:`
  subjects), `handoff` (the job moves on; no answer expected) and `status`
  (an answer).
- An answer has `thread_id` set to the id of the message it answers, a
  subject starting with `Re: ` and a payload
  `{"requestId": "<that id>", "botAnswer": {"from": "<answering bot>", …}}`.
  A question's payload is `{"botRequest": {"from": "<asking bot>", …}}`.
  `payload` is a JSON string holding JSON, or `null`.
- All observed handles were session ids; `bot:<Name>` handles are also
  understood (by the specification), but were not seen.

**`bot list`** (`result`): `{"bots": [{"id", "name", "agent", "paused",
"linked", "specialty", "chats"}]}`.

**`bot chats --bot <name>`** (`result`): `{"bot": "<name>", "chats": [{"id",
"title", "lastActivityAt", "lastAsked", "lastSaid", "home", "homeOf",
"self", "closed"}]}`. A chat's `id` is the Orca session id of that
conversation (the same id `worktree ps` and the inbox use). `lastAsked` and
`lastSaid` are cut to 200 characters by orca.

**`automations list`** (`result`):

```json
{
  "automations": [
    { "id": "<uuid>", "name": "Morning sweep", "enabled": true,
      "bot": { "botId": "<uuid from bot.json>", "runsIn": "new", "resultsTo": "chat" },
      "rrule": "30 12 * * *", "timezone": "…",
      "lastRunAt": 1772368200000, "nextRunAt": 1772454600000 }
  ],
  "items": [ { "automationId": "<uuid>",
               "usageSummary": { "lastRunStatus": "completed", "lastRunAt": 1772368200000 } } ],
  "orphanCount": 0
}
```

Despite its name, `rrule` held five-field cron expressions in every
observed case. Observed run statuses: `completed`, `skipped_precheck`.

**`automations runs --id <id>`** (`result`): `{"runs": [{"id",
"automationId", "runNumber", "status", "trigger", "scheduledFor",
"createdAt", "startedAt", "chatSessionId", …}]}`. `chatSessionId` is the
chat the run worked in: `bot chats` lists it, `worktree ps` does not; a
run skipped by its check (`skipped_precheck`) left no chat in the observed
cases.

On a real team each command took about 0.2 s and about as much CPU time,
almost all of it the command's own start (see "Measurements"); two days of
workspaces were under 1 MB of JSON, 60 messages about 100 KB.

### Mapping to the status model

- **Bots.** A configured bot's folder (`<botsDir>/<folder or id>`) holds
  `bot.json` with Orca's `name` and `id`. The name links the bot to
  workspaces (`worktrees[].bot`), to `otherBots`/`bot list` and to
  `bot chats --bot`; the id links it to automations (`bot.botId`). Without a
  readable `bot.json`, the configured name and then the configured id are
  tried as the Orca name (case does not matter). A bot is known when Orca
  lists it or has a workspace for it; others are `unknown`.
- **Names.** The name shown for a bot is its current name in Orca, taken
  from the bot list (`otherBots` of `worktree ps`, or `bot list`). An entry is
  matched to the configured bot by the `id` in the bot's `bot.json` first (it
  does not change when the bot is renamed), else by name as above; the new
  name then also finds the bot's workspaces, mail and chats. The configured
  `name` is only a fallback while Orca has not answered or does not list the
  bot (then the id is shown). A rename shows in the page within one reading
  (the page gets a fresh snapshot), activity lines made afterwards use the new
  name and lines already in the log keep the name they were written with.
  `agent-monitor check` runs `orca bot list --json` once to print the names.
- **Sessions.** Every agent row of a bot's workspaces (home or not) is a
  session: running while its `state` is `working` (also accepted:
  `running`, `busy`, `thinking`, `responding`, `streaming`, `tool`,
  `starting`, `permission`), its current state started at
  `stateStartedAt`, its last report at `updatedAt`. A finished session's
  last turn ended at its `stateStartedAt` (when its `done` state began);
  `updatedAt` is never taken for that (see "Since" below). The collector
  treats a running session that has not updated for `staleAfterMinutes`
  as stale, unless one of its helpers runs (it waits for that helper). Workspaces with `bot: null` are ignored entirely; nothing of
  them is shown.
- **Suggestion runs.** A session whose `prompt` starts with "Look around"
  (any case, after spaces) is one of Orca's own suggestion runs, not the
  bot's work: it is no session of the bot at all (never working, however
  long it claims to run, no helpers, no "last said", no activity), and
  the chat with its id does not count as activity either. Only these first
  words of the prompt are ever looked at; the prompt is never kept or
  shown.
- **Activity** of a running session: `<toolName>: <first line of toolInput>`,
  else its task title, else its activity title. **Last said**: the newest
  `lastAssistantMessage`, or a newer chat's `lastSaid`.
- **Helpers** (counted only while really running): subagents in `working`
  state under a `live` observation (an `unverifiable` one never counts);
  agent rows whose `parentPaneKey` points at another agent of the same
  workspace while they work (helper workers started from the bot's own
  workspace); entries of an agent's `children` list with `kind: "agent"`
  and `membership: "live"` (a sub-agent; `settled` ones linger in the list
  after they finish and do not count, and `kind: "command"` entries are
  background shell commands, never helpers; a child that is also listed in
  `subagents` counts once); and agents of a workspace without a bot whose
  `parentWorktreeId` is a bot's workspace (a helper worker). A child's
  `description` is what it was asked (shown redacted, on one line), its
  `agentType` what it is, `firstObservedAt` when it started and, once it
  settled, `settledAt` when it finished (it dates "<Bot>'s helper
  finished"; a finished helper worker's end is when its `done` state
  began; subagents carry no end time). Observed `children` entries:

  ```json
  { "id": "…", "kind": "agent", "membership": "live", "state": "working",
    "agentType": "general-purpose", "name": "…", "description": "…",
    "firstObservedAt": 1772445560000, "observedAt": 1772445590000,
    "invocation": { "invocationId": "…", "generation": 1 }, "stoppable": true }
  { "id": "…", "kind": "command", "membership": "live", "state": "working", "…": "…" }
  ```

  `testdata/worktree-ps-children.json` is such an answer (anonymised): a
  live sub-agent, a settled one and two commands count as one helper.
- **A helper that never stopped is never logged as finished.** On a real
  team a sub-agent that ran for half an hour was logged as finished and,
  ten seconds later, as started again (same id, still running). Two
  things could do that, and both are guarded against:
  - The session waiting for its sub-agent reports nothing itself
    meanwhile: its `updatedAt` was seen ten minutes old while its live
    sub-agent worked. A running session with a running helper is
    therefore never stale (the collector's rule); without the guard it
    went stale at `staleAfterMinutes` and came back at its next report.
  - An answer that leaves out what still runs. A sub-agent that really
    finished was seen to leave the `children` list without a `settled`
    entry, so nothing in one answer tells such a gap from a real end. A
    session or helper that ran at the previous reading and is no longer
    listed (or is listed as not running without an end time) still
    counts as running until it is missing from two status readings in a
    row that lie at least 15 s apart (whatever `source.refreshSeconds` is); it then ends at the
    time of the first reading that missed it. Nothing is logged for a
    shorter gap. One that says it ended (a session's `done` state, a
    settled sub-agent with `settledAt`, a finished helper worker) ends at
    once, at its own time. The first reading after a pause holds nothing
    back: what is gone then is gone (its end is unknown).
- **Mail.** The first reading takes the newest 60 messages; a reading on
  a change takes the newest 10, and the newest 60 right after when none of
  the 10 was known yet; the safety net's readings take the newest 60.
  Every answer is merged by id into the messages known (the newest 60, and
  beyond them those of the last 48 hours, at most 2000), so the history
  grows while the monitor runs, within the history's limits; of a body
  only its review verdict is kept. Sender and receiver come
  from `bot:<Name>` or from a session id,
  looked up in the sessions of this and earlier readings (kept 7 days) and
  in the chat ids from `bot chats`. When the sender is still unknown, the
  name in the payload is used; when the receiver of an answer is unknown, it
  is the sender of the message it answers. Mail to or from anything else
  (for example the owner's own sessions) is left out. `thread_id` becomes the
  reply link. The body is searched only for `Verdict: APPROVE` or
  `Verdict: SEND BACK` (also with markdown emphasis, the last one wins) and
  then dropped; it never leaves the source.
- **Waiting** follows from mail of type `question` without an answer
  (decided by the collector). The log sentence, in contrast, follows the
  subject first (`TASK:` "delivered a task", `Re: ...` "reported back", a
  `Re: REVIEW` with a verdict "approved" / "sent back"); the type only
  words mail without a known subject kind (see `ARCHITECTURE.md`).
- **Last active** (an idle bot's "since"): the newest of the end of its
  sessions' last turns, the `lastActivityAt` of its chats (every chat:
  scheduled runs and mail-started chats too, also those `worktree ps` does
  not list; not suggestion runs) and the mail it sent. Only the chats'
  times and ids are used for this, never their text. Until a bot's chats
  have answered once since the program started, its last activity is not
  known (`LastActivePending`): its newest chat may be newer than anything
  else read (a scheduled run's own chat, or any chat older than `worktree
  ps`'s window), so the collector shows no time for it rather than one
  that may be wrong or one counted from the start (see "What is read first
  after a start" below).
- **Jobs**: automations whose `bot.botId` is the bot's id. The schedule is
  passed on as cron (the collector words it: "daily at 12:30"); simple
  iCalendar rules (`FREQ=DAILY;BYHOUR=9;BYMINUTE=15`, weekly with `BYDAY`,
  hourly, minutely) are turned into cron first, anything else is shown as
  is. The last result is the newest run's status from `automations runs`,
  or the list's `usageSummary.lastRunStatus`, in plain words
  (`skipped_precheck` is "skipped (nothing to do)"). The run history is
  asked again when the job's `lastRunAt` changes, and every 2 minutes while
  the newest run is still going. (In the observed data `lastRunAt` was set
  when a run had finished, about a minute after its start.)

### Files in the bots' folders

Only these names are ever touched, never through a link, never a file whose
name looks like a secret:

| File | How |
|---|---|
| `bot.json` | read (at most 64 KiB) when its size or time changed: `name` and `id` only |
| `digest.md` | size and time each reading; at the first look only its last 32 KiB, afterwards only appended bytes (up to the last complete line, at most 256 KiB at once) |
| `tasks.md`, `bugs.md`, `SOUL.md` | size and time only; never opened |

- The first look at `digest.md` reads only its tail (the last 32 KiB, from
  the first line start in it, up to the last complete line). The newest
  `## ` entries found there (an entry whose heading lies before the tail is
  left out) become the bot's latest notes at once (at most
  three, newest first), without any event: they were written before the
  monitor looked. A note's excerpt is the heading without a leading date or
  time, or the entry's first line (also when that line arrives later).
  After that, only appended bytes are read: every new `## ` heading line is "wrote a work note" and becomes the
  newest of the latest notes. A line saying it deleted or removed a quoted
  or name-like thing becomes "deleted <name>" with only the last path
  element (never for the tail of the first look). A line still being
  written is read once it is complete. A file that shrinks or is rewritten
  in place gets a new first look (its tail again, no events); a file that
  appears after the first look is new from its first byte. Notes are
  redacted by the collector like all other text.
- A change of `tasks.md`, `bugs.md` or `SOUL.md` after the first look is
  "updated its task list", "updated its bug list" or "updated its
  instructions".
- Happenings carry the file's modification time, so the collector's
  de-duplication holds across readings.

### Failures

- `worktree ps` or the inbox failing, timing out, missing or answering
  something unexpected fails the reading: the collector keeps the last good
  picture, sets `delayed` and retries with doubling back-off.
- A missing `orca` program does not stop the monitor; the parts that fail
  show as delayed, with the reason.
- The other commands are best effort: on failure their last good answer is
  kept and they are retried after 30 s, doubling up to 10 minutes. A bot's
  chats that never answered since the start are retried after 5 s
  instead (doubling the same way), since its "since" is not known until
  they do. They only start while the reading's deadline leaves room for a
  full command timeout.
- A missing or unreadable data folder is no failure: the source falls back
  to the fixed 1.5-second cadence.

### When Orca forgets: the history file

Orca prunes its own mail history (old messages leave the inbox), and the
inbox command gives at most the newest 60 messages anyway. The source
reports only what Orca holds now, so a history rebuilt from it alone would be
empty after a restart that followed a prune and a quiet night. The
program therefore keeps its own file of every line of the history, beside
the configuration file (see `activityLog` in
[CONFIGURATION.md](CONFIGURATION.md) and "The history file" in
[ARCHITECTURE.md](ARCHITECTURE.md)); no page shows it:

- A line of the history is never taken out because the source no longer has
  its mail: the history holds lines, not the source's messages. A prune
  while the program runs changes nothing in it.
- At the start, the file's lines fill the history before the first reading;
  the first reading then adds what Orca still holds quietly, as always. A
  message found in both is one line: a mail line's id comes from Orca's
  message id, a file line's from the file and its time, and a state line's
  from its time and sentence (and the bot's place in the configuration),
  so the same line gets the same id again. A state line is never made
  again after a restart anyway (the first reading makes none). Such a
  line is not sent again.
- The record is the program's own file, written only by the program, and
  read line by line at the start, when it trims itself and when older lines
  are asked for.
- The history stays readable when the orca program prunes it, both while
  the program runs and while it is stopped.

### More history from what Orca keeps

Orca's cleanups take mail; what it keeps longer, the program turns into
lines of the history too, from data it already reads for "since":

- **Scheduled rounds.** `automations runs --id <id> --json` lists a job's
  runs. Every ended run of a configured bot's job is reported
  (`model.JobRun`: Orca's run id, the job's name, the status, the end
  (`finishedAt`, `completedAt` or `endedAt`, else `startedAt` or
  `createdAt`) and, for a failure, `errorMessage`, `error` (a text or
  an object with `message`) or `reason`): `completed` is a finished round,
  `failed`, `timed_out` and `cancelled` a failed one, `skipped_precheck`
  a round the wake-up check skipped with nothing to do; runs that still go
  are left out. The runs read stay known while the program runs (at most
  2000 per job, the newest), also after Orca no longer lists them.
- **As deep as Orca gives it.** At the first look at a job (after every
  start) its run history is read as far back as Orca still gives it: when
  an answer names a further page (`nextCursor`), the program asks for it
  with `automations runs --id <id> --cursor <token> --json`, page after
  page, at most 20 pages, each with the command's own 8-second timeout and
  only while the reading's deadline leaves room. The token must look like
  one (letters, digits and `._:=+/-`, never a leading `-`), so it can add
  no flag. In every answer observed so far the whole history came in one
  answer without `nextCursor`; the paging was built and checked against an
  invented orca program only.
- **Last activity.** Each bot's last activity is what "since" uses: its
  last chat (`bot chats`, read for every bot at the start), its last
  finished turn, its last mail.

The collector makes the lines (see "Events" in ARCHITECTURE.md) and the
record keeps them, so they survive Orca's cleanups of its run history
too.

### Reading on change

While a page watches, the operating system tells the source when one of a
few of Orca's data files was written, replaced, created or deleted
(file-change notifications through Go's standard library:
`internal/filewatch`, kqueue on macOS and the BSDs, inotify on Linux), and
the collector asks the source at once whether a reading is worth taking
(`Due`). The files are never read. With kqueue each one is opened for
event notifications only (`O_EVTONLY` on macOS), never through a link and
only while it is a regular file, and the folder is watched as well, so
that a file that is replaced (another renamed over it), deleted (as SQLite
does with its write-ahead log when the last connection closes) or created
later is followed by its name; inotify watches only the folder.

| Followed file | Stands for | Read on a change |
|---|---|---|
| `agent-session-domain.db`, `agent-session-domain.db-wal` in the data folder | sessions and their states, helpers | `worktree ps` (narrow window) |
| `orchestration.db`, `orchestration.db-wal` in the data folder | mail between bots | `orchestration inbox` (the newest 10) |
| `profile-state.db`, `profile-state.db-wal` in each folder under `profiles/` of the data folder | Orca's profile: the scheduled jobs and their runs | `automations list` alone, at once (Orca also writes this database a few times a minute for other reasons; each write costs one command); a run it finds then has its run history and the bot's chats read at once, in the next reading |
| `bot.json`, `digest.md`, `tasks.md`, `bugs.md`, `SOUL.md` in each configured bot's folder | the bot's identity and its own notes | nothing to run: the reading only scans the folders (a new work note is read from the appended bytes) |
| the name of a bot's folder in its parent, while the folder does not exist | the folder appearing | the folder is followed from then on, and scanned |

One watch follows all of them (one goroutine; with kqueue one descriptor
per followed file and folder). Where there are no notifications (Windows)
or they fail (for example the data folder was moved away), the source looks
at the data and profile files' size and time every 250 ms instead and at
the bots' folders every second, and tries the notifications again every
30 s; a bot folder whose parent does not exist either is looked at every
second the same way. A followed folder that is removed is followed
through its parent again, and a folder that appears is followed at once.
The profile folders are looked up when the watch starts. Nothing is
watched while no page is open: the notifications are set up when the first
page arrives, before the first reading, and closed when the last one
leaves. The page's live text says "Live · up to date" only while every one
of these is followed by notifications (and the last reading succeeded and
is recent); otherwise "Live · checked Ns ago", and its tooltip names what
is looked at by polling instead.

The data folder is `source.dataDir`, by default the platform's Orca folder
(macOS `~/Library/Application Support/Orca`, Linux `~/.config/Orca`,
Windows `%AppData%\Orca`, that is "Orca" in the user configuration
folder). When none of the files is there, the source falls back to the
fixed 1.5-second cadence.

How the files were chosen (by experiment on macOS with Orca running,
watching only sizes and times of every file in the folder every 100-250 ms
next to read-only `worktree ps` and `inbox` readings, December 2026):

- When a bot's session started a turn, `agent-session-domain.db-wal` was
  written 13 ms later; when it finished, 5 ms later. `worktree ps` showed
  the new state right away (also in a 2-minute window: its `--since`
  follows the sessions' own times, not the workspace's `lastActivityAt`,
  which lagged by hours).
- The same file was also rewritten about every 10 s throughout the
  experiments, while a session that belongs to no bot was working, without
  any change of a bot; whether that stops when no session works at all
  could not be seen. Each such rewrite costs one narrow `worktree ps`.
- `orchestration.db-wal` changed twice while it was watched, both times
  without a new message (a delivery or read state, presumably), and not
  at all for 14 quiet minutes. No bot sent mail while it was watched, so
  that a new message is written there too (the messages live in that
  database) is expected but was not observed. Were it not, the safety net
  would still read the inbox within 30 s (up to about a minute while slow
  commands take slots).
- With notifications (kqueue, December 2026), one write of the session
  database (one transaction) arrived as two to five notifications within
  0.3 ms. A notified change is therefore read 5 ms after its first
  notification, so that one write costs one command.
- Other files change for other reasons and are not watched:
  `bot-items.sqlite` (for example when a scheduled run starts), `orcad.lock` (every
  minute), browser-engine files (`Network Persistent State`, `DIPS`,
  `TransportSecurity`), profile indexes.
- Scheduled jobs (December 2026, sizes and times of every entry
  of the data folder and one level below every 100 ms, and of the profile
  folder, next to read-only `automations list` and `automations runs`
  answers, while scheduled runs happened): the jobs and their runs
  are kept in the profile database, `profiles/<profile>/profile-state.db`
  and its `-wal`. A run created at 11:03:04.943 was seen written there at
  11:03:04.957 (by looking every 100 ms; with kqueue, two later runs were
  written 2 ms after they were created, see below).
  But a run of the same job 27 s earlier (created 11:02:37.360) left no
  write at all, in the data folder or anywhere below it, until that next
  run; `automations list` showed it at once, so Orca keeps it in memory
  for a while. The same database is also written about every 30 s (at
  :06 and :36 of every minute, and at :08), without any job running.
  Otherwise only `bot-items.sqlite` changed near a run (its `-wal` and
  `-shm` appeared 0.2 s after the run, as an earlier experiment saw when
  a run starts); it changes for other reasons too, and the run was in the
  profile database already, so it is not followed. A chat that runs was
  seen once to be a session of its bot that `worktree ps` lists, written
  to the session database 3 ms after its new activity (see "Every source
  by notification" below); a job run's own chat is read after the run
  (above).
  So a job's run is read at once when Orca writes it down (three of the
  four runs seen were written within milliseconds); one that Orca holds
  back is read with
  its next write of the database, at the latest by the safety net's
  automations list (every 2 minutes). As the database is written about
  three times a minute without a run, following it costs about three
  commands a minute (about 0.7 s of CPU a minute, 1.2% of one core) while
  a page is open.

What a reading runs:

- A change of the session files: `worktree ps` with a narrow window
  (`--since <n>m`, reaching past the last full reading, at least 2
  minutes) merged over the last full reading: a workspace in the narrow
  answer replaces its earlier version, the others stay as last seen. It is
  a full reading instead when 15 s or more have passed since the last one
  (at no extra cost: every command costs about the same, see below), and
  while a bot works (a session or helper that ends may also vanish from
  the list, which only a full reading shows). Measured, the two are
  equally fast: of the 121 writes of the final run below, the 61 read with
  the narrow window were answered after 0.258 s (median) and the 60 read
  with the full one after 0.259 s.
- A change of the mail files: `orchestration inbox --limit 10`, the
  newest 10 messages, merged by id into the ones known. When none of the
  10 was known yet, more may have come at once than were read: the newest
  60 are read right after.
- The commands run in three lanes side by side, one command at a time in
  each: the status, the inbox, and the slow commands (automations, run
  histories, chats, bot list; only the chats of the bots not read yet
  since the start run four side by side, see "What is read first after a
  start"). A reading reads one part; when the mail and
  the sessions changed at once, each gets a reading of its own, the mail
  first (the status first when its last command failed, so that the
  reading after the back-off retries it), and the two run side by side. So a reading of the mail never
  waits for a reading of the sessions or the reverse, and every reading is
  put together and pushed to the page the moment its own command answered
  (the collector applies the readings in the order they were put
  together). A change that comes while its lane's command still runs is
  read at once by a second command beside it (`LaneOverlap`: at most two
  of one lane at a time), since the running command may have looked before
  the change; an answer that comes after a newer reading's answer of the
  same lane is dropped (before this, such a change waited for the running
  command: on a busy real team that was a third of the session changes,
  and it doubled their delay to about 0.77 s).
- Constant writes cost a bounded number of commands: a lane reads up to 4
  changes in a row at once, and only a database written more often than
  once a second for longer than that is read once a second.
- The safety net, in case a change is missed: one slot every
  `source.refreshSeconds` (default 15 s); while nothing changes at most
  one command runs per slot, the most overdue of the full status (due two
  slots after the last full one), the inbox (two slots after the last
  look) and the slow commands (automations every 2 minutes or every
  fourth slot, whichever is longer; a job's run history after it ran; a
  bot's chats hourly and after its job ran). A change reading of the status or the inbox takes
  that part's slot itself (it reads the full status, or the newest 60);
  any other part's slot, and the slow commands, never ride along with a
  change: they get a reading of their own, which runs beside the change
  readings.
- At the start everything runs once, the chats of every known bot
  included, side by side (see "What is read first after a start" below),
  since an idle bot's "since" comes from its newest chat; the first
  reading after a pause does the same for any bot whose chats never
  answered.
- A change of a profile database (the scheduled jobs): `automations
  list` alone, in a reading of its own in the slow lane (beside the
  others), published as soon as it answered; when it shows that a job of
  a configured bot ran, or its run still goes, the next reading (at once)
  reads the run history and then the bot's chats (its run's own chat).
- A change of a bot's folder: no command; the reading scans the folders
  and publishes the new work notes, task-list, bug-list and instruction
  changes.
- Nothing at all while no page is open: nothing is watched, and the
  collector does not even look. So the first reading after a pause (the
  collector marks it `source.Request.Resume`: the last page left in
  between, or no reading succeeded for 30 s) cannot know which part
  changed meanwhile: it reads the full status and the inbox together, at
  once, alone, and scans the bots' folders, and takes the data files'
  changes so far as read. Everything that happened in the gap is then
  found in that one reading, and the collector logs it with the source's
  own times (see `ARCHITECTURE.md`, "Events"). Afterwards the safety net
  takes the two by turns again, as after the start (a reading every slot);
  the slow commands keep their own schedule.

### What is read first after a start

The first reading after the program starts (the first refresh when a
page connects, or the one `/api/snapshot` takes while nobody watches)
reads, in this order: `worktree ps` and the inbox side by side; the bot
list when `worktree ps` does not list the bots (and then the bots it
names have their chats read in the same reading); the automations list
and up to two run histories; then the chats of every bot Orca knows,
side by side, four at a time. The picture is put together and pushed
only after all of them answered, so the first picture a page gets has
every idle bot's real "since", also of a bot whose newest work was a
scheduled run (its own chat, which `worktree ps` does not list) or lies
beyond `worktree ps`'s two-day window (only its chats tell it). The run
histories come before the chats, so that a run they find ended does not
call for its bot's chats again right after; the run histories read in
later readings still do, as before (a run that ended asks for its chat).

So that one slow answer cannot hold up the first picture for long, such
a reading starts no further chats command after 4 s (a command that has
started still runs to its end, at most its 8-second timeout); a bot whose
chats did not answer by then, or failed, has no "since" yet (the page
shows the state word alone), and its chats are read by the next reading
at once, or after 5 s (doubling) when they failed. This costs no command
more than before (every known bot's chats were read once after a start
before too); they only come sooner, side by side. Nothing else changes:
no reading after the first reads every bot's chats again (they stay
hourly, and after a run of the bot's job), and nothing runs while no
page is open.

Why (a fault reported after a restart, December 2026): before this, the
first reading read the chats of three bots only, the others three per
reading after it, one command after another in the slow lane, among the
automations list and the run histories (whose first answers asked for
the chats of their bots again, ahead of bots not read at all); and a bot
whose chats failed once was retried after 30 s. Meanwhile the collector
showed an idle bot of which nothing was known yet as idle "since" the
first reading, and kept that time from reading to reading. After a
restart a page therefore showed "Sleeping 4s", counting up, for such
bots until their chats came round.

Measured with a throw-away test (the real source and collector, an
invented orca answering after a fixed delay, every bot with a scheduled
job and a chat three days old, nothing in `worktree ps`; in the busy
case the session database written every 150 ms and the profile database
every 20 s), from the page connecting:

| team, orca's answer time | before: first picture, bots known in it | before: every "since" known | now: first picture (every "since" known in it) |
|---|---|---|---|
| 10 bots, 0.3 s | 2.1 s, 3 | 4.2 s | 2.1 s |
| 10 bots, 1 s, busy | 7.0 s, 3 | 14.0 s | 7.0 s |
| 10 bots, 0.3 s, one bot's chats fail once | 2.1 s, 3 | 36.8 s | 2.1 s, 9 (the tenth at 5.3 s) |
| 20 bots, 0.3 s | 2.1 s, 3 | 7.3 s | 2.7 s |
| 20 bots, 1 s, busy | 7.0 s, 3 | 29.1 s | 11.0 s, 19 (the twentieth 1 s later: the 4-second limit) |

How long `bot chats` takes on a busy real team could not be measured
here, so which of these made it more than a minute there is not proven
(slower answers and failed commands both stretch it); all of them are
gone: the first reading reads every bot's chats, a failed one is asked
again after 5 s, and what is not known is not shown.

### Measurements

Measured on macOS in December 2026. The build before the file-change
notifications (it looked at the data files every 250 ms) and the build
with them ran side by side, each with one live stream open (a page). Every
orca command ran through a small wrapper that logged when the command
started and ended and the CPU time it and its children used. A separate
program followed the same four data files with kqueue, logging every write
the moment the kernel reported it, and opened a stream to each build as a
page does, logging when each message arrived. Writes less than 30 ms apart
count as one (one transaction is several writes within a fraction of a
millisecond); the first 90 s (the start reads every bot's chats) are left
out. Both builds react to the same writes, so their commands often run at
the same time and each slows the other a little. "Program" is the
monitor's own process (`ps`), "orca" the CPU time of the commands it ran;
totals are in percent of one core.

**Latency on the real data.** Against the real Orca of a real team (its
bots configured, the chats of some left unread, and an empty bots'
folder), 20 minutes after the warm-up. The start is a
write of Orca's database; the end is the moment the first command of the
matching kind (the status for the session database, the inbox for the
mail database) that started after the write had its answer, which is when
the reading is put together and pushed to the page (about a millisecond
later, measured below) whenever it changed anything the page shows.

| | writes | median | 90% within | 95% within | at most | of it, until the command started (median) |
|---|---|---|---|---|---|---|
| before (looks every 250 ms) | 121 | 0.375 s | 0.454 s | 0.467 s | 0.602 s | 0.144 s |
| after (notifications) | 121 | 0.259 s | 0.295 s | 0.305 s | 0.456 s | 0.013 s |

No bot worked and no bot sent mail during the measurements: the writes
were the 10-second rewrites of the session database by a session that
belongs to no bot, which change nothing the page shows. So the page
received nothing for them, and the end is the answer of the reading. Orca
wrote its mail database once, without new mail, in the earlier run below
(read after 0.199 s instead of 0.374 s) and not at all in this one, so
the mail path was not exercised on real mail; the invented team below
exercises it. An earlier 20-minute run of the same kind (the code before
mail and sessions got readings of their own when both change at once)
gave the same picture: before 0.371 s median, 0.472 s for 95%, 0.690 s at
most; after 0.263 s, 0.308 s and 0.478 s (121 writes).

What the time after this change is made of: the change settles for 5 ms,
the command starts about 13 ms after the write (the wrapper's own start
included), and the rest is the orca command itself, about 0.24 s, which
is Orca's own (mostly the start of its command-line program; see below).
The few slow cases were writes that came while a command of the same kind
was still running (it is waited for, then read again), and commands whose
start the system held up: in those cases the two builds' wrappers began
within microseconds of each other after both had waited.

**The page's receipt, on an invented team.** To see the page receive
every change, both builds ran for 6 minutes against an invented data
folder and an invented orca program that answers from files at once
(a few milliseconds), while a script changed the picture every 2 to 6 s,
writing the answer first and then the matching data file: a bot started
or ended a turn (60 times) or one bot mailed another (29 times). Every
write changed the page. From the write to the page's receipt of the
change (a `state` message with the new status, or an `activity` message
with the mail):

| | median | 90% within | 95% within | at most |
|---|---|---|---|---|
| before, sessions | 0.130 s | 0.242 s | 0.250 s | 0.260 s |
| before, mail | 0.195 s | 0.251 s | 0.258 s | 0.264 s |
| after, sessions | 0.017 s | 0.028 s | 0.029 s | 0.029 s |
| after, mail | 0.016 s | 0.028 s | 0.029 s | 0.029 s |

So the monitor's own share of the delay is now about 17 ms (it was up to a
quarter of a second of waiting for the next look), and from a command's
answer to the page's receipt it is 1 ms (3 ms at most). On the real team
the rest is Orca's command.

**CPU with a page open.**

| | measured | commands per minute | program per minute | orca per minute | total |
|---|---|---|---|---|---|
| before, nothing changing (`dataDir` set to a folder whose four files stay the same) | 5 min | 4.0 | 0.11 s | 0.92 s | 1.7% |
| after, nothing changing (the same) | 5 min | 4.0 | 0.07 s | 0.93 s | 1.7% |
| before, the real data folder, one unrelated session working (its 10-second rewrites of the session database) | 20 min | 8.5 | 0.14 s | 1.95 s | 3.5% |
| after, the same | 20 min | 8.6 | 0.10 s | 2.04 s | 3.6% |

With nothing changing, the notifications cost nothing: the program wakes
once a second to look at the bots' folders (it no longer
does: they are followed by notifications too) and every 5 s for the
heartbeat, and the commands are the safety net's (one every 15 s). The
program's own share is small; what counts is the number of commands.

One orca command costs about 0.22 s of CPU (0.17-0.19 s user, 0.03 s
system), almost all of it the command's own start: `worktree ps` with a
2-minute window answers 12 KB, with 2 days 880 KB, at the same cost, and
the inbox with `--limit 10` costs the same as with `--limit 60` (27 KB
instead of 132 KB to decode). That is why the number of commands is what
counts.

Earlier, before the readings on change (both commands every 1.5 s), a
page open cost 60 commands a minute and 22% of one core, and a change took
1.34 s to be read (median, 3.09 s at most); the 250 ms looks brought that
to 0.40 s (0.93 s at most).

### Every source by notification and the update interval

Measured on macOS in December 2026 with the build that follows every
source by notification. It ran against the real Orca of a real team
(its bots configured, the chats of some left unread),
with one live stream open (a page), its orca commands through the
measuring wrapper, a separate program logging every write of every
followed file the moment kqueue reported it, and the page's stream logged
with the arrival time of every message. The bots' folders were invented
(a folder per configured bot that nobody else writes): a script appended
an invented work note or task-list entry every 9 to 21 s. Nobody made a
bot do anything; the sessions, helpers, mail and scheduled runs were the
team's own. Two runs: "before" is this build without `LaneOverlap` (a
change that came while its lane's command ran waited for it; 11 minutes
while the team was busy, with two other measuring builds running beside
it, which made every command slower), "after" is the final build alone
(21 minutes; the team was busy at first and quiet later, so it has fewer
session changes).

**From a write to the page.** For every change the page received after a
minute of warm-up, from the write to the page's receipt (a `state`
message with the new status, helper or last run, or an `activity` message
with the mail or the line). For a change read by a command, the write is
the earliest write of the matching database after the previous command
of the same kind started (an upper bound: a later write may have been the
one that held the change).

| kind | proven on | before: changes, median, 95% | after: changes | median | 90% within | 95% within | at most |
|---|---|---|---|---|---|---|---|
| a session starting | the real team | 5, 0.43 s, 0.93 s | 2 | 0.34 s | 0.37 s | 0.37 s | 0.37 s |
| a session ending | the real team | 7, 0.84 s, 1.44 s | 3 | 0.30 s | 0.92 s | 0.92 s | 0.92 s |
| a helper starting | the real team | 3, 0.47 s, 0.48 s | 3 | 0.33 s | 1.12 s | 1.12 s | 1.12 s |
| a helper ending | the real team | 4, 4.8 s, 9.8 s | 2 (and 1 found by the safety net) | 1.60 s | 2.91 s | 2.91 s | 2.91 s |
| a mail between two bots | the real team | 8, 0.38 s, 0.47 s | 1 | 0.20 s | 0.20 s | 0.20 s | 0.20 s |
| a scheduled job's run | the real team | none happened | 3 | 0.25 s | 0.25 s | 0.25 s | 0.25 s |
| a work note | invented folders | 25, 0.009 s, 0.011 s | 46 | 0.009 s | 0.010 s | 0.011 s | 0.013 s |
| a task-list update | invented folders | 24, 0.008 s, 0.011 s | 45 | 0.009 s | 0.011 s | 0.011 s | 0.233 s |

**From any write to its command's answer** (the measure of "Latency on
the real data" above, over every write of the database, also those that
changed nothing the page shows; the page gets a change about a
millisecond after the answer):

| | writes | median | 90% within | 95% within | at most |
|---|---|---|---|---|---|
| before, session database | 266 | 0.458 s | 0.890 s | 0.985 s | 1.449 s |
| after, session database | 185 | 0.262 s | 0.462 s | 0.676 s | 1.221 s |
| before, mail database | 30 | 0.352 s | 0.551 s | 0.745 s | 0.750 s |
| after, mail database | 8 | 0.217 s | 0.237 s | 0.241 s | 0.241 s |
| after, profile database while a job's run was expected or going | 26 | 0.220 s | | | 0.832 s |

(In the measured build a profile write outside a run was held up to a
minute, 16 writes; the final build reads every write at once, like the
26 above, since a run can be recorded by any of them, also one started
by hand.)

What this shows, and what is left:

- Sessions and helpers: with `LaneOverlap` a write that comes while a
  status command runs is answered 0.31 s later (median of 26 such
  writes), no longer 0.78 s (90 writes before); a write while no command
  runs, 0.26 s (0.37 s before, with the other builds beside it). Of the
  185 session writes of the final run, 17 were answered after more than
  0.5 s: 14 waited for the lane's budget (three to six status commands
  had started in the 4 s before: Orca rewrites the session database
  several times a second while bots work, and a database written more
  often than once a second for longer than four changes is read once a
  second, since each command costs about a quarter of a second of CPU and
  reading every write would cost up to a whole core), one waited because
  two commands of the lane already ran, and in two the command itself
  took 0.58 s. The command, about a quarter of a second, is the floor.
  So the 0.5 s target is met by the median and 90% of the writes, not by
  the tail, and the final run saw few session changes (2 starts, 3 ends,
  3 helper starts, 2 helper ends, 1 mail): the per-change table rests on
  small numbers.
- A helper's end: Orca reports the end of a settled sub-agent or a
  finished helper worker, and those arrive like any status change; a
  helper that leaves the list without a trace is kept until two status
  readings at least 15 s apart miss it ("A helper that never stopped is
  never logged as finished"), which no notification can shorten. The
  helper ends above include both kinds; their tail is that rule.
- Scheduled jobs: two runs happened during the final run (the three
  changes in the table are their starts and the end of the first, when
  Orca moved its last-run time). A run of a daily job created at
  11:33:04.991 (it did its work) was written to the profile database 2 ms
  later, the automations list started 11 ms after the run and answered
  at 249 ms, and the page had the new last run at 252 ms (its result,
  "running", 0.2 s later from the run history); when the run ended a
  minute later, the page had the end the same way, and the bot's chats
  command started 5 ms after the run history that showed the end had
  answered. An hourly job's run
  (skipped by its check) created at 11:47:05.017: written 2 ms later, the
  list answered at 219 ms, the page had it at 222 ms. Orca does not
  always write a run down at once (the run at 11:02:37 above left no
  write until the next run 27 s later), so such a run waits for Orca's
  next write of the database or for the safety net's automations list.
  The profile database was written 3.3 times a minute in all; every write
  costs one automations list (about 0.8 s of CPU a minute).
- Work notes and task lists were proven on the invented folders only (the
  real bots' folders are not read in testing); the folders are followed
  by the same watch either way. A note or a task-list entry reached the
  page about 9 ms after its write.
- Chats: polled for two bots every 20 s for 15 minutes beside the final
  run (only the chats' ids and last-activity times were looked at), one
  chat moved: it is a session that `worktree ps` lists, and the session
  database was written 3 ms after its new last activity, so its change is
  read with the status. Chats that `worktree ps` does not list (a job
  run's own chat) are read when the run shows (above); other chat facts
  ("last said", an idle bot's last chat) otherwise come from the hourly
  safety net. This rests on the one chat seen to move.

**CPU at 15 s and at 2 s.** One build alone with a page open, over a
quiet data folder (the four database files and a profile's two, which
never change) and the real orca commands: 5 minutes at `refreshSeconds`
15, then the file was changed to 2 while it ran (a reload: the page got a fresh snapshot with `refreshSeconds: 2` 0.05 s after the file changed, and the commands came every 2 s from then on; the collector looks at the file whenever it wakes, at the latest at the 5-second heartbeat),
and 5 minutes more.

| `refreshSeconds` | commands per minute | CPU per command | program per minute | orca per minute | total |
|---|---|---|---|---|---|
| 15 (the default) | 4.0 | 0.239 s | 0.04 s | 0.96 s | 1.7% |
| 2 | 30.0 | 0.229 s | 0.27 s | 6.86 s | 11.9% |

So one re-reading is one orca command of about 0.23-0.24 s of CPU, and
`refreshSeconds` 2 costs about 12% of one core while a page is open,
against 1.7% at the default; nothing runs while no page is open. Changes
reach the page at once through the notifications whatever the interval
(above). Two other measurements give the range: with three measuring
builds and a busy team on one machine, a command cost 0.31 s and 2 s came
to 16%; and on the busy real team at the default interval (the "before"
run), the readings on change themselves were 30 commands a minute, 17%
of a core, which no interval changes; and the profile database's own
writes add about three automations lists a minute (about 1.2% of a core)
on the real data folder.

### "Since" on a real team

What each time says about an idle bot, seen on a real team in December
2026 (bots not named, ages rounded; "home session" is the session every
bot gets when it is set up, with the prompt "Getting set up"):

| bot | turns listed by `worktree ps` (newest end) | moved `updatedAt` | newest chat | its scheduled job | before this change | now |
|---|---|---|---|---|---|---|
| A | 43 h | 21 h (home session) | 21 h: the run's own chat | ran 21 h ago, completed, sent mail | 21 h | 21 h |
| B | 4.4 h | 0.9 h (home session) | 0.9 h: the run's own chat | ran 0.9 h ago, completed | 0.9 h | 0.9 h |
| C | 1.4 h (its only session) | 0.5 h (after a 47-second spell) | 1.4 h | its check skipped the run, no chat | 0.5 h | 1.4 h |

- A finished session's `stateStartedAt` (when its `done` state began) is
  when its last turn ended. Its `updatedAt` usually equals it, but moves
  without a turn: on a bot's home session when a scheduled run of the bot
  finished, and on one bot's only session after a 47-second spell in which
  it showed `working` and then went back to `done` with its old
  `stateStartedAt` (its chat's `lastActivityAt` did not move). During such
  a spell the bot shows as working; whether its prompt then started with
  "Look around" could not be seen (it did not afterwards, and the spell
  did not come back within the following hour). Before this
  change the monitor took the moved `updatedAt`; now it never does.
- A scheduled run that did its work (status `completed`) has a chat of its
  own (the run's `chatSessionId`), which `bot chats` lists with the run's
  end as `lastActivityAt` and `worktree ps` does not list at all; the run
  sent mail. It is real work, so it counts, as every chat does. A run
  skipped by its check leaves no chat and does not count.
- So for bots A and B "since" stays where it was before this change: their
  newest work really was a scheduled run, not the 43 h and 4.4 h old turns
  `worktree ps` lists. For bot C it now counts from its last real turn.
- No session or chat with a prompt starting "Look around" was seen in that
  time; they are left out by the rule above whenever they appear.

## The demo source

`"source": {"kind": "demo"}`, the built-in examples (`-example solo`,
`-example studio`) and a missing configuration file use it. It invents
plausible activity for whatever bots the configuration lists: every 8
seconds a time slot may start an episode (a task handed down the tree, a
reply, a question, a review with a verdict, a helper, a work note), and
every manager has a daily scheduled job. With projects, a bot asks another
of its project (or of its part) for a review, and a bot of the top bot
with no project and no bots under it now and then exchanges a note with
the top bot or with one of a few bots picked by its id. The story follows the setup's structure only: no role word
means anything to it (`TestRolesCarryNoMeaning`). Everything is computed from the
clock and `source.seed`, so the same seed tells the same story; it reads no
files, runs no commands and needs no Orca (`TestAcceptanceDemoWithoutOrca`
runs it with an empty `PATH`). Its sentences go through the same wording
and redaction as live data, and every line it produces names its bot
(`TestEveryLogLineNamesItsBot`).
