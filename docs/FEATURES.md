# Features

Argus is a calm, glanceable page over a team of AI bots and the agent system
that runs their work: which agents run now and which need you, what the
system remembers, what it costs, how it is doing, the containers on this
computer and the pull-request drafts waiting to be read.

![Argus with invented demo data](images/screenshot.png)

The same page in the light appearance (Settings, below):

![Argus in light, with invented demo data](images/screenshot-light.png)

## Top bar and navigation

- The logo: a plain slime (no antenna or dish on its head). Its mood follows
  these rules, the first that applies wins: worried while the live
  connection is down; the pointer's reactions while they happen (hovering
  delights it; a click makes it do its own small jump, a squash and a
  stretch with a little wobble whose top rises about 25 px, so it stays
  mostly on screen, with two small hearts and sparkles); asleep (with floating
  "z") from 21:00 to 08:00, in the weather place's time zone when the
  weather mood is on (else local time), whatever the weather; by day with
  a weather reading, sad in rain, drizzle, snow or a thunderstorm, the
  normal working face when cloudy, overcast or foggy, happy when clear;
  by day without a weather reading (the mood is off, or no good reading
  for 3 hours), busy while any bot works and calm otherwise. Bots never
  change its weather look. The switch at 08:00 and 21:00 happens on time
  even when nothing new arrives. While awake it leans its whole body a
  little toward the pointer. The browser tab icon follows its mood. With
  `logo.outfits` on it also dresses for the night and the weather (below).
- With the weather mood a small chip shows an icon and the temperature; its
  tooltip says the condition and the place. From 21:00 to 08:00 the icon is
  the night's, also without the weather mood (then with the word "Night").
- The status at the right tells the truth about the page shown: "Updated 3s
  ago" counts from the last good reading of what it shows ("No updates yet"
  before the first). It turns amber and reads "Delayed · 2" when that many
  sources have stopped being read or keep failing (or the server's heartbeat
  has stopped), "Not updated" when the shown page could not read its data
  again, and "Disconnected" when the page lost the program; after a minute
  the last two say how old the data is ("Data 2m old"). With no agent system
  set, the Agents, Memory, Usage and System pages say only "Work: not
  connected" ("Connecting" until the first answer). Hover or focus it
  for a table of the sources: when each was last checked and last changed.
  It also names each source that does not answer, with the reason ("no
  answer within 8 s", "exit code 2 · not signed in", redacted). A click
  keeps it open; Escape or a click outside closes it. Beside it, "Demo
  data" says the numbers are invented.
- **Refresh**, beside the status, reads every source again at once.
- **No answer.** A page that has nothing to show yet says "The monitor did
  not answer". When the answer is an error it names what could not be read
  ("The notes could not be read", or "The agent system did not answer" after
  a time-out) with the reason on one line. Both offer "Try again"; neither
  shows a status code.
- The left rail: Agents, Memory, Usage, System, Containers and PR previews,
  with tooltips, and at its foot the gear that opens Settings (below). On a
  phone it opens over the page from a button in the top bar ("Expand
  navigation" / "Collapse navigation") with a dimmed backdrop, and a tap on
  the backdrop closes it. The arrow keys move through it.
- **Always current.** When the program is restarted as a different build,
  an open page notices (the build id in its live stream changed) and
  reloads itself once, quietly; a guard prevents reload loops. The page
  re-checks the connection when it becomes visible, gets the focus, the
  computer comes back online or the page is restored from the back/forward
  cache. The pages are told when what they show changes and read it again;
  the operating system tells the program which files changed (file-change
  notifications, not a timer; DATA-SOURCES.md has the measurements for
  Orca's data).

### Appearance and Settings

The whole page comes in a dark and a light appearance: the top bar, the
rail, the pages, tooltips and popovers, the
Containers section and the PR previews (in the app's own dark and light
colours). The gear at the bottom of the left rail (tooltip
"Settings"; on a phone, at the foot of the opened rail) opens the
**Settings** panel, a dialog whose first group is **Appearance**:
three cards with a small picture of the page, **Light**, **Dark** and
**Sync with system** (light or dark as the computer is set, following it
at once when it changes). A choice applies to the whole page straight
away with a short cross-fade (none under reduced motion) and is
remembered by this browser. Until a browser chooses, the configuration's
`ui.theme` decides (dark by default; see
[CONFIGURATION.md](CONFIGURATION.md#ui)); "Default", beside the heading
once a choice is made, forgets it. The page has its theme before anything is
painted, so it never flashes the other one when it loads. The panel is
complete by keyboard and screen reader: Enter on the gear opens it with
the focus on the choice in effect, the arrow keys choose, Tab stays in
it, and Escape, the close button or a click beside it close it and
return the focus to the gear. **Look**, under it, chooses how the Agents
page draws: **Professional** boxes or **Slimes**. The last group is the
power switch (below).

In light the slimes stay white with a stronger tinted outline and a soft
blue-grey shadow, so they never vanish into the white; a configured colour
keeps its hue but takes a darker variant; every text reaches WCAG AA contrast in both
appearances. Theme packs can style their drawings for each appearance
([THEMES.md](THEMES.md#light-and-dark)).

### The logo's outfits

Switched on with `"logo": {"outfits": true}` in the configuration (off by
default; it applies on a reload, no restart). The logo then wears the
outfit of the theme pack in use for the moment (see
[THEMES.md](THEMES.md#the-logo)), kept inside the logo's own corner of the
top bar (the props stand beside it):

| When | Outfit |
| --- | --- |
| 21:00 to 08:00, whatever the weather | the pack's `night` outfit |
| by day, rain, drizzle, snow or a storm | its `rain` outfit |
| by day, cloudy, overcast or fog | its `cloudy` outfit |
| by day, clear or mainly clear | its `sunny` outfit |
| by day without a weather reading | nothing (as with the setting off) |

An outfit the pack does not have is simply not worn. The built-in
`default` pack, the app's own logo, has all four: at night a nightcap with
a pompom, a blanket tucked up to its chin and a bedside lamp glowing
beside it (click the lamp to switch it off and on; off, its glow goes and
the corner gets a little darker); in the rain or snow a knitted scarf, a
bobble beanie and a steaming mug of hot cocoa (click it for a sip); when
cloudy a kite on a string drifting beside it, its string always tied at
both ends, and a closed umbrella at its side (click it: it rises over the
head and opens, and folds back at the side on the next click or when the
outfit changes); in the sun sunglasses, a straw sun hat and a glass of
lemonade (click it for a sip through the straw). Every change between two
outfits, and to and from no outfit, has a scene of its own ("A yawn, then
sunshine", "A last sip, then bed", "The umbrella pops open", ...). The
built-in `example` pack shows the idea differently: a sleep mask and a
candle at night (click the candle to blow it out and light it again), a
raincoat collar in the rain, a windsock when cloudy (click it for a gust),
a sun visor and a sunflower in the sun (click it for a nod). Each change between two outfits plays the
pack's own short scene for it, or a plain fade where the pack has none;
the face changes with the mood during the scene, with the usual
cross-fade. Under reduced motion a change is a plain cross-fade and the
props hold still. A lost connection changes only the face.

The props and the slime never mix their clicks: each clickable prop has
its own hit area beside the body (a button, so it shows the hand, the
pack's tooltip for it, and takes Tab and Enter); a click there plays only
the prop, never the slime's jump; a click on the slime, including what it
wears, jumps as always and never touches a prop.

A pack's prop can be a drink: on its click it comes to the logo, which
leans a little toward it (without leaving the floor), its straw tip or rim
goes exactly to the logo's mouth, the logo shows its drinking face (eyes
softly closed, a small round pursed mouth) and swallows, and then the
drink goes back; a transition can include such a sip. A prop can also be
a switch that comes off and moves elsewhere when switched on (an umbrella
closed at the side that opens over the head). See
[THEMES.md](THEMES.md#drinks).

The program serves the product only: the monitor page with its
sections, their files, its API and the theme pack in use (see
[ARCHITECTURE.md](ARCHITECTURE.md#static-files)). A tool of your own can
show a pack's outfits against the running program: its
`/theme/bundle.json` and the mascot engine's scripts under
`/slimes/engine/`, loaded in the order [MASCOTS.md](MASCOTS.md#loading) gives
(the mascots' files, then `outfit-*.js` and `outfits.js`), have everything it
needs.

## Agents

The first page is a diagram of what runs now in the agent system: the orchestrator,
the coordinators and their jobs, connected, each box with its
name, its state and for how long, and what it works on. "Needs you" marks
one that waits for your answer, and the rail's Agents icon counts them. Drag,
or move two fingers, to move around; pinch, or turn the wheel with Command or
Control, to zoom (the wheel alone moves up and down, with Shift sideways). Fit it
in the window or fill the screen. A click on a box
opens its details; Escape or the back button returns to the same place, and a
question can be answered there.

## The slimes

Under the Slimes look (Settings) each agent on the Agents page is drawn as its
slime, wearing what the theme pack in use gives it ([THEMES.md](THEMES.md)).
A slime breathes; when the pointer comes onto it it hops and smiles, and a
click makes it jump, with hearts. Under "reduce motion" everything stands
still ([MASCOTS.md](MASCOTS.md)).

## Memory

The notes the agent system keeps: a map of them, filters, a search, a reader
with the whole note, its source and links, and a sortable table.

Every note is there on opening, also the superseded and the expired ones: they
stand in their own rows of the map, as outlines, and are fainter in the table
and the lists. The Status filter (In force, Superseded, Expired) narrows the
view like the other filters; nothing ticked shows all, and the ticks are kept
in the address and over a restart. A task named by the open note can show all
its notes: the Status ticks are set aside meanwhile and come back once no task
is filtered; Clear all clears them too. A superseded note names the note that
replaced it, one click away, and an expired one says when it expired. A note
replaced or expired while the page is open moves to its new row by itself.

## The board

The server reads a team's task board from a folder of files and runs the
owner's reorder, hold, move and reject through the board command
([BOARD.md](BOARD.md)). No page draws it.

## Usage and System

Usage shows the tokens the agent system spends: this week against the budget,
day by day, by kind, and the tasks, jobs and bots that took the most; past
weeks can be chosen. The jobs of the running week stand under their
coordinators, the most tokens first. A coordinator's row holds what its jobs
add up to; what was used outside a job is one row, "Not from a job".

System shows how the agent system is doing: among others the daily check,
whose card gives the last run of the memory test and its date ("Memory test:
passed" or "failed"; with no run on record it says nothing), the work feed,
the sweeps, why workers died and the vault's requests. What the two pages
read is in `v3/REPORTS-API.md`.

Memory, Usage, System and the Agents diagram need `work.asys` (see
[CONFIGURATION.md](CONFIGURATION.md#work)); without it they say so, and demo
mode shows invented data.

## Containers

![Containers, laid out like a GitHub list page (invented containers)](images/containers-dark.png)
![A container's run page with its log, in light](images/containers-run-light.png)

The local container runtimes: Docker Desktop, OrbStack, every running
Colima profile (each has its own socket), Podman, or a configured socket
(which then is the only one). With more than one answering, a menu in the
filter bar ("Colima · default", "Colima · bench") switches between them; the
choice is remembered in the browser, and two runtimes are never mixed in
one list. The header sums up the one shown: "Colima · bench · 31 running ·
4 done · 15 projects · 6.1 GiB" (a red "n problems" joins it only when there are some).

The page is laid out like one of GitHub's list pages, in the look the
sections share: a page header (title, the summary line, the runtime menu when more
than one runtime answers), then one full-width box with a filter bar (the
search field with a "/" hint, the state tabs All, Running, Problems, Done
and Stopped with counters, and at the right a Group menu and a Sort menu)
and the list. Picking a container turns the page into a run page like an
Actions run: the back button, the name with its state and a
summary line (started, image, ports, project, uptime), Start, Stop and
Restart buttons for what fits, the containers as a sidebar and the log. Each container is a row on one fixed grid, so every column has the same left edge in every row:
a single status sign (green check running and healthy, green dot running
without a health check, amber spinner starting, red cross unhealthy or
failed, grey check done, grey square stopped; its full meaning is the
tooltip and the screen-reader label), the name in bold over one muted line
(the compose project in flat view when there are several, the short image,
the uptime and the first two ports, "+n" for more), a small muted word only
when the icon alone does not say it ("starting", "unhealthy", "exited 2",
"stopped"; nothing for a plain running container), a thin green sparkline
of the container's CPU over the last hour (flat when idle, a peak when
busy; its tooltip gives the peak, now and the memory range), CPU and
memory as right-aligned numbers with a 2 px meter under each, and a "..."
menu with only the actions that fit: Start for a container that does not
run, Stop and Restart for a running one (both ask in a dialog first; one
action per container at a time), and Logs. The "..." column always keeps
its space and shows on hover or focus. A list of more than twelve
containers goes one-line (about 35 px); a narrow list or a phone has two
lines on the same columns. The state tabs show a count only when it is not
zero, and a tab with none is dimmed. A failed action shows as an error
banner under its row. A container stopped from this page shows as "Stopped"
whatever code it ended with.

The sparkline's history is kept by the program in memory only: one point
every 30 seconds for the last 60 minutes (at most 120 per container), taken
from the CPU and memory figures the page already reads, so it fills only
while a page is open, is dropped when a container stops, and is sent with
the containers (`cpuHistory` in percent of one core and `memHistory` in MiB).

With two or more compose projects the list is grouped by project: a header
per group (chevron, name, "2/3 running", a health roll-up as labels) with a
"..." menu: Start all, Stop all, Restart all (each asks first, naming how
many containers). Groups collapse (remembered per project); the Group menu
switches to one list (remembered). The search also matches the project;
Sort has name, state, CPU and memory, within each group. The rows, groups
and logs work by keyboard. No page lists its keys, and nothing on the
screen explains them.

The list sits on the left and, on the right, the log of the container you
pick (click its row, its name or Logs), or a small slime saying "Pick a
container". The log viewer has a header bar (status icon, "Logs",
Following, Paused or Ended), line numbers and redacted lines, and the tools:
a filter with the match highlighted and counted over all lines kept,
Timestamps and Wrap toggles, Follow (keep the newest line in view), Pause /
Resume (new lines wait and are counted), Copy and Download (the whole log;
Copy takes its newest 5 MB at most), Clear (the view only), and "Jump to
latest" when you scrolled up. Only your own scrolling and these buttons turn
following on or off: filtering, resizing, Wrap, Timestamps and new lines do
not. A followed log keeps the last 2000 lines; while you read further up or
pause, up to 12000 are kept, and "Lines not shown" marks where some are
missing. On a phone the log sits under the list. Actions need the per-run secret token the page
gets from the program. Empty states (no runtime, a stopped Colima profile
with its command, the section switched off, no containers, no match) are
blank slates with the slime; the page fills in by itself when a runtime
starts. The section can be switched off in the configuration or with
`-no-containers`.

## PR previews

![The draft list](images/pr-list-dark.png)
![Files changed, split view](images/pr-files-dark.png)
![The Conversation tab, in light](images/pr-conversation-light.png)

Pull-request drafts that bots prepared for you to read before a public pull
request is opened. Read only. Set `prDrafts.dir` in the configuration;
without it the section shows a built-in sample draft, marked "Built-in
sample shown because no drafts folder is configured", with the steps to
set the folder up, so the look can be seen at once.

The draft format: one sub-folder per draft, named by an id matching
`[a-z0-9][a-z0-9._-]{0,63}` (sub-folders starting with `.` are drafts being
built and are ignored), holding

- `draft.json` (written last, at most 64 KiB): `"format": "pr-draft/1"`,
  `title` (one line), `repo` (`owner/name`), `base`, `head`, `commit`,
  `state` (`ready`, `approved`, `opened` or `discarded`), `created` and
  optionally `updated` (RFC 3339 UTC), optionally `pr_url`. There is no project field: the project filter assigns a draft to the project whose `repos` (see CONFIGURATION.md, projects) list its `repo`, else to "Other";
- `body.md` (at most 256 KiB): GitHub-flavoured markdown;
- `diff.patch` (at most 2 MiB): a unified diff with `diff --git` headers;
- optionally `commits.json` (at most 256 KiB, written with the other
  files, before `draft.json`): the draft's commits, shown in the Commits
  tab when no local clone of the repository is configured:

  ```json
  {
    "format": "pr-draft-commits/1",
    "commits": [
      { "id": "2222222bbbb", "subject": "Explain the settings", "author": "Example Bot",
        "date": "2026-12-02T10:00:00Z", "body": "Why the change was made.\n\nMore detail." },
      { "id": "1111111aaaa", "subject": "Add the settings page", "author": "Example Bot",
        "date": "2026-12-01T10:00:00Z" }
    ]
  }
  ```

  `id` is the commit id (7 to 64 hexadecimal digits), `subject` the first
  line of the message (one line), `author` a name, `date` an RFC 3339
  time, `body` (optional) the rest of the message. Any order (the page
  shows the newest first); at most 500 are shown. Unknown fields are
  ignored. A malformed file never hides the draft: the Commits tab says
  what is wrong with it.

Larger or malformed drafts are listed as unreadable with the reason. The
list (newest first) shows the title, a state badge, the repository, the
head branch and the age, live. A draft opens in a view styled like a
GitHub pull request: the title, then one line: the state pill (its
meaning is its tooltip), "<author> wants to merge `head` into `base`" and a
muted "· drafted 9d ago, updated 7d ago" (the second part only for a change
since; the exact created and updated times in its tooltip); the base and compare pickers show branch names (a remote prefix
such as `origin/` stays in the tooltip, and a branch the clone does not
have is shown with a muted "@72d69e5", the commit it is pinned to, with a
small info icon explaining it); and the tabs Conversation (our Description: the markdown
rendered like GitHub, safely, see below, as the first comment of a
timeline with an avatar and "<author> commented 5 days ago"), Commits and Files changed
("N files changed, +A −D"; per file its path, +/− counts and a label for
new, deleted, renamed, binary or mode-only files, then the hunks with both
line numbers, red and green lines; long lines scroll inside the file box; a
file with more than 400 diff lines stays collapsed until you open it; a
diff too large to show completely says so). It has GitHub's layout in the
look the sections share (docs/STYLE-GUIDE.md) and follows the page's
appearance (Settings) with the app's own tokens; the section has no
toggle of its own.

**The list** is GitHub's pull-request list: a page header, a Box with a
search field, state tabs with counters (All, Waiting = ready and approved,
On GitHub = opened as a real pull request, Closed = discarded) and a Sort menu
(Newest, Oldest, Title); each row has a state icon, the bold title, the
meta line "repository, drafted 3d ago by <author>, updated 1h ago, head ->
base" with the branch pills inline, and only the state pill at the right.
"Drafted" is by the draft's creation, and "updated" is there only for a
change since, in every state; the draft's page says the same words. When a
draft was opened as a pull request is not recorded, so no time of it is said.
"Updated … ago" stands alone where the time of its making is not known, as
for an unreadable draft. The states map
onto GitHub's pills and the pill carries GitHub's word, but "Approved" for an
approved draft: ready = Draft (grey), approved = Approved (green), opened = Opened (purple, it
became a real pull request), discarded = Closed (red); the pill's tooltip
is our own word, which the draft's page says nowhere else. A draft that cannot be read is listed under All only and
keeps its own red "Unreadable" style. Both sections share the page gutter
(full width, no centred column). The Conversation tab has the comment (always
rendered like GitHub, with no switch) and, on wide screens, a
sidebar with the repository, the commit and the pull request. The author of every draft is the GitHub account the pull request is opened
under: `prDrafts.author`, else the owner part of the draft's `repo`; never
a bot's name. (The page's Content-Security-Policy allows no remote images, so with
`prDrafts.author` the program fetches the account's GitHub picture itself
and serves it from its own address; the initials show until it is there
and whenever it cannot be had.) "Pull request" is a link such as "#123"
(the address in its tooltip, opened in a new tab with no referrer) when
the draft has a `pr_url` on github.com; any other address is shown as plain
text. Once the draft is opened the link stands in the line under the title,
on every tab, and no longer in the sidebar; a draft not opened yet says a
muted "Not opened" there, which goes under the comment on narrow screens. In
Split, each side scrolls sideways on its own and the side with no line is
hatched; the toolbar and the file tree stay in view while scrolling. After
a mouse click no focus ring is left behind: focus is moved by script only
after the keyboard. **Files changed** has GitHub's toolbar (file tree
toggle, "N files changed +A -D" with the five-square diffstat, Jump to file,
Unified / Split, Hide whitespace, expand and collapse all, "n / m viewed"),
a collapsible file tree with a filter, status icons and counts (a drawer on
a phone), and per file a chevron, the path with a copy button, labels, the
diffstat and a "Viewed" checkbox that collapses the file and is remembered
in the browser per draft (until the file changes). Nothing of that head is
cut: a long path loses the middle of its folders first (the whole path is in
its tooltip and in a copy, on one line wherever the selection starts and
ends); where there is still no room the squares go, then the labels' words
(an icon stays, the words in its tooltip), then the counts, and only where
one line still has no room the head takes two: the path on the first, its
folders elided the same way, the rest on the second. The file's name is cut
there only where it is wider than that line (for a rename: where the two
names together are). On a phone the path wraps over as many lines as it
needs. Changed words are marked
inside changed lines; Split is unified on a phone. Context expansion
between hunks is not offered: the server has no file-content API.
Everything works by keyboard: rows, the back link, the tabs (arrow keys),
file headings and the diff areas (arrow keys scroll them).

**Base and compare, and commits.** With a local clone of the draft's
repository in `prDrafts.repos` (see
[CONFIGURATION.md](CONFIGURATION.md#prdrafts)), the two branch names in
the line under the draft's title ("wants to merge feature into main", as
on GitHub) are pickers. Each opens a searchable list of
the clone's remote-tracking branches (first), local branches (each
labelled "remote" or "local"), tags and recent commits, and takes a
typed name or commit id. By default the draft's base and head are taken
from the remote-tracking branches, as GitHub compares against the
remote's branches: `origin/main` (or the branch of the remote whose
address names the draft's repository) rather than a local `main` that
may be old or unrelated. The local branch is used only when there is no
remote-tracking one (with a note) or when you pick it; the head then
falls back to the draft's commit. Changing either computes Files
changed again from the clone, live, the way GitHub does (three dots: what
compare changed since the two parted; when they have no common ancestor
it says so and shows every difference), and the Commits tab follows. The
draft itself is never touched: the pick lives only in the page's address
(it survives a reload), and "Reset to the draft's" brings back the
draft's own base, head and `diff.patch`. A name or id the clone does not
have, or that git would read as something else, is said plainly. When a
local branch shares no history with the other side but its
remote-tracking namesake does, the "no common ancestor" note offers a
one-click "Use origin/main instead". Files whose names look like they
hold secrets are listed without their lines.

The Commits tab, between Description and Files changed and with the
count, lists the commits of base..compare, newest first, grouped by day:
subject, author, how long ago, a "…" button that opens the whole
message, the short id and a button that copies the full id. Choosing a
commit shows its own Files changed. More than 500 commits are cut to the
newest 500, with a note. Without a clone there are no pickers: the branch
names are plain text with a one-line reason, Files changed shows the
draft's `diff.patch` and the Commits tab shows the draft's `commits.json`,
or says that there are no commits or why they cannot be shown. In dark
and light, at phone width, and by keyboard (the pickers' lists with the
arrow keys, Enter and Escape; the tabs with the arrow keys).

### Rendered like GitHub

The description (and every comment or rendered markdown file) is always
rendered like GitHub: there is no toggle and nothing is remembered. It
looks the way github.com shows it, in its dark or light look: headings with anchor links, tables with
alignment, task lists, strikethrough, autolinks (also bare e-mail
addresses), line breaks as in GitHub comments, footnotes, collapsible
`<details>` sections, `<kbd>`, `<sub>`, `<sup>`, `<br>`, `<mark>`,
`<picture>` fallbacks and the rest of GitHub's HTML allowlist; alerts
(`> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`) in
GitHub's colours with their icons; emoji shortcodes such as `:rocket:`;
math (`$...$`, `` $`...`$ ``, `$$...$$` and ```` ```math ```` blocks);
mermaid diagrams of every kind the bundled mermaid draws (flowchart,
sequence, class, state, entity relationship, journey, Gantt, pie,
quadrant, requirement, git graph, C4, mind map, timeline, Sankey, XY
chart, block, packet, kanban, architecture, radar, treemap and the newer
beta kinds); highlighted code for the common languages with a copy
button; ```` ```diff ```` and ```` ```suggestion ```` blocks. Only when
the rich view is missing, the text is too large for it or it fails to
draw, the plain safe renderer (raw HTML as text) takes over by itself and
a one-line notice says so ("Shown in plain form: ...").

Both are done on this computer by the program's own copies of the
libraries ([THIRD-PARTY.md](THIRD-PARTY.md)); nothing is fetched, and a
library is loaded only when the description needs it. Images are never
fetched: a bordered placeholder shows the alt text and "images load from
the network; this preview never fetches". Scripts, event attributes,
`javascript:` links, forms, frames and styles of the draft are removed.
Each diagram is drawn inside its own sandboxed frame; a diagram that
cannot be drawn says "Unable to render rich display" with the reason and
its source.

## Live, calm and light

- Nothing is read while no page is open: no timer, no command, no file.
- A missing, slow or failing `orca` keeps the last good data; the status
  says "Delayed" once it goes on, and the program retries with back-off.
- The page reconnects by itself and gets a fresh picture.
- See [SECURITY.md](SECURITY.md) for the local-only, read-only and
  no-secrets rules.

## Add containers from a repository link

With `containers.stacks.enabled` (see [CONFIGURATION.md](CONFIGURATION.md)) the
Containers header has an "Add from repository" button that opens a panel at
the right. Paste an https link (github.com, or a host the configuration
lists) and optionally a branch or tag. The program runs `git clone --depth 1`
with your own git sign-in into `<dir>/<owner>-<repo>` and finds every compose
file (at most four folders deep, the root and plain names first, the best
preselected); without one, a top-level Dockerfile is offered as a single
service with a port field; with neither it says so. The form shows the
services and profiles, the published ports (a port already used on this
computer is flagged, and a different one is written to an override file beside
the clone, never into the repository), the variables the file names with
defaults from `.env.example` (names with KEY, TOKEN, SECRET, PASSWORD or PASS
are password fields; values go to the compose folder's `.env`, mode 0600, and
never come back to the page) and the project name. "Build & start" runs
`docker compose -p <name> -f <file> up -d --build` with fixed arguments, streams
the output (Cancel stops it) and the containers appear in the list under the
project, marked "added". Added repositories are listed in the panel with
Update (git pull, then rebuild), Stop, Start and Remove (the folder only after
a second question, volumes only when ticked).

## Power switch

Settings has a Power group: **Full** power, which is how the page runs by
default, and **Saver**. While saving, the slimes and the diagram's spinners are
drawn a few times a second, and data the server does not push is asked for a
third as often; clicks, hops and eyes that follow the pointer move as at full
power, and the Memory map draws only when something changes, as always. The
choice is kept over a restart and every window of the page follows it at once.
The choices work with the keyboard (arrows, Enter or Space) and are read aloud
as a radio group. The top bar does not show the power mode.

With the queue tool configured (`suites.command`) the same choice sets the
queue's mode, there is a third one, **Auto** (with "On battery" or "Plugged in"
beside it), and the page saves while the queue says so, with Settings open or
closed: on Auto it saves battery when the Mac goes on battery and stops on
mains. With Settings closed the server reads the queue's `mode.json` and the
page's stream brings it, without running the queue tool, which is asked only
while Settings is open: a closed page switches when the queue tool next rewrites
`mode.json`, which can be a while after the power source changed. A page on
another device follows the queue the same way, on Saver and Full as on Auto. A
choice the queue refuses or fails to take (as from a remote device) still sets
this browser's page and is kept here; the queue's answer is shown under the
switch. See [SUITES.md](SUITES.md).
