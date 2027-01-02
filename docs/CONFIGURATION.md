# Configuration reference

One JSON file describes a setup: the bots and their tree, the teams, the
data source, the theme pack and the optional parts. Nothing about a real
setup belongs in this repository; your file lives in your own
configuration folder. [TEAM.md](TEAM.md) walks through describing a team;
[THEMES.md](THEMES.md) describes theme packs.

Only two settings can make the program itself connect to the internet, both
optional: the weather mood (`weather`) and the author's GitHub picture
(`prDrafts.author`). The only state-changing requests are the container
controls (with `containers.stacks`, the "Add from repository" panel), the
board's reorder, hold, release, move and reject (`board.command`) and the
test queue's reorder, cancel and power mode switch (`suites.command`); each
needs the per-run token (see [SECURITY.md](SECURITY.md)). The two "read
again now" buttons (containers, PR previews) send token-carrying requests
too, but change nothing.

## Where the file is

| Platform | Default file |
| --- | --- |
| macOS | `~/Library/Application Support/agent-monitor/config.json` |
| Linux | `~/.config/agent-monitor/config.json` (or `$XDG_CONFIG_HOME/agent-monitor/config.json`) |
| Windows | `%AppData%\agent-monitor\config.json` |

- `-config <file>` or the environment variable `AGENT_MONITOR_CONFIG`
  choose another file (the flag wins). `-config example:studio` and
  `-example studio` select a built-in invented team: `solo` (one bot, in
  the built-in `default` theme) or `studio` (a coordinator and three
  projects of different sizes, in the built-in `example` theme; see [Projects](#projects)).
- `-port <n>` or `AGENT_MONITOR_PORT` override the port (`0` picks a free
  one). The address is always `127.0.0.1`; there is no setting for it.
- With no file at all the monitor starts in demo mode with the invented
  `studio` team and says so on the page and in its output.

## Commands

```sh
agent-monitor check  [-config FILE]   # validate the file and its theme pack; plain-language problems, exit code 1 if any
agent-monitor print  [-config FILE]   # the effective settings with defaults filled in, secrets scrubbed
agent-monitor schema                  # JSON Schema of the format (for editors)
agent-monitor init   [--dry-run] [--force]   # write a first configuration file in the standard place
agent-monitor doctor [-config FILE]   # check Orca, the configuration, the port and the login service
agent-monitor service install | uninstall | restart | status | show   # the login service (macOS), see PLATFORMS.md
```

`init` finds the `orca` command (the same way the live source does: the
command named by `source.orcaCommand`, `orca` by default, on the `PATH`) and
writes the file from the table above, with generic settings only: the format
`version`, the `source` (`kind: "orca"` with the full path of the command,
written as `~/...` when it lives in your home folder, so the file holds
nothing about you) and one invented placeholder bot, because the format needs at least
one; describe your own bots next ([TEAM.md](TEAM.md)). Without Orca on the
`PATH` it writes the `demo` source instead, says that Orca was not found and how to fix
that, and exits with status 1. It never changes a file that exists: run
again it says so and changes nothing. `--force` replaces the file after
keeping the old one beside it as `config.json.bak` (`.bak.1`, `.bak.2` and so on
when that name is taken); `--dry-run` prints what it would write and writes
nothing. It writes nothing but this one file.

`doctor` checks four things and prints one line for each, `ok` or the problem
followed by `Fix:` and what to do:

| Check | Problems it names |
| --- | --- |
| Orca | the command is not found; the bots folder does not exist or cannot be read (not looked at with the `demo` source) |
| Configuration | no file; the file is not valid by the program's own checks (the first problem and how many more; `check` lists them all); the file holds the path of your home folder instead of `~/...` |
| Port | the monitor's port on 127.0.0.1 is used by another program (a port already served by the monitor itself is fine); the installed service's settings file is not usable, so its port is unknown; without a service, `AGENT_MONITOR_PORT` is not a port |
| Service | the login service is not installed, or installed but not loaded (macOS only; elsewhere it is not checked) |

The exit status is 0 when every check is `ok` and 1 otherwise. It looks at
the file `-config`, `AGENT_MONITOR_CONFIG` or the standard place names, and
changes nothing. With the login service installed, the port check looks at the
port the service starts with (its `-port`, else the file of its `-config`, else
the standard one), whatever doctor's own `-config` and environment say.

A service file is `service install`'s own only when it is exactly what that
command writes for the options in it (the program's path may differ). Anything
else, such as an edited file, a script of your own or a symbolic link, does not
tell the port: `doctor` says so, which is not a problem of the setup, and
`service status` and `service restart` give no address. When you name a
configuration (`-config`, `AGENT_MONITOR_CONFIG` or `AGENT_MONITOR_PORT`),
`doctor` checks the port of that one and says so. `service install` does not
replace such a file: it changes nothing until you move the file away. `service
restart` loads it as it is.

The port check tries to listen on the port, and when it is taken asks for its
front page once to tell the monitor from another program. A monitor started with
`-no-web` answers that with an empty 404; only then `doctor` also asks
`/api/health` once. It follows no redirect and never looks at any other address.

The format is strict: unknown settings are errors, and every problem is
explained in plain words with its place in the file, for example

```
The configuration file /path/to/config.json has 2 problems:
  - bots[3].parent: "lumen-lead" is not the id of a bot in this file
  - teams[1].color: "green" must be a colour like "#4fd1c5"
```

With the `orca` source `check` also asks Orca once (`orca bot list --json`, read-only) and
prints, for information, the name Orca gives each configured bot next to its id;
a bot Orca does not list is said so, and a configured `name` that differs from
Orca's is a warning (it is ignored; the page shows Orca's). When Orca cannot be
asked the check says so and still succeeds.

`check` also loads the chosen theme pack and checks it as strictly (see
[THEMES.md](THEMES.md)), and it checks that every project's emblem is one
the pack offers:

```
The theme in ~/my-theme has a problem:
  - theme.json: items.lantern.parts[0].drawing: "items/x.svg" is not in the pack
```

`print` writes every bot's `item` as the look the theme gives it, so the
printed file can be read back and looks the same.

## Reloading

While running, the monitor notices when the file changes (it looks only
while a page is open) and reloads the bots, the teams, the projects, the
mail phrases, the theme, `source.refreshSeconds`, `logo.outfits`, `ui.theme`, `expenses` and the
history file's `days` and `maxMB` without a restart; the page receives a fresh picture, and a new
`refreshSeconds` applies from the next slot of the safety net on. A theme
pack in a folder is looked at the same way (only while a page is open):
when one of its files changes it is loaded again; a pack that stops being
valid keeps the last good version in use (at start: the built-in
`default`) and a notice says why. A file that stops being valid keeps the last
good settings and shows a notice saying why. A roster file (see
[`roster`](#roster)) is looked at the same way: a change of it reloads the
bots without a restart, and one with a problem keeps its last good bots and
shows a notice. Changes to the rest of the
data source, the port, the containers section, the PR drafts folder, the
weather mood, `work`, `access`, `updates`, `activityLog.record`, `authorAliases` or `authorMarks` need a restart; a notice says so.

## Example

```json
{
  "version": 1,
  "port": 7842,
  "source": { "kind": "orca", "botsDir": "~/.orca/bots", "orcaCommand": "orca", "staleAfterMinutes": 30, "refreshSeconds": 15 },
  "containers": { "enabled": true },
  "prDrafts": { "dir": "~/pr-drafts", "repos": { "example/sample": "~/code/sample" } },
  "weather": { "enabled": false },
  "logo": { "outfits": false },
  "theme": { "builtin": "default" },
  "ui": { "theme": "dark" },
  "mailPhrases": { "VERIFY": "asked {to} to verify something", "NEEDS REVIEW": "asked {to} for a second look" },
  "teams": [ { "key": "lumen", "label": "Lumen", "color": "#f6a560" } ],
  "bots": [
    { "id": "conductor", "name": "Conductor", "role": "coordinator" },
    { "id": "lumen", "name": "Lumen", "parent": "conductor", "role": "manager", "team": "lumen",
      "description": "Plans the work of its team.", "model": "Large model, medium effort" },
    { "id": "lumen-builder", "name": "Lumen Builder", "parent": "lumen", "role": "builder", "team": "lumen" },
    { "id": "lumen-reviewer", "name": "Lumen Reviewer", "parent": "lumen", "role": "reviewer", "team": "lumen", "item": "sprig" }
  ]
}
```

## Settings

### Top level

| Setting | Type | Default | Meaning |
| --- | --- | --- | --- |
| `version` | number | required | Format version; must be `1`. |
| `port` | number | `7842` | Port on 127.0.0.1 (1-65535). Needs a restart. |
| `source` | object | live orca | Where the data comes from (below). |
| `containers` | object | on | The containers section (below). |
| `prDrafts` | object | not set up | The PR previews section (below). |
| `weather` | object | off | The optional weather mood of the logo (below). |
| `logo` | object | outfits off | The logo's outfits for the night and the weather (below). |
| `theme` | object | built-in `default` | The theme pack every design comes from (below). |
| `ui` | object | dark | The page's default appearance (below). |
| `board` | object | none (the demo holds an invented board) | The task board the server reads (below). |
| `suites` | object | none | The machine-wide test queue (below). |
| `expenses` | object | none (demo data in demo mode) | The read-only spend tracker ledger (below). |
| `work` | object | none (demo data in demo mode) | The work feed of the agent system (below). |
| `activityLog` | object | kept 365 days, at most 20 MB | The program's own history file (below). |
| `updates` | object | none | The folder of the app's releases (below). |
| `roster` | object | the file `config.json` beside this file, if it is a roster | A roster file whose bot list is read as well (below). |
| `mailPhrases` | object | built-in table | How mail subjects are worded in the history file (below). |
| `authorAliases` | object | none | Legacy Memory author names mapped to their current names (below). Needs a restart. |
| `authorMarks` | object | none | Pinned Memory author mark shapes and colour tones (below). Needs a restart. |
| `teams` | list | none | Labels and colours of team keys (below). |
| `projects` | list | none | Projects, for the PR previews' filter and the top slime's dots (below). |
| `bots` | list | required | The bots, in display order (below). |

### `source`

| Setting | Default | Meaning |
| --- | --- | --- |
| `kind` | `"orca"` | `"orca"` for live data, `"demo"` for invented activity (no files, no commands). |
| `botsDir` | `"~/.orca/bots"` | Orca's bots folder (a full path; `~` is expanded). |
| `orcaCommand` | `"orca"` | The orca program: a plain command name found on the `PATH`, or a full path. |
| `dataDir` | the platform's Orca folder | Orca's own data folder: macOS `~/Library/Application Support/Orca`, Linux `~/.config/Orca`, Windows `%AppData%\Orca`. The orca source follows a few of its files (the session and mail databases, and each profile's database under `profiles/`, where the scheduled jobs are kept) with the operating system's file-change notifications (or, where there are none, looks at their size and time every 250 ms; never at their contents) to read again as soon as something changed; when they cannot be found it reads every 1.5 s instead. See [DATA-SOURCES.md](DATA-SOURCES.md). |
| `seed` | `1` | Makes the demo's invented activity repeatable. |
| `staleAfterMinutes` | `30` | A session that claims to run but has not reported for this long counts as stale, not working (1-10080). |
| `refreshSeconds` | `15` | The safety net of the live source: while a page is open, every this many seconds (whole seconds, 1-600) one orca command re-reads a part of Orca's data (the full status and the mail by turns, now and then a scheduled-jobs or chat command), in addition to the change notifications. Changes still reach the page at once through the notifications whatever this is; it only bounds how long a change of the status or the mail that no notification told of can stay unseen: about two intervals (three when a slow command took a slot; scheduled jobs and chats keep their own slower safety net, every 2 minutes and hourly). Every re-reading is one orca command of about 0.24 s of CPU (measured), so `15` costs about 1.7% of one core while a page is open and `2` about 12%; nothing runs while no page is open. The page's live text turns amber after 30 s without a good reading, or twice this interval when that is longer. Above 15 the interval also sets when nobody watching counts as a pause (twice the interval) and the first retry after a failed reading (the interval, doubling up to 60 s), and a `/api/snapshot` request with no page open may be answered from a picture up to one interval old. It applies at once on a reload, without a restart. The demo source ignores it (it is read every second). See [DATA-SOURCES.md](DATA-SOURCES.md#measurements). |

See [DATA-SOURCES.md](DATA-SOURCES.md) for what each source reads.

### `bots`

Each bot is an object; exactly one bot has no `parent` (the top of the
tree), the parents must not form a loop, and at most 500 bots are allowed.

| Setting | Required | Meaning |
| --- | --- | --- |
| `id` | yes | Unique id: letters, digits, `.`, `-`, `_`; at most 64 characters. |
| `name` | no | Display name (one line, at most 64 characters). With the `orca` source the program uses the bot's current name in Orca (`orca bot list`), matched to the bot through the `id` in its `bot.json`, so a bot renamed in Orca has the new name within one refresh, with no restart and no edit here; this `name` is only a fallback while Orca has not answered or does not list the bot (without it the bot's `id` is shown). The `demo` source always shows this name. The history file keeps every line as it was written: old lines keep the old name, new lines use the new one. `agent-monitor check` prints the names Orca gives next to your ids and warns about a `name` that differs (it is ignored). Leave it out and let Orca name your bots. |
| `parent` | all but one | The id of the bot it reports to. |
| `role` | no | Free text ("manager"). Role words also pick the bot's look from the theme: a default item, and for a bot of a project its role marker (see [Looks](#looks)). |
| `description` | no | A short description (at most 300 characters). No page shows it. |
| `model` | no | The model text of the bot ("Large model, medium effort"). No page shows it. |
| `character` | no | The mascot character; `"slime"` (the default) is the one there is. |
| `item` | no | An item of the theme, or up to three joined by `+` (`"hat+lantern"`); an alias of the theme works too, and `"none"` is no item. Leave it out to let the theme pick the look (see [Looks](#looks)). A name the theme does not have is an error: `agent-monitor check` names the bot, the name and the items the theme has, and a reload with it is refused (the last good settings stay, the page says why); if the pack stops having it while the program runs, the page says so and the bot wears nothing for it. |
| `team` | no | A team key (short, lower case). Not for a bot of a project: its project is its team. |
| `project` | no | The key of the project (listed under `projects`) the bot works in. Its `parent` must be the top bot. |
| `part` | with a split project | The key of the project's part the bot belongs to, when the project is split into parts. |
| `side` | no | `"left"` or `"right"` (the default), for a bot of the top bot with no project and no bots under it. No page shows it. |
| `folder` | no | Where the bot's files live: a folder name inside `botsDir` or a full path. Default: the `id`. |

### `roster`

A team's own tooling may keep the list of its bots in a **roster file**
(JSON with `"schema_version": 1` and a `bots` list) next to this file.
The program reads that list, and only that list, each time it starts and
whenever the roster file changes (while a page is open, like this file), and
adds the bots it names that `bots` does not. The roster is only read: the
program never writes it, and never copies it into this file, so a bot that
is new in the roster shows without editing this file.

| Setting | Default | Meaning |
| --- | --- | --- |
| `file` | the file `config.json` in this file's own folder | The roster file, a full path (`~/...` works). Without it the program looks for `config.json` beside this file, and uses it only when it is not this file itself and holds `"schema_version": 1`; any other file of that name (for example an ordinary configuration) is left alone. |
| `enabled` | `true` | `false` reads no roster at all: only the `bots` listed here are shown. Applies on a reload. |

How the lists are merged:

- This file wins. A bot listed in both (the ids are compared without regard
  to case) is shown as written here, and every other setting of this file
  (projects, teams, theme, phrases, the port and so on) is used as written.
  The roster adds only bots this file lacks; it removes none. A bot that
  leaves the roster goes from the page at the next change of the roster file;
  a roster file that is removed or has a problem keeps the bots of its last
  good version while the program runs.
- A roster bot has an `id`, a `name`, a `parent`, a `role`, a `description`,
  a `model`, an optional `side` and `folder`, and may name its lead: a `group`
  (the id of a bot of this file that belongs to a project) or a `project` (a
  key listed here, with a `part` for a project that is split into parts).
  Other keys, the roster's `groups`, `app`, `mail_kinds` and the look keys
  (`character`, `item`, `accessory` and the like), are ignored: a roster bot
  wears what the theme gives its role, and the bots of a project wear the
  project's emblem.
- A roster bot of a lead's project takes that lead's `project` (and `part`):
  it is one that names the project or the lead by `project` or `group`, or
  hangs under a bot of that project (`parent`, also through other roster
  bots). It then hangs under the top bot as the bots of a project do, and
  stands right after the lead in the project. Any other roster bot hangs
  under its `parent`; when that bot is not in the setup (or the parents loop)
  it hangs under the top bot.
- Nothing about the roster can stop the program: ids that are not valid, bots
  past the 500 limit, text longer than a setting allows (cut) and a roster
  that would make the whole setup invalid (nothing is added then) are met
  with a notice or a note in the output, never an error. The file is read
  at most 1 MiB. A problem with a roster named by `file` (missing, not a
  roster, not JSON) is told in a notice on the page and by `agent-monitor
  check`; a file found by name is told only when it is a roster with a problem.

`agent-monitor check` and `print` show the bots of the roster as part of the
setup.

### `teams`

Optional labels and colours for the team keys the bots use. Every listed
key must be used by a bot. Teams without an entry are labelled with their
key and get a colour from a built-in palette. No page shows them.

| Setting | Meaning |
| --- | --- |
| `key` | The team key used in `bots[].team`. |
| `label` | The team's label (at most 40 characters). |
| `color` | A colour like `"#4fd1c5"`. |

### `projects`

For the PR previews' project filter a project (and each of its `parts`)
may also set `"repos": ["owner/name"]`, the repositories whose drafts belong
to it (a draft names no project of its own: its `repo` decides, else it is
"Other"), and `"prPreviews": true`, which gives the project a chip even
when it has no draft. A project with drafts always has a chip; the filter
shows with two or more chips. A project (with its parts) that names two or
more repositories has one chip per repository, named by the repository
("studio-site", "studio-brain" for a project "studio" with
`"repos": ["acme/studio-site", "acme/studio-brain"]`), and none for the
project itself; a repository with no draft has a chip only when the project
is marked `prPreviews`. A project that names one repository keeps its own
chip, named by its label.

A setup without managers: under the top bot every project has its own
bots (for example a builder and a reviewer). Describe each project once and
let its bots name it with `project`:

```json
"theme": { "builtin": "example" },
"teams": [ { "key": "core", "label": "Coordination", "color": "#c4a7e7" },
           { "key": "records", "label": "Records", "color": "#8b949e" } ],
"projects": [
  { "key": "orchard", "label": "Orchard", "about": "fruit stand app", "color": "#4fd1c5", "emblem": "mushroom" },
  { "key": "delta", "label": "Delta", "about": "boat shop", "color": "#39c5bb",
    "parts": [ { "key": "web", "label": "Web", "about": "boat shop website", "emblem": "cloud" },
               { "key": "app", "label": "App", "about": "boat shop app", "emblem": "lantern" },
               { "key": "docs", "label": "Docs", "about": "boat shop manual" } ] }
],
"bots": [
  { "id": "compass", "name": "Compass", "role": "coordinator", "team": "core" },
  { "id": "pippin", "name": "Pippin", "parent": "compass", "project": "orchard", "role": "builder" },
  { "id": "russet", "name": "Russet", "parent": "compass", "project": "orchard", "role": "builder" },
  { "id": "bramley", "name": "Bramley", "parent": "compass", "project": "orchard", "role": "reviewer" },
  { "id": "tail", "name": "Tail", "parent": "compass", "project": "delta", "part": "web", "role": "builder" },
  { "id": "spar", "name": "Spar", "parent": "compass", "project": "delta", "part": "app", "role": "builder" },
  { "id": "bridle", "name": "Bridle", "parent": "compass", "project": "delta", "part": "docs", "role": "reviewer" },
  { "id": "keeper", "name": "Keeper", "parent": "compass", "role": "archivist", "team": "records" }
]
```

No bot of a project names an item: the emblem is set once per project
(or part) and the role marker follows from the role, so in the `example`
theme the look of Pippin is `mushroom+pinwheel`, of Bramley `mushroom+bell` and
of Bridle (whose part has no emblem of its own) only `bell`; a new project's
bots need no per-bot setting. Compass, the top bot, gets the theme's top
look (`moons`, a ring with a dot per project in its colour). See
[Looks](#looks).

| Setting | Meaning |
| --- | --- |
| `key` | The project key used in `bots[].project` (short, lower case). It must not also be listed under `teams`. |
| `label` | The name of the team that works on the project, for example "Orchard" (at most 40 characters), shown on its chip in the PR previews. Default: the key. |
| `about` | Optional: the project's own name or purpose, for example "fruit stand app" (one line, at most 80 characters). No page shows it. |
| `color` | A colour like `"#4fd1c5"`: the chip's dot in the PR previews and the project's dot round the top slime. A new colour applies on the reload, without a restart. Default: from the built-in palette. |
| `emblem` | Optional: the project's emblem, part of the look of every bot of the project together with its role marker: one of the items the theme offers as emblems (its `looks.emblems`, or an alias of one). `check` names the ones the theme offers; a reload that names one the theme does not offer is refused (the last good settings stay, the page says why); a pack that stops offering it while the program runs is a notice on the page. No page draws a bot's look. |
| `parts` | Optional: splits the project into parts, for example a product's website, app and manual. Each part has a `key` (used in `bots[].part`) and may set `label`, `about`, `color` and `emblem` (defaults: the key, then the project's). Of these no page shows any; a part's `repos` and `prPreviews` count for its project's chips. |

How it is used:

- In the PR previews the project is a chip of the project filter (see
  above), with a dot in its colour.
- On the Agents page, under the Slimes look, a top slime whose look has an
  orbit gets one dot per project, in configuration order of first use.
- Rules (checked by `agent-monitor check`): every listed project and part
  is used by a bot; a bot of a project has the top bot as its parent, no
  bots under it, no `team` of its own, and names a `part` exactly when its
  project has parts; the top bot has no project; an `emblem` is a short
  lower-case name that the theme offers as an emblem.

### `mailPhrases`

How a mail's subject is worded in the history file (no page shows these
sentences). Keys are upper-case
subject prefixes (`"TASK"` matches `TASK: tidy the notes`, `[TASK] ...` and
`TASK - ...`); values are short phrases where `{to}` stands for the
receiver's name. A prefix may have several words separated by single
spaces (one to six words, at most 64 characters), for example
`"NEEDS REVIEW"` for `NEEDS REVIEW: lunch menu` or `"NIGHT SHIFT REPORT"`.
In a subject the words may be separated by any spaces, and a prefix never
matches the start of a longer word (`TASK` does not match `TASKS:`). When
several prefixes match, the longest wins: with both `REVIEW` and
`REVIEW DONE` configured, `REVIEW DONE: the parser` uses the phrase of
`REVIEW DONE`. Entries are merged over the built-in table:

| Prefix | Phrase |
| --- | --- |
| `TASK` | delivered a task to {to} |
| `ROUTE` | routed a request to {to} |
| `REVIEW` | asked {to} to review a change |
| `CLEANUP` | asked {to} to clean up |
| `REPORT` | reported back to {to} |
| `QUESTION` | asked {to} a question |
| `ANSWER` | answered {to} |
| `FYI` | sent a note to {to} |

The sentence always starts with the sender's name ("Lumen delivered a task
to Lumen Builder"); the rest of the subject may follow as a short, redacted
excerpt. Replies, review verdicts and mail without a known prefix have
their own words; see "Events" in [ARCHITECTURE.md](ARCHITECTURE.md).

### `authorAliases`

Optional map from legacy Memory author names to their current names, so a
renamed author keeps its previous shape and colour on the Memory map. When
the browser reads the graph, any stored author list migrates each legacy
name in place without shifting other authors, and drops duplicates.

Keys and values are trimmed, empty keys or values and self-mappings are
ignored, and each name may be at most 64 characters. Read at start; a
change needs a restart (a notice says so).

```json
"authorAliases": {
  "OldNorth": "North",
  "OldHarbor": "Harbor"
}
```

### `authorMarks`

Optional map from Memory author names to a pinned shape and colour tone
used across the Memory page (3D map, chips, lists, table and reading panels).
Unpinned authors are assigned from the remaining pairs so they avoid
colliding with pinned marks when possible.

Keys, shapes and tones are trimmed; empty author names are rejected and each
name may be at most 64 characters. `shape` must be one of `circle`,
`diamond`, `triangle`, `square`, `pentagon`, `star`, `down-triangle`, `plus`,
`hourglass`, `cross`. `tone` must be one of `accent`, `warn`, `violet`, `ok`,
`text-2`, `cyan`, `pink`, `bad`, `muted`. Works together with
[`authorAliases`](#authoraliases). Read at start; a change needs a restart
(a notice says so).

```json
"authorMarks": {
  "North": { "shape": "diamond", "tone": "pink" },
  "Harbor": { "shape": "star", "tone": "cyan" }
}
```

### `containers`

| Setting | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Shows the containers section. The `-no-containers` flag switches it off too. |
| `socket` | found by itself | A container runtime socket to use instead of looking in the usual places. It is then the only runtime shown (no runtime switch). Without it, every runtime that answers is offered: Docker Desktop, OrbStack, each running Colima profile and Podman. |

#### `containers.stacks`

"Add from repository" (a right panel of the Containers section; see
[FEATURES.md](FEATURES.md)). Off by default; changes need a restart. The
program itself opens no connection for it, but the git and docker it starts
use the network for the repository you add (see
[SECURITY.md](SECURITY.md#add-from-repository)).

| Setting | Default | Meaning |
| --- | --- | --- |
| `enabled` | `false` | Shows the panel and accepts its requests. |
| `dir` | `~/agent-monitor-stacks` | The folder repositories are cloned into, one folder `<owner>-<repo>` each, with the stack's `.stack.json`, `.override.yaml` and `.generated.yaml` files beside it. `.key-salt` is made there too, also with the feature off, once a project name is told redacted or cut. |
| `hosts` | `[]` | Git hosts besides `github.com` that may be cloned from (https only), for example `"gitlab.com"`. |

```json
{ "containers": { "stacks": { "enabled": true, "hosts": ["gitlab.com"] } } }
```

### `board`

The team's task board ([BOARD.md](BOARD.md) has the format). The server reads it; no page draws it. Both settings apply at once on a reload.

| Setting | Default | Meaning |
| --- | --- | --- |
| `dir` | none | The board's folder, a full path (`/` or `~/`). Only read. With the demo source and no `dir` the server holds an invented board. |
| `reviewerRoles` | `["reviewer"]` | Role words that count as the reviewer of a card (a bot whose `role` contains one; a move whose `role` contains one). Name your own vocabulary here. |
| `command` | none | The board tool's full path, run with a fixed argument list and never through a shell, for the owner's reorder, hold, release, move (also into and out of the backlog: `move <ID> backlog`, `move <ID> todo`) and reject. Without it the board is watch-only. |

```json
"board": { "dir": "~/boards/team", "command": "/opt/tools/board" }
```

### `suites`

The machine-wide queue of full test suites ([SUITES.md](SUITES.md) has the format). No page shows the queue itself; with `command` set, the power choice in Settings sets the queue's mode. Both settings apply at once on a reload.

| Setting | Default | Meaning |
| --- | --- | --- |
| `dir` | none | The folder that holds `queue.json`, a full path (`/` or `~/`). Only read. Without it there is no queue. |
| `command` | none | The queue tool's full path, run with a fixed argument list and never through a shell, for reorder, cancel and the power mode switch (`mode` and `mode <normal, saver or auto>`, see SUITES.md). Without it the queue is watch-only. |

```json
"suites": { "dir": "~/queue", "command": "/opt/tools/suite-queue" }
```

### `expenses`

The read-only spend tracker ledger. Both settings apply at once on a reload.

| Setting | Default | Meaning |
| --- | --- | --- |
| `file` | none | Local JSON expense ledger file (`/` or `~/`). Empty serves an empty ledger (demo mode serves invented data). |
| `fallbackFxRate` | `0.92` | EUR per 1 USD fallback rate used when the cached/live FX rate is unavailable (must be `> 0` and `<= 100`). |

```json
"expenses": { "file": "~/expenses/ledger.json", "fallbackFxRate": 0.92 }
```

### `work`

The work feed: the agent system's state snapshot (schema 1, the output of a status command), served at `GET /api/work` with its age and the last error, and the owner's answer to a question sent back at `POST /api/work/answer` (see [v2/ARCH-NOTES.md](v2/ARCH-NOTES.md)). Read at start; a change needs a restart. Without `command` and `file`, demo mode serves an invented snapshot and a live setup serves nothing (`source: "off"`).

| Setting | Default | Meaning |
| --- | --- | --- |
| `command` | none | An argument list (never run through a shell) whose output is the snapshot, for example `["asys", "status", "--json"]`. A bare program name is looked up in the `PATH` of the monitor. Exclusive with `file`. |
| `file` | none | A file (`/` or `~/`) that holds the snapshot; read again when it changes. |
| `interval` | `5` | Seconds between readings while a page is open (1-3600). `interval` does not count in one case: when `command` is the `status` command of `asys.bin`, reads the home that is watched (the program's own `ASYS_HOME`, else `~/.agent-sys`, is that of `asys.env`) and the watches run. Then a change of a file is read at once, and otherwise the command runs after 5 s, or ten times as long as its last run took when that is longer. Any other command and a command without a watched home keep `interval`. |
| `timeout` | `10` | Seconds a run of `command` may take (1-120). |
| `answer_command` | `["asys", "task", "answer", "{task}", "--option", "{option}", "--words", "{words}", "--as", "owner"]` | The argument list an answer runs, never through a shell; `{task}` (`T-12`), `{option}` and `{words}` are replaced by the checked values, each inside one argument; it must use `{task}` and `{option}`. The default passes the owner's words with `--words`; an answer without words still passes `--words` followed by one empty argument, and an answer in words alone leaves out every argument that holds `{option}` together with the bare flag before it (`--option`). A command with no `{words}` place does not get the owner's words (the page learns it from `answer_words` and hides its words box). `{question}` is replaced by the words of the question answered, as the page shows them, and is empty where no work feed is set up; a command of its own needs it where a task may ask more than one question, or such a task's answer is refused. |

```json
"work": { "command": ["asys", "status", "--json"], "interval": 5 }
```

`work.asys` says how the v3 pages (Agents, Memory, Usage, System) call agent-sys through `GET /api/v3/...` (see [v3/PIPELINE-API.md](v3/PIPELINE-API.md)). The monitor builds every argument list itself, never through a shell. Without `bin` a live setup shows a "not configured" state; demo mode serves invented data.

| Setting | Default | Meaning |
| --- | --- | --- |
| `asys.bin` | none | The full path of the `asys` program (`/` or `~/`). |
| `asys.env` | none | Added to the program's small environment: only `ASYS_*` names (for example `ASYS_HOME`, `ASYS_PYTHON`), at most 8, one-line values. |
| `asys.timeout` | `15` | Seconds one run may take (1-120). |
| `asys.watch` | derived from `ASYS_HOME` | The files that stand for a pushed event: an object with the keys `memory`, `usage` and `system`, each a list of at most 16 paths (`/` or `~/`, files or folders). A list replaces the derived paths of its event; the other events keep theirs. A change of a path sends the event, and a new file in a listed folder counts (folders below it do not). |

```json
"work": { "asys": { "bin": "~/bin/asys", "env": { "ASYS_HOME": "~/.asys" } } }
```

### `access`

Reaching the page from your phone through `tailscale serve`, inside your own tailnet (the steps are in [v2/MOBILE.md](v2/MOBILE.md)). The monitor still listens on `127.0.0.1` only. With the mode on it opens a second listener, on its own port, for `tailscale serve`; requests there may only read and answer task questions ([REMOTE.md](REMOTE.md) lists every route). The main port never accepts a forwarded request. Read at start; a change needs a restart.

| Setting | Default | Meaning |
| --- | --- | --- |
| `tailnet` | `false` | Open the remote listener (port `tailnet_port`) and accept there only requests that carry the Tailscale identity of a login in `tailnet_logins` and are for `tailnet_host`. Off: no remote listener, and any request with a `Tailscale-*`, `X-Forwarded-*` or `Forwarded` header is refused. |
| `tailnet_port` | none | The local port (1024 to 65535) of the remote listener, the one `tailscale serve` points at; it must differ from the main port. Required when `tailnet` is on. The `-tailnet-port` flag overrides it; the flag is refused while `tailnet` is off. |
| `tailnet_logins` | none | The Tailscale logins (`owner@example.com`) that may open the page, at most 16. Required when `tailnet` is on. |
| `tailnet_host` | none | The exact name the page is served under (`studio.example-tailnet.ts.net`, lower case, ending in `.ts.net`, no scheme, no port). Required when `tailnet` is on. |

```json
"access": { "tailnet": true, "tailnet_logins": ["owner@example.com"], "tailnet_host": "studio.example-tailnet.ts.net", "tailnet_port": 7843 }
```

### `prDrafts`

| Setting | Default | Meaning |
| --- | --- | --- |
| `dir` | not set | The folder that holds pull-request drafts (a full path). Empty: the section shows a built-in sample draft and how to set the folder up. |
| `author` | none | The GitHub login the pull requests are opened under (letters, digits, `-`, at most 39). Shown as the author of every draft; without it the owner part of the draft's `repo` is shown. A bot's name is never shown as the author. The avatar is the account's GitHub picture, fetched by the program itself, only when `author` is set and `authorAvatar` is not (the one other optional connection to the internet; see [SECURITY.md](SECURITY.md#local-only)); initials until it is there or when it cannot be had. |
| `authorAvatar` | none | A picture file (a full path; PNG, JPEG or GIF, at most 1 MB) shown as the author's avatar instead of the GitHub one. It goes through the same checks and wins when set. |
| `staleFetchHours` | 24 | A clone whose last fetch (the modification time of its `FETCH_HEAD`) is older than this many hours (1 to 8760) gets an amber warning on the draft page. The program never fetches by itself; a clone that was never fetched (no `FETCH_HEAD`) is not warned about. |
| `repos` | none | Local clones of the drafts' repositories: a draft's `repo` (`"owner/name"`) to the clone's folder (a full path, `~/` allowed: the folder that holds `.git`, or a bare repository). At most 200. |

With a clone of a draft's repository, the draft page can change its base
and compare (any branch, remote-tracking branch, tag or commit of the
clone) and lists its commits. The clone is only read, with a few fixed
read-only git commands that ignore your own git configuration and never
run anything the clone's configuration names (see
[SECURITY.md](SECURITY.md#read-only)); git must be installed. Without a
clone the branch names are plain text and the Commits tab shows the
draft's own `commits.json`, when it has one. Changes to `repos` need a
restart.

```json
"prDrafts": {
  "dir": "~/pr-drafts",
  "repos": {
    "example/sample": "~/code/sample",
    "example/tools": "/srv/clones/tools"
  }
}
```

The draft format is described in [FEATURES.md](FEATURES.md#pr-previews).
Descriptions are always rendered like GitHub (there is no setting; plain
is only an automatic fallback). Their dark or light look is the
page's own appearance (`ui.theme` below and the page's Settings).

### `weather`

The optional weather mood of the logo: by day happy when clear, the normal
working face when cloudy or foggy, sad in rain, drizzle, snow or a
thunderstorm; asleep from 21:00 to 08:00 in the place's time zone,
whatever the weather (the full rules are in [FEATURES.md](FEATURES.md)). A
reading counts for 3 hours. **Off by default.** When it is on, the program asks a free public
weather service ([Open-Meteo](https://open-meteo.com/), no account or key)
for the current weather of the place, at most once every 15 minutes and
only while a page is open. Besides the GitHub picture of the PR drafts'
author (`prDrafts.author`, below), this is the only connection to the
internet the program itself opens; see [SECURITY.md](SECURITY.md#local-only).

| Setting | Meaning |
| --- | --- |
| `enabled` | `true` to switch it on. |
| `label` | A short place name shown in the chip's tooltip (required when on). |
| `latitude`, `longitude` | The place (required when on). |
| `timeZone` | The place's time zone, for example `"Europe/Berlin"` (required when on). |

### `logo`

| Setting | Default | Meaning |
| --- | --- | --- |
| `outfits` | `false` | `true` dresses the logo for the night and the weather with the theme's outfits, with a short animation at each change. Applies at once on a reload (no restart). |

The theme pack decides what the logo wears (see
[THEMES.md](THEMES.md#the-logo)): an outfit for the night (21:00 to
08:00, whatever the weather) and, by day with a weather reading, one for
rain, drizzle, snow or a storm, one for cloudy, overcast or foggy weather
and one for clear weather, each with its own transitions. An outfit the
pack leaves out is simply not worn. By day without a weather reading (the
weather mood off, or no good reading for 3 hours) the logo wears nothing,
as with the setting off. A lost connection changes only the face. **Off
by default**, so the logo keeps its plain look until you switch it on; the
built-in `default` pack dresses the app's own logo (see
[FEATURES.md](FEATURES.md#the-logos-outfits)). It needs no connection of
its own: without the weather mood only the night outfit is ever worn.

### `ui`

The page's own defaults.

| Setting | Default | Meaning |
| --- | --- | --- |
| `theme` | `"dark"` | The appearance of the whole page for a browser that has not chosen one: `"dark"`, `"light"` or `"system"` (follow the computer's own light or dark setting, also when it changes while the page is open). Applies at once on a reload: open pages follow it (unless that browser chose one) and the next page starts with it, with no flash of the other theme. |

Everyone who opens the page can choose for their own browser in
**Settings** (the gear at the bottom of the left rail): Light, Dark or
Sync with system. That choice is remembered by the browser and wins over
`ui.theme`; "Default" in the same panel forgets
it again. See [FEATURES.md](FEATURES.md#appearance-and-settings).

```json
"ui": { "theme": "system" }
```

A value other than the three is an error (`agent-monitor check` says so,
and a reload keeps the last good settings).

### `activityLog`

Orca prunes its own mail history. So that what happened is not lost when that
happens (or when the program restarts), the program keeps it in a history
file beside the configuration file. No page shows it.

| Configuration file | History file |
| --- | --- |
| `config.json` (any folder, also the default location) | `activity-log.jsonl` in the same folder |
| any other name, for example `team.json` | `team.activity-log.jsonl` in the same folder |

Each line is appended as it happens. At the next start the program reads the
newest lines back and merges them with the live ones, each line once (a mail
by its id in Orca, a file change by its file and time, a scheduled round by
its run's id in Orca, any other line by its time and sentence). Older lines
are answered at `GET /api/activity/older`, seven days that hold lines at a
time. Besides mail, state changes and file changes, the file keeps what Orca
still knows of the scheduled rounds and of each bot's last activity (see
"Events" in [ARCHITECTURE.md](ARCHITECTURE.md#events)); at the start the
program reads as much of it as Orca gives, so even a new file holds whatever
history exists. Lines of bots the configuration no longer names are left out.
The file is kept only with the live `orca` source and a configuration file
(not in demo mode or for a built-in example), and never in the repository.
What it holds and how it is written safely is in
[SECURITY.md](SECURITY.md#read-only) and
[ARCHITECTURE.md](ARCHITECTURE.md#the-history-file).

| Setting | Default | Meaning |
| --- | --- | --- |
| `record` | `true` | `false` keeps no history file (the program then starts from what Orca holds). A change needs a restart. |
| `days` | `365` | How long a line is kept (0-3650); `0` keeps lines by size only. Older lines go when the program starts and, while it runs, about an hour after they pass the limit. Applies at once on a reload. |
| `maxMB` | `20` | How large the file may grow, in megabytes (1-200; a line takes about 250 bytes, so 20 MB is about 80,000 lines). Past it, the oldest lines go until it is three quarters full. Applies at once on a reload. |

```json
"activityLog": { "days": 0, "maxMB": 50 }
```

A file that cannot be read (anything but a last line a crash cut short, which
is dropped without fuss) is set aside as `activity-log.jsonl.corrupt-<time>`
with a notice on the page; the lines that could be read are kept in a new
file. When a second program runs on the same configuration, only the first
writes the file; the second says so in a notice. Deleting the file (while the
program is stopped) simply starts a new one.

### `updates`

Where the releases of the app are:

```json
"updates": { "dir": "~/argus-releases" }
```

| Field | Type | Default | Meaning |
|---|---|---|---|
| `dir` | string | none | A full path (`/…` or `~/…`) of the folder `app/scripts/release.sh` writes into. |

`GET /updates/<file>` serves the plain files of that folder that have a name
`mygo build` writes (`update-<target>.json`, the archives `….tar.gz` and the
deltas `….delta`); anything else, links and folders too, answers 404, and
there is no listing. While the folder can be read and holds no manifest, as
before the first release, the manifest's name answers 204: the app then has
nothing newer.
Without `dir`, or with a folder that is missing or cannot be read, every name
answers 404, and the app says that it could not check. The same Host and
Origin rules apply as everywhere, and the remote listener refuses the route.
Changing it needs a restart.

### `theme`

Every design comes from a theme pack: what the slimes wear and have around
them, the project emblems and role markers, the top bot's look and the
logo's look and outfits. The program keeps the slime itself, its faces,
moods and motion, the layout and every interaction.

| Setting | Meaning |
| --- | --- |
| `dir` | A theme pack in a folder of yours: a full path (or `~/...`). Only `theme.json` and the files it names are read, never anything else of the folder, and never through a link that leads out of it. |
| `builtin` | A pack built into the program: `default` or `example`. Both are empty placeholders with no slime designs ([THEMES.md](THEMES.md)). |

Give one of the two, not both; without a `theme` setting the built-in
`default` is used. A change of the setting applies on the reload, without
a restart. The pack's format, its checks and how to make your own are in
[THEMES.md](THEMES.md).

## Looks

`character` is the mascot character (`"slime"`, the one there is) and
`item` names what it wears: an item of the theme pack, or up to three
joined by `+`, each once (`"hat+lantern"`). Names are short and lower
case; the configuration accepts any such name, and a name the theme does
not have (or an alias of one) shows the slime without it.

No page draws a bot's configured look: the slimes of the Agents page are the
agents of the work feed, dressed from the theme by what they are. The
program still reads, checks and serves these settings.

A bot that names no item gets its look from the theme's `looks`, by its
place in the tree and its role words (matched in any case, anywhere in the
role, so "Code reviewer" holds "reviewer"):

1. The bot's own `item`, when it has one.
2. A bot of a project: its part's emblem (else its project's), when the
   theme offers it, together with the marker its role words pick from the
   theme's markers (`"mushroom+pinwheel"`); only one of them when there is
   only one; with neither, step 4 decides.
3. The top bot of a setup with `projects`: the theme's top look; when the
   theme has none, step 4 decides.
4. Otherwise: the item its role words pick from the theme's roles, or
   nothing when none matches.

The item names, emblems, markers and role words of the built-in packs are
listed in [THEMES.md](THEMES.md); `agent-monitor print` shows the look each
bot ends up with in its `item`.
