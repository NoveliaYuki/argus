# Argus

A private app that shows, live, what a team of AI bots is doing: who is
working, who is waiting for whom, what needs you, what died and why. It is a
small server on this computer (the command `agent-monitor`, Go standard
library only) with its web pages inside, and a Mac app that shows the same
pages in a window of its own. The server is made for teams of permanent bots
in the desktop app Orca (command-line tool `orca`) and comes with invented
demo data, so you can try it without one.

![Argus showing invented demo data: a coordinator, four leads and their jobs](docs/images/screenshot.png)

Dark or light, chosen in Settings (the gear at the bottom of the left
rail) or by the configuration's `ui.theme`:

![The same page in the light appearance](docs/images/screenshot-light.png)

The server listens on `127.0.0.1` only, sends no telemetry and opens no
outbound connection of its own except two optional ones: the weather mood
(off by default) and the author's GitHub picture (only when `prDrafts.author`
is set). It changes nothing it shows, apart from the container controls
(start, stop, restart, and the off-by-default "Add from repository" panel)
and the owner's actions: on the task board (only with `board.command`), on
the test queue (only with `suites.command`) and answers to the questions of
the work feed (with `work` set up). Each of those requests needs the per-run
token. Every piece of text passes through one redaction step before it
reaches the page or the log. The details are in
[docs/SECURITY.md](docs/SECURITY.md).

## Quick start

You need Go 1.24 or newer for the server; the Mac app also needs Go 1.27.3 or
newer, macOS 13 or newer and the Xcode command line tools. From a checkout:

```sh
make build                              # bin/agent-monitor
./bin/agent-monitor init                # finds Orca, writes a first config.json
./bin/agent-monitor service install     # macOS: starts at login, again after a crash
make install-app                        # macOS: builds Argus.app into ~/Applications
# macOS: the server's port for the app; replaces the app's settings.json
mkdir -p ~/Library/Application\ Support/Argus && echo '{"port": 7842}' >~/Library/Application\ Support/Argus/settings.json
```

The last line names the server's port to the app, which asks 7850 by itself
([docs/DESKTOP.md](docs/DESKTOP.md#how-it-connects-to-the-server)).
Then open Argus, or `http://127.0.0.1:7842/` in a browser. `./bin/agent-monitor`
alone runs the server in the terminal, with demo data while there is no
configuration file; `./bin/agent-monitor doctor` says what is missing and how
to fix it.

- The steps one by one: [docs/QUICKSTART.md](docs/QUICKSTART.md).
- Linux and Windows: [docs/PLATFORMS.md](docs/PLATFORMS.md).
- The Mac app, how it finds the server and how to remove it:
  [docs/DESKTOP.md](docs/DESKTOP.md). It is not signed with an Apple
  certificate and not notarised: if macOS refuses to open it the first time,
  open System Settings, Privacy & Security and choose Open Anyway.

## Documentation

| Document | What it covers |
| --- | --- |
| [Features](docs/FEATURES.md) | the Agents page, containers, PR previews, the Professional default look and optional themes |
| [Configure your team](docs/TEAM.md) | bots, parents, teams, projects, looks, a worked example |
| [The task board](docs/BOARD.md) | the board folder format, what the server reads of it, the owner's reorder, hold, move and reject |
| [Configuration](docs/CONFIGURATION.md) | every setting, defaults, reloading |
| [Make your own theme](docs/THEMES.md) | the optional local theme pack format: items, motions, custom mascot SVGs, logo outfits, a walk-through |
| [Mascots](docs/MASCOTS.md) | the optional mascot engine: creating a mascot, moods, motion, logo outfits, comparing two builds |
| [Data sources](docs/DATA-SOURCES.md) | the read-only `orca` commands and files, and the demo source |
| [Without browser pages](docs/NO-WEB.md) | `-no-web`: the server with only its data, as a program such as the Mac app needs it |
| [Security model](docs/SECURITY.md) | local only, hostile-browser safe, read-only, no secrets, and the tests that prove it |
| [Platforms](docs/PLATFORMS.md) | macOS LaunchAgent scripts, Linux systemd unit, Windows |
| [Building](docs/BUILDING.md) | build, quality gates, browser and acceptance checks |
| [Architecture](docs/ARCHITECTURE.md) | packages, data flow, browser API, adding a section |
| [Architecture notes](docs/v2/ARCH-NOTES.md) | where things are: data flow, routes, the web interface, the work feed (`/api/work`), the development mode |
| [Working on Argus](CONTRIBUTING.md) | ground rules and checks for changes |
| [Third-party notices](THIRD-PARTY-NOTICES.md) | what is included from others (the Go standard library; mermaid, KaTeX and gemoji, see [docs/THIRD-PARTY.md](docs/THIRD-PARTY.md)) |

## Build and test

```sh
make check           # gofmt, Prettier, go vet for darwin/linux/windows, go test -race with 90 % coverage (app/ too), privacy check
make build           # bin/agent-monitor
make browser-check   # headless browser checks, dark and light (Node 22+, Chrome); AREA=containers runs one area
make help            # every job, one line each
make check-times     # check and browser-check at 03:00, 12:00 and 22:30 local time
make acceptance      # idle CPU and no outbound connection of a running binary
```

## License

Copyright 2026 NoveliaYuki. Licensed under the GNU Affero General Public
License, version 3 or (at your option) any later version. See
[LICENSE](LICENSE).
