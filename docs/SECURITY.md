# Security model

Argus shows what a team of AI bots is doing. The bots handle code,
mail and credentials, so the monitor is built to be harmless even when a
hostile web page is open in the same browser, and to never become a way
for anything to leak or change.

Every rule below is proven by a test or a scripted check; the proof is
named in brackets.

## Local only

- The server listens on `127.0.0.1` only. Any other address is refused
  (`CheckLoopback`), and there is no option to change it; only the port is
  configurable. [`internal/server` `TestListensOnLoopbackOnly`;
  `TestAcceptanceLoopbackAndRequestChecks` tries every other address of
  the machine and `::1`]
- No telemetry, no update checks, nothing loaded from the internet: the
  page and its art are embedded in the binary.
- The program opens no connection except its own listener, the local
  container runtime's unix socket (containers section), a probe of this
  computer's own ports (Add from repository), the one probe of the
  monitor's port on 127.0.0.1 that `agent-monitor doctor` makes (with the
  login service installed, the port that service starts with, and when its
  file does not tell it, only the port of a configuration you name; one plain
  GET of the front page and, only when that answers an empty 404 as with
  `-no-web`, one of `/api/health`, following no redirect) and the two optional
  outbound connections below. [`TestNoOutboundCode` (only those places may dial),
  and
  `scripts/acceptance-check.sh`, which lists the sockets of a running
  binary while pages watch every stream]
- The first of the two is the **optional weather mood**, off by default:
  when switched on it asks one free public weather service for the current
  weather of the configured place, at most once every 15 minutes, only
  while a page is open, from the server (the page itself may not connect
  anywhere). For tests, `AGENT_MONITOR_WEATHER_ENDPOINT` may replace the
  service only by a stand-in on `http://127.0.0.1` or `http://localhost`;
  any other address is ignored. [`internal/weather` tests,
  `TestWeatherOnlyWhileWatched`, `TestLoopbackEndpoint`]
- The second, also optional, is the **author's GitHub picture**, only
  when `prDrafts.author` is set (and no `prDrafts.authorAvatar` file): the
  server makes one `GET https://github.com/<login>.png?size=80` (https
  only, that host; a redirect may only stay on GitHub's own hosts), with a
  5 second timeout, at most 1 MB read, and sends nothing but the login in
  the address and the fixed `User-Agent: agent-monitor` (no cookie, no
  account data, nothing of the drafts). The answer must decode
  as a PNG, JPEG or GIF of at most 4096 x 4096 pixels and is re-encoded to
  PNG, which drops all metadata; it is cached in the configuration's
  folder and asked for again at most once a day with `If-None-Match`
  (after a failure at most once an hour). The page loads it from
  `/api/avatar/author.png` on its own address; its
  Content-Security-Policy is unchanged. For tests,
  `AGENT_MONITOR_AVATAR_ENDPOINT` may replace GitHub only by a stand-in on
  `http://127.0.0.1` or `http://localhost`. [`internal/avatar` tests]
- The containers section talks only to local unix sockets of container
  runtimes; each runtime a page does not show is only pinged. For tests,
  `AGENT_MONITOR_CONTAINERS_ROOT` (an absolute path) can only narrow where
  it looks: to an invented computer inside that folder, where no
  environment variable is seen and nothing outside the folder exists, also
  not through a link, but the configured `containers.socket`, so a test
  reaches no runtime but the one it names.
  [`internal/containers` `TestConfinedEnvNeverLeavesItsRoot` and
  `TestConfinedEnvSeesTheConfiguredSocketAlone`,
  `test/browser/containers-many.mjs`]

## Hostile-browser safe

A web page on another site can make your browser send requests to
`127.0.0.1`. Every request is checked first:

- **Host**: must be `127.0.0.1:<port>` or `localhost:<port>`, otherwise
  `421` (defends against DNS rebinding).
- **Origin**: a present `Origin` must be the app's own.
- **Fetch metadata**: `Sec-Fetch-Site` must be `same-origin` or `none`,
  except that other sites may navigate to the page itself (never to
  `/api/`).
- **Methods**: `GET`/`HEAD`, plus `POST`/`PUT`/`PATCH`/`DELETE` only with
  the app's own `Origin`; anything else is `405`.
- **No CORS**: no `Access-Control-*` header is ever sent.
- **State-changing requests** (the container controls, with "Add from
  repository" when it is on, the owner's board reorder, hold, release,
  move and reject when `board.command` is set, and the owner's test queue
  reorder, cancel and power mode switch when `suites.command` is set) also
  need the per-run secret token in the `X-Agent-Monitor-Token` header. The
  token is random per run, kept in memory only, never logged or written;
  the page gets it from `GET /api/session`, which other sites cannot read.
  Bodies are limited to 64 KiB. The two "read again now" requests
  (`POST /api/containers/refresh`, `POST /api/prdrafts/refresh`) need the
  token as well, but only make the program read again at once what it
  reads anyway; they change nothing.
- **A slow body**: a request that has a body gets 20 seconds to deliver it,
  also when it is refused, then its connection is closed. Once an action's
  body is whole there is no time limit on the action, and the live streams,
  whose requests have no body, have none. [`internal/server`
  `TestASlowBodyIsNotWaitedFor`, `TestTheBodyTimeEndsNoActionAndNoStream`]

- **Forwarded requests** (the phone through `tailscale serve`,
  [v2/MOBILE.md](v2/MOBILE.md)): a request with any `Tailscale-*`,
  `X-Forwarded-*` or `Forwarded` header is never treated as local, whatever
  its `Host` says. The main listener always refuses it. With
  `access.tailnet` on, a second listener (127.0.0.1, `access.tailnet_port`)
  takes the forwarded requests: it needs the configured `access.tailnet_host`,
  exactly one `Tailscale-User-Login` that is in `access.tailnet_logins`, and
  an `Origin` (if any) of `https://<that host>`; the Fetch-Metadata, `Origin`
  and token rules for owner actions are unchanged. What makes a request
  remote is the listener it arrived on, never a header, so a forged header
  gains nothing. Remote requests may only read and answer task questions;
  every other route answers 403 there ([REMOTE.md](REMOTE.md)). The web files
  it does not get are matched without regard to case, as a disk may; the list
  of added repositories comes without the folder's path, which names a home
  folder; and an answer with an option, or one that names its question, is taken
  only for a task that is waiting for the owner, by a reading of the feed at most
  5 seconds old, and such
  requests cause one reading every 2 seconds at most; where `work.answer_command`
  is set without a work feed their option is not taken at all (this computer's
  own answers then run the command unchecked).
  [`internal/server` `TestTailnetRefusals`, `TestTailnetOffRefusesEverythingForwarded`,
  `TestTailnetAcceptsAllowedLogin`, `TestRemoteIsDecidedBySocket`,
  `TestEveryRouteHasARemoteRule`; `test/browser/mobile.mjs`]

[`internal/server` `TestHostCheck`, `TestOriginAndFetchMetadata`,
`TestActionsNeedOriginAndToken`; end to end in
`TestAcceptanceLoopbackAndRequestChecks`; `internal/containers` tests that
the runtime sees nothing without the token]

The page's first response also carries data for its first frame:
the current picture and the theme pack as one `<script type="application/json">`
block, the pack's stylesheet as a `<style>` element and preload hints. A JSON
block is data, never run, so `script-src 'self'` stays without `unsafe-inline`
(and `style-src` is unchanged); the JSON is written with `<` escaped, so
nothing in it (a bot's text, a drawing) can end the block or start markup.
The picture is what the stream's first message carries and passes the same
redaction; it is served only to a request that passed the Host, Origin and
Fetch-Metadata checks above. [`internal/server` `TestPageCarriesTheFirstFramesData`,
`TestHTMLSafeJSON`]

Headers on every response:

```
Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline';
  img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-src 'self';
  manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
Referrer-Policy: no-referrer
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Resource-Policy: same-origin
Permissions-Policy: accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(),
  microphone=(), payment=(), usb=()
```

So the page may not run inline scripts or inline event handlers, and may
not load anything from elsewhere; inline `style` attributes (used by the
SVG mascots) are allowed. [`TestSecurityHeadersEverywhere`,
`TestPagesHaveNoInlineScripts`; the browser checks fail on any CSP
violation]

Markdown of PR drafts is rendered by the program's own safe renderer: raw
HTML is shown as text, links only for `http`, `https` and `mailto` (new tab,
no referrer), images are never fetched (a placeholder with the alt text),
and the page copies the result through an allowlist before showing it.
[`internal/prdrafts` tests, `test/browser/prpreviews.mjs` with hostile
drafts]

The GitHub mode of the same renderer lets through GitHub's
allowlist of HTML elements, rebuilt by the program tag by tag with only
allowlisted attributes: never scripts, styles, frames, forms, `svg` or
`math` (removed with their content), never `class`, `style` or event
attributes (so a draft cannot borrow or cover the page), ids only as
`user-content-...`, links only to `http`, `https`, `mailto` and anchors
inside the description, images only as placeholders. The page copies it
through its own allowlist again. Math is drawn by the program's copy of
KaTeX with `trust` off (no links, classes or styles from TeX). Each
diagram is drawn by the program's copy of mermaid (`securityLevel:
"strict"`) inside an `<iframe sandbox="allow-scripts">` loading
`/frames/mermaid.html`, the only response with other headers:

```
Content-Security-Policy: default-src 'none'; script-src 'sha256-<mermaid>' 'sha256-<frame script>';
  style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; base-uri 'none';
  form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts
X-Frame-Options: SAMEORIGIN
```

The frame has an opaque origin, can load nothing (its two scripts are
inline, allowed only by their hashes) and can show itself only inside the
monitor page; the page accepts from it only a height and an error text,
checked by the sending window. Nothing of either library is ever fetched
from elsewhere, and neither is loaded while a description does not need
it. Redaction covers the GitHub mode as the plain one: the source, every
piece of text, attribute values, math and diagram sources and code are
redacted, and a block whose visible text (also across raw HTML tags and
entities) still shows a secret is written as plain redacted text.
[`internal/prdrafts` `TestGitHubHostile`, `TestGitHubRedacts`,
`TestGitHubLinearTime`, `TestMermaidFrame`, `FuzzRenderMarkdownGitHub`;
`test/browser/prrender.mjs` with hostile drafts]

## Theme packs

Every design comes from a theme pack (see [THEMES.md](THEMES.md)): a
folder of SVG drawings, one optional stylesheet and one theme file. A pack
is data, never code: nothing of it is run, and nothing of it reaches the
page without being checked and written anew.

- **Read only from its folder.** The folder is opened with `os.OpenRoot`,
  so no name and no link can lead out of it; the built-in packs go through
  the same code. Only `theme.json` and the files it names are read: names
  are relative paths of lower-case letters, digits, `.`, `_` and `-`,
  ending in `.svg` or `.css`; hidden names, `..`, absolute paths and names
  that look like secrets (`redact.IsSecretFile`) are refused. Size limits:
  the theme file 256 KiB, a drawing 256 KiB and 4000 elements (32 deep),
  the stylesheet 128 KiB, at most 300 files and 8 MiB, at most 200 items.
- **The theme file** is strict JSON: unknown fields are errors, every
  number has a range, every name a pattern, every reference (drawings,
  items, aliases, looks, the logo's outfits, props, effects and
  transitions, animation targets) must exist, and the strings the page
  passes on to CSS (easings, transforms, colours) are checked against a
  small grammar.
- **Drawings** are parsed as XML and checked against an allowlist:
  only the elements `g`, `defs`, `path`, `circle`, `ellipse`, `rect`,
  `line`, `polyline`, `polygon`, `linearGradient`, `radialGradient`,
  `stop`, `clipPath`, `mask` and `use`; only presentation, geometry and
  gradient attributes, `id`, classes starting with `t-` and the engine's
  four `data-` markers; references (`url(#id)`, `href="#id"`) only to ids
  of the same drawing (and a `<use>` never repeats another `<use>`);
  `var(--project)` only as the whole value of a fill, stroke or stop
  colour. Scripts, event attributes, `style`, `foreignObject`, images,
  text, animation elements, links, other namespaces (`xml:base`
  included), DOCTYPE and entities, character references, CDATA and
  processing instructions refuse the whole pack, with the file and line.
  The page receives the inside of each drawing written anew from what was
  checked: attributes in their order with their values unchanged,
  comments and white space between elements left out.
- **The stylesheet** is tokenized and checked rule by rule: selectors
  whose last part is an element of the pack (a `t-` class), with only the
  slime's documented hooks before it; `@keyframes t-...`,
  `@property --t-...` and `@media (prefers-reduced-motion: ...)` only;
  an allowlist of properties (transforms, opacity, fill and stroke,
  visibility, `display: none | inline`, animations, transitions, `--t-`
  custom properties) and of values. `url(`, `@import`, `!important`,
  escapes, strings (except a `@property` syntax), `<`, `expression`,
  `javascript:`, `attr(`, `image(` and `element(` are refused. The page
  receives the stylesheet written anew from the checked rules.
- **Pictures** (sprite sheets): real PNG/WebP by signature, bounded size, no animation, metadata stripped, 8 MiB in all; a bad file disables only its item; served from memory at `/theme/pics/<name>` for the exact names items give.
- **Served read-only** at `/theme/bundle.json` and `/theme/theme.css`, with
  the same request checks and headers as every response; nothing else
  under `/theme/` is served (not the pack's files, not a listing). These
  two answers are passed on as checked, not through the redaction step
  (path data looks like random text and would be broken by it); the
  pack's problems reach the page only in the redacted snapshot.
- A pack with a problem is never used: the last good pack stays (at start
  the built-in default) and a notice says why. A folder pack is looked at
  only while a page is open, by size and time of the files it names.

[`internal/theme` tests: malicious drawings (script, event attributes,
`javascript:` and `data:` references, external `url()`, `foreignObject`,
`style`, DOCTYPE and entities, images, other classes, size and element
limits), malicious stylesheets (`@import`, `url()`, `!important`,
escapes, foreign selectors and properties), every kind of wrong theme file,
links out of the folder, only named files read, live reload;
`internal/server` `TestThemeRoutes` (headers, nothing else served, no
redaction of drawings)]

## The board tool

The task board's folder is only read (bounded: 2000 cards of at most
256 KiB, 4 MiB of the move log per look, no links, no dot names; every text
redacted). The program never writes the board itself. The actions it can
take are the owner's reorder, hold, release, move and reject, only
through `board.command`, and only when that is set. The request must
carry the per-run token; the card and the places must be ones the board
holds now; a move must be one the workflow allows (everything except To
do to On hold, To do to Done, On hold to Done and anything out of Done,
which is final: see [BOARD.md](BOARD.md#the-workflow); a backlog move only for a card of To do that is not code red and not already there, a card in the backlog only to To do), checked before
anything is started; free text is one argument (`--reason=<text>`, one
line, at most 500 characters), never a shell word. The tool is started
directly (no shell) with the fixed arguments
`--board <dir> --as owner --json <reorder|hold|release|move|reject> <ID> ...`
(a move names the column after the ID, or `backlog` to put a card of To do in the backlog; `move <ID> todo` takes a backlog card out of it), in the board folder, with a small
environment (PATH, HOME, locale, temporary folder), no input, 20 seconds,
64 KiB of output and one run at a time. The tool's answer decides and is
shown redacted; the program checks nothing about the tool's own rules
beyond the workflow above.

## Read-only

The monitor never creates, changes, moves or deletes anything that belongs
to Orca, to a bot or to a repository it shows. It reads files and runs a
short, fixed allowlist of read-only `orca` commands (enforced in code before
any process starts; see [DATA-SOURCES.md](DATA-SOURCES.md)). Its own writes
are its log output, the history file (below), what adding from a repository
writes in its stacks folder while that feature is on, and, also while it is
off, `.key-salt` there (mode 0600): the secret for the keys of compose
projects whose names are told redacted or cut, made when the first one is.
Where it runs from a configuration file, two features also keep files (mode
0600) in that file's folder: the picture fetched for `prDrafts.author` is
cached as `author-avatar.png` with `author-avatar.json`, and with
`weather.enabled` the last reading is kept in `weather-state.json`.
The running monitor writes nothing else.

**What `init` and `service` write.** Two commands that you start yourself
write a few more things, and only when you run them, never the running
monitor: `agent-monitor init` writes the configuration file and, with
`--force`, keeps the file it replaces as a backup beside it (`config.json.bak`,
then `.bak.1` and so on); `agent-monitor service install`, `uninstall` and
`restart` write or remove the launchd agent file
`~/Library/LaunchAgents/app.agent-monitor.plist`, create the folder
`~/Library/Logs/agent-monitor` for the service's log output and run
`launchctl bootstrap`, `bootout` and `kickstart` against the user's own
`gui/<uid>` domain (the service manager, started directly with fixed
arguments, no shell). None of this needs the token, and none of it touches
anything of Orca or of any repository.

The only actions the running monitor can take are the container controls (start, stop, restart) on the local
container runtime, the owner's board reorder, hold, release, move and
reject through `board.command` (see [the board tool](#the-board-tool)),
the owner's test queue reorder and cancel through `suites.command` (see
[SUITES.md](SUITES.md#the-owners-actions)), its power mode switch through
the same command (see [SUITES.md](SUITES.md#the-power-mode)) and, when
`containers.stacks.enabled` is on, the requests of [Add from
repository](#add-from-repository), all behind the token above. The board's
own files are written by the board tool, never by the program.

**Local clones of the PR drafts' repositories.** With
`prDrafts.repos` set, the PR previews read those clones with git and
never change them:

- Only seven fixed shapes of read-only commands (`rev-parse --verify`,
  `for-each-ref`, `log`, `merge-base`, `rev-list --count`, `diff-tree`,
  and `config --null --get-regexp` of the remotes' addresses, which are
  only compared with the draft's repository and never passed on),
  enforced in code before any process starts (`gitAllowed`); only commits
  and trees are read, never the index or the work tree. A name from the
  page reaches git only after `RefOK` (no option, no revision syntax) and
  behind `--end-of-options`; every other command gets full commit ids.
  Never a command that writes or reaches the network.
- Run directly (no shell) with a timeout (15 s), an output limit, at most
  two at a time, in an environment built from nothing: no user or system
  git configuration, no inherited `GIT_*` variable (neither
  `GIT_EXTERNAL_DIFF` nor `GIT_DIR` nor a trace setting of the program's
  environment reaches git), no pager, no terminal prompt, no optional
  locks, no lazy fetch, no transport. The clone's own configuration is
  overridden on the command line wherever it could run a program or
  change the output's shape: fsmonitor, hooks, pager, external diff and
  textconv drivers (also `--no-ext-diff --no-textconv`), signature checks
  (the gpg program), colour, diff prefixes, the order file.
- Files with secret-looking names are shown without their lines;
  messages, names and paths go through the redaction step; git's own
  error text never reaches the page or the log.

[`internal/prdrafts` `TestCloneUnchanged` (every operation, the failing
ones too, leaves every file and folder of a clone whose index is stale
byte for byte the same, with the same modes and times; a control shows
that a plain `git status` would have changed it),
`TestHostileCloneRunsNothing` (a clone whose configuration, attributes
and hooks name a program for fsmonitor, pager, external diff, textconv,
diff and filter drivers, gpg, ssh, credentials and every hook, with a
hostile global configuration, `HOME`, `GIT_CONFIG_PARAMETERS`,
`GIT_EXTERNAL_DIFF`, `GIT_PAGER`, `GIT_DIR` and `GIT_TRACE` in the
program's environment: nothing runs, the clone is unchanged and the
output keeps its shape; a control shows that ordinary git commands in
the same setup do run them), `TestNoLazyFetch` (a partial clone missing
an object, whose promisor remote's transport is a program: the reader
says it cannot read the clone, runs no transport and changes nothing,
while a plain `git cat-file` tries to fetch), `TestGitAllowed`,
`TestRefOK`; end to end in `test/browser/prcompare.mjs`]

**The history file.** So that past activity survives Orca
pruning its mail history and restarts, the program keeps its own file of
the history's lines, only with the live orca source and a configuration file
(`activityLog.record`, on by default; see
[CONFIGURATION.md](CONFIGURATION.md#activitylog)):

- **Where.** Beside the configuration file, in the same folder
  (`activity-log.jsonl` beside `config.json`, by default in
  `~/Library/Application Support/agent-monitor/` on macOS,
  `~/.config/agent-monitor/` on Linux, `%AppData%\agent-monitor\` on
  Windows), with `activity-log.jsonl.lock` (an empty file the program
  locks to be the only writer), a short-lived `activity-log.jsonl.tmp`
  while it trims itself, and `activity-log.jsonl.corrupt-<time>` for a
  file it could not read. Never in the repository, never in Orca's or a
  bot's folders. Mode `0600` (only the user can read it).
- **What.** Only what the server already answers: per line its time, its
  kind, the ids of the bots involved, their team keys, whether it was a
  mail, the sentence and the short subject excerpt (for a scheduled round
  the job's name or why it failed), all passed through
  the redaction step when written and again when read back. Never mail
  bodies, file contents, paths, prompts or anything else of a bot.
- **How much.** 365 days by default (`0`: by size only) and at most
  20 MB (`activityLog.days`, `activityLog.maxMB`, at most 200 MB); the
  oldest lines go first.
- It is read line by line, never whole: at the start, when it trims
  itself, and for `GET /api/activity/older` (read only, with the same
  request checks as every endpoint), which gives the page one week that
  holds lines at a time. A record that cannot be read is set aside, never
  fatal. Deleting it is always safe.

[`internal/activity` `TestRecordIsRedacted`, `TestRecordHasOneWriter`,
`TestRecordSetsACorruptFileAside`; `TestAcceptanceReadOnlyAndRedacted`
proves that the record lies beside the configuration, holds redacted lines
and none of the made-up secrets, while the bots folder stays unchanged]

[`internal/source/orca` `TestAllowed`, `TestRunRefusesBeforeStarting`;
`TestAcceptanceReadOnlyAndRedacted` runs the live source with a page
watching against an invented bots folder and proves that no file or folder
under it changed (content, size, mode, time) and that only allowed commands
ran]

## No secrets, ever

- Files that look like secrets are never opened: `.env`, `*.env`, `*.pem`,
  `*.key`, names containing "secret", credential files
  (`redact.IsSecretFile`). In the bots' folders only `bot.json`,
  `digest.md`, `tasks.md`, `bugs.md` and `SOUL.md` are touched, never
  through a link.
- Mail bodies never leave the source; they are only searched for a review
  verdict.
- Every piece of text that reaches the browser, the event log or the
  program's own log passes through one redaction step:

`redact.String` replaces with `[redacted]`: private-key blocks; webhook URLs
(Slack, Discord, Office, any `/webhook(s)` path); passwords in URLs
(`scheme://user:[redacted]@host`); `Bearer`/`Basic` values and
`Authorization:` values; well-known token shapes (`sk-`, `sk_live_`,
`ghp_`/`gho_`/`ghs_`/`github_pat_`, `glpat-`, `xox?-`, `AKIA...`, `AIza...`,
`ya29.`, `npm_`, `pypi-`, `hf_`, `SG.`, JWTs, ...); values after secret-like
keys (`password=`, `token:`, `api_key`, `client_secret`, ...); and long
random-looking strings (32+ characters with many letter/digit switches, or
20-31 mixed-case characters with digits). Full 40-character commit hashes
and UUIDs count as random and are masked; short hashes (up to 12
characters) stay. (One exception: commit ids that the PR previews read
from a local clone are checked to be hexadecimal and sent whole, because
the page addresses commits by them; ids from a draft's `commits.json` are
cut to 12 digits.) `redact.Line` redacts first, then folds to one line and
cuts with "…". The program's log goes through `redact.Writer`.

[`internal/redact` tests with made-up tokens; `TestRedactionEverywhere` in
the collector; end to end in `TestAcceptanceReadOnlyAndRedacted`, where
made-up secrets in prompts, tool input, last messages, helper descriptions,
mail subjects and bodies, chats and work notes never reach the stream, the
snapshot or the log, while `[redacted]` does]

## Efficient and calm

Nothing is read while no browser is connected: no timer runs, no command
starts, no file is looked at or watched (the configuration file and a
theme pack in a folder and a roster file next to it included). [`TestNothingReadWithoutSubscribers`,
`internal/containers` and `internal/prdrafts` tests, and
`scripts/acceptance-check.sh`, which measures the CPU time of a running
binary with no browser connected: 0 ms in 10 s on the test machine]

While a page is open, the live source runs an orca command only when one
of Orca's own data files changed, plus at most one safety-net command
every `source.refreshSeconds` (default 15 s); the measurements are in
[DATA-SOURCES.md](DATA-SOURCES.md). The operating system tells it of the
changes (file-change notifications: kqueue on macOS and the BSDs, inotify
on Linux) of Orca's session, mail and profile databases and of the files
it reads or checks in the bots' folders. The databases' contents are never
read: with kqueue each followed file is opened for event notifications
only (`O_EVTONLY` on macOS, read-only on the BSDs, never read from), never
through a link and only while it is a regular file; inotify watches only
the folders. Where there are no notifications (Windows) or they fail, the
source looks at the files' size and time instead (every 250 ms, a bot's
folder every second). Nothing is watched while no page is open: the
notifications are set up when the first page arrives and closed when the
last one leaves.
[`internal/filewatch` tests, `internal/source/orca/notify_test.go` (an
invented data folder: notified changes, replaced files, the fallback,
nothing watched without a page), `internal/source/orca/everywatch_test.go`
(the bots' folders and a profile database), `internal/source/orca/trigger_test.go`
on a fake clock and a fake data folder, `internal/collector/trigger_test.go`]

## Add from repository

Off unless `containers.stacks.enabled`. Every request that changes something
carries the per-run token and passes the usual Host, Origin and fetch-metadata
checks. Links must be https, without login, port, query or fragment, to
`/owner/name` on github.com or a configured host; git and docker are run with
fixed argument lists, never through a shell, with timeouts, one operation per
repository and a bound on parallel ones. Compose files are parsed as data (a
small YAML reader), never executed; only the services, profiles, variables and
compose file the repository really contains are accepted back from the page.
The program opens no connection for this itself (it only probes this
computer's own ports); the git and docker it starts reach the repository's
host and the image registries, as they would from your own terminal.
Secrets typed in the panel are written once to a mode 0600 `.env` and are
masked in the streamed output and never returned. Building runs the
repository's code on this computer, which the panel says before it starts.

A cloned repository may hold links, and the server writes `.env` through none:
the compose file's folder must lie inside the clone, a `.env` that is a link
refuses the request, and the text goes into a new file of a random name, made
with `O_EXCL` and mode 0600, that then takes the name. Everything the panel is
told about a repository (paths, names, images, ports and default values) passes
the redaction step, in the options of a clone, in the list of added repositories
and in refusal messages; a default that comes back as it was told is written with
the repository's own value. [`internal/stacks` `links_test.go`,
`redacted_test.go`, `remote_test.go`]
