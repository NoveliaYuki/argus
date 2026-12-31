# Changelog

What changed in Argus, newest first, in the form of
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.1.10] - 2026-12-31

### Added

- Memory 3D map note connections drawn by strength: replaced notes as solid
  lines with an arrow from the older note to its replacement, mentions as
  thinner lines, and notes of one task as dashed lines shown on hover or
  selection only. Notes of one topic stay in the reader's related list and get
  no line.
- Instant hover preview: pointing at a note lights it and its connected notes
  and dims the others, with no click.
- A **Links** toggle (`Off` / `Chains` / `Strong`) for the lines drawn at rest,
  `Chains` by default and kept between visits. On windows narrower than 1024px it
  stands among the buttons over the map.

## [0.1.9] - 2026-12-31

### Added

- Read-only **Expenses** tab (`#/expenses`) with a live dual-axis SVG chart
  (stacked period spend bars + smooth cumulative line), USD default with EUR
  toggle persisted in preferences, time-range switching (`14d|30d|90d|YTD|All`),
  four summary KPI cards, dynamic org/kind/agent filter chips, free-text search,
  sortable ledger table, and a resizable read-only detail drawer rendering
  Reason and What was done as safe Markdown alongside locked FX rate metadata.
- Standalone `expenses` CLI ledger writer managing organizations, custom kinds,
  and entries with locked daily cached ECB/Frankfurter FX rates, offline
  fallback, and manual override, watched live via SSE.
- Android app build from the shared `app/` module and embedded web pages, with
  system bar tinting, back-button handling, save-as downloads, and explicit
  event-stream closing.
- Configurable monitor server URL on Android: accepts `https://<host>[:<port>]`
  or loopback/emulator `http://` addresses, editable live from Settings
  (**Monitor server**) or the "Not connected" screen with immediate stream
  reconnection.

## [0.1.8] - 2026-12-31

### Changed

- Switched production auto-updates to MyGo's native GitHub Releases updater
  (`NoveliaYuki/argus`) with Ed25519 signature verification so every Mac uses
  the same signed one-click update mechanism, while test builds stay offline.
- Updated `app/scripts/release.sh` to build signed `darwin-arm64` release
  artifacts (`.tar.gz`, `.dmg`, `update-darwin-arm64.json`, `install.sh`,
  `SHA256SUMS`) with optional `--local-dir`/`--out`, `--port`, `--skip-dmg`,
  and `--publish`.

## [0.1.7] - 2026-12-31

### Added

- Bot "Needs you" questions in task panels and the Agents drawer render safe
  Markdown (fenced code blocks, inline code, lists, bold, links) with a
  one-click Copy button on fenced code blocks; compact card previews strip
  Markdown to plain single-line text.

## [0.1.6] - 2026-12-30

### Fixed

- Memory author marks update live across the 3D map, Filters, Table, and open
  panels when `authorMarks` changes in `config.json` without restarting.

## [0.1.5] - 2026-12-30

### Added

- PR previews can browse configured projects, repositories, worktrees, and
  branches directly even when no draft files exist.
- Optional `authorMarks` config to pin per-author shapes and colour tones
  (including `pink` and `cyan`) on the Memory 3D map, chips, lists, table,
  and reading panels, working with `authorAliases` and avoiding collisions
  for unpinned authors.

### Changed

- Built-in slime designs are removed; Argus defaults to Professional and
  shows the Slimes look only when a local theme pack supplies slimes.

## [0.1.4] - 2026-12-30

### Fixed

- Memory author marks keep their previous colours and shapes when an author is
  renamed via `authorAliases`.

## [0.1.3] - 2026-12-30

### Changed

- The Agents diagram keeps the full card layout at every zoom level — nothing
  hides when zooming out and nothing extra appears when zooming in — with
  larger cards, sharper text, and full multi-line task titles in the
  Professional look.
- Display names across the interface now use dynamic top-lane and coordinator naming.
- Memory's Newest and pile lists wrap long titles onto two lines.
- Job and task pages show already-known details right away while fuller reads
  load, and cancel in-flight reads when you leave the page.
- Updated the desktop app runtime (MyGo) to `v1.0.0-beta.19`.

### Fixed

- Resting slimes and small empty-state slimes stay light on CPU when idle, and
  card spinners stay crisp even at 30 % zoom.
- Full-screen view on Agents and Memory handles wheel, pinch, and Escape
  cleanly and releases its listeners on exit.
- Usage cards pack without blank gaps, and System failure causes end cleanly on
  whole words.
- Coordinator names in Slimes line up at one height, and hover cards wait for a
  slime's jump to finish.
- Fading Memory dates and chosen titles no longer overlap or jump while turning
  and zooming near the map.
- The install script cleans up background processes and interrupted installs.

## [0.1.2] - 2026-12-29

### Changed

- With a note chosen in the Memory map, a linked note's title stands right
  beside its own note or is left out; the list on the right has them all.
- A crowd of notes in the Memory map says how many more authors it has.
- A fast zoom among many cards stays sharper.

### Fixed

- The Memory map no longer runs out at the sides of a small window, and no
  longer jumps while a panel beside it is made narrower.

## [0.1.1] - 2026-12-29

### Changed

- The Memory map centres itself on the notes it holds, however many days they
  span. Where it has room, it turns around one fixed point.
- The row and column names of the Memory map stand beside their own rows and no
  longer jump while it turns. In a few turned views a name still covers a note.
- The menus of long lists in Containers are shown whole.

### Fixed

- The first move, drag or zoom among 200 cards no longer freezes for a moment.
- The number on the left and the cards count the same waiting questions, and an
  answer always goes to the question it was written for.
- A build that has to wait changes no file of the stack that is running.
- Settings says when the slimes could not be loaded, and tries again.

## [0.1.0] - 2026-12-28

### Added

- Argus as a Mac app: your bots, their work and their reports in one window.
- When a new version is ready, Argus says what changed. Press Update to get
  it, or Later to be asked again.
- "Check for Updates…" in the Argus menu.

### Changed

- The badge on the left says on every page that something waits for you.
- Long titles in Memory's table take a second line.
- Usage says when it could not read something.
- Adding a repository in Containers no longer covers the list.
- A fast zoom into many slimes stays sharp.
- The Professional look loads nothing of the slimes.

### Fixed

- A link inside an added repository can no longer lead a file out of its
  folder.
