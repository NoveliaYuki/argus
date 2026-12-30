# Architecture

The server is one Go program (module `agentmonitor`, Go 1.24+, standard
library only). The web interface in `web/` is embedded into the binary.

```
cmd/agent-monitor           the program: flags, subcommands, wiring (package main, with its acceptance tests)
internal/config             configuration format, validation, defaults, examples, reload
internal/redact             the one redaction step for everything that leaves the process
internal/humanize           intervals and cron to plain words, name lists
internal/model              shared types: what sources report, what the browser gets
internal/source             the Source interface and registry
internal/source/demo        the demo source (invented activity from clock and seed)
internal/source/orca        the live source (read-only orca commands, bots' folders)
internal/filewatch          file-change notifications of a few files in a few folders (kqueue, inotify)
internal/activity           human sentences, the bounded event history and its record on disk
internal/collector          reading loop, status model, events, live updates
internal/server             HTTP server: checks, headers, static files, snapshot, stream
internal/containers         the containers section: runtime discovery, list, controls, logs
internal/prdrafts           the PR previews section: drafts folder, markdown, diffs
internal/board              the task board: card reader, moves, the owner's actions, the invented demo board
internal/weather            the optional weather mood of the logo (off by default)
internal/theme              theme packs: loading, checks, drawing and stylesheet sanitizers, live reload
internal/tooling            Go tests of the shell scripts (privacy check, forbidden-terms scan, macOS install/remove)
themes/                     the built-in theme packs (default, example), embedded
web/                        the interface (HTML, CSS, JavaScript, SVG), served as is: the product only,
                            and web.go, the package that embeds it
web/app                     page shell, live store, look and settings
web/v3                      the Agents canvas and its documents, Memory, Usage, System
web/sections                Containers and PR previews
web/slimes                  the slime engine and the slime catalogue (see docs/MASCOTS.md)
test/browser                the headless browser checks, their runner (run.mjs) and shared harness (lib/)
test/mascots                two development tools that compare mascots and builds picture by picture
scripts/                    build, privacy check, forbidden-terms scan, acceptance check, check-times
packaging/macos             the LaunchAgent install and remove scripts
packaging/linux             the systemd user unit
Makefile                    `make help` lists every job
```

## Data flow

1. A **source** (`source.Source`) turns the outside world into a
   `model.Observation`: per bot its sessions (running or not, start and
   update times, activity, last message, helpers), last activity time,
   scheduled jobs, latest work notes and last message; the recent mail
   between bots (senders and receivers already resolved to configured bot
   ids, with a review verdict flag; bodies never leave the source); and
   file-level happenings (new work note, task list or instructions changed,
   something deleted). Raw text is allowed here; it is redacted later.
2. The **collector** reads the source only while at least one browser is
   connected (and once for `/api/snapshot` when nobody is). A source that
   implements `source.Trigger` (the orca source) is read when it says so:
   when the first page arrives, the collector starts the source's watch
   (`Watch`; for the orca source the operating system's file-change
   notifications of Orca's session, mail and profile databases and of the
   bots' folders) before anything is read, and asks the source's cheap
   `Due` whenever the watch reports a change, a reading ends, or the time
   `Due` named comes (the next safety-net slot, every
   `source.refreshSeconds`; a bot folder no notification follows, every
   second; every 250 ms where there are no notifications). It reads when `Due` says so, and in between only keeps
   the 5-second heartbeat going. Each reading runs on its own goroutine:
   the source runs its commands outside the collector's order
   (`source.Request.Outside`), so that a reading of one part (the mail)
   never waits for a reading of another (the sessions), and a change that
   comes while its part's command runs is read by a second command beside
   it (an answer older than one already kept is dropped), while the rest of
   every reading (deciding what to read, putting the observation together,
   applying and publishing it) happens one reading at a time, in the order
   the observations were put together; the picture's time never goes back.
   The source's safety net (`source.Refresher`) and the collector's own
   interval (`source.Interval`, asked each time) follow
   `source.refreshSeconds`, which the collector passes on at start and at
   once on every reload of the configuration.
   The first reading, and the first after a pause, run alone. Other
   sources (the demo) are read on a fixed interval (every second). So new
   mail, statuses and links reach the page as soon as Orca's command has
   answered (measured in `DATA-SOURCES.md`). With no subscriber its loop
   blocks without any timer, nothing is watched and `Due` is never asked;
   the watch stops when the last page leaves (`Subscription.Close` wakes
   the loop at once). Each reading:
   - checks the configuration file and the roster file for changes (same
     gate: never while nobody watches; see "The roster file" below);
   - adds new mail and happenings (deduplicated) as events;
   - derives every bot's status (below) and turns state changes into events;
   - hands every event that is new to the history to the history file
     (below), which appends it on its own goroutine;
   - pushes `activity`, `state` or `heartbeat` messages to subscribers.
     Both the heartbeat and the state carry the freshness table
     (per source, its normal interval, last successful check and last
     change; sources that live outside the collector, such as the board,
     the containers and the PR drafts, report through `collector.Pulse`
     and are listed only while watched). The page names a source stalled
     after 3 missed intervals, or the heartbeat after 30 s.
   A failing, slow (20 s timeout) or panicking source keeps the last good
   picture, sets `delayed`, shows a calm notice and retries with doubling
   back-off up to 60 s.
3. The **server** sends a snapshot on `GET /api/snapshot` and streams
   updates on `GET /api/stream` (Server-Sent Events).

### Status model

- `working`: a session of the bot runs and reported within
  `source.staleAfterMinutes` (default 30). A running but silent session is
  stale: the bot is not working and `stale` is true. A session with a
  running helper is never stale: it reports nothing itself while it waits
  for its helper.
- `waiting`: the bot asked a question (mail type `question`) that has no
  reply (a mail answering it, or any later mail from the asked bot back),
  and it is not working. `waitingFor` lists who it waits for.
- `sleeping`: nothing running and nothing pending ("idle" in the top bar).
- `unknown`: the source does not know the bot.
- `since` comes from the source's own timestamps, so it survives a restart
  of the monitor. Working: when the current running streak began (the
  earliest start of its running sessions, kept from the previous reading
  while the bot stays working, so one session taking over from another or
  a next turn does not reset it). Waiting: the oldest open question.
  Sleeping: when its last real work ended, the newest of the source's
  `LastActive` (last chat activity, last mail sent) and the `Ended` time
  of its finished sessions (the end of their last turn). A session's
  `Updated` time is never used for it (it moves without work); only a
  stale session's last report, or a source that cannot tell `Ended`,
  falls back to it.
- A `since` that is not known is never made up: not from when the
  program, the collector or the page first saw the bot. While the source
  says a sleeping bot's `LastActive` is not complete yet
  (`LastActivePending`: the orca source has not had an answer to the
  bot's chats since the program started, and its newest chat may be
  newer than anything else read), and whenever no time is known at all (a
  sleeping bot with no turn, chat or mail known; a running session
  without a start time), `since` is `null` and `sinceUnknown` says why
  (see "State" below); the page then shows the state word alone.
- `helpers` counts running helpers of fresh sessions only.

### Events

No page draws these sentences now: they are served (`/api/snapshot`, the
stream) and kept in the history file.

Mail sentences follow the subject first, because bots send most work as
type `question` whatever it is (the mail type decides only waiting). In
this order of rules:

1. A **reply** (it answers another mail, or its subject starts with `Re:`
   or `AW:`): with a review verdict and a `REVIEW` subject (or no known
   kind) "approved a change" / "sent a change back"; otherwise "reported
   back to A".
2. A **known upper-case subject prefix** from the configurable table
   (`TASK` "delivered a task to {to}", `ROUTE` "routed a request to {to}",
   `REVIEW` "asked {to} to review a change", `CLEANUP`, `REPORT`,
   `QUESTION`, `ANSWER`, `FYI`, plus the file's `mailPhrases`). Prefixes
   may have several words (`NEEDS REVIEW`); the longest matching prefix
   wins, and a prefix never matches the start of a longer word. A verdict
   in such a mail is ignored: review requests often quote both verdicts as
   instructions.
3. **No known kind**: by type: `question` "asked B a question", `handoff`
   "handed a report to B", `status` "reported back to B", anything else
   "sent a message to B". A verdict outside a reply is ignored.

Leading `Re:`/`AW:`/`Fwd:`/`FW:`/`WG:` markers are dropped before the
prefix is looked up (only `Re:`/`AW:` mark a reply). The rest of the subject
(after the prefix) is the redacted one-line `subject` excerpt (at most 60
characters).

State sentences: "started working", "went idle", "is waiting for B and C",
"started a helper". Happenings: "wrote a work note", "updated its task
list", "updated its bug list", "updated its instructions", "deleted <name>"
(only the last path element). State sentences come from the live source
as the changes are read (as soon as Orca's command answered), from the
second reading after start on.

Scheduled rounds and last activity, from the source's
`BotObservation.Runs` and `LastActive`:

- A finished round: "<Bot> finished its round" (kind `round`, the job's
  name as `subject`); a failed, timed-out or cancelled one: "<Bot>'s <job>
  failed" (kind `roundfailed`, the reason as `subject`, redacted). Each is
  one line, its id `r<hash of Orca's run id>`, dated by the run's end;
  like mail, a round that turns up more than a minute before the previous
  good reading is old news and joins quietly.
- Rounds the wake-up check skipped with nothing to do are no lines of
  their own: per bot and local day one line "<Bot> checked 38 times,
  nothing to do" (kind `checks`, id `k<hash of bot and day>`), dated by the
  day's last check.
- A bot's last activity (chat, finished turn, mail): "<Bot> was last
  active" (kind `lastactive`, id `a<hash of bot>`), only while the history
  holds no newer line of the bot (once one comes, the line goes,
  `History.Remove`), and only with a history file (so a history that Orca's
  cleanups emptied is not blank).
- Summaries and last activity change: a newer version (a later last check,
  a later activity) replaces the line in the history (`History.Replace`)
  and is appended to the record as a new version; a version that is not
  newer than what the history or the record holds, or that was offered
  before, is left out, so a history Orca pruned never lowers a count and
  nothing is sent again and again. In a live reading the changed and the
  removed lines go with the reading's new lines in its `activity` message
  (`replaced`, `removed`); otherwise a fresh snapshot carries them.

Every event carries the real time of its change, from the source: a
mail's sending time, a file's modification time (work notes, task list),
and for state sentences the source's own times: "started working" the
start of the running streak, "went idle" the end of its last work (the
end of its last turn, its last chat or mail), "is waiting for" the newest
of the questions that made it wait (not before its work ended when it was
working), "started a helper" the helper's start, "<Bot>'s helper
finished" the helper's end where the source tells it (a settled
sub-agent's `settledAt`, a finished helper worker's last state change),
else the end of the bot's work when it went idle too. A state time is
kept within the span in which the change must have happened: not before
the previous good reading (which still saw the old state) and not after
now; one the source cannot tell is dated now. So a live state line is
never dated before the reading the page last got. The one exception is
a helper's end that the source gives: a settled sub-agent's `settledAt`,
or, for one the orca source kept running while it was missing, the first
reading that missed it. A session or helper that a status answer merely
leaves out is not taken as ended: the orca source keeps it running until
two status readings at least 15 s apart miss it (see
`DATA-SOURCES.md`, "A helper that never stopped is never logged as
finished"), so a short gap in the answers logs no "helper finished" /
"started a helper" or "went idle" / "started working" pair; it holds
nothing back at the first reading after a pause.

The first reading after start is the starting picture, not news: its mail
joins the history quietly, it makes no state lines, the bots' folders
only get a baseline, and it publishes a fresh `snapshot`. Nothing at all
is read while nobody watches, so the first reading after a pause (the
last page left in between, or no good reading for more than 5 intervals;
for a `source.Trigger` source, which reads at least once per interval
while watched, 2 intervals: 30 s for orca at the default
`source.refreshSeconds`, twice the interval when it is longer than 15 s) must find everything that
changed meanwhile: the collector marks it `source.Request.Resume`, the
orca source then reads the full status and the inbox together (whatever
its data files said, which nobody looked at) and scans the bots' folders,
and every change since the previous good reading becomes its event with
its real time, in time order: who started working or went idle, who waits
for whom, helpers started and finished, mail, work notes, task lists. The
page gets them in a fresh `snapshot` (newest first, no animation), not as
a burst of live messages. Such a reading also starts the status afresh: a
working bot's streak is not carried over a time nobody watched. What
started and ended entirely within the gap leaves no state line (the
source keeps only the latest state; an idle bot's "since" moves). Mail
that only turns up (or can only be told apart) more than a minute before
the previous good reading, for example when a chat list read later
resolves an older sender, is old news as well: it joins the history
quietly with a fresh `snapshot` instead of animating (`LateMail`).

The history keeps the newest 300 events overall plus the newest 30 of every
team, so a quiet team still shows its last events. It holds each event id
once (`History.Add` refuses an id it holds). Mail is remembered for 24
hours (at most 5000) for waiting detection and deduplication; the links
come from the history itself (below).

### The history file

Orca prunes its own mail history, so past activity must not depend on what
Orca still holds. `activity.Record` keeps every line in a file
of the program's own, beside the configuration file
(`config.ActivityLogPath`: `activity-log.jsonl` beside a `config.json`,
`<name>.activity-log.jsonl` beside any other `<name>.json`), opened by
`cmd/agent-monitor/main.go` only for the live orca source with a configuration file and
`activityLog.record` on (the default).

- **Format.** JSON lines: a header
  `{"format":"agent-monitor activity log","version":1,"started":"<time>"}`
  (since when it has kept lines: when it was made; for a record from before
  `started` was written down, its oldest line), then one event per
  line with the fields of an Event below (`id`, `time`, `kind`, `bot`,
  `to`, `teams`, `mail`, `text`, `subject`). Every line is checked when
  read (ids, kinds and bot ids of the expected shapes, a time and a
  sentence) and its texts are redacted when written and again when read.
- **Identity.** A line is identified by its id, made from what the line
  is, never from a counter of the run: a mail line `m<hash of Orca's
  message id>`, a file line `h<hash of its file, kind and time>`, a state
  line `e<bot's place><kind's step><hash of its time and sentence>` (the
  beginning keeps lines of the same time in the order they were made, as
  the history orders ties by id; with the bots in another order the same
  state line would get another id, but a state line is never made again
  after a restart: the first reading makes none). So a line the record
  gave back and the source still holds is one
  line: the history refuses the id, the collector neither sends nor
  animates it, and the record does not append it again. A line whose
  content changes (a day's summary, a bot's last activity) is appended
  again with its id; the last one is the line, older versions are left
  out when read and dropped when the file is rewritten.
- **Never read whole.** The file is read line by line. In memory the
  record keeps per line only its id, time and a hash of its content (to
  leave out what it holds and old versions), per local day a count and its
  earliest time (to find the days that hold lines), and at the start only
  the newest lines the history holds.
- **At start.** `OpenRecord` returns the newest lines (the newest 300 and
  the newest 30 of every team, within the retention), oldest first;
  `collector.New` (`Options.Restored`) puts
  those whose bots the configuration names into the history (with today's
  teams, redacted again), before the first reading. The first snapshot
  carries them like any other history.
- **Appending.** `Record.Add` queues the events that enter the history
  (also the quiet ones) and returns at once; one goroutine of the record
  appends them, each line with one write ending in a line break (`0600`
  file). It blocks while there is nothing to write (no timer).
- **Older lines.** `Record.Range(before)` names the next page
  before a time: the newest seven local days that hold such lines (days
  without lines are skipped), `{before, from, to}`; `Record.Older(before)`
  reads that page from the file (at most 10,000 lines, the newest), newest
  first, with the next page (`null` at the record's start).
  `Collector.Older` answers them as the history does (bots the configuration
  names, today's teams, redacted again) for `GET /api/activity/older`.
- **Limits.** `activityLog.days` (default 365; `0`: by size only) and
  `activityLog.maxMB` (default 20), applied at start and, while running, when lines are
  appended: a line an hour past the retention, or a file past the size
  limit, makes the writer rewrite the file with what is kept (the newest
  lines up to three quarters of the limit). A reload changes both at once
  (`Record.SetLimits`).
- **Safety.** One writer: the record is written only while the process
  holds an exclusive lock of the operating system on `<record>.lock`
  (`flock` on macOS, Linux and the BSDs, `LockFileEx` on Windows),
  released by the system when the process ends, also on a crash; a second
  program on the same record serves its lines and adds none (an `info`
  notice says so). A crash can leave at worst a last line without a line
  break, which the next start drops without a notice. Rewrites write
  `<record>.tmp`, sync it, rename it over the record and sync the folder.
  A file that cannot be read otherwise (a line that is not one, a missing
  header) is renamed to `<record>.corrupt-<UTC time>`, its readable lines
  start a new record, and a `warn` notice (`record`) says so; a folder it
  cannot write, or a record of a newer format (left untouched), is a
  notice too. Nothing about the record is ever fatal.

## Browser API

All endpoints are on `http://127.0.0.1:<port>/`. All JSON uses camelCase
keys; times are RFC 3339 strings in UTC; optional times are `null`.

### `GET /api/snapshot`

The full picture (`model.Snapshot`). `Cache-Control: no-store`.

```json
{
  "app": {
    "name": "agent-monitor", "version": "1.0.0", "source": "demo", "demo": true,
    "example": "studio", "build": "3f9c0a1b2c4d5e6f",
    "features": { "containers": true, "prDrafts": false, "weather": false },
    "ui": { "theme": "dark" }
  },
  "serverTime": "2026-12-07T07:42:16.091773Z",
  "teams": [
    { "key": "core", "label": "Coordination", "color": "#c4a7e7" },
    { "key": "harbor", "label": "Harbor", "color": "#d4a72c" }
  ],
  "boxes": [],
  "bots": [
    { "id": "maestro", "name": "Maestro", "parent": "", "depth": 0, "role": "coordinator",
      "description": "Routes every request to the right team.", "model": "Large model, high effort",
      "character": "slime", "item": "moons", "team": "core", "project": "", "box": "" },
    { "id": "harbor", "name": "Harbor", "parent": "maestro", "depth": 1, "role": "manager",
      "description": "Runs the Harbor team.", "model": "Large model, medium effort",
      "character": "slime", "item": "beret", "team": "harbor", "project": "", "box": "" }
  ],
  "state": { "...": "see State below" },
  "events": [ { "...": "see Event below; newest first" } ]
}
```

- `app.example`: the built-in example in use, omitted otherwise.
- `app.theme`: the theme pack in use, `{id, name, builtin, problem}`: `id`
  changes with every new version of the pack (it is the bundle's `id`),
  `builtin` is `"default"` or `"example"` for a built-in pack and `""` for
  a folder, `problem` (redacted, `""` when none) says what is wrong with
  the chosen pack while the last good one stays in use. A new pack, or a
  change of its problem, sends a fresh `snapshot` stream event; the page
  fetches `/theme/bundle.json` again when `id` changed.
- `app.build`: identifies this build of the program (16 hex digits of a
  SHA-256 of its own executable file, or of the version and the embedded
  web files when that cannot be read). A page that sees a different build
  in a later snapshot reloads itself once (see "Live data in the page").
- `app.timeZone`: the weather place's time zone while the weather mood is
  on (the logo sleeps from 21:00 to 08:00 there); omitted otherwise.
- `app.features`: which optional sections are switched on (containers
  section; PR drafts folder configured; weather mood).
- `app.ui.theme`: the configuration's default appearance (`ui.theme`:
  `"dark"`, `"light"` or `"system"`), for an open page whose browser has
  made no choice of its own; it follows a reload of the configuration.
- `teams`: teams in order of first use by a bot, with label and colour
  (from the file or a default palette). Bots without a team have `team: ""`.
  Every project is a team too, marked `"project": true` (one entry, also
  for a project split into parts), with its `repos` and `prPreviews` for the
  PR previews' project filter.
- `boxes`: the projects and their parts, in order (empty without projects;
  no page draws them): `{key, team, label, about, color}`. `key` is the project's key, or
  `<project>/<part>` for a part of a split project; `team` is the
  project's key (its chip); `label` is the project's label (the team's
  name), followed by " · " and the part's label for a part; `about` (left
  out when empty) is the part's own name or purpose, else the project's;
  `color` is the part's colour, else the project's. The parts of a project
  are listed together. A project's entry in `teams` carries its `about` too
  (else its parts' `about`s).
- `bots`: configured bots in display order. Exactly one has `parent: ""`
  (the top). `depth` is 0 for the top. `item` is the whole look the
  mascot wears under the theme in use (`Config.ItemOf`, see "Which item a
  bot wears" in [THEMES.md](THEMES.md)): the file's setting as written;
  for a bot of a project its part's (else its project's) emblem, when the
  theme offers it, joined with the role marker from the theme's
  `looks.markers` by `+` (`"mushroom+pinwheel"`); for the top bot of a
  setup with projects the theme's `looks.top`; else the item the role's
  words pick from `looks.roles`, or `""`. `character` defaults to
  `"slime"`. `team` is the bot's team key, which for a bot of a project is
  the project's key; `project` is its project and `box` the key of its entry
  in `boxes` (both `""` outside projects).

- `record`: only with the history file:
  `{started, older, olderRemoved, lastCheck}`. `started`: since when the
  file has kept lines;
  `older`: the first page of older lines before the oldest of the newest
  window (`{before, from, to}`, see `GET /api/activity/older`), `null` when
  the window shows everything; `olderRemoved`: the source knows of activity
  from before `started`; `lastCheck`: the newest round the wake-up check
  skipped with nothing to do, or `null`.

### State (`snapshot.state`, and the `state` stream event)

```json
{
  "serverTime": "2026-12-07T07:42:08.081754Z",
  "updatedAt": "2026-12-07T07:42:08.081754Z",
  "delayed": false,
  "notices": [ { "id": "demo", "level": "info", "text": "Demo data: the team and its activity are invented." } ],
  "status": {
    "beacon-reviewer": {
      "state": "working", "since": "2026-12-07T07:41:05.927Z",
      "waitingFor": [], "helpers": 1, "helperInfo": ["Run the long test suite"],
      "helperList": [ { "id": "h52c0e1d9a7b3f4e6", "kind": "subagent", "what": "test runner",
                        "asked": "Run the long test suite", "started": "2026-12-07T07:41:15Z", "state": "running" } ],
      "activity": "Writing the change",
      "lastSaid": "Finished; the summary is in my notes.",
      "notes": ["Checked the nightly build; all green.", "Cleaned up the task list."],
      "jobs": [], "stale": false
    },
    "beacon": {
      "state": "sleeping", "since": "2026-12-07T07:41:04.927Z",
      "waitingFor": [], "helpers": 0, "helperInfo": [], "activity": "",
      "lastSaid": "Handed the task on.", "notes": ["Moved two tasks to done."],
      "jobs": [ { "name": "Evening check", "schedule": "daily at 10:00", "enabled": true,
                  "lastRun": "2026-12-06T09:00:00Z", "lastResult": "ok",
                  "nextRun": "2026-12-07T09:00:00Z" } ],
      "stale": false
    }
  },
  "counts": { "working": 5, "waiting": 1, "sleeping": 13, "unknown": 0, "helpers": 1, "total": 19 },
  "links": [
    { "a": "harbor", "b": "harbor-reviewer", "last": "2026-12-07T07:42:09.133Z", "count": 29 }
  ],
  "live": { "notified": true, "polled": [], "refreshSeconds": 15, "changedAt": "2026-12-07T07:40:01.5Z" },
  "sources": [
    { "id": "workspaces", "name": "Workspaces and sessions", "command": "orca worktree ps",
      "affects": "who is working, their helpers and what each bot is doing", "ok": true,
      "failingSince": null, "lastGood": null, "reason": "" },
    { "id": "jobs", "name": "Scheduled jobs", "command": "orca automations",
      "affects": "the scheduled jobs", "ok": false,
      "failingSince": "2026-12-07T07:30:00Z", "lastGood": "2026-12-07T07:28:00Z",
      "reason": "exit code 2 · not signed in" }
  ]
}
```

- `updatedAt`: the last good reading (`null` before the first). The page
  shows "checked now / 4s ago" from it.
- `live`: how the picture is kept current. `notified`:
  everything the source reads is followed with change notifications right
  now (`source.WatchReporter`; false for a source read on a timer, like
  the demo); `polled`: what is looked at by polling instead, in plain
  words; `refreshSeconds`: the safety net's interval (0 for a source
  without one); `changedAt`: when the picture (statuses, counts, links,
  weather, or new events) last changed, `null` before the first change
  since the program started. Neither `changedAt` nor the clocks make a
  `state` message by themselves; a change of `notified` or `polled` does.
- `delayed`: the last reading failed; the picture is the last good one.
- `notices`: calm messages, at most one per `id`, in this order:
  `delayed` (warn), `config` (warn: the file became invalid; the last good
  settings stay), `theme` (warn: the chosen theme pack has a problem; the
  last good pack stays), `designs` (warn: the pack in use stopped having
  an emblem or item the configuration names; those bots wear nothing for
  it; a reload naming one is refused with a `config` notice instead),
  `record` (warn: the history file was set aside or cannot be written;
  info: another program writes it), `restart` (info: changed
  settings that need a restart),
  `demo` (info).
- `status`: one entry per configured bot. `state` is `working`, `waiting`,
  `sleeping` or `unknown`. `since` is when the bot entered its state, or
  `null` when that is not known; it is never a time the program or the
  page made up. For `unknown` it is always `null`; for the other states a
  `null` comes with `sinceUnknown` (left out otherwise):
  `"pending"` while what it comes from is still being read (after the
  program started, until the bot's chats answered: in the first reading,
  or, when they did not answer then, in a reading soon after), or
  `"none"` when nothing read tells it (a sleeping bot with no known turn,
  chat or mail; a running session without a start time). For example
  `{ "state": "sleeping", "since": null, "sinceUnknown": "pending", ... }`.
  `waitingFor` holds bot ids (in configuration order), only while waiting.
  `helpers`/`helperInfo` (short descriptions) only while working.
  `helperList` details the running helpers (at most 12): `id` (stable
  while it runs: from the source's own id, else from what is known about
  it), `kind` (`subagent` or `worker`), `what` it is, what it was `asked`
  (redacted, one line, may be `""`), when it `started` (or `null`) and
  `state` (`running`). All text
  is redacted and on one line: `activity` (at most 140 characters),
  `lastSaid` and `notes` (at most 200, newest first, at most 3; the
  latest work notes, also those written before the monitor started). `jobs`
  `schedule` is in plain words when it was a cron expression.
- `counts`: `working`, `sleeping` and `helpers`; `waiting` and `unknown` are
  counted separately.
- `links`: bot pairs with a mail among the history's events (the events a
  snapshot carries), newest first (at most 200): `last` is the newest such
  mail, `count` how many. `a`/`b` are in configuration order. No page draws
  them.
- `sources`: the health of every part of the data source, for the popover
  of the page's status button. A source made of several commands (the
  orca source: `workspaces`, `mail`, `roster`, `chats`, `jobs`) reports
  each part that has run (`source.Reporter`); a part fails while any of its
  commands failed the last time it ran. A reading that fails for a reason
  no part explains (the 20-second limit, a panic), and a source without
  parts (the demo), add an entry `reading`. `failingSince`, `lastGood` and
  `reason` are set only while a part fails, so a healthy source never
  changes the state. `reason` is short, plain and redacted: "no answer
  within 8 s", "exit code 2 · <first line of the error>", "the orca command
  was not found", "unexpected output (not JSON)". The popover names each
  entry with `ok: false` and its reason, and one that has failed for three
  intervals counts in the button's "Delayed · N". `affects` says what is
  late; the page does not draw it.
- `weather`: the optional weather mood, `{label, condition, mood, day,
  at}`; omitted while it is off or nothing is known (see "The weather
  mood" below).

### Event (`snapshot.events`, and the `activity` stream event)

```json
{
  "id": "m897256a0a4c2aa3b",
  "time": "2026-12-07T07:42:09.133Z",
  "kind": "task",
  "bot": "harbor",
  "to": ["harbor-reviewer"],
  "teams": ["harbor"],
  "mail": true,
  "text": "Harbor delivered a task to Harbor-Reviewer",
  "subject": "tidy the release notes"
}
```

- `id`: unique and stable, also over restarts of the program (use it to
  deduplicate; see "The history file").
- `time`: when the change happened, by the source's own times (see
  "Events"), also for changes found after a pause.
- `kind`: `task`, `route`, `review`, `approve`, `sendback`, `report`
  (replies, `REPORT`/`ANSWER` subjects, handoff and status mail without a
  known subject), `question`, `mail` (other subject phrases and unknown
  types) (mail kinds); `working`, `idle`, `waiting`, `helper` (started),
  `helperdone` ("<Bot>'s helper finished"; helpers are told apart by id)
  (state kinds); `note`, `tasks`, `bugs`, `instructions`, `deleted` (file
  kinds); `round`, `roundfailed`, `checks`, `lastactive` (scheduled rounds
  and last activity, see "Events").
- `bot`: the actor (the sender for mail). `to`: other bots involved (the
  receiver for mail; the awaited bots for `waiting`).
- `teams`: team keys of the bots involved (bots without a team add none).
- `mail`: true when a message travelled from `bot` to `to[0]`.
- `text`: the sentence without time. `subject`: optional short subject to
  show after it as `": <subject>"`; `""` when there is none.

### `GET /api/stream` (Server-Sent Events)

`Content-Type: text/event-stream`. The stream starts with `retry: 3000`,
then sends events with an increasing `id:`:

| event       | data                                   | when |
|-------------|----------------------------------------|------|
| `snapshot`  | a full Snapshot (as `/api/snapshot`)   | first message of every connection; again after the first reading, after a pause (the last page left, or no good reading for a while: see "Events"; its events then hold the changes of the pause with their times), when old mail joined the history quietly and after a configuration reload. Replace everything. |
| `state`     | a State                                | the picture changed (statuses, counts, links, notices, delayed). Replace `state`. |
| `activity`  | `{"events": [Event, ...], "replaced": [Event, ...], "removed": ["<id>", ...]}` events oldest first; `replaced` and `removed` only when there are some | new events, which the page keeps (newest first) and no page draws. `replaced`: newer versions of lines (a day's summary that counted on, a bot's last activity): put each in place of the line with its id, by time; `removed`: ids of lines that went (a last activity with newer lines). |
| `heartbeat` | `{"serverTime": "...", "updatedAt": "..." or null, "delayed": false, "changedAt": "..." or null, "sources": [...]}` | every 5 s while nothing changed. Refresh the live text ("Updated … ago" or "Delayed · N") and the popover's table. |
| `pushes` | `{"names": ["work", "pipeline", "memory", "usage", "system", "job"]}` | right after the `snapshot` of every connection (so also after a restart of the server, a new epoch), and to every stream when the list changes. It names the pushed events the server follows now; a page polls for the others. |
| `job`       | none (a stamp)                         | a file of the run folder of a job changed; followed for the jobs whose document was read in the last two minutes (three at most). Read the open job again. |

Comment lines `: keep-alive` arrive every 25 s. When a browser falls behind
(32 queued messages) the server closes its stream; `EventSource` reconnects
by itself and receives a fresh `snapshot`, so the page never has to replay
anything. At most 64 streams are open at once (`503` beyond).

**Batching (`internal/server/coalesce.go`).** Each connection
merges what the collector publishes before writing: the first message after
a quiet moment goes out at once (after a 3 ms gather so one reading's
messages go together), later ones wait for the 50 ms window of the last
write. `state`, `board` and `heartbeat` keep only the newest; `activity`
and `boardact` join their lists (every event stays, in order; a line a later
message replaces or removes is changed or taken out of the earlier list); a
`snapshot` replaces everything waiting except `entities` deltas. A message
that merged into a waiting one moves to the end of the queue, so revs stay in
order. So a stream carries at most about 20 messages a second, whatever the
team does.

The page should use one `EventSource("/api/stream")` and never poll.

**Pushed data.** While a stream is open the server also sends `work`,
`pipeline`, `memory`, `usage` and `system`. Each is a stamp (the envelope
below and nothing else: fetch the endpoint again), except that `work` carries
the whole feed when that is at most 64 KiB. They come from file watches on the
work system's home (`ASYS_HOME`, from `work.asys.env` or the server's own
environment; `work.asys.watch` names other paths per event), so without it a
page keeps its own polls. A waiting one is replaced by a newer one, and it
waits only for the 3 ms gather, never for the 50 ms window.
Two events of one file watch are at least 250 ms apart: from quiet a change is
sent at once, and within a burst the last one is sent at the latest 250 ms after
the one before. A change reaches the stream within 100 ms in the median (`make
freshness` measures it and fails over that). The drafts scan, while its folder
is watched, runs on a safety timer of 60 s only. The work command, when every
file it reads is watched (it is the `status` command of `work.asys.bin` reading
the watched home), is read while a stream is held on every change and at the
latest after 5 s, or ten times as long as its last run took; `work.interval`
does not count then. `interval_s` says that time in whole steps of 5 s. Each
reading is told at once with a `heartbeat`, at most one a second, so the age a
page shows is that of the last reading. Any other command keeps `work.interval`; beside a watched
home it is still named in `pushes`, because the server reads it on that interval
while a stream is held and sends what differs. The timer is for
what the status command shows that is not a file of the home: whether a reviewed
repository changed since its review, and what only moves with the clock. With no
stream held nothing runs. A snapshot holds none of these
events, so what waits of them goes out before it.

**When a command runs.** Only for a question somebody has open. The work feed
is shown on every page, so its question is open exactly as long as a stream is
held: it opens with the first stream, which reads it at once, and closes when
the last one goes. While it is open every change ends in a reading that starts
after the change, and the feed is sent when it differs. A command whose files
are not all watched also runs every `work.interval`, and `pushes` does not name
it. A `GET /api/work` with no stream held has it read once and keeps nothing
open. For every other question a change only marks the answer as old and sends
a bare stamp, and the page that shows it asks. Without file watches the
pipeline timer runs only within 10 s of `GET /api/v3/pipeline` (or for a client
that follows entities), and the page keeps its own timer.

| Question (command) | Asked by |
|---|---|
| work (`work.command`) | every page (the source chip of the top bar), the Agents canvas, coordinator documents, the System page's feed line |
| pipeline (`pipeline`) | Agents page, open documents |
| `task show`, `worker show` | an open task or job document, a report it names, the list of a task's reports, the Agents drawer |
| `memory graph`, `memory read`, `memory search` | Memory page, a coordinator document's lessons |
| `usage report` (two), `auto quota` | Usage page |
| `status`, `auto status` | System page |

So with the Agents page alone the questions are work and pipeline; a document
adds its own, and each other page adds its row to the work feed.

**Pacing** (`internal/runlimit`). One run at a time for each question. The work
feed rests 250 ms, or as long as its last run took, and takes no place from the
others, so whatever else is asked a change is on its way to the page within the
running run, that rest and one run. Of the other questions three run at once in
all. From quiet a question is run at once. While it is asked again and again, a
run starts at the earliest 250 ms, and at the earliest four times as long as the
last one took, after that one ended; with n questions repeating (n over 2) it
waits 2n times as long, so that these stay under half of one processor. The work
feed can take up to half of one processor besides.
A job or task page's first read, the first read of a task's report list and the
first read of an Agents drawer say that the reader has just clicked
(`?click`): its commands rest only 250 ms after the last run. Questions nobody
clicked for hold at most two of the three places, so a click finds one. The
list of a task's reports asks `worker list --task` once for all the task's jobs
(it holds each job's result, `run_dir` and `cwd`); only a job that row does not
tell of is asked for by `worker show`, and that never with the click.
A request waits for that run; all who ask before it starts share it, so the last
change is always answered. A question nobody waits for any more is not run, and
a run that has begun is stopped once every request that waited for it has gone
(a page that is left ends its own reads, one `AbortController` for each page
view); a run that another request still waits for goes on.
`POST /api/refresh` ends every rest. The work feed and the System page share the
runs of `status --json` when `work.command` is exactly that command of
`work.asys.bin` on the watched home and both run it in the same environment.

**Envelope.** Every stream message, `GET /api/snapshot` and `GET /api/state`
start with three keys:

- `rev`: one counter per server run, rising with every message made. A client
  drops an HTTP snapshot whose `rev` is below the highest it has applied. No
  message has a second `rev` key (the board and suites views count their own
  changes as `viewRev`).
- `epoch`: a random id of the server run. Revs only compare inside one epoch:
  a client that sees another one drops what it holds and asks for everything.
- `server_time`: the server's clock at that message (RFC 3339, nanoseconds).

### `GET /api/state` and `GET /api/stream?entities=1`

The picture as records `{kind, id, rev, data}` (kinds `bot`, `meta`,
`pipeline`, `lane`, `task`, `job`), for a client that wants small changes
instead of the whole state. `rev` of a record is that of its last change.

`GET /api/state?since=<rev>&epoch=<id>` answers
`{rev, epoch, server_time, prev, live, full?, upsert, remove: [{kind, id}]}`:
the changes since `rev`, merged, with `prev` equal to `since`. It answers
every record (`full: true`) when `since` is missing or 0, `epoch` is missing
or of another run, or `since` is newer than the server or older than its
history (256 deltas, 8,192 records). A `since` that is not a whole number is
`400`. `live` is true when an `entities=1` stream keeps the table current;
otherwise the sources are read before the answer.

With `entities=1` the stream sends no `state` event but `entities` events:
`data` is one delta (never `full`). Apply `remove`, then `upsert`. `prev` is
the `rev` of the delta before it; a `prev` above the held rev, a new `epoch`
or a reconnect means: ask `GET /api/state?since=<held rev>&epoch=<held>`. A
delta above 256 KB comes as consecutive events with the same `rev`, each with
`part` (1 to `parts`) and `parts`; apply them together once all are in, and
drop unfinished ones when the connection ends.

Remote requests may use neither `GET /api/state` nor `entities=1`.

### `POST /api/refresh`

The one Refresh button. It drops what is kept of every source, reads all of
them at once and answers when all are read:
`{"ok": bool, "sources": [{"name", "ok", "error"?}], "failed": ["<name>"], "epoch", "rev"}`.
`rev` is that of the last stream message before the answer: what is read after
the answer covers every message up to it, also one that arrives later.
Sources that are set up are listed, of `bots`, `board`, `suites`, `work`,
`drafts`, `memory`, `usage`, `system`, `pipeline` and `containers` (read only
while a page follows them). Each result goes to the open streams as soon as it
is there: `memory`, `usage`, `system` and `pipeline` send their stamp every
time, the others send their event when something changed. A call while one
runs waits for it and gets the same answer; a source that does not answer in
60 s is listed as failed. It needs the session token and the server's own
`Origin`, like other changing requests, and is refused to remote requests.

### `GET /api/v3/document/{id}?name=` and `GET /api/v3/documents/{id}`

The Markdown reports that the agent system's jobs write. The first hands over
one report, read only: `id` is a job or a task and `name` the report's name as
that job's result, or the task's delivered line or criteria, writes it. The
server looks the name up in that text and never takes a path from the page.
It opens only a regular `.md` file of at most 1 MB that lies, after every link
is resolved, in the folder of the task's own project (`work/<project>/`) or in
the task's run folder (`runs/<task>/`) of the home named in the settings; a
job or task that `asys` masks has none. Its text is redacted. The second lists the reports of a task's jobs. Refusals and
shapes: [v3/PIPELINE-API.md](v3/PIPELINE-API.md), "Written reports".

### `GET /api/activity/older?before=<time>`

Only with a record. One page of older lines of the activity
log: `{"events": [Event, ...], "next": {"before", "from", "to"} or null,
"start": "<time>"}`, the lines of the newest seven local days that hold
lines before `before` (an RFC 3339 time), newest first; `next` names the
page after it (`from`/`to` are days, "2026-12-04", from the newest to the
oldest), `null` at the record's start; `start` is since when the record
has kept lines. A `before` that is not a time answers `400`. Read only;
`Cache-Control: no-store`.

### `GET /api/session`

`{"token": "<64 hex characters>"}`: the per-run secret for state-changing
requests (container controls). It is random per run, kept in memory only and
never logged. Send it back in the `X-Agent-Monitor-Token` header.

### Static files

Everything else under `/` is served from the embedded `web/` folder
(`/` is `index.html`). The page itself gets the configuration's
`ui.theme` written on its root element (`<html data-ui-theme="light">`,
only one of the three values; the configuration file is looked at first,
so a page opened after a change gets the new value) and an `ETag` of
that version, so its first script can set the theme before the first
paint (see "Appearance" below). The page also carries what its first frame
needs ("A seamless reload", below). Content types come from a fixed table (`.html`,
`.css`, `.js`/`.mjs` as `text/javascript`, `.svg` as `image/svg+xml`,
`.png`, `.ico`, `.json`, `.webmanifest`, `.woff2`, ...). Files and folders
whose name starts with `.` are never served, folders are not listed.
Responses carry an `ETag` and `Cache-Control: no-cache`. Text answers (`.html`,
`.css`, `.js`, `.json`, `.svg`, ...) are compressed with gzip from the standard
library when the browser accepts it (`Vary: Accept-Encoding`; the compressed
form of a file is made once and kept by its ETag, which gets a `-gz` suffix; a
request for a byte range is answered whole and plain).

`web/` holds the product only: the monitor page
(`index.html`, `favicon.svg`), its scripts and style sheets (`app/`), the
slimes (`slimes/`: the mascot engine in `slimes/engine/` and the library page in `slimes/catalogue/`, see `web/slimes/README.md` in the repository), the sections (`sections/`) and the copy of
KaTeX the PR previews load when a description has math (`vendor/`, see
[THIRD-PARTY.md](THIRD-PARTY.md)); nothing that
exists only for reviewing or testing, and no notes (the mascots'
documentation is `docs/MASCOTS.md`). `TestServedPathsAreTheProduct`
(in `make check`) starts the program as it runs, with the containers
section on, lists every path it serves (`Server.Routes`, the patterns
registered, and `Server.StaticFiles`, the files `GET /` serves) and fails
on any route or file outside its list of the product, on a file the
monitor page does not load (followed from `index.html` through its
scripts, modules and style sheets), and when a former review or test
page still answers. A new file of the interface is added to that list on
purpose.

The theme pack in use is served at two addresses of its own (same checks
and headers, `ETag` from the pack's id, `Cache-Control: no-cache`, not
passed through redaction); nothing else under `/theme/` is served:

- `/theme/bundle.json`: the theme file's fields as checked (`format`,
  `name`, `about`, `projectColor`, `items`, `aliases`, `looks`, `logo`,
  and `extends` when the pack builds on a built-in pack), plus `id`,
  `builtin`, `stylesheet` (whether there is one) and `drawings` (each
  drawing's checked markup, the inside of its root `<svg>`, by file name;
  inherited drawings as `@<built-in>/<file>`). Looking at the pack's files
  first, so a page that opens after a change gets the new version.
- `/theme/theme.css`: the checked stylesheet (empty without one).

Unknown `/api/...`
paths answer JSON `404`.

## Web interface

Plain HTML, CSS and JavaScript modules, no framework, no build step, no
packages. Under the Slimes look the page loads `slimes/engine/mascot*.js` and `mascots.js` (classic scripts,
global `Mascots`, the mascot engine: it fetches the theme pack in use from
`/theme/bundle.json` as it loads and adds `/theme/theme.css` to the page;
see [MASCOTS.md](MASCOTS.md) and [THEMES.md](THEMES.md)),
`slimes/engine/outfit-*.js` and `outfits.js` (classic scripts, global `MascotOutfits`, the logo's
outfits from the pack, inert until they are switched on) before the
module `app/main.js`, which starts the shell once the pack has come (or
after a few seconds without one). Nothing is inline, so the page runs
under the strict Content-Security-Policy above;
`TestPagesHaveNoInlineScripts` keeps it that way. No code ever comes from
a pack: the engine reads its data and its cleaned drawings, and keeps the
motion the pack declares as data in a style sheet of its own (CSSOM).

| File | What it does |
| --- | --- |
| `app/main.js` | starts the shell (once the theme pack has come) and lifts the veil when the first view is whole; imports the Agents section |
| `app/store.js` | the one `EventSource`, the data (`store.snapshot`, `store.state`, `store.events`), subscriptions, re-checks, the reload on a new build, the session token and `action()` for state-changing requests |
| `app/shell.js` | the top bar (notices, the live indicator, Refresh), the navigation rail, sections and routing, the one-second ticker, empty states |
| `app/page-head.js` | a section's head in the bar (title, kind, count, Back, controls) and what gives way where there is no room |
| `app/logo.js` | the logo mascot and its moods, the chip of the night and the weather, the tab's icon; fetches a new version of the theme pack when the snapshot names one (`app.theme.id`) |
| `app/freshness.js` | what the bar says of the data: how fresh, what stalled, what could not be read, where the numbers come from |
| `app/slimes.js`, `app/slimes-start.js` | what only the Slimes look draws with (`v3/slime-skin.js`, `v3/slime-still.js`, `app/logo-outfits.js`): a holder, empty until the module that imports them puts them there, run only under that look. Where one does not come, the page keeps or takes the Professional look and Settings says "Not loaded" (after such a start with the kept choice marked), and the next try asks at addresses with a new query, so that no held failure stands in its way; no script of the engine runs twice |
| `app/slimes-library.js` | the address `#/slimes-catalogue` under both looks; fetches the library under Slimes only, when this page is opened and never at a start, and says when it cannot be loaded, with Try again |
| `app/logo-outfits.js` | the logo's outfits on the live page: on or off from the snapshot's `features.logoOutfits`, the outfit for the night and the weather, handed to `slimes/engine/outfits.js` (which then times the face) |
| `app/tooltip.js` | the one tooltip of the page, for every element with `data-tip` (also in other sections) |
| `v3/agents.js`, `v3/agents.css` | the Agents section, the landing page (see "The Agents canvas") |
| `slimes/catalogue/index.js` | the hidden catalogue page `#/slimes-catalogue` (not in the rail): every mood, body, item and logo outfit, live |
| `app/util.js`, `app/icons.js` | small helpers (DOM, time formats, settings), line icons |
| `app/theme-boot.js` | the first script of the page (classic, in `<head>`, not deferred): sets `data-theme` and `data-look` before anything is painted, and writes the slime engine's files and `app/slimes-start.js` into a page that starts under the Slimes look (under Professional none is asked for; `app/look.js` fetches them on the change to Slimes) |
| `app/appearance.js` | the appearance after that: the browser's choice, the configuration's default from the snapshot, "Sync with system" live, the cross-fade, `onThemeChange` |
| `app/preferences.js` | the gear at the foot of the rail and the Settings dialog (Appearance, Power) |
| `app/power.js` | full power or battery saver, one choice for the page, its windows and a configured queue; `data-power="saver"` on the root element while saving |
| `app/tokens.css` | the colour tokens, one set per theme |
| `app/app.css` | all styles (every colour from `tokens.css`) |
| `favicon.svg` | the logo as the first tab icon (the page then sets the icon from the logo's mood) |

### Live data in the page

`store.js` opens one `EventSource('/api/stream')` and never polls. A
`snapshot` replaces everything; `state` replaces the state; `activity`
adds events (deduplicated by id, newest 500 kept); `heartbeat` refreshes
the live text. When
the browser gives up on the stream (for example a refused one) the store
reconnects itself with back-off; 15 seconds without any message, or an
error that is not followed by a reconnect within 4 seconds, counts as
disconnected (the live indicator says so and the logo looks worried). A
page hidden for a minute closes its stream and opens it again when shown.

**In the same frame.** Every pushed message is acted on in its
own handler: the top bar's notices, the live indicator and the logo's mood
are set before the handler returns.

**Re-checks.** When the page becomes visible, gets the focus, the computer
comes back online (`online`) or the page is restored from the back/forward
cache (`pageshow` with `persisted`; on `pagehide` the stream is closed so
the page may enter the cache), the store opens a fresh stream at once if
the current one is gone or down (resetting the back-off; a healthy one is
left alone).

**Always current.** The first snapshot's `app.build` is the page's build.
A later snapshot (every reconnect starts with one) with a different build
reloads the page once. A guard in `sessionStorage`
(`agent-monitor.reloaded`: the target build and the time) allows one
reload per target build and none within 20 seconds of the last, so a
mix-up can never become a reload loop.

**Test hooks.** `inject(name, data)` feeds a stream message,
`dropForTest()` drops the stream as a lost network would, and
`holdForTest(on)` holds it (closed and not reopened) so that made-up
states stay on screen. Only the browser checks use them.

### A seamless reload

A reload (F5, Cmd+Shift+R) and a first visit show either the complete first
view or the page's background, never a half-drawn page (bare slimes, empty
boxes). What carries it:

- **The first response holds the first frame's data** (`internal/server/page.go`).
  Where `index.html` has `<!--am-boot-->` the server writes, per request: the
  theme pack's stylesheet as `<style id="mascots-theme-css" data-v="<pack id>">`
  (style-src already allows inline styles; a sheet that could end the element
  is left to the link `slimes/engine/mascot-pack.js` makes), a `<link rel="preload"
  as="image">` for the first (sleep) sheet of each picture item (at most 8),
  and `<script type="application/json" id="am-boot">` with
  `{snapshot, theme, themeId}`: the picture as the stream's first message
  would carry it (`Collector.Peek`: never takes a reading; left out while it
  holds no bots) and the pack's bundle. A JSON data block is not a script, so
  the Content-Security-Policy stays as strict as before (`script-src 'self'`,
  no `unsafe-inline` for scripts); `<` is written as `\u003c` so nothing
  inside can end the block. The page is made per request, so its ETag is the
  hash of its bytes (a reload that finds the very same page is answered
  `304`) and it is compressed per request.
- **Nothing is fetched before the first render.** `app/theme-boot.js` (the
  first, classic script) parses the block into `window.AgentMonitorBoot`;
  `slimes/engine/mascots.js` takes the pack from it (so `Mascots.ready` is settled
  at once and every slime is drawn with its items from the start) and
  `app/store.js` takes the picture, so the first section draws in its first
  turn. The stream's first message then replaces the
  picture as after any reconnection (the stream starts after the first
  render and only updates). Every module the page imports at its start is
  named with `<link rel="modulepreload">`, so that none waits for the one
  that imports it (`web/preload_test.go`).
- **The veil.** `index.html` carries `<html data-veil>` and a small
  `<style>` that gives the body `opacity: 0` while it is set (the page
  background shows) and a 0.1 s fade when it goes. `app/main.js` lifts it
  (`AgentMonitorUnveil`) when the first view is complete: the picture is in,
  the sheets of picture items are loaded (at most 1.5 s), fonts are ready
  (at most 0.3 s) and, when
  nothing in the page's main area has been added or removed for 60 ms (at
  most 1.2 s). The marks `am:shell`, `am:picture`, `am:pictures`, `am:fonts`,
  `am:settled` and `am:unveil` (performance marks) say when each was reached.
  A script that fails or a program that does not answer never leaves the
  page hidden: `theme-boot.js` lifts the veil after 3.5 s anyway.
- **Measured** by a page-load check (BUILDING.md): on the machine
  the budget is set for (no throttling) the complete, opaque page is there
  within 300 ms, the server answers the page in about 2 ms, layout shift is 0
  and no visible frame is partial. With the processor slowed 4 times and 25 ms
  added to every request, the same reload showed 12 to 14 partial frames
  before this work and none after.

### Coming back to a hidden page

A page that was away for 5 s or more (another app or tab in front), or whose
stream closed after 60 s hidden, keeps showing the last known picture when it
is shown again, never defaults, and asks for a fresh one at once: on
becoming visible `app/store.js` opens a new stream (its first message is the
program's picture and its opening makes the program read; nothing waits for a
timer). Meanwhile `store.updating` is set and the top bar says "Updating..."
(not "Delayed" or "Connecting"). The program marks the picture a page gets
while nobody watched with `state.resuming` (`Collector.Subscribe`; cleared at
the next good reading), the page clears the hint when a state or snapshot
without it arrives (or after 8 s). A picture in which the program has not
read yet (`state.updatedAt` null: every bot unknown) never replaces what the
page already knows (`keepKnown`). Checked by a wake-up check (the
page hidden for real, another tab in front, 62 s; every frame afterwards).
The hint lasts only about 10 ms once the new stream is open, so the check
holds the stream's request (DevTools Fetch domain) until the first frame was
recorded: the first frame is then the last known picture whatever the speed
of the machine. `--stall MS` records the first frame MS late and `--no-hold`
does not hold the stream, to show what the hold is for.

### Smoothness budgets

The budgets and the stress scenario are in BUILDING.md. What keeps them:
stream batching (above) and the bounded parallelism and timeouts of every
external command (orca lanes, container stats `statsParallel`, round
timeouts).

### The Agents canvas

`v3/agents.js` is the section; `v3/canvas.js` with the `v3/canvas-*.js` files draws one box for each agent that
is running and the connections between them, as boxes under the Professional
look and as slimes (`v3/slime-skin.js`) under Slimes, from the work feed. The
pages draw no helper slimes and no script of the pages reads
`status[bot].helpers` or `helperList` (the stream still carries them). What is
running shows as jobs: `v3/agents-model.js` makes a box of each worker, a
running job of any kind (one that ended in the last few minutes stays, faded),
and links it to the coordinator or orchestrator that started it, and
`v3/layout.js` puts a coordinator's workers in a column under it.

Among many cards a slime that is not built shows its still picture
(`v3/slime-still.js`): the slime itself at rest, built for that moment where the
card's picture is, the styles the page computes for it written into a copy. So
it has the theme's tokens, the pack's own sheet and the top lane's orbit. One
is made of each design, mood and theme, again when the theme or the pack changes.

A bot of the top bot with no project and no bots under it may name a side of
the top bot (`"side": "left"` or `"right"` in the roster, the model's `side`).
The server checks the value and passes it on; no script of the pages reads it.

### Time rules

Every time comes from `Date.now()`. The logo sleeps from 21:00 to 08:00 local
time with a timer for the next boundary, and the tab icon follows its mood
(`Mascots.dataURL`).

### Appearance

The whole page is dark or light: the root element carries
`data-theme="dark"` or `"light"`, and every colour of every stylesheet
comes from custom properties defined once per theme: `app/tokens.css`
(`:root, [data-theme="dark"]` and `[data-theme="light"]`), and the PR
previews' GitHub colours in their own token blocks (`.pr-section` and
`[data-theme="light"] .pr-section`). The bare attribute selectors let a
subtree carry a theme of its own: the Settings cards draw their small
pictures of the page with the other theme's tokens that way.
`cmd/agent-monitor/main_colors_test.go` (in `make check`) reads every stylesheet the program
serves (but the vendored KaTeX) and lists every colour written outside
those token blocks (hex, the colour functions and CSS's colour names),
checks that every colour token has a dark and a light value, and that
docs/THEMES.md lists the tokens packs may use with their values. The
slime's outline, ground shadow and "z" letters take tokens through
classes (`.m-outline`, `.m-sh`, `.m-z` in `slimes/engine/mascots.css`); the drawn
values stay the dark ones, for pictures drawn without the page (the tab's icon).

**Before the first paint.** `app/theme-boot.js` is the first script of
`<head>` (classic, not deferred, before the stylesheets): it takes the
browser's choice (`localStorage` `agent-monitor.theme`, JSON as every
setting of `util.js`), else the configuration's `data-ui-theme` that the
program wrote on the root element, else dark; "system" asks
`prefers-color-scheme`. It sets `data-theme`, `data-theme-choice`,
`data-theme-from` (`browser` or `config`) and the `color-scheme` meta.
CSS's `color-scheme` follows the theme (scrollbars, form controls).

**After it.** `app/appearance.js` keeps it right: a choice in
Settings (`setChoice`, `clearChoice`), a new default in a snapshot
(`app.ui.theme`, `setConfigDefault`; it only matters while the browser
has no choice), the operating system's setting while "system" is in
effect (a `matchMedia` listener) and another window's choice (the
`storage` event). A change runs in `document.startViewTransition`, so
the old picture cross-fades into the new one in 0.25 s (only opacity;
the page takes no pointer input meanwhile); under reduced motion, in a
hidden page or without view transitions it changes at once.
`onThemeChange(fn)` tells sections (the PR previews redraw their
diagrams in the new scheme).

**Settings.** `app/preferences.js` puts a gear button (`.rail-gear`,
`aria-haspopup="dialog"`, tooltip "Settings") at the foot of the rail
(the rail is a column; the arrow keys move through its links and the
gear) and builds, on first use, a native modal `<dialog>` labelled by its
heading, a list of groups: Appearance is a `radiogroup` of three labelled
radio inputs (each in a card with a preview and a hint), so arrow keys,
Tab and screen readers work as for any radio group. Escape is handled on
the dialog and goes no further (the phone rail has an Escape handler of its
own on the document); a click on the backdrop or the close button closes it;
the focus returns to the gear.

**Project colours.** A configured colour is made for the dark page.
`lightVariant` in `util.js` gives its light variant by one rule: the same hue,
the OKLCH lightness lowered in steps of 0.01 (the chroma scaled down only as
needed to stay in sRGB) until the contrast with a light grey (`#f3f4f6`) is at
least 5:1; a colour already that dark is kept. The PR previews set it beside
the colour (`--pc-light`) and their sheet takes it under the light theme, so a
change of theme needs no redraw. Drawings of a theme pack keep
`var(--project)` as configured.

**Theme packs.** A pack's stylesheet may name `:root` and
`[data-theme="light|dark"]` before the slime's hooks and use the tokens
of `theme.PageTokens` with `var()` (`internal/theme/css_value.go`; see
[THEMES.md](THEMES.md#light-and-dark)).

### Adding a section

A section is a module listed in `index.html` after `app/main.js`:

```html
<script type="module" src="sections/containers.js"></script>
```

```js
import { registerSection } from '../app/shell.js';
import { icons } from '../app/icons.js';

registerSection({
  id: 'containers',        // route #/containers, sub-routes #/containers/<sub>
  title: 'Containers',     // rail tooltip, ARIA label and header title
  icon: icons.cube,        // SVG markup string (icons.cube, icons.pullRequest, ...)
  order: 50,               // rail position (Agents is 0, PR previews 60)
  group: 'agents',         // optional: sections of one group sit together in the rail,
                           // with a thin line between groups
  page: (sub) => sub,      // optional: which sub-routes are one opened page
  create(ctx) {            // called once, when the section is first shown
    ctx.body.append(ctx.app.emptyState({ title: 'No containers', text: '...' }));
    return {
      show(sub, entered) {},  // shown, or its sub-route changed
      hide() {}               // another section was chosen
    };
  }
});
```

`ctx` holds `id`, `root` (the section element), `header` (the section's part
of the one top bar), `body` and `app`:

- `app.store`, `app.on(type, fn)` (`snapshot`, `state`, `activity`,
  `heartbeat`, `connection`, and `unheard`: the stream broke or stayed silent
  before the first snapshot; returns an unsubscribe function) and
  `app.onStream(name, fn)` for further server-sent event names on the one
  stream;
- `app.features()` (`app.features` of the snapshot), `app.now()`,
  `app.onTick(fn)` (once a second while the page is shown);
- `app.fetchJSON(url)`, `app.token()` and `app.action(url, {method, body})`
  (sends the `X-Agent-Monitor-Token` header and JSON);
- `app.navigate('containers/web-1')`, `app.route()` (the current sub-route);
  between two addresses of one opened page it replaces the history entry;
- `app.back('#/containers')`: to that address without adding to the history
  (a step back where it is the entry behind), `app.from()` (the address
  behind this one) and `app.returned()` (reached by back or forward);
- `app.setRailBadge(id, n, {stale})`: a numbered dot on a section's rail icon
  (and, summed, on the button that opens the rail on a phone); `n` 0 or null
  takes it off. The Agents section uses it for what waits for the owner;
- `app.Mascots`, `app.icons` and `app.emptyState({title, text, hint, mood, item})`
  (the sad mascot with a sprig, as in the empty states);
- `app.lostState(retry, answer)`: what a page shows when its first reading
  failed, with "Try again"; `app.answerOf(err, title)` gives `answer`, null
  when nothing answered; `app.saysLost(box, answer)` tells whether `box` says
  just that already, so a further failure leaves it (and the focus on its
  button) alone; `app.askAgain()` asks for the stream at once.

Classic scripts can use `window.AgentMonitor.registerSection(def)` after
the page loaded, or push definitions to `window.AgentMonitorSections`
before it. There is one bar: `header.set({ title, count, kind, keepKind,
back: { label, go }, controls: [nodes] })` changes a section's part of it
(`keepKind` keeps a kind that carries an id where room is short), and
`onRefresh(key, fn)` of `shell.js` re-reads the section on the bar's Refresh.
Escape and the event `argus:back` call `back.go`; a view with a way back
that the bar does not show (Memory with a note open) returns it from
`back()`. Sections style themselves with their own stylesheet and
may use the shared classes `.empty`, `.icon-btn`, `.chip` and the colour
tokens of `tokens.css` (a section never writes a colour of its own: it
uses a token (a section's own colours go into `tokens.css` for both
themes); `make check` lists any colour written anywhere
else). A section that must redraw something when the appearance changes
(the PR previews' diagrams) imports `theme()` and `onThemeChange(fn)`
from `app/appearance.js`. No section has an appearance switch of its own.

### The task board

`internal/board` reads the board folder ([BOARD.md](BOARD.md)) only while a
page is open (the collector starts and stops its watching with the first
and last subscriber; `Collector.Options.Board`). A scan lists the project
folders and card files, reads a file again only when its size or time
changed, reads only the appended bytes of `events.jsonl`, and numbers the
view (`viewRev`) when something shown changed. The page gets it in
`snapshot.board` and, on change, as the `board` stream message (the whole
view: cards without sections, malformed files; a card carries `codeRed`, true only for the front matter's `code_red: true`, and the server lists a code red card first in its column; it also carries `backlog`, true only for `backlog: true` on a card in To do that is not code red: `buildCard` sets it, so every consumer reads one normalised flag); one card's sections come
from `GET /api/board/card?project=&id=` (read from the scanned path, never
one built from the request). New moves become `board` lines of the activity
log through the history and the record (ids from the move, so a restart
adds nothing twice); the first scan of a board makes the last seven days
history without animation. `POST /api/board/action` (token) takes `reorder`,
`hold`, `release`, `move` or `reject`, checks it against the board as last
read (and a move against the workflow, `WorkflowRefusal`: everything but
To do to On hold, To do to Done, On hold to Done and anything out of Done)
and runs the tool (see SECURITY.md and
[BOARD.md](BOARD.md#the-owners-actions)). Settings come from
`config.Board` and reload without a restart. No page draws the board. The demo
board is a function of the clock.

### The test queue

`internal/suites` serves the test queue (format in SUITES.md); no
page draws it. Its `Service` mirrors the board's: it reads nothing until a page
is open (the collector starts and stops its watching with the first and last
subscriber through `syncSuites`; `Collector.Options.Suites`), then follows
`<suites.dir>/queue.json` with file-change notifications (`internal/filewatch`)
and a 5 second safety net (a second where notifications are unavailable). The
reader takes at most 4 MiB, drops entries without a plain id, bounds and
redacts every field, shortens hash commits to 12 characters, sorts the history
newest first (the newest 50 of each project kept) and works out the red projects (the latest green or red
run of a project is red; cancelled runs are ignored). A problem (no folder, no
file, bad JSON, unknown version) is a sentence in `View.Problem`, never fatal.
The view is numbered (`viewRev`) when anything shown changed.

The stream carries the queue in `snapshot.suites` and, on change, as the `suites`
stream message (the whole view; `EventSuites`, newest wins in the coalescer like
`board`). The log paths stay in the service: the view only says `hasLog`, and
`GET /api/suites/log?id=` reads the last 32 KiB of the file the queue names for
that entry (a regular file, redacted), never a path from the request.

`POST /api/suites/mode` (token, `HandleAction`) takes `{"mode":"normal|saver|auto"}`
and runs `suites.command mode <x>` through the same runner (fixed words, queue
folder, no shell); `mode.json` in the queue folder is read (16 KiB, validated)
into the suites view as `power`. `""` only asks: asks made at once share one run
of the tool, and a change made meanwhile waits for it instead of answering 409.
The page saves while the queue says so, with Settings open or closed: on Auto it
saves battery when the Mac goes on battery and stops on mains. With Settings
closed the server reads the queue's `mode.json` (on the notice of its change)
and the page's stream brings it in the `suites` message and the snapshot,
without running the queue tool, which is asked only while Settings is open.

`POST /api/suites/action` (token, through `HandleAction`) takes `reorder` or
`cancel`, checks the ids against the queue as last read (a reorder needs a
waiting entry and exactly one place: another waiting entry, top or bottom; a
cancel a waiting or running one), and the runner executes `suites.command` once,
with no shell, in the queue folder, with a small environment, a 20 second
timeout and 64 KiB of output, and the fixed arguments `reorder <id> --before
<id> | --after <id> | --top | --bottom` or `cancel <id>`. The tool's JSON answer
is the answer; the monitor never edits `queue.json`. Without
`suites.command` the queue is watch-only and the endpoint answers 409.

Each entry may carry a `why` (validated and bounded in `why.go`: a known kind, a
redacted text, plain ids for the draft, card, after and of, at most 20 merges
with hex SHAs), and `queue.json` may list `projects`; the view carries both.

### Browser checks

`make browser-check` runs `test/browser/run.mjs`, which runs the headless
browser scripts one after the other (a failing one does not stop the rest;
the table at its end names each with its assertions; `AREA=containers` or
`node test/browser/run.mjs --area containers` runs one area), in the order of
its list. `node test/browser/run.mjs --list` prints that list with what each
check proves; the structural ones run again on the light page
(`--theme light`). Each also runs on its own with
`node test/browser/<name>.mjs [--out DIR] [--chrome PATH] [--theme light|dark|system]`
(`--out` keeps its screenshots; `--theme` opens every page of the check
with that appearance chosen, as in Settings, and the few assertions
that compare a colour expect that theme's). Each builds the program into a temporary folder, starts it
on a free 127.0.0.1 port with every configuration location pointed at
that folder, drives a headless Chrome with a throw-away profile over the
DevTools protocol (with real mouse and keyboard input wherever a person
would use them), names its checks, and at the end stops everything it started by process id and removes the
folder. All of them share the harness in `test/browser/lib/harness.mjs` (the program's build and start, Chrome, the DevTools client, real mouse and keyboard
input, the contrast audit, the summary line).
They need Node 22 or newer and Chrome, and are not part of `make check`;
[BUILDING.md](BUILDING.md#further-checks) says what they have in common
(a page that must stay visible and drawn, a movable clock, no dependence
on the time of day).

**What they run on.** No check shows a real team or a real team's
designs. They use:

- the built-in examples: `studio` (the demo: a coordinator over three
  projects of three, two and one bots, in the built-in `example` pack) and
  `solo` (one bot, in the built-in `default` pack);
- invented setups that a check writes into its own temporary folder and
  serves with `-config`, among them `classicTree()` of
  `test/browser/lib/harness.mjs`: a top bot, managers with their bots and no
  projects;
- the built-in `default` and `example` packs, and small packs that a
  check writes beside its configuration: they extend `example` by one
  item, or are broken on purpose.

`test/browser/containers.mjs`, `test/browser/containers-many.mjs`
and `test/browser/prpreviews.mjs`
check the other two sections, against invented container runtimes that
the scripts serve on temporary unix sockets and with invented drafts;
they are described with their sections ("The containers section" and
"PR previews" below).

`test/browser/outfits.mjs` proves the logo's outfits
on the monitor page with an invented team, the demo source and a
configuration file of its own, twice: with the built-in `example` pack
(four outfits, clickable props, one of them a switch, the pack's own
scenes for some changes and plain fades for the others) and with the
built-in `default` pack, the app's own logo (four outfits, two drinks and
two switches, one of them coming closed, and a scene of its own for every
change); every check's name says which pack it ran on. With `logo.outfits` off nothing of the
outfits is in the page, by day and at night, in any weather, and the
mood still follows; switched on in the file it applies on the reload (no
restart, the page not reloaded), and switched off again it takes
everything away. With the page's clock and the weather set step
by step (so it passes at any time of day) the outfit follows the night
(21:00 to 08:00 whatever the weather, switching exactly at 08:00 and
21:00) and the weather by day (sunny when clear, cloudy when cloudy or
foggy, rain in rain, snow or a storm, none without a reading), each with
its face, and a lost connection changes only the face. At
1470x900, 1180x800, 800x900 and 390x844 every outfit at rest, sampled
through the breathing, draws every part the pack gives it, with every
drawn shape inside the logo's slot and on screen, within a pixel (a wash that fades out, such
as the lamp's shade, measured where it can still be seen), and so does
the outfit with each switch in its other state. There are twelve
transitions, each with its own name and 0.8 to 1.6 s long, each started
by the page's own rules (a change of the clock or the weather), moving
only transform and opacity and ending in the right outfit and face with
nothing of the old one left moving or showing; the pack's own scenes
play each of their steps (each part at its moment, for its time, through
its keyframes, the body too), the other changes are plain fades (each
part moving by its `plainDrop`); the face changes during the scene.
With the real mouse over and on each prop (its middle and its
edge nearest the slime): the hand, its tooltip and only the prop's
reaction, no jump and no hearts; on the slime (its edge nearest the
prop, its middle, and a worn part beyond the body) only the jump; the
switch turning to its other state (its tooltip, `data-switch-<prop>`,
the part of its first state hidden by the pack's stylesheet, one of the
other state shown) and back, staying so while its outfit stays and
coming back in its first state with the outfit, and a change of outfit
(the pack's own scene, and a plain fade where the pack has one) leaving
a part of the state that is not on alone; Enter on a prop; each prop's reaction moving only by
transform and opacity, about its own turning points, inside the logo's
area. Then reduced motion (a plain cross-fade, opacity only,
under half a second, the face at once; no idle motion); and slow motion
on the live logo (`MascotOutfits.setRate`: a change started by the
page's rules at 0.25x and 0.5x, a prop's click at 0.25x). Then the app's
own logo (the `default` pack): the lemonade and the
cocoa clicked with the real mouse at the top bar's real 54 px, on a 2x
and on a 4x screen, frozen every 20 ms of the click
(`MascotOutfits.seekProp`): the straw's tip or the rim exactly on the
mouth's middle (under 0.05 units) while they touch and only then, the
drinking face only round that time, the level dropping only while they
touch and refilling once home, the lean without leaving the floor and no
jump, everything inside the logo's area; a click on the slime meanwhile
only jumps; reduced motion; "A last sip, then bed" (rain to night)
drinking the same way; the kite's string tied at both ends (its slime
end on the body's outline, its kite end on the kite) in every sampled
frame at rest, of the hover hop, of the jump and of every transition into
and out of the cloudy outfit, and the kite without a click; the umbrella
(closed when the outfit comes, the hand and its tooltip, open over the
head above the face and inside the area after a click, riding the jump,
folded by a click and opened by Enter, folding when the outfit changes,
reduced motion); and the eight scenes to and from no outfit, each
started by the page's rules with its own steps, transform and opacity
only. Then a pack without outfits (one the check writes) with the setting
on: the logo stays plain, its face still follows the night and the
weather, and a click still jumps.
Last, drinks (THEMES.md "Drinks") with a pack the check writes
beside its configuration, extending `example`: an invented juice box with
a straw on the slime's left and a cup drunk from its rim on its right, a
scene from cloudy to night with a last sip from the cup, and the candle as
a switch with `"initial": "off"` and a `hitOff` box. A real click on each
drink, frozen every 20 ms of its click (`MascotOutfits.seekProp`): the
straw's tip or the rim exactly on the mouth's middle (under 0.05 units)
the whole time it touches and away from it before and after, the drinking
face only round that time and changing by the whole-face 300 ms
cross-fade, the slime leaning toward the drink with its floor at rest and
no jump or hearts, everything inside the logo's area; a click on the slime
during a drink only jumps and puts the drink back; the scene drinks the
same way (frozen every 25 ms with `MascotOutfits.seek`); under reduced
motion the drink is at the mouth at once with no lean or swallow; the
switch comes off (tooltip, `aria-pressed`, its button at `hitOff`) and a
click turns it on and moves its button to `hit`; and slow motion (0.25x)
slows a drink.

`test/browser/appearance.mjs` proves the appearance on an invented
team of six (a coordinator, a bot beside it, two projects of two, one of
them pale yellow) in a configuration file it writes and changes, with the
demo source and an empty folder as the containers' computer. A probe
installed before the page's own scripts notes every change of
`data-theme`, whether `<body>` existed then, and the theme and colours
of the first frame: with the configuration's `ui.theme` dark, light and
system (the computer emulated light, then dark), with the browser's
choice of Light over it and of Sync with system, the theme is set once,
before `<body>`, and the first frame has its colours (no flash). Sync
with system follows the emulated computer on the open page; a changed
`ui.theme` reaches the open page (no restart, the same page) while the
browser has no choice and leaves a browser that chose alone. With the
real mouse: the gear at the foot of the rail with its tooltip, the
modal dialog named Settings with the group Appearance and its three
cards with previews, the focus on the choice in effect, a click on Light
turning the whole page light and remembered after a reload, a click
beside the panel closing it with the focus back on the gear. With the
keyboard: Enter on the gear, the arrow keys choosing Dark and Sync with
system, Tab staying in the panel, Escape closing the panel and the close
button. The cross-fade is a view transition of opacity only, about 0.25 s,
and none under reduced motion. No section has a Dark/Light button of its
own and the PR previews use the app's tokens of the page's theme. Then the
contrast audit (`Harness.audit`, see
[BUILDING.md](BUILDING.md#further-checks)) in both themes at 1470x900 and
390x844: the Agents page, "Delayed" with its popover and the notices, the
amber live text, the lost connection, the phone's open rail (with the gear
at its foot), Settings (fitting the window), the containers' empty state and
the PR previews' list and a description. The containers checks and the PR
previews check audit their own screen states (the grouped and flat lists,
the log viewer, a confirmation, the files changed), in dark and, run again
with `--theme light`, in light.

Two development tools compare pictures and are not part of
`make browser-check`:

`node test/mascots/pixels.mjs --reference DIR --map FILE [--theme PACK]`
compares the mascots (each item also on its own), the logo in every mood,
the change of face, the face part by part and the jumps (also frame by
frame every 25 ms, with the body's floor measured in both pictures) with
reference renders kept outside the repository (see
[MASCOTS.md](MASCOTS.md), "Matching the reference"). `--theme` names the
pack folder whose items the references wear (default: the built-in
`default` pack); it is served to the page as the program would serve it,
but unchecked (`test/mascots/pack.mjs`). Without a reference folder it
does nothing.

`node test/mascots/compare.mjs --before BIN --before-config FILE
--after BIN --after-config FILE --looks FILE` compares two builds: it
proves that a change of the engine, or a move of art from the program
into a theme pack, changes nothing a person can see. Both programs run
on free 127.0.0.1 ports with their configurations. One headless Chrome,
drawing in software in a single raster thread so that the same page is
drawn the same way every time, opens the same page of each (the monitor
page, its live stream held so nothing of the live data draws meanwhile,
unless `--page` names another), hides it and draws the same mascots in
both on a stage of its own through the page's own `Mascots` and
`MascotOutfits`: the looks the
`--looks` file names, with its `jump`, `flash` and `follow` lists, the orbit's
dots and the logo's item. Time is virtual in both pages: a script
installed before the page's own holds animation frames and timers in a
queue and `performance.now()` still, and every animation of the document
(CSS animations and transitions and Web Animations) is paused and set by
hand. The comparison moves all of it on in small steps (1/60 s while
things settle, 5 to 25 ms between the frames it compares): each step
advances the clock, runs the timers that are due, then the
frame callbacks, and sets every animation to its time, so the same
moment is drawn in both, the companions' springs included; input is
handled between steps. Each frame is captured at 2x and compared pixel
by pixel: the share of pixels that differ at all, the share that differ
clearly (more than 48 in a channel), the largest and the mean
difference, per mascot where it helps (a frame that differs is captured
once more in each page and the closest pair counts; a page that changed
between its two captures is reported as drawn unsteadily). Its parts
(`--parts`): the looks at rest in six moods, at once and 1.7 s later
(`statics`); the tab icons in every mood (`favicon`); mood changes with
their cross-fades and the turning parts' speed ramps (`react`); turning
parts by state (`spin`); an item following the pointer and looking ahead when it
leaves (`follow`); the jump every 25 ms (`jump`); the hover hop and its
end (`hover`); and every outfit at rest, every transition between two
outfits and to and from no outfit, every prop's click and the logo's
jump in every outfit, the logo 216 px wide unless `--logo-size` names
another (54 is the top bar's) (`outfits`). `--before-theme DIR` and `--after-theme DIR` take a pack
folder into use in the page, for trying an engine before the program
serves packs. It exits with 0 when everything is identical, 1 otherwise.

**The privacy check.** Not a browser check, but the guard of what every
check, fixture and screenshot here may contain: `make check` runs
`scripts/privacy-check.sh` (`make privacy`) over the working tree
(tracked files and untracked ones that are not ignored). Its inputs come
only from the environment, both outside the repository:
`AGENT_MONITOR_PRIVATE_THEME` (a private theme pack folder) and
`AGENT_MONITOR_FORBIDDEN_TERMS` (a term list). With neither set it says
in one line that it is skipped, and passes. With them set it fails when
a file has the same content as a file of the pack, holds the path data
of one of its drawings or a long line of its theme file or stylesheet,
or holds a forbidden term in its content or its name; it prints places
only, never the matching text, the pack's file names or the terms, and
refuses (exit 2) a pack folder or term list inside the repository.
`internal/tooling/privacy_test.go` tests it with an invented pack and term list.
The exact rules are in [BUILDING.md](BUILDING.md#the-privacy-check); the
git history is scanned separately, by hand (`make scan`, see
[BUILDING.md](BUILDING.md#the-forbidden-terms-scan)).

## Security model and redaction

The request checks, response headers, the token for state-changing
requests and the redaction rules are described in
[SECURITY.md](SECURITY.md). For sections: other endpoints are added with
`Server.Handle(pattern, handler)` (read-only, same checks) and
`Server.HandleAction(pattern, handler)` (state-changing: additionally needs
the token header; body at most 64 KiB). The page may not use inline
`<script>` or inline event handlers (`onclick=`), and may not load anything
from elsewhere; inline `style` attributes (SVG mascots) are allowed.

## Configuration

JSON, `"version": 1`, unknown settings are errors; `agent-monitor schema`
prints the JSON Schema. Every setting and the reload rules are in
[CONFIGURATION.md](CONFIGURATION.md); the theme pack format in
[THEMES.md](THEMES.md). A test (`TestExampleItemsExist` in `main_test.go`)
checks that every bot of the built-in examples wears items its theme pack
has (each part of a look joined by `+`).

### The roster file

Besides its own file, the program can read the bot list of a roster file
that a team's tooling keeps next to it (`internal/config/roster.go`; the
setting `roster`, see [CONFIGURATION.md](CONFIGURATION.md#roster)). The file
is JSON with `"schema_version": 1` and a `bots` list; it is read leniently
(a key the program does not know, or a value of the wrong kind, is ignored;
at most 1 MiB and 500 bots), never written, never copied into the
configuration.

- At start `config.Resolve` loads the configuration, then `config.WithRoster`
  adds the roster's bots that the configuration lacks (a bot listed in both
  stays as the configuration writes it; a roster bot of a lead's project takes
  that project and stands right after the lead; the others hang under their
  parent or the top bot), and validates the merged setup. When that is not
  valid, nothing is added and a note says why (`Origin.Roster`).
- While it runs, the `config.Watcher` follows the configuration file and the
  roster file the same cheap way (size and modification time, then a content
  hash), still only when the collector asks, which it does only while a page
  is open. When either changes it returns the configuration as its file holds
  it, merged with the last good roster, and the collector applies it like any
  reload (`config.Merge`, a fresh snapshot). A roster that cannot be read, is
  not a roster or is removed keeps the bots of its last good version, and the
  `roster` notice (`Watcher.RosterNote`) says what is wrong; while the
  configuration file itself has a problem, the last good settings stay and
  roster changes wait for it to be mended.
- Neither file is written; the only files the program writes are still its
  own record and caches beside the configuration.

## The weather mood

`internal/weather` (off by default). The collector pokes it on readings
taken while a page watches; a poke starts at most one background request
every 15 minutes (failed ones count) to Open-Meteo's forecast API
(`current=weather_code,is_day` for the configured latitude, longitude and
time zone) and never delays a reading. The WMO code becomes a condition
(`clear` for clear and mainly clear, `cloudy` for partly cloudy and
overcast, `fog`, `rain` (also drizzle and showers), `snow`, `storm`) and a
mood (`happy` when clear, `awake` when cloudy or foggy, `sad` for rain,
snow and storms); a reading older than 3 hours is dropped.
`state.weather` carries `{label, condition, mood, day, at}` (omitted while
off or unknown), and `app.timeZone` the place's time zone.

For tests only, the environment variable `AGENT_MONITOR_WEATHER_ENDPOINT`
points the mood at a stand-in weather service on this computer: it must be
a plain `http://127.0.0.1` or `http://localhost` address (anything else is
ignored and logged), so it can never send the request elsewhere.

The page's logo follows the owner's rules, the first that applies wins:

1. the live connection is down: worried;
2. the pointer's reactions while they happen (the mascot module shows them
   over any mood);
3. night, 21:00 to 08:00 at the weather place (`app.timeZone`, else the
   browser's time): asleep, whatever the weather;
4. by day with a weather reading: `sad` in rain, drizzle, snow or a
   thunderstorm, the normal working face (`awake`) when cloudy, overcast
   or foggy, `happy` when clear or mainly clear; bots never change it;
5. by day without one: busy (`working`) while any bot works, else `calm`.

A timer set for the place's next 08:00 or 21:00 makes the switch on time
even when nothing new arrives. The top bar's chip shows a tiny icon and the
temperature ("10°"); the condition and the place are in its tooltip. A
reading without a temperature shows a word instead: "Night" at night, else
the condition ("Clear", "Cloudy", "Fog", "Rain", "Snow", "Storm"). By day
without a reading the chip is hidden.


## The live Orca source

`internal/source/orca` implements `source.Source` and `source.Trigger`,
registers itself in `init` with `source.Register(config.SourceOrca, ...)`
and is imported for its side effect in `cmd/agent-monitor/main.go`. Its `Watch` follows a
few of Orca's own data files, the profile databases (the scheduled jobs)
and the files it reads or checks in every bot's folder with the operating
system's file-change notifications (`watch.go` over `internal/filewatch`,
one watch for all folders: kqueue on macOS and the BSDs, inotify on
Linux; never the databases' contents) while a page watches, and where
those are not available or fail, `Due` looks at the files' size and time
instead (every 250 ms; a bot's folder every second). `WatchHealth`
(`source.WatchReporter`) says whether everything is followed, for the
live text. `Read` then runs only the command
whose data changed (a narrow status window merged over the last full one,
or the newest few messages merged into the ones known), in lanes that run
side by side (the status, the inbox, the slow commands; one command at a
time in each), and the slow commands only in readings of their own (the
safety net's). It only runs the read-only commands the
specification lists (an allowlist enforced in code), never opens files for
which `redact.IsSecretFile` is true, resolves session-id senders to bot ids,
reports the bots it does not know with `Known: false`, and uses mail bodies
only to set `Verdict`. `docs/DATA-SOURCES.md` describes the commands, their
output and the mapping.

## The containers section

`internal/containers` (server side) and `web/sections/containers.js` with
`web/sections/containers.css` (page side, registered with
`registerSection`, cube icon, order 20). `cmd/agent-monitor/main.go` registers the endpoints
only while the section is on: `containers.enabled` in the configuration
(default on) and no `-no-containers` flag. When it is off, the endpoints do
not exist (`404`), `app.features.containers` is `false` and the page shows
the "switched off" empty state. Changing the setting needs a restart.

The page is built from the shared components of `web/app/gh.js` and
`gh.css` (box, filter bar, state tabs, select menus, status icons, labels,
flash banners, blank slates, the confirm dialog and the log viewer's
frame), and `containers.css` only lays them out. The script is split by
part: `containers.js` (the page, its stream, the actions and the wiring),
`containers-model.js` (the data's shape and rules), `containers-list.js`,
`containers-row.js` and `containers-group.js` (the list), `containers-bar.js`
(the filters), `containers-heads.js` (the titles and the runtime switch) and
`containers-log.js`, `containers-logview.js` and `containers-lines.js` (the
log viewer). Rows and group headers are sibling
`li` elements of one list, updated in place (a live update never rebuilds
a row, a menu or the focus). The "..." menus' pop-ups are placed on the
screen by the script, so a scrolling list never clips them.

**Finding the runtimes.** A configured `containers.socket`
is the only socket tried. Otherwise, in order: a `unix://` `DOCKER_HOST`;
on macOS OrbStack (`~/.orbstack/run/docker.sock`), Docker Desktop
(`~/.docker/run/docker.sock`), Colima's default profile (`$COLIMA_HOME` or
`~/.colima/default/docker.sock`, `~/.config/colima/default/docker.sock`),
every other Colima profile (`<that folder>/<profile>/docker.sock`, by
name; a profile name is letters, digits, `.`, `_` and `-`, so `_lima` and
the like are not profiles), Podman
(`~/.local/share/containers/podman/machine/.../podman.sock`,
`$TMPDIR/podman/*-api.sock`) and `/var/run/docker.sock` (named after where
its link points, and left out when it is a link to one of the sockets
above); on Linux `$XDG_RUNTIME_DIR/docker.sock`, `/var/run/docker.sock`,
`/run/docker.sock`, Docker Desktop, Podman
(`$XDG_RUNTIME_DIR/podman/podman.sock`, `/run/podman/podman.sock`) and
Colima's profiles. On Windows only a configured socket or a `unix://`
`DOCKER_HOST` is used (runtimes there speak over named pipes); without one
the page says so politely. A socket file alone proves nothing: each
existing one is dialled, must answer `GET /_ping` and, when it is first
found, show its list. Network addresses are never used.

Each runtime has a name, which is also its key: the runtime, with its
Colima profile or Podman machine (`Colima · bench`, `Podman · lab`), and a
number when two would have the same name (`Docker · 2`). Every reading
asks all existing sockets at the same time, each with its own time limit
(1.5 s for a ping, 6 s for a list): the runtimes some open page shows are
read fully (list, details, CPU and memory), the others are only pinged,
so the page can offer them. A socket that takes the connection but does
not answer in time is left alone for 15 seconds, so it never holds up the
readings of the others; one whose list fails counts as not answering. A
page asks for its runtime with `?runtime=<name>`; without one, or while
that one does not answer, it gets the first that answers. Nothing of two
runtimes is ever merged into one list. With one runtime the header names
it as before ("Colima" for the default profile alone).

For tests of the whole program only, `AGENT_MONITOR_CONTAINERS_ROOT`
(an absolute path) makes the program look for runtimes in an invented
computer inside that folder (`containers.ConfinedEnv`): home `<root>/home`,
temporary folder `<root>/tmp`, no environment variable seen, and nothing
outside the folder exists, also not through a link, but the configured
`containers.socket`. The browser checks give every server such a computer,
an empty one unless the check makes its own, so none sees a real runtime.

**When none answers**, the page shows the sad mascot, "No container runtime
is running" and the way to start one. When Colima profiles exist (a
profile folder with `colima.yaml` or a socket) and none answers, it names
each with its command, one per line: "Colima profile 'bench' is stopped:
colima start bench" ("colima start" for the default profile). Otherwise a
hint names the runtime that looks installed (it only
checks for files: programs in `PATH` and the usual package folders, app
bundles; it never runs anything): "Colima is installed but not running.
Start it (colima start) and this page fills in by itself.", and likewise
for OrbStack, Docker Desktop, Podman (machine or socket) and Docker on
Linux; a socket that refuses with "permission denied" and a configured
socket that does not answer have their own words. "Fills in by itself" is
said once: only when the text does not say it already (no runtime found at
all) does a second line "This page fills in by itself as soon as one
starts." follow.

**Talking to it.** Plain HTTP over the unix socket with the standard
library (the Docker Engine API, which all four runtimes offer), with
unversioned paths: `GET /containers/json?all=1` (list),
`GET /containers/{id}/json` (start time and health of running containers,
and the exit code and "killed for memory" of exited ones whose status words
do not tell enough; cached per container and state, refreshed after a
minute, at most 64 per reading),
`GET /containers/{id}/stats?stream=false&one-shot=true` (CPU and memory of
running and paused containers, see below), `POST
/containers/{id}/start|stop|restart` (`t=10` seconds of grace; `304`
"already so" counts as done) and `GET /containers/{id}/logs` with
`follow`, `timestamps` and `tail=200` (201 for a stream the page opens
again). Log streams come either raw (a
container with a terminal) or in frames with an 8-byte header (stream,
three zeros, big-endian length); the first bytes tell which. Lines are
split per stream, terminal escapes and control characters removed, a
carriage-return redraw keeps what shows last, and each whole line is
redacted before it is cut to 1000 characters.

**CPU and memory.** The reading loop starts a stats round every 2 seconds
(`Options.StatsInterval`; a container with one sample but no CPU figure
yet gets its second sample at the next list reading, once, so failing
rounds never come faster): one sample per running or paused container of
the runtimes pages show, at most 64 per round (more take turns), six at a
time, each with a 3-second limit, the whole round at most 6 seconds. The round runs beside the loop, never inside a reading:
the list keeps its pace (and an action's result shows at once) with the
last known numbers, the round's answers are published as soon as they
arrive, and a new round starts only after the last one ended. CPU use is the growth of the container's CPU time
between two samples divided by the growth of the computer's CPU time, times
the number of CPUs, in percent of one core (as `docker stats` shows it); the
previous sample is the runtime's own (`precpu_stats`) when it fills it in,
else the loop's last one, and without a system CPU time the time that
passed counts. Memory is the usage minus the page cache (`inactive_file`,
or `total_inactive_file` on cgroup v1), with the limit unless it means "no
limit". Every number is optional and clamped: what the runtime does not
report stays `null`, never a guess. Samples belong to one start of a
container (a restart begins anew) and to one watch; they are dropped when
nobody watches.

**One action at a time.** An action on a container that has one running
answers `409` ("Another action on this container is still running"), also
across pages. A container stopped from here is remembered (until it runs
again) so that its end shows as "Stopped" whatever code it ended with.

**Reading only while watched.** The runtimes are read only while at least
one page has the section's list stream open (the page opens it in
`show()` and closes it in `hide()`, and after a minute in a hidden tab):
every 2 seconds while a runtime answers, every 3 seconds while none does
(so the page fills in by itself), and immediately after an action. With
nobody watching there is no timer, no request and no open socket.

**Endpoints** (all behind the server's request checks):

| Endpoint | What it does |
| --- | --- |
| `GET /api/containers` | the current view (one reading when nobody watches) |
| `GET /api/containers/stream` | Server-Sent Events: `containers` with the view, on connect and on every change; at most 16 at once |
| `GET /api/containers/{id}/logs` | Server-Sent Events: `lines` (`{"lines":[{"t","s","text"}]}`, batched) and finally `end` (`{"text"}`, why it ended); at most 8 at once |
| `GET /api/containers/{id}/log.txt?name=` | the container's whole log (both streams, redacted, `<time>  <text>` per line) streamed as a download named `<name>-<YYYYMMDD-HHMMSS>.log`; read to its end from the runtime, 30 minutes at most |
| `POST /api/containers/{id}/{verb}` | `start`, `stop` or `restart`; registered with `HandleAction`, so it needs the `X-Agent-Monitor-Token` header (the page's `app.action()` adds it) |

Each takes `?runtime=<name>`, the runtime the page shows (only ever
compared with the names of the runtimes found). `{id}` is the 12-character
short id from the list. Only ids of the last list of that runtime are
accepted (an unknown one triggers one fresh reading; an id two runtimes
share without `runtime` is refused), so nothing but a listed container's
id ever reaches the runtime's paths, and only the three verbs exist. The
page's group actions (Start all and so on) are these same requests, one
per container, four at a time.

The view:

```json
{
  "status": "ok",
  "runtime": "Colima · bench",
  "runtimeKey": "Colima · bench",
  "runtimes": ["Colima · default", "Colima · bench"],
  "containers": [
    { "id": "a1a1a1a1a1a1", "name": "web", "image": "invented/web:2.4",
      "state": "running", "rawState": "running", "health": "healthy",
      "status": "Up 2 hours (healthy)", "exitCode": null, "startedAt": "2026-12-07T06:40:00Z",
      "created": "2026-11-14T22:13:20Z", "ports": ["8080→80/tcp"], "project": "shop",
      "cpu": 1.5, "memory": 50331648, "memoryLimit": 536870912 }
  ],
  "checkedAt": "2026-12-07T08:53:00Z"
}
```

`state` is one of `running`, `starting` (running while its health check
has not passed yet), `paused`, `restarting`, `unhealthy` (running with a
failing health check), and for a container that does not run:
`done` (it exited by itself with code 0: a one-shot job that
finished), `failed` (any other exit code, killed for memory, or `dead`)
and `stopped` (stopped by hand as far as can be told: stopped from this
program whatever its code, ended by the signal a stop sends, exit codes
130, 137 and 143, or never started); the page colours its badge green,
teal, blue, gold, red, neutral with a check mark, red and grey. A
container a person stops with `docker stop` whose program ends with code
0 on the signal looks like a finished job and shows as `done`: the
runtime does not tell the two apart. `exitCode` is the code of an exited
container (from "Exited (2) …", or its details). `health` is the health
check's value (`healthy`, `starting`, `unhealthy`, or empty without one;
always empty for a container that does not run). `cpu` (percent of one
core), `memory` and `memoryLimit` (bytes) are `null` while unknown, for
stopped containers and when there is no limit.
Running containers come first, then the others, each by name. Ports show
the same port on IPv4 and IPv6 once and leave out the "every address"
host. While no runtime answers: `{"status": "down", "advice": {"title",
"text", "hint"}, "containers": []}`. Every text (names, images, statuses,
ports, project, errors, log lines) is redacted.

**The page.** A split view (a container query on the section's width:
side by side from 860 px, stacked below): on the left the list, on the
right the log viewer or, with no container picked, a small slime saying
"Pick a container" (a narrow column then, so the list has the room). Over
the list: with more than one runtime, the runtime switch (a chip per
runtime, the choice remembered in the browser; a click opens the list
stream anew for that runtime and closes an open log); a search box
("Filter containers by name or image", also the project; "/" comes here;
Escape empties it; ArrowDown goes into the list), the filter chips All,
Running (everything that runs, also starting and unhealthy; not the
paused or the restarting ones),
Problems (unhealthy, failed, restarting; its count turns red when there
are some), Done and Stopped, each with its count, a Sort control (Name:
running ones first, then by name; State: problems first; CPU; Memory;
remembered) and, with two or more compose projects, a Group / Flat toggle
(grouped by default, remembered). The header line sums up the runtime:
"Colima · bench · 31 running · 4 done · 0 problems · 15 projects · 6.1
GiB" (the memory of the containers whose numbers are known).

Grouped, every compose project has a header in the same list (the
containers without a project come last, as "No project"): a button with
the project's name that collapses and expands the group (remembered per
project), "running/total running", the health roll-up ("all healthy" when
every health check that answers passes, "n unhealthy", "n failed", "n
restarting", "n starting", "n paused", "n done", "n stopped") and Start all (the
stopped and failed containers; finished jobs stay done), Stop all and
Restart all (every container that has not ended: also the paused and the
restarting ones, which "running/total running" leaves out, so that Stop
all ends one that keeps restarting), each shown only when it has containers to
act on and each asking first, naming how many ("Stop 2 containers of
ember?"). Sorting applies within each group; the groups stay by name. The
filter chips and the search apply across groups, and a group with no
match is hidden. Rows that do not match (or are in a collapsed group) are
hidden, not removed, so focus and scrolling survive the updates; when
nothing matches, a line says so with "Show all containers".

A row is one line (about 39 px) while the list is at least 800 px wide:
state badge ("Failed (2)" with the code; "Done" with a check mark), name
(a button that opens the log) with its project chip (only in the flat
list), the short image (the last part of its name and tag; the whole one
in the tooltip), the health badge (Healthy green, Starting amber,
Unhealthy red, nothing without a health check), CPU (in percent of one
core; the bar is full at one core) and memory (the bar against its limit,
or against the largest one in the list) as small bars with numbers, the
uptime (counting on every second) or the runtime's status words, the
first port with "+n" for more (all in the tooltip), and only the actions
that fit: Start for containers that do not run, Stop and Restart for the
others, and Logs, as small icon buttons. On a screen with a mouse the
actions show while the pointer is on the row or the keyboard focus is in
it (they keep their place: nothing moves). A narrower list (a log beside
it, a small window, a phone) shows every row in two lines (badge, name
and actions; then health, CPU, memory, uptime, ports and image), so no
part is ever left out; below 600 px the actions always show. Keyboard: the arrow keys (and Home,
End) move between the groups' buttons and the rows' names, ArrowUp from
the first one goes back to the search box, Enter opens a log (or folds a
group), Escape closes the log. A click anywhere on a row that is not a button opens its log. Stop
and Restart ask first in an in-page dialog (focus on Cancel; Escape,
Cancel or a click outside do nothing); Start does not. While an action
runs, the row's buttons are disabled and the badge says "Starting…" and so
on; afterwards keyboard focus moves to the action the row offers now (and
stays on its button when the row moves in the list).

The log viewer lives at `#/containers/<id>`. The bar shows the
container's name, its state and Start or Stop and Restart; back is a round
arrow on the page (in the bar on a phone). A narrow bar shortens in steps
(quiet texts, then the buttons' words, then the state; the logo gives the
name its room at 700 px and below, and for a finger the work count goes at
660 px and below), so that nothing lies over anything. The viewer has
"Logs" with "Following" / "Paused" / "Ended", then "Filter log lines" (a
plain substring, case-insensitive; non-matching lines are hidden, matches
are marked and counted over all lines kept, also those that wait; "No lines
match" only when none does), Timestamps, Wrap, Follow, Pause / Resume (new
lines wait and are counted, "Resume (12 new)"), Copy (the whole log from
the server, the newest 5 MB of it at most), Download (the whole log), Clear
(empties the view; the stream goes on and is followed), and a "Jump to
latest" pill while not following (with the number of new lines).

Following: only the reader turns it on or off (wheel, touch, scroll keys,
a press held on the log such as on its scroll bar, the Follow button and
the pill). A web view may tell no pointer event for its scroll bar, so a
scroll the page did not make counts too: up and away from the newest line
stops following, down to it follows again. A scroll that a filter, a
change of size, Wrap, Timestamps or new lines bring about changes neither
and drops no line; a followed log stays at its newest line through them.

Lines: a followed log keeps the newest 2000. A reader further up keeps
their place: lines are added below, 10000 in the page at most, and the rest
wait, as new lines do while paused; 12000 are kept in all. Beyond that the
oldest waiting lines go, and "Lines not shown" stands where lines are
missing, also when the tail of a stream opened again (`resume=1`: 201
lines) does not reach back to what was received: its first line is then
left out, so that 200 new lines show no mark and 201 or more show one. A stream that broke off is opened again
when the list is read again, three times at most for each connection of the
list, and three times again once new lines have come (lines received before
do not count). Escape closes the viewer (in the filter box it first empties the
filter) and focus returns to the container's name. A stopped container's
log ends with a note and follows again when it runs.
Empty states: no runtime, no containers, switched off (full width).

**Tests.** `internal/containers` tests run against an invented runtime (an
HTTP server on a temporary unix socket, with discovery pointed at an
invented home folder), never a real one: discovery and hints, ports and
states, frame and line splitting with a token split across frames,
nothing read before a watcher and nothing after the last one leaves, a
runtime that starts late and stops again, actions refused without the
token (the runtime sees nothing), unknown ids and verbs, one action per
container at a time, logs that follow and end, and CPU and memory (exact
figures from the invented runtime, odd and missing numbers, stats only of
running containers and only while watched; slow stats answers never hold
up the list or an action, failing ones stay at one round per interval).
`many_test.go` adds several invented runtimes in an invented computer
(`ConfinedEnv`, which is itself tested to never see anything outside its
folder, on darwin and linux): Colima profiles and the names of the
runtimes, the profiles-stopped advice, a page that chose one runtime while
the others are only pinged, actions and logs bound to their runtime, 35
containers in 15 projects (every running one gets its numbers, start time
and health), health values, exit codes (done, failed, killed for memory,
stopped by a signal or from here), a silent runtime that never holds up
the others and a failing one that is not offered.
`cmd/agent-monitor/main_containers_test.go`
checks the switch.
`node test/browser/containers.mjs [--out DIR]` runs the section
headless in Chrome against an invented runtime served by the script on a
temporary unix socket (the program's only configured socket): list and
badges (also "starting"), uptime, CPU and memory and their refresh, search
and the filter chips typed and clicked, the split view and "Pick a
container", opening a log by clicking a row and by keyboard, Escape,
token refusal, confirmation, Start / Stop / Restart with only the fitting
actions, one action at a time (a slow invented runtime, repeated clicks,
focus afterwards), the log viewer with redaction, its filter and
highlight, Copy (read back from the clipboard), Pause / Resume, Clear,
"Jump to latest" after a real wheel scroll, the line limits (2000 followed,
12000 kept), following that only the hand turns on or off, a broken stream
opened again three times at most, the bar from 601 to 1100 px, phone width with the log under the list, reduced motion,
the no-runtime state and filling in by itself, the screenshot 06 empty
state, no containers, switched off by configuration and by flag, and that
leaving the section stops all reading.
`node test/browser/containers-many.mjs [--out DIR]` checks several
runtimes: it makes an invented computer (`AGENT_MONITOR_CONTAINERS_ROOT`) with
two Colima profiles (a small "default" and "bench" with 35 containers: 14
compose projects of two services and a "mocks" project with three
services and four one-shot jobs that exited 0), a silent OrbStack socket
and a Podman socket whose list fails, and checks at 1470x900 and 390x844
the runtime switch (and that it is remembered), the summary line, the
groups, roll-ups, collapse (remembered), Group / Flat, health badges,
"Done" and "Failed (n)", the filter chips and the search across groups,
sorting within groups, the dense rows (one line, bars with numbers, the
actions on hover), that the flat list of 35 fits in two screens, the
keyboard, every part of a row shown with a log open and at 800x900, the group actions with their question and the token, live
changes of state and health, the profiles-stopped empty state and filling
in by itself, reduced motion and that leaving stops all reading. It
prints how many screens the grouped list takes.

## PR previews

The "PR previews" section shows pull-request drafts the bots prepared for
the owner to read before a public pull request is opened. It is read only.

| Part | What it does |
| --- | --- |
| `internal/prdrafts` | reads the drafts folder, renders the markdown, parses the diffs, serves the endpoints below |
| `web/sections/prpreviews.js`, `.css` | the section (registered with `registerSection`, route `#/pr-previews`): its page, keyboard and routes |
| `web/sections/prdata.js`, `prlist.js` | what the section reads (the list's stream, one draft) and the list of drafts |
| `web/sections/prdraft.js`, `prdesc.js`, `prplace.js` | a draft's page, its description, and the reader's place kept while it changes |
| `web/sections/prfiles.js`, `prfile.js`, `prtree.js`, `prdiff.js` | the Files changed view: toolbar, one file's box, the file tree, the diff tables |
| `web/sections/prfit.js` | what a file head leaves out so that names and parts fit its width |
| `web/sections/prparts.js` | the small pieces those share: state, author, branches, ages |
| `web/app/clipboard.js` | copying text, with a fallback |
| `test/browser/prpreviews.mjs` | headless checks of the section with invented drafts |
| `internal/prdrafts/markdown.go`, `markdown_blocks.go`, `markdown_inline.go`, `markdown_render.go` | the Markdown renderer: its entry points and limits, lines into blocks, a block's text into nodes, both written as HTML |
| `internal/prdrafts/markdown_github.go`, `ghhtml.go`, `highlight.go`, `highlight_scan.go`, `mermaidframe.go` | the GitHub rendering: GitHub's additions to the renderer, its HTML allowlist, the syntax highlighter and the sandboxed diagram frame |
| `web/sections/prrender.js`, `.css` | shows the GitHub rendering: allowlist copy, KaTeX, copy buttons, anchors, the toggle |
| `web/sections/prdiagrams.js` | the diagrams of a description, each in its own sandboxed frame |
| `web/vendor/katex/`, `internal/prdrafts/thirdparty/mermaid/`, `internal/prdrafts/gemoji.tsv` | the libraries' own copies ([THIRD-PARTY.md](THIRD-PARTY.md)) |
| `test/browser/prchips.mjs` | headless checks of the PR previews' project chips: one per repository of a project that holds several |
| `test/browser/prrender.mjs` | headless checks of the GitHub mode |
| `internal/prdrafts/git.go`, `compare.go` | the read-only reader of a draft's local clone, the base/compare and commit endpoints, `commits.json` |
| `web/sections/prcompare.js`, `.css` | the base and compare pickers, and what is asked of the clone |
| `web/sections/prcommits.js` | the Commits tab: the list by day and one commit |
| `test/browser/prsource.mjs` | headless checks of the PR previews' source line, warnings, refresh buttons and status table rows |
| `test/browser/prcompare.mjs` | headless checks of the pickers and the Commits tab against a real temporary repository with a hostile configuration |

### Drafts folder

Set by `prDrafts.dir` (a full path; `~` is expanded). Empty: the list
holds only the built-in sample draft (`internal/prdrafts/sample.go`, id
`built-in-sample`, invented, rendered by the same markdown renderer and
diff parser, with one file of every kind and a large one), and the page
marks it "Built-in sample shown because no drafts folder is configured"
with the steps to set the folder up. A configured folder that is missing
shows its own state, never the sample. One sub-folder per draft, named by an id matching
`[a-z0-9][a-z0-9._-]{0,63}`; sub-folders starting with `.` are drafts being
built and are ignored, links and plain files are skipped, other folder
names are listed as unreadable. Each draft holds:

- `draft.json` (at most 64 KiB, written last): `format` (`"pr-draft/1"`),
  `title` (one line), `repo` (`owner/name`), `base`, `head`, `commit`
  (7 to 64 hex digits), `state` (`ready`, `approved`, `opened`,
  `discarded`), `created` and optionally `updated` (RFC 3339), optionally
  `pr_url` (http or https). Unknown fields are ignored. There is no project field: a draft's project comes from `projects[].repos` (and the parts' `repos`) in the configuration, else "Other"; the author shown is `prDrafts.author`, else the owner part of `repo`.
- `body.md` (at most 256 KiB): GitHub-flavoured markdown.
- `diff.patch` (at most 2 MiB): a unified diff with `diff --git` headers.
- optionally `commits.json` (at most 256 KiB; format in
  [FEATURES.md](FEATURES.md#pr-previews)): the draft's commits, for the
  Commits tab when no clone is configured. It changes the draft's
  `version` but never makes the draft unreadable.

A draft that is missing a file, has a file that is too big or not a plain
file (links are never followed), or malformed metadata is listed as
unreadable with the reason in plain words (never a path). At most 500
drafts are listed. Only file sizes and modification times are looked at to
notice changes; `draft.json` is read again only when it changed, `body.md`
and `diff.patch` only when a draft is opened (the last 8 opened drafts are
kept until their files change).

### Markdown and diffs

`prdrafts.RenderMarkdown` is written for this app and safe by
construction: every piece of text is escaped and the only tags in its
output are its own (`p`, `h1`-`h6`, `strong`, `em`, `del`, `code`, `pre`,
`blockquote`, `ul`, `ol`, `li`, `table` parts, `hr`, `br`, `a`, `span`, a
disabled task-list `input`) with fixed attributes. Raw HTML is shown as
text. Links only for `http`, `https` and `mailto` (others show their text),
always with `target="_blank" rel="noopener noreferrer nofollow"`. Images
are never fetched: `<span class="md-image">alt text</span>`. Redaction runs
on the whole source, again on every text, address and title, and a block
whose visible text still shows a secret (split by markup or assembled from
escapes) is shown as plain redacted text. Nesting depth, delimiters,
brackets, table cells, output size and the scanning of link destinations
and autolinks are bounded, so hostile input costs time linear in its size.
Soft line breaks become `<br>` as in GitHub comments. The page parses the
HTML in an inert document and copies it through an allowlist before
showing it.

### Rendered like GitHub

The description is rendered twice: `bodyHtml` by `RenderMarkdown` (the
plain fallback) and `bodyGithub` by `RenderMarkdownGitHub`, the same
renderer with GitHub's additions. The page always shows `bodyGithub`; there is no toggle and no
remembered setting. It shows `bodyHtml` instead, with a one-line notice
("Shown in plain form: ..."), only when `bodyGithub` is empty or over 6 MiB
or `mountGithub` throws.

`RenderMarkdownGitHub` adds, with every rule of the plain renderer kept
(escaping, redaction of the source, of every piece and of the visible
text, bounded work):

- **Raw HTML** (`ghhtml.go`): CommonMark's seven kinds of HTML block and
  inline tags, comments, declarations, processing instructions and CDATA
  are recognised; only GitHub's allowlisted elements (`details`,
  `summary`, `kbd`, `sub`, `sup`, `br`, `ins`, `mark`, `abbr`, `dl`,
  `ruby`, `picture`, `div`, `p`, ...) are written, re-built tag by tag with
  only allowlisted attributes (re-quoted, escaped, redacted). `class`,
  `style` and event attributes are never kept, so a draft cannot borrow
  the page's classes; `id` and `name` become `user-content-...` ids; links
  keep http, https, mailto and `#fragment` addresses. `img` becomes the
  image placeholder (alt text and "images load from the network; this
  preview never fetches"); `source` is dropped and `picture` keeps its
  fallback. `script`, `style`, `iframe`, `svg`, `math`, `form`,
  `template`, `textarea` and the like are removed with their content.
  An HTML block whose visible text (tags removed, entities decoded) still
  shows a secret is written as plain redacted text.
- **Headings** with GitHub's anchors (`user-content-<slug>`, "-1", "-2"
  for repeats, the link icon on hover). `#anchor` links inside the
  description scroll there and never change the page's address, which
  holds the route.
- **Alerts** (`> [!NOTE]`, `TIP`, `IMPORTANT`, `WARNING`, `CAUTION`,
  top level only, with content), **footnotes** (`[^label]`, numbered in
  the order of first reference, listed at the end with back links),
  **emoji shortcodes** (`gemoji.tsv`, GitHub's list), **e-mail
  autolinks**.
- **Math**: `$...$` (not after white space, not before a digit, so prices
  stay text), `` $`...`$ ``, `$$...$$` and ```` ```math ```` blocks are
  written as their source in `code.gh-math-tex`; the page draws them with
  its copy of KaTeX (`trust` off, so no links, classes or styles from
  TeX; `maxSize` and `maxExpand` bounded), loaded only when a
  description has math.
- **Code**: fenced code with a language is highlighted by
  `highlight.go` (Go, JavaScript and TypeScript, Python, shells, JSON,
  YAML, TOML, Rust, Java and Kotlin, C and C++, C#, Ruby, SQL, CSS, HTML
  and XML, Dockerfile, Makefile, Lua, PHP, Swift, INI) with GitHub's
  class names (`pl-k`, `pl-s`, `pl-c`, `pl-c1`, `pl-en`, `pl-v`,
  `pl-ent`, `pl-e`), in linear time, up to 128 KiB per block; other code
  stays plain. ```` ```diff ```` marks added, removed, hunk and header
  lines; ```` ```suggestion ```` becomes a "Suggested change" box. Every
  code block gets a copy button.
- **Diagrams**: ```` ```mermaid ```` blocks (at most 50) are written as
  their source in `.gh-mermaid`.

Limits beyond the plain renderer's: 50 diagrams, 2000 formulas, 1000
footnotes, 4000 lines per HTML block.

**Diagram frames.** Each diagram is drawn by the program's copy of
mermaid in its own `<iframe sandbox="allow-scripts">` (an opaque origin)
loading `GET /frames/mermaid.html`. That document holds mermaid and a
small script (`internal/prdrafts/frame/mermaid-frame.js`) inline, and is
sent with its own policy: `default-src 'none'`, the two scripts only by
their SHA-256 hashes, inline styles, `img-src data:`, `font-src data:`,
`connect-src 'none'`, `frame-ancestors 'self'`, `sandbox allow-scripts`
and `X-Frame-Options: SAMEORIGIN`. So the frame asks for nothing and
cannot reach the page. The page sends it `{type: "render", code, scheme}`
by `postMessage` and accepts from it, checked by the message's source
window, only `{type: "size", height}` (clamped to 40..8000 px) or
`{type: "error", message}` (shown as text, "Unable to render rich
display", with the diagram's source). Mermaid runs with `securityLevel:
"strict"`, labels cleaned of images and everything else that loads
(neither can a diagram's `%%{init}%%` directive change), the
"classic" look, GitHub's font and the `dark` or `default` theme; a
change of the page's appearance (`onThemeChange`) draws the diagrams again. Frames start
only when their diagram comes within 800 px of the screen; one that does
not answer in 20 s is removed and the source shown. A description without
a diagram never loads the frame, so the mermaid library is never loaded.

`prdrafts.ParseDiff` reads hunk bodies by the counts in their `@@` headers
(so a removed line starting with `-- ` is never a file header), handles
added, deleted, renamed, copied, binary and mode-only files, quoted paths,
CRLF and "No newline at end of file", and never fails. At most 1000 files
and 20000 lines are shown (lines longer than 2000 characters are cut);
counts cover the whole diff and `truncated` says when something is left
out. All paths and lines are redacted.

### Endpoints (read only)

- `GET /api/prdrafts`: the list.

  ```json
  { "configured": true, "available": true, "problem": "", "more": 0, "sample": false,
    "drafts": [ { "id": "docs-example", "readable": true, "problem": "",
      "title": "docs: explain the example", "repo": "example/sample",
      "base": "main", "head": "docs/example", "commit": "abc1234",
      "state": "ready", "created": "2026-12-01T10:00:00Z", "updated": null,
      "prUrl": "", "changed": "2026-12-01T10:00:02Z", "version": "8f0c1d2e3a4b5c6d" } ] }
  ```

  Newest first (by `updated`, else `created`, else the files' newest
  modification time `changed`). `available` is false with a `problem` when
  the folder is missing or cannot be read; `"missing": true` says that it is
  not there (yet), and is left out otherwise. Unreadable drafts have
  `readable: false` and a `problem`. `version` changes whenever any file of
  the draft changes. `more` counts drafts left out beyond 500. With no
  folder configured: `configured: false, available: true, sample: true`
  and the sample as the only draft.
- `GET /api/prdrafts/draft/{id}`: `{"draft": <list entry>, "bodyHtml":
  "...", "bodyGithub": "...", "diff": {"files": [...], "additions": 1, "deletions": 1,
  "truncated": false, "moreFiles": 0}}`. A file is `{"path", "oldPath"
  (renames and copies), "status" ("added", "deleted", "renamed", "copied",
  "modified"), "binary", "mode" ("100644 → 100755"), "additions",
  "deletions", "truncated", "hunks": [{"header": "@@ -1,3 +1,3 @@",
  "lines": [{"kind": " " | "+" | "-" | "\\", "old": 1, "new": 1, "text":
  "..."}]}]}` (line numbers 0 where a side has none). An unreadable draft
  comes with `diff: null` and its problem; an unknown id answers `404`.
- `GET /api/prdrafts/stream`: Server-Sent Events. `retry: 3000`, then a
  `drafts` event with the list, then a new `drafts` event whenever the
  list changes; `: keep-alive` comments every 25 s. At most 8 streams
  (`503` beyond).
- `GET /frames/mermaid.html`: the sandboxed diagram frame (see "Render
  like GitHub" above), with its own headers, an `ETag` and
  `Cache-Control: no-cache`.

This is a second, separate stream next to `/api/stream`: the page opens it
only while the section is shown and the page is visible, and closes it
otherwise. The folder is scanned every 2 seconds while at least one such
stream is open, and not at all otherwise (no timer runs); the list and
draft endpoints read only when asked.

### The page

List: title, state badge (Ready green, Approved blue, Opened purple,
Discarded grey, Unreadable red outline), repository, head branch chip and
age, updating live. A draft: "All drafts" back link, title, badge and
"Draft wants to merge `head` into `base`", a meta line (repository, short
commit, created, and the yellow note "Preview: this pull request is not
opened yet", or a link once opened), and the tabs "Description" (shown as "Conversation"; the
markdown in GitHub's markdown style, in a bordered box, always rendered like
GitHub) and "Files changed
<n>" ("N files changed, +A −D", a note when the diff is too large to show
completely; per file a header with path, labels for new, deleted, renamed,
copied, binary and mode-only files, and +/− counts, collapsible, then the
hunks with both line numbers, red removed and green added lines; long lines
scroll inside the file box, which takes keyboard focus so the arrow keys
scroll it). A file with more than 400 diff lines is collapsed with "Large
diff: N lines are collapsed. Show the diff" and its rows are built only
when it is opened. Opening a draft from the list moves keyboard focus to
its title; "All drafts" returns focus to that draft's row. An open draft refreshes when its version
changes and says calmly when it disappears. Its colours follow the
page's appearance: only the app's tokens (`web/app/tokens.css`,
both themes, including the diff tokens, the alert colours `--md-*` and the
syntax colours `--syn-*`) and the shared components `app/gh.js` / `gh.css`;
the section defines no colours of its own and has no toggle. The diagram
frame cannot read the page's style sheet, so the page sends it the resolved
token colours (`#rrggbb`, validated in the frame) with every render. The
style sheets (`prpreviews.css`, `prrender.css`, `prcompare.css`) are the
app's own, in GitHub's layout and the markdown keeping GitHub's typography; the only style sheet of
others is KaTeX's, loaded with KaTeX when a description has math (see
[THIRD-PARTY.md](THIRD-PARTY.md)).

### Base and compare, and the Commits tab

With a local clone of the draft's repository named in `prDrafts.repos`,
the two branch names in the sentence under the draft's title ("<author>
wants to merge <compare> into <base>") are GitHub's base and compare
pickers, and there is a third tab, Commits, between Description and Files
changed. The sentence is the one place that names the branches.

**The reader** (`internal/prdrafts/git.go`). Every command is one of seven
fixed shapes, checked by `gitAllowed` before a process starts:
`config --null --get-regexp ^remote\..*\.url$` (the remotes' addresses,
only compared with the draft's repository, never passed on),
`rev-parse --verify --quiet --end-of-options <name>^{commit}` (the only
command that sees a name from the page, after `RefOK`: printable, no
spaces, no leading `-` or `/`, none of `..`, `@{`, `~`, `^`, `:`, `?`,
`*`, `[`, `\`), and, with full commit ids only, `for-each-ref` (a fixed
format; `refs/heads`, `refs/remotes`, `refs/tags`), `log` (fixed formats,
`-z`), `merge-base`, `rev-list --count` and `diff-tree` (`-r -p -M
--no-ext-diff --no-textconv --no-color -U3`, fixed prefixes, an empty
order file). It reads commits and trees only, never the index or the
work tree. Each command runs directly (no shell) in the clone's folder
with `--no-pager --no-replace-objects --literal-pathspecs`, `-c` settings
that win over the clone's own configuration (no fsmonitor, no hooks, no
pager, no colour, no signature display, fixed diff prefixes and context,
`protocol.allow=never`, no automatic gc or maintenance), and an
environment built from nothing: `GIT_CONFIG_NOSYSTEM`, the global and
system configuration, `HOME` and `XDG_CONFIG_HOME` pointed at the null
device, `GIT_CEILING_DIRECTORIES` (a folder that is not a clone never
finds a repository above it), `GIT_OPTIONAL_LOCKS=0`,
`GIT_NO_LAZY_FETCH=1`, `GIT_TERMINAL_PROMPT=0`, `GIT_ALLOW_PROTOCOL=none`,
`LC_ALL=C`, and of the program's own environment only `PATH` and
`TMPDIR` (on Windows also the system root and temporary folders).
Limits: 15 s per command, two processes at a time, 8 MiB of diff (beyond
that the diff is cut, marked truncated, and the counts come from
`--numstat`), 4 MiB of lists, 1000 branches and tags, 30 recent commits,
500 commits listed (with the total), 8000 characters of one message.
git's own error text is never passed on (it may hold paths); failures
become plain words ("the clone's folder is not a git repository", "git
took too long to read the clone", ...).

Files whose names look like they hold secrets (`redact.IsSecretFile`) are
listed with their counts but without their lines (`"secret": true`).
Commit ids from the clone are checked to be hexadecimal and sent
unredacted (the page addresses commits by them); subjects, messages,
authors (names only, never e-mail addresses), branch and tag names and
paths are redacted. A branch or tag that redaction changes, or that
`RefOK` refuses, is picked by its commit id. The commits behind two ids
never change, so the last 16 results are kept in memory.

**Endpoints** (read only; the draft is found as for
`GET /api/prdrafts/draft/{id}`; an unknown id answers `404`):

- `GET /api/prdrafts/draft/{id}/source`: where the page's content comes
  from and how fresh it is (`internal/prdrafts/source.go`): `{"configured",
  "clone", "problem", "name" (the clone folder's own name, never its
  path), "branch" and "tip" (the draft's compare branch in the clone,
  remote-tracking first, and its short id), "commit" (the draft's, short),
  "readAt", "fetchedAt" (FETCH_HEAD's time, null when unknown),
  "staleHours", "warnings": [{"kind" ("moved", "stale" or "missing"),
  "text", "detail"}]}`. `moved`: the branch points to another commit than
  the draft's (the text says which is newer, or that they diverged);
  `stale`: the last fetch is older than `prDrafts.staleFetchHours`
  (default 24); `missing`: the draft's commit is not in the clone. It only
  reads (the same fixed git commands, never a fetch) and notes the
  reading in the status table's "PR clones" row.
- `POST /api/prdrafts/refresh` (session token): scans the drafts folder
  now. `POST /api/containers/refresh` (session token): makes the reading
  loop read the runtimes now and answers when it has (`checkedAt`,
  `serverTime`); with no page open it reads nothing.

- `GET /api/prdrafts/draft/{id}/refs`: `{"configured", "clone",
  "problem", "repo", "base", "head", "refs": [{"name", "value", "kind"
  ("branch", "remote" or "tag"), "id", "date"}], "more", "recent":
  [{"id", "short", "subject", "date"}]}`. Without a configured clone,
  `configured` is false and `problem` explains `prDrafts.repos`.
- `GET /api/prdrafts/draft/{id}/compare?base=&compare=` (empty: the
  draft's own): `{"configured", "clone", "problem", "which" ("base" or
  "compare", the side at fault), "default", "base" and "compare":
  {"asked", "name", "id", "kind", "note"}, "mergeBase", "unrelated",
  "switch": {"which", "from", "to"}, "diff",
  "commits": [{"id", "short", "subject", "body", "author", "date",
  "parents"}], "total", "capped", "commitsFrom" ("clone", "draft" or
  "none"), "commitsNote"}`. Three dots, as GitHub: the diff from the
  merge base to compare, and the commits of `compare ^base`, newest
  first. With no common ancestor `unrelated` is true and the diff goes
  from base to compare directly. For the draft's own (`default`) no diff
  is computed: the page shows `diff.patch`.

  The draft's own base and head are found remote-tracking first, as
  GitHub compares against the remote's branches:
  `refs/remotes/<remote>/<name>` for the remotes whose address names the
  draft's repository (`origin` first among them), then `origin`; only
  then the local `refs/heads/<name>`; for the head, then the draft's
  commit. `kind` says which was found (`"remote"`, `"local"`,
  `"commit"`); a local branch or the commit comes with a `note`. If none
  is there, `problem` says so and the commits come from `commits.json`.
  A name picked by hand is taken as it is (a local branch included).
  When the two sides share no history and one of them is a local branch
  whose remote-tracking namesake does share history with the other side,
  `switch` offers that namesake. Without a clone the commits come
  from `commits.json` (`commitsFrom: "draft"`), or there are none and
  `commitsNote` says how to get them.
- `GET /api/prdrafts/draft/{id}/commit/{sha}` (7 to 64 lower-case hex
  digits): `{"commit": {...}, "diff": {...}}`, the commit's own changes
  against its first parent (a root commit against nothing); `404` when
  there is no clone or no such commit.

git starts only for these requests; nothing runs while nobody asks.

**The page** (`web/sections/prcompare.js`). Each picker is a button with
a pop-up search field (a combobox over a listbox: Remote-tracking
branches first, then Local branches, each option labelled "remote" or
"local", then Tags and Recent commits; what was typed is offered last as
"Use …", so a commit id or an unlisted name can be compared). With
`switch`, the "no common ancestor" note has a "Use <remote>/<name>
instead" button that makes that pick. The arrow keys
move, Enter picks, Escape closes back to the button. A pick changes only
the address, `#/pr-previews/<id>/<tab>?base=...&compare=...` (read from
the raw hash, because the shell decodes the hash before splitting it),
and every tab keeps it; it is stored nowhere else. "Reset to the
draft's" removes it. Files changed then shows the comparison (with its
count in the tab) and Commits the commits of the pick; these parts are
drawn again in place when their data arrives, so focus, scrolling and
opened files stay. The Commits tab is drawn by `web/sections/prcommits.js`:
commits are grouped by day ("Commits on …"): subject,
author, relative date, a "…" button for the whole message, the short id
and a button that copies the full id. A subject or short id opens
`#/pr-previews/<id>/commits/<sha>`, that commit's own Files changed, with
focus on its subject, and "← All commits" returns focus to its row.
Without a clone the names are plain, with a one-line explanation, and
"Reset to the draft's" still follows the sentence when the address holds a
pick.

## Add from repository (`internal/stacks`)

`stacks.New(Options)` is registered beside the containers service (`GET
/api/stacks` always, answering `{"enabled": false}` when off; the rest only
when enabled). `yaml.go` is a small reader for the compose subset (block and
flow collections, quoted and block scalars, anchors, merge keys) with depth
and alias limits. `detect.go` finds compose files (four levels, links not
followed, ranked), their services, ports, profiles and variables (with the
example env file's defaults; secret names get no default sent) or a
Dockerfile. `stacks.go` holds the endpoints: `POST /api/stacks/add` clones as
an operation, `GET /api/stacks/{name}/detect`, `POST /api/stacks/{name}/{run|
update|stop|start|remove}`, `POST /api/stacks/ops/{id}/cancel`, `GET
/api/stacks/ops/{id}/stream` (Server-Sent Events `output` and `done`) and `GET
/api/stacks/ports?p=` (is a port taken). `op.go` runs a program with fixed
arguments, streams its lines (bounded, redacted, secret values masked). A
stack is `<dir>/<name>` plus `<name>.stack.json`; port changes go to
`<name>.override.yaml` (`ports: !override`), Dockerfile builds to
`<name>.generated.yaml`, variables to the compose folder's `.env` (mode 0600,
an existing foreign `.env` is kept as `.env.before-agent-monitor`). All of
these are written inside the stack's one operation, so a build refused because
another action runs changes no file.

What the answers tell of a repository is redacted, so two things may read
alike. `keys.go` gives each a key: an HMAC of its kind and real name with the
secret in `<dir>/.key-salt` (32 random bytes, mode 0600, made with the first
key, also when the feature is off; kept in memory only when the file cannot be
written).
The detection answer has one for every compose file, project name, service,
profile, variable and port. A port's is made of its port in the container and
protocol, and of the text as written where two share those, never of its place.
The request the page sends to `run` is keyed (`"keyed": true`): `compose`,
`services`, `profiles`, the names in `vars` and each of `ports`
(`{"service", "port", "host"}`) are keys. `projectKey` stands for a redacted
project name nobody typed over, and `unchanged` lists the variables still
holding the value told: one the repository has lost since is passed over when
it is in that list or empty, and refused otherwise. Without `keyed` the same
fields hold names, and `port` reads like `80/tcp`; one that two ports of a
service share is refused. The list of stacks and the list of containers send
`projectKey` beside a project name that is redacted or cut, and the page
compares projects by it.

The page
side is `web/sections/stacks.js` (the panel), `stacks-form.js` (the options
and what will run), `stacks-list.js` (the added repositories) and
`stacks.css`. Tests use fake `git` and `docker`
shell scripts (`internal/stacks`, `test/browser/containers-stacks.mjs`).

### Freshness of the Containers and PR previews sources

The pages carry no "checked" line of their own: the bar's one Refresh
reads the containers again, and the one status turns amber, with the
reason in its table, when the source stalls. The
table (`live.fresh`) always lists the containers, the PR drafts and the PR
clones; a source nobody is checking right now (its section is closed, or
it is read on demand, like the clones) carries `"idle": true` and is never
called stalled. The draft page shows "From your local clone <name> at
<sha> · read 5s ago", a refresh button that re-reads the draft and its
clone, and one amber line per warning of the source endpoint.

### The work feed in the page

`v3/work-store.js` is the one place of the page that reads `GET /api/work`: one
request serves the Agents canvas, its documents and the top bar, sent again
when the stream says the feed changed, on a timer as the fallback, when the
page comes back to the foreground and after an answer. Nothing is made up:
before the first reading `data` is null, and `workState()` says whether there
is fresh data, old data, a failing feed or no feed.
