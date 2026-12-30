# Argus: architecture notes

Where things are, not how they should be; the long form is
[../ARCHITECTURE.md](../ARCHITECTURE.md). Names below (North, Harbor, Quill,
atlas-web, ledger) are invented demo data.

## 1. How data flows from the sources to the page

```
source (demo | orca)  ->  collector  ->  server  ->  page (store.js)
                                  \-> /api/snapshot  (one read)
                                   \-> /api/stream   (SSE: snapshot, state, activity, heartbeat)
```

- `internal/source`: the `Source` interface. `internal/source/demo` invents
  activity from the clock and a seed; `internal/source/orca` reads Orca with
  read-only commands and the bots' folders. A source never writes anything and
  is read only while a browser is connected.
- `internal/collector`: owns the reading loop, the status model (the `model`
  package types), the events history and the live stream. It also keeps the
  *freshness table* (`Pulse`) the top bar's "live" chip shows.
- `internal/server`: the HTTP side (127.0.0.1 only). `GET /api/snapshot`,
  `GET /api/stream` (coalesced, `coalesce.go`), `GET /api/session` (the token),
  the theme pack at `/theme/`, and `GET /` for the web files.
- `web/app/store.js`: one `EventSource('/api/stream')` feeds `store`; sections
  subscribe with `on('state' | 'activity' | ...)`. Nothing is polled.
- Side services run next to the collector and register their own routes:
  `board` (task board), `suites` (test queue), `containers`, `stacks`,
  `prdrafts` (PR previews), `avatar`, and **`work`** (the agent
  system's state snapshot; section 5).
- Every string that leaves the process passes `internal/redact`.

Reading only while somebody looks is a rule of the whole program (the
collector and each service block without a timer when nobody is connected).
The work feed follows it: its loop starts with the first `GET /api/work` and
stops a minute after the last one.

## 2. Where routes and owner actions live; how they are authorised

All wiring is in `serve()` in `cmd/agent-monitor/serve.go`. A service takes a
small `Router` interface and registers itself:

| Method | Registers | Meaning |
| --- | --- | --- |
| `server.Handle(pattern, h)` | `GET` endpoints | read only |
| `server.HandleAction(pattern, h)` | `POST` endpoints | the owner changes something |

Owner actions today: `POST /api/board/action` (reorder, hold, release, move,
reject: `internal/board/actions.go`), `POST /api/suites/action` and
`/mode`, `POST /api/containers/{id}/{verb}` and `/refresh`,
`POST /api/stacks/...`, `POST /api/prdrafts/refresh` and
`POST /api/work/answer` (`internal/work/answer.go`).

Authorisation lives in `internal/server`:

- `security.go` `guard.check` wraps **every** request: the `Host` must be
  `127.0.0.1:<port>` or `localhost:<port>` (DNS rebinding); a present `Origin`
  must be our own; `Sec-Fetch-Site` must be `same-origin` or `none` (other
  sites may only navigate to the page); a state-changing method
  (`POST/PUT/PATCH/DELETE`) additionally **needs** an `Origin` of ours and
  same-origin fetch metadata. Strict headers (CSP `script-src 'self'`, no
  inline script, frame and referrer policies) go on every response.
- Tailnet mode (`access.tailnet`, `Options.Remote`): a second listener
  (127.0.0.1, `access.tailnet_port`) takes the requests `tailscale serve`
  forwarded; its `guard.check` demands the configured host, one allowed
  `Tailscale-User-Login`, Origin `https://<host>`; else refused. The listener
  a request came in on marks it remote, and `remoteRules` then allows only
  reads and the task answer; the main listener refuses every forwarded
  request. See [MOBILE.md](MOBILE.md) and [../REMOTE.md](../REMOTE.md).
- `server.go` `HandleAction` adds the per-run **session token**: a random value
  made at start, kept in memory, handed to the page by `GET /api/session` and
  sent back in `X-Agent-Monitor-Token`; compared in constant time; the body is
  limited to 64 KiB. The page's `store.js` `action(url, {body})` does all of it.
- The tools an action runs (board tool, queue tool, the answer command) get
  an **argument list, never a shell**, a timeout, capped output and a small
  environment. A tool's own refusal is an answer (HTTP 200, `ok: false`), not
  a failed request.
- Product guard: `TestServedPathsAreTheProduct` (`cmd/agent-monitor/main_served_test.go`)
  lists every route and every served web file; a new route or file must be
  added to `productRoutes` / `productFiles` there (done for `/api/work`).

## 3. How the web UI is structured

- `web/index.html` is the one page: top bar (logo slime, live chip), the left
  **rail** (`#rail-list`), `<main>`. No inline scripts (CSP). The server puts a
  boot block (first snapshot, theme pack) where `<!--am-boot-->` stands
  (`internal/server/page.go`); `app/theme-boot.js` sets the theme and the look
  before the first paint and writes the slime engine's files under the Slimes
  look.
- `web/app/main.js` imports the Agents section (`v3/agents.js`) and starts
  `app/shell.js`. The other sections are `<script type="module">` lines after it
  in `index.html`.
- **Routing**: hash routes `#/<section-id>/<sub>`. `registerSection({id, title,
  icon, order, header, create(ctx)})` in `app/shell.js` adds a rail icon and a
  lazily created body; `create` returns `{show(sub, entered), hide()}`. `order`
  places the rail icon: Agents 0, Memory 20, Usage 30, System 40, Containers 50,
  PR previews 60, the slime catalogue 900. `ctx.app` gives `store`, `on`,
  `onStream`, `onTick`, `fetchJSON`, `action`, `token`, `Mascots`, `icons`,
  `navigate`, `emptyState`.
- **Stores**: `app/store.js` (`store.snapshot`, `store.state`, `store.events`,
  ...), `v3/work-store.js` (the work feed, section 5), `v3/data.js`
  (`GET /api/v3/pipeline`), and the browser-side `prefs` in `app/util.js`
  (`localStorage`, keys prefixed `agent-monitor.`).
- **Look**: all colours are tokens in `app/tokens.css`, one set per theme
  (`[data-theme="dark"|"light"]`, set by `theme-boot.js` and `appearance.js`);
  `cmd/agent-monitor/main_colors_test.go` fails on any colour literal outside
  the token blocks. Slime items and the logo's outfits come from a *theme pack*
  (`themes/default`, `themes/example`, or a folder), served at `/theme/`.
- The Agents section: `v3/agents.js` (routes), `v3/canvas.js` (the canvas of
  one box per running agent), `v3/agents-model.js` and `v3/layout.js` (what to
  draw and where), `v3/slime-skin.js` (each agent as its slime),
  `v3/agents-drawer.js` and `v3/docs*.js` (the documents of a task or agent).
- Memory, Usage and System are `v3/memory/`, `v3/usage/` and `v3/system/`;
  Containers and PR previews are `sections/`; the slime catalogue is
  `slimes/catalogue/`.

The page is also an installable phone app (`web/manifest.webmanifest`,
`web/icons/`, `app/mobile.css`, `app/pull-refresh.js`; see [MOBILE.md](MOBILE.md)).

## 4. How slimes are drawn and animated

The slime is drawn **as SVG by a small dependency-free script**, not by
images. Files:

| File | Holds |
| --- | --- |
| `web/slimes/engine/mascots.js`, `mascot-*.js` | The engine, global `Mascots`: the drawing and faces per mood (`mascot-art.js`), the theme pack (`mascot-pack.js`), a slime's SVG (`mascot-markup.js`), its own motion (`mascot-motion.js`), the pointer (`mascot-pointer.js`), a click and its jump (`mascot-click.js`, `mascot-jump.js`), a drink (`mascot-drink.js`) and the live elements (`mascots.js`: `Mascots.create`, `setMood`, `setItem`). |
| `web/slimes/engine/gl*.js` | Standing slimes painted on one canvas (global `MascotGL`); the drawing takes over when something happens to one. |
| `web/slimes/engine/mascots.css` | Mood switching and the motion (`m-breathe`, `m-hop`, `m-float`, `m-orbit`, `m-tear`, `m-z`, ...); `prefers-reduced-motion` switches it off. |
| `web/slimes/engine/pictures.js` | Items made of **pictures** (sprite sheets, theme-pack feature "pictures"): one nested `<svg>` clips a frame out of the sheet of the clip that plays and the script moves the sheet. Clips follow the slime's states, joined by poses; plays only while the page is visible and the picture on screen; reduced motion shows the first `sleep` frame. |
| `web/slimes/engine/outfits.js`, `outfit-*.js`, `outfits.css` | The logo's outfits for the night and the weather. |
| `themes/default/`, `themes/example/` (`theme.json`, `items/*.svg`, `logo/*.svg`, `theme.css`) | The **designs**: what a slime wears or holds (items), the logo and its outfits, and the pack's own animation CSS. Served read-only at `/theme/`; the engine fetches `/theme/` (an absolute path). |
| `themes/example/pics/*.png`, `internal/pics`, `cmd/themetool` | The picture side of theme packs: example sprite sheets, the Go checks of the sheets a pack names (signature, size, no animation, metadata stripped), and the pack tool that turns folders of frames into sheets. |
| `web/app/logo-outfits.js`, `logo.js`, `shell.js` | The logo slime and its mood (`computeLogoMood`), empty-state slimes (`emptyState`). |

Configuration chooses the look: a bot's `item` and `character` (`slime`),
`theme` (pack), `logo.outfits`. Moods follow the bot's status from the
snapshot. `docs/MASCOTS.md` documents the engine; `test/mascots/` compares
builds picture by picture.

## 5. The work feed

`internal/work` reads the agent system's state snapshot (the contract
"status JSON", schema 1) and serves it to the pages.

**Configuration** (section `work`; read at start, a change needs a restart):

```json
"work": {
  "command": ["asys", "status", "--json"],   // or "file": "~/state/status.json"
  "interval": 5,                              // seconds between readings (1-3600)
  "timeout": 10,                              // seconds a run of the command may take
  "answer_command": ["asys", "task", "answer", "{task}", "--option", "{option}", "--words", "{words}", "--as", "owner"]
}
```

- `command` and `file` are exclusive. The command is run with an argument
  list (never a shell) in a small environment (`PATH HOME LANG LC_ALL TMPDIR
  USER LOGNAME ASYS_HOME`). A file is looked at once a second and read again
  when its size or time changes, besides every `interval`.
- Without `command` and `file`: **demo mode** (source kind `demo`, e.g. no
  configuration file or `-example studio`) serves an invented snapshot built
  from `internal/work/demo_snapshot.json` (every section filled, times
  relative to now); a **live** setup with no `work` section serves
  `source: "off"` and an error that says what to set, never invented data.
- Only schema 1 is read; other schemas, invalid JSON and failed commands are
  errors, and **the last good snapshot is kept** and still served.
- Text values pass the redaction step (full 40-character commit hashes are
  left alone).

**`GET /api/work`** returns the snapshot's fields (`counts`, `needs_owner`,
`coordinators`, `workers`, `reviews`, `vault`, `usage`, `memory`, `schema`,
`generated_at`) at the top level, plus:

| Field | Meaning |
| --- | --- |
| `source` | `"demo"`, `"command"`, `"file"` or `"off"` |
| `answer_words` | `true` when the answer command has a `{words}` place (the default command has: `"--words", "{words}"`); when `false` the owner's words are dropped, so the page hides its words box |
| `interval_s` | seconds between readings |
| `fresh_s` | seconds since the last good reading; `null` before the first |
| `generated_age_s` | seconds since the snapshot's own `generated_at`; `null` if unknown |
| `error` | the last reading's error, `""` after a good one (the stale snapshot is still there) |

Before any good reading there is no `schema` key, only these fields. The page
should show a "stale" mark when `error` is set or `fresh_s` is well above
`interval_s`. **Readings happen only while a page asks** (an idle minute stops
the loop; see section 1): a request that finds the loop asleep, and the very
first request, wait up to 3 s for a fresh reading, so an old snapshot is never
returned as current after an idle spell. The page should poll every few
seconds (any request keeps the loop alive); `GET /api/health` (`{"ok":true,
"version":...}`) is a cheap probe that reads nothing.

**`POST /api/work/answer`** (token + Origin, like every action) takes
`{"task": "T-12", "question": "...", "option": "...", "words": "..."}`.
`question` says which of the task's questions is answered (the page always names
it); `option` and `words` are
both optional but not both empty: an answer is an option, the owner's own words,
or both (`option` at most 200 characters, `words` at most 2,000). Checks: `task`
matches `^T-[0-9]+$`; when given, `option` is one line and does not start with
`-`; `words` do not start with `-` and have no control characters except line
breaks and tabs; when an `option` or a `question` is given the task is judged
against the `needs_owner` of a snapshot read at most 5 s ago (the feed is read again first
when the last one is older or does not list it, one reading at a time, and for
remote requests one every 2 s at most; with no such reading the answer is
refused, HTTP 409). An
answer naming a `question` the task no longer asks is refused, by option or in
words alone ("T-12 no longer asks that question."). The
option must be one of the options of the question it answers (`question`, its
words; without it the task's first), a number or a yes or no
written there counting as the words the page shows (own words alone are not
checked against the options, and naming no question they are sent as they are).
With `answer_command` set and no work feed there
is no list: this computer's answers run the command as sent but for
`{question}`, which is left empty, and a remote request with an `option` is
refused (HTTP 403). Whatever the source, a `question` sent must be text of at
most 10 000 characters, with no control characters but line ends and tabs
(HTTP 400). Refusals (HTTP 400, `message`): "An answer needs
an option or your own words." (both empty after trimming) and "This setup cannot
pass your own words on, so choose an option." (words alone, but `answer_command`
has no `{words}`). Then `answer_command` runs with `{task}`, `{question}`,
`{option}`, `{words}` replaced, each value inside one argument. `{question}` is
the words of the question answered, as the feed shows them (secrets masked); an
answer that names none gives the task's first, and words that start with `-`
are refused (HTTP 400). A command without `{question}` cannot say which
question is answered, so the answer to a task with more than one is refused
(HTTP 409: "T-12 asks more than one question and the answer command cannot say
which one this answers, so it was not sent."); a task with one question is
answered as before. Without words `{words}` is
one empty argument (the tool sees `--words ""`). Without an option every
argument that holds `{option}` is left out, with the bare flag right before it
(`--option` in the default command, which then reads `asys task answer T-12
--words "..." --as owner`); the system stores such an answer as own words, with
no option. Answer (`words` only reach the tool when `answer_command` has
`{words}`, see `answer_words` above): `{ok, exit_code, message}`;
`message` is the first line the command wrote to stderr (a `REFUSED: ...`
line), else the first stdout line, redacted; `exit_code` is `-1` when the
command did not run or finish. HTTP 200 whenever the command ran (even when it
refused), 400 for an invalid answer, 403 without token/Origin, 409 while
another answer runs or when no feed is configured. In demo mode no command runs:
the question leaves `needs_owner` and the message starts with "Demo:". After an
answer the feed reads again at once.

## 6. Dev mode and tests

- `agent-monitor -web-dir <folder>` serves the web interface from that folder
  on disk, `Cache-Control: no-store`, no cached ETag or gzip copy: edit a file,
  reload, see it. Use the repository's `web/` folder. (Symlinks inside the
  folder are followed; it is a development flag.) Without it the embedded copy
  is served exactly as before.
- Live reload (only with `-web-dir`; `server.Options.LiveReload`,
  `internal/server/devreload.go`): `GET /api/dev/version` answers
  `{version, code, files, newest}`, where `version` is made from the number,
  the newest modification time and the total size of the files of the folder
  (hidden files left out) and `code` is the same without `*.css`. The answer is
  cached for 250 ms, so any number of open pages cost one walk of the folder
  per quarter second. The page gets `<script src="/dev/livereload.js"
  data-version data-code defer>` before `</head>` with the versions at the
  moment it was served (a change between serving and the first poll is not
  missed). `web/dev/livereload.js` polls every 500 ms while the page is visible
  (and at once when it becomes visible); if `code` changed it saves the scroll
  position of the window and of every scrolled panel in `sessionStorage` and
  reloads (the hash stays; the position is put back as soon as the panel exists
  again, for up to 4 s); if only `version` changed it swaps every same-origin
  stylesheet for a copy with `?_lr=<time>` and removes the old link when the
  new one has loaded. `web/dev/` is not in the `go:embed` list of `web/web.go`:
  the built program does not contain the script, has no such route and adds no
  tag to the page (tests: `internal/server/devreload_test.go`, browser check
  `test/browser/livereload.mjs`). A folder without `dev/livereload.js` gets the
  endpoint but no tag. The page's data (bots, work feed) is not affected: it
  already updates itself; the reload is for edits of the interface.
- Always run it for development as `agent-monitor -example studio -port 0
  -no-containers -web-dir web` with `HOME` pointing at an empty folder, so no
  real configuration is found and nothing real is shown.
- Tests: `go build ./... && go vet ./... && go test ./...` (standard library
  `testing`; tests that need a program write a fake one into `t.TempDir()`).
  `make check` adds gofmt, vet for three systems, `-race` and a privacy scan.
  `make browser-check` (Node 22+, Chrome) drives the real page; see
  `test/browser/README.md`. The work feed's tests: `internal/work/*_test.go`,
  `internal/server/nocache_test.go`, `internal/server/devreload_test.go`, `internal/config/work_test.go`,
  `cmd/agent-monitor/main_work_test.go`, and `-web-dir` tests in `main_test.go`.
