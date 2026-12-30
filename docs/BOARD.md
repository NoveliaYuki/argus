# The task board

The server reads a team's task board from a folder of plain files that any
tool may write, serves a card's details, and runs the owner's actions through a
board tool you name. No page of the app draws the board: the Agents page comes
from the work feed. The format below is tool-neutral; every name in it is
invented.

## Turning it on

```json
"board": { "dir": "~/boards/team", "command": "/opt/tools/board" }
```

| Setting | Meaning |
| --- | --- |
| `board.dir` | The board's folder (a full path, `~/` allowed). Read only. |
| `board.command` | The board tool's full path, for the owner's actions. Without it the board is watch-only. Never run through a shell. |

Both apply at once when the configuration is reloaded. With the demo
source (and the built-in examples) and no `board.dir`, the server holds an
invented board that moves by itself (its moves are not written to the activity
lines).

## The folder

```
<dir>/events.jsonl            one JSON object per line, appended for every change
<dir>/<project>/<ID>.md       one card per file
```

A project folder is a project's key as the configuration names it
(`projects[].key`, compared without regard to case); a project the
configuration does not name is read too, under the folder's name. Folder and file names are letters, digits, dots, dashes and
underscores; names that start with a dot, other file types, links and
anything bigger than 256 KiB are ignored (a card that is too big is listed
as unreadable). At most 2000 cards and 64 projects are read.

### A card

```markdown
---
id: PND-042
project: pond
title: Make the lily pads greener   # a comment after a space and hash
status: in-progress    # todo | in-progress | on-hold | done | canceled
stage: in-review       # planning | building | checking | in-review | changes-requested | approved
priority: 2            # 1 urgent, 2 normal, 3 when there is time
code_red: true         # optional: the owner's highest priority (absent otherwise); the card keeps its priority above
backlog: true          # optional: a card of To do that waits in its project's backlog (absent otherwise)
order: 10              # lower first, inside the priority (To do)
lead: Ferret           # who holds it ("coordinator" is read too)
subagents: [scout-one, "scout two"]
area: ["pads/", "water.css"]
depends_on: []
revision: 2
hold_reason:
created: 2026-12-11T21:40:00Z
updated: 2026-12-11T21:52:00Z
origin:                # who raised it, when not the owner
---

## Owner's words (verbatim, never edited)
### 2026-12-11T21:40:00Z | sha256:3f1c9ab2aa11
> make the pads blue
### 2026-12-11T21:51:00Z | sha256:9ab2c4d0
> wait, green

## What it means (the summary, not the owner's words)
The pads become green.

## Acceptance criteria (each needs proof)
- [~] C1 (rev 1): The pads are blue. (replaced in rev 2 by C3)
- [x] C2 (rev 1): Nothing else changes.
- [ ] C3 (rev 2): The pads are green in both looks.

## Out of scope
## Notes and decisions
## Proof
## Review
## History
```

### The newer headings (both formats are read)

A card may use the newer headings instead of the ones above; cards stay in
the old format until they change, and both render the same way:

```markdown
---
raised_by: ferret via heron   # owner | <top> for the owner | orchestrator for the owner | a bot | <finder> via <sentinel> | suites
---

## Owner's requirements (verbatim)      <- empty when the owner did not ask for the card
## Summary
## First step                           <- optional sections, in this order:
## Where it ran                            First step, Where it ran, Failures,
## Failures                                Commits since last green, Log excerpt,
## Commits since last green                Context (any of them may be left out)
## Log excerpt
## Context
## Acceptance criteria (each needs proof)
```

`## Owner's requirements (verbatim)` is read like `## Owner's words`, and
`## Summary` like `## What it means`. `raised_by` says who raised the card; an
old card's `origin` field, or an old line `(not from the owner: raised by X)` in
its owner's-words section, reads as `raised_by: X` with empty requirements. Every text is
redacted and bounded like the rest of the card.

**Code red.** A card may carry `code_red: true`: the owner is waiting on
it, and it has the utmost priority. The field is absent otherwise, and the
card keeps its priority (1 to 3) underneath. Only the word `true` (in any
case, quoted or not) sets the flag; `false`, an empty value, `yes`, `1`, a
list or any other text means "not code red", and never makes the card
unreadable or changes any other field. The monitor never sets or clears the
flag: the owner does, through the board tool.

**Backlog.** A card in To do may carry `backlog: true`: it waits in its
project's backlog (nice to have, not picked for work). The field is absent
otherwise. Only the word `true` (any case, quoted or not) sets the flag, as for
`code_red`; `false`, an empty value, `yes`, a list or any other text means "not
in the backlog" and never makes a card unreadable. The backlog applies to To do
only: a card in another column that carries the field (a stray flag) is read as
not in the backlog, and so does a code red card (code red is always in To do).
The monitor never sets or clears the flag: the owner moves a card in or out
through the board tool (see [the owner's actions](#the-owners-actions)).

The front matter is a flat list of `field: value` lines (inline lists in
brackets, or `- item` lines). `id`, `title` and `status` are needed; the id
must match the file name and `project` the folder. Criteria are
`- [ ]` open, `- [x]` passed, `- [!]` failed, `- [~]` replaced.
Every section's text is redacted like everything the server sends. A card
that cannot be read (no front matter, a missing field, a status that is none
of the five, a name that does not match) is listed as one that could not be
read, with the file and the reason, and the others are read.

**Card ids.** An id is a prefix, a dash and a number of any number of digits
(`PND-13`, `PND-1000`, `PND-12345`). Ids are ordered by the number, not
as text, so `PND-99` comes before `PND-100`, `PND-999` and `PND-1000`. The
padded and the plain form of one number (`PND-013` and `PND-13`) are one
card wherever a card is keyed or looked up (the file, the log of moves,
the reads, the actions), and a card always keeps the id its file has. When both files exist, the plain one is
read and the other is listed as one that could not be read ("it is the same
card as `PND-13.md`"). The prefix is compared as it is written.

A title that starts with a bracket (`"[fix] Keep the lily pads afloat"`) is
written in quotes: a front-matter value that starts with a bracket is read as a
list. A `canceled` card is in no column.

### The log of moves

`events.jsonl` holds one object per line:

```json
{"seq": 7, "time": "2026-12-11T21:52:00Z", "card": "PND-042", "project": "pond", "from": "todo", "to": "in-progress", "stage": "planning", "who": "Ferret", "role": "coordinator", "action": "pick", "revision": 2, "changed": "stage"}
```

The board tool writes the same line with its own names: `ts` for the time
and `from` and `to` as objects with the column and the stage, and `detail`
for the words:

```json
{"seq": 458, "ts": "2026-12-11T21:00:00Z", "card": "PND-007", "project": "pond", "action": "create", "who": "hub", "role": "orchestrator", "from": {"status": "", "stage": ""}, "to": {"status": "todo", "stage": ""}, "revision": 1, "detail": "Make the lily pads greener"}
```

Both shapes are read, and a log may hold both. The time is `time`, or else
`ts`: RFC 3339 text, or a number of Unix seconds or milliseconds. `from`
and `to` are a column name or an object `{"status", "stage"}`; the stage
is the line's `stage`, or else the `stage` of `to`. The words are
`changed`, else `what`, else `detail` (a text, a list or an object).
Only a time and `card` are needed, except for a wake line (below).

When the board wakes a sleeping bot it appends one line of the same shape
with `action: "wake"`. `who` is the one that caused the wake (a bot, or the
word `board`) and `target` is the folder key of the bot that was woken; `card`
and `project` may be left out, and so may `from`, `to`, `role` and `revision`:

```json
{"seq": 470, "ts": "2026-12-11T21:00:00Z", "action": "wake", "who": "board", "target": "heron", "card": "PND-007", "project": "pond"}
```

A wake is read as the act of the woken bot, not of `who`: `target` is named like `who` is: by id, folder or name, in the card's project first.
The activity lines say "Heron was woken for PND-007", or "Heron was woken" when
the line names no card. It changes nothing on the card.

A column's age on a card is the time of
the last move into it. `action: "amend"` after a card was picked marks the
card "changed" (the owner changed it during work). Lines that are not JSON
are skipped. Moves become activity lines ("Ferret picked
PND-042", "Heron approved PND-042", "Ferret sent PND-042 to review",
"The owner put PND-042 on hold"); bookkeeping (notes, proof, recorded
subagents: `subagent-add`, `subagent-done`) does not. `edit`, `review-approve`,
`review-reject` and `stage` make lines ("Hub edited PND-007", "Heron approved
PND-007", "Heron sent PND-007 back", "Ferret moved PND-007 to checking").
A move's line has the same id every time, so it is never twice in the record.

### The read records

`reads.jsonl` (optional) is an append-only file beside `events.jsonl`, one
object per read of the board by a bot, written and trimmed by the board
tool:

```json
{"ts": "2026-12-12T09:30:00Z", "who": "Ferret", "role": "builder", "cmd": "show", "card": "PND-042"}
```

`ts` is RFC 3339 (or Unix seconds or milliseconds), `who` names a bot like
`lead` does; `cmd` and one of `card`, `project` or `spec` say what was
read. It is read with the same bounds and redaction as the log, from the end on
the first look; what is in it then is history, and after the tool trims the
file only reads newer than the newest seen count.

## What the server works out for a card

**The order in a column.** A code red card comes first in its column, whatever
its priority; the others stand in To do and In progress by priority, then the
card's order (To do) or how long it has been in progress, in On hold and Done
the newest first; cards that are equal in all of that stand in the order of the
number in their id.

**The holder.** `lead` is matched to a configured bot by id, folder, then
display name (ignoring case and punctuation; among equals the one in the card's
project). A name that matches nobody stays as text, never a guess.

**The reviewer.** While the stage is `in-review` the card also names the
project's reviewing bot: the bot that last reviewed the card (an event with
`action: "review"` or a reviewer role), else a bot of the project whose role
holds a reviewer word (`board.reviewerRoles`, default `reviewer`), else the only
other bot of the project.

**Who raised it.** `raised_by` says whether the card is the owner's (`owner`,
`<top> for the owner`, legacy `orchestrator for the owner`, or an old card with no raiser) or an automated
one: the tests (`suites`), the sentinel of `<finder> via <sentinel>`, or the bot
a plain bot key names.

## Reading and the stream

While a page is open the folder is followed with the operating system's
file-change notifications (the log, and each card file by name), with a
safety-net look every 5 seconds (every second where notifications are
unavailable); with no page open nothing runs. A change goes out as a `board`
stream message within a fraction of a second.

| Request | Answer |
| --- | --- |
| `GET /api/board/card?project=<key>&id=<ID>` | one card whole, read only |
| `POST /api/board/action` | one of the owner's actions, with the session token |

## The owner's actions

With a board command (and not for the demo board) the owner can do five
things: reorder To do, put a card on hold, take it off hold,
move it to another column (or in and out of the backlog) and reject it. The program runs, once and
without a shell:

```
<board.command> --board <board.dir> --as owner --json reorder <ID> --before <ID> | --after <ID> | --first | --last
<board.command> --board <board.dir> --as owner --json hold <ID> --reason=<text>
<board.command> --board <board.dir> --as owner --json release <ID>
<board.command> --board <board.dir> --as owner --json move <ID> <todo|in-progress|on-hold|done> [--reason=<text>]
<board.command> --board <board.dir> --as owner --json move <ID> backlog
<board.command> --board <board.dir> --as owner --json reject <ID> --reason=<text>
```

`--board` names the folder that was read, so the action acts on that board. The reason is always one argument, `--reason=<text>`, so a text that
starts with a dash is never taken for an option. A reason is written on
one line (line breaks and control characters become spaces) and is at
most 500 characters. A hold, a move to On hold and a reject need one; a
move to Done may carry one and a move to To do or In progress never does.
The tool's JSON
answer (`{"ok": true|false, "error": "...", "message": "..."}`, exit code 0
when done) decides: a refusal is passed on in its words. An answer that is no JSON
is not read for a verdict: the exit code alone decides, so with exit code 0
the action is reported as done. See
[SECURITY.md](SECURITY.md#the-board-tool) for the limits.

### The backlog moves

Two moves keep the card's status To do and change only its place:
`move <ID> backlog` puts a card of To do in its project's backlog, and
`move <ID> todo` on a card that is in the backlog takes it out of it (the
board tool puts it last among the cards of its priority). Both go through
the same command, as the owner, as any move. The server checks first what the
tool would refuse and runs nothing then: only a card of To do goes to the
backlog; a code red card never does ("code red is always in To do, never in
the backlog"); a card already there does not go again; and a card in the
backlog goes to no other column before it is out of it ("move it to To do
first"). A reorder never names a card of the backlog. Whatever the tool then
refuses is answered with its own words and nothing changes. The moves carry no
reason. In the activity lines a move into the backlog reads "moved `<ID>` to
the backlog" and a move out of it "moved `<ID>` out of the backlog" (the
board's log says so in the move's detail).

### The workflow

Almost every change of column is allowed. These are not:

- To do to On hold,
- To do to Done,
- On hold to Done,
- anything out of Done.

| From \ to | To do | In progress | On hold | Done |
| --- | --- | --- | --- | --- |
| **To do** | | yes | no | no |
| **In progress** | yes | | yes, with a reason | yes |
| **On hold** | yes | yes | | no |
| **Done** | no | no | no | |

A card reaches Done from In progress only. To close a card that is not
wanted, reject it: the card goes to In progress, the reason why is
written on it, and then it goes to Done. The program makes one call of
the tool for that (`reject`); the three steps are the tool's. A card can
be rejected from To do, In progress or On hold, never from Done.

The program checks a request against this table before it starts the
tool. The words of a refusal:

| Refused | Words |
| --- | --- |
| out of Done, or rejecting a Done card | "Done is final." |
| To do to On hold or to Done | "Put a To do card in progress first." |
| On hold to Done | "A card goes to Done only from In progress." |
| to the column the card is in | "The card is already there." |

Other refusals: "`<ID>` is not on hold." for a release of a card that is
not, "A hold needs a reason." (or "A rejection needs a reason.", "Putting a
card on hold needs a reason."), "The reason is longer than 500
characters.", "`<ID>` is not in To do, so it cannot be reordered." and
"Another change is still running; try again in a moment." (one run at a
time). If the card is no longer on the board (it moved meanwhile), the answer
says so.

### Done is final

Once a card is in Done nothing moves it out. Nothing is deleted: the card's file
and its lines in the log of moves stay.
