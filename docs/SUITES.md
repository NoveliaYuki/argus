# The test queue

The server reads a machine-wide queue of full test suites: what runs now, what
waits (in order) and the last finished runs. No page shows the queue; the
power choice in Settings uses the queue tool's mode (below). The server only
reads it, except for the owner's three changes (reorder a waiting entry, cancel
an entry, set the power mode), which its API runs through a queue tool you
name.

```json
"suites": { "dir": "~/queue", "command": "/opt/tools/suite-queue" }
```

| Setting | Meaning |
| --- | --- |
| `suites.dir` | The folder that holds `queue.json`. Only read. |
| `suites.command` | The queue tool's full path. Without it the queue is watch-only. Never run through a shell. |

Both apply at once when the configuration is reloaded.

## queue.json

```json
{"version": 1, "max_parallel": 2,
 "running": [{"id": "r1", "project": "pond", "commit": "0123456789abcdef", "reason": "publish",
              "queued": "2026-12-13T10:00:00Z", "started": "2026-12-13T10:02:00Z", "log": "r1.log"}],
 "waiting": [{"id": "w1", "project": "burrow", "commit": "abc1234", "reason": "idle", "queued": "2026-12-13T10:05:00Z"}],
 "history": [{"id": "h1", "project": "pond", "commit": "fedcba9", "reason": "count", "queued": "...",
              "started": "...", "finished": "...", "result": "green"}]}
```

`reason` is `publish`, `dependency`, `idle`, `count` or `manual`; `result` is
`green`, `red` or `cancelled`. Times are RFC 3339 or Unix seconds. `project`
is a configured project's key (its colour is used). `log` is a file (a full
path, or relative to the folder); the server answers its last 32 KiB,
redacted, from the path the file names for that entry, never from a request.
Everything is bounded (4 MiB file, 64 running, 500 waiting, 500 history read,
50 finished runs kept per project) and redacted. A file that cannot be read is explained in the answer.

Optional top-level `projects`: the keys of projects that have a full suite
configured, so that a project without a run yet is still listed. Every
project that has a run is listed anyway.

Optional per entry: `why`, an object that says why the run ran:
`{"kind": "publish|dependency|count|idle|manual|env-retry|flaky-rerun",
"text": "...", "draft": "draft-7", "card": "ABC-001", "after": "<run id>",
"of": "<run id>", "merges": [{"sha": "...", "subject": "...", "card": "..."}]}`.
Without `why` (older entries) there are the `reason` and the `note`.

Optional per entry: `note` (what the run is for, for a publish run its draft
id) and `card` (the board card a red run created). `commit` is never redacted
when it is a hex SHA; with a clone of the project's repository
(`projects[].repos` naming a repository that `prDrafts.repos` has a clone for)
the commit's subject line is read with `git -C <clone> log -1 --format=%s <sha>`
(fixed arguments, cached, redacted) and answered beside it.

## The owner's actions

Run once, without a shell, in the queue folder, with the per-run token:

```
<suites.command> reorder <id> --before <id> | --after <id> | --top | --bottom
<suites.command> cancel <id>
```

The tool's JSON answer (`{"ok": true|false, "error": "...", "message": "..."}`,
exit code 0 when done) decides; a refusal is answered plainly. The server never
edits `queue.json`; it follows the file.

## The power mode

The queue tool also keeps a power mode: `normal` (full performance), `saver`
(battery saver: no full suites start, fewer helpers at once, quick checks keep
running, publishing waits) or `auto` (the tool decides from the power source).

```
<suites.command> mode                    prints the mode
<suites.command> mode normal|saver|auto  sets it, prints it, exit 0; non-zero with a message on refusal
```

It prints `{"mode":"normal|saver|auto","effective":"normal|saver","since":"<iso>","by":"<who>","reason":"<text>"}`.
The same fields are in `mode.json` in the queue folder (read, at most 16 KiB,
validated, redacted; a missing file means normal, an unusable one is normal and
explained in the answer). A page changes nothing for a `mode.json`, or a
queue folder, that is not there, nor for one that cannot be used. When the mode switches the tool also adds a history
entry of kind `power` (`time`, `from`, `to`, `reason`) to `queue.json`; they are
not runs.

The page saves while the queue says so, with Settings open or closed: on Auto it
saves battery when the Mac goes on battery and stops on mains. With Settings
closed the server reads the queue's `mode.json` and the page's stream brings it,
without running the queue tool, which is asked only while Settings is open. Such
a page is only as fresh as `mode.json`: it switches when the file is rewritten,
not when the power source changes, so the queue tool is expected to keep the
file current.

A page on another device follows the queue the same way, on Saver and Full as on
Auto. Its own choice is refused (the server takes none from a remote device) and
then stays that page's, until the queue has the same mode.

The page asks through `POST /api/suites/mode` (`{"mode":"saver"}`, same-origin,
with the per-run token); the server runs the tool once with the fixed words
above, in the queue folder, never through a shell, and shows a refusal plainly.
Without `suites.command` the switch is read-only and the server answers 409.
