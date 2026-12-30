# Argus

The desktop app: the pages in `web/`, in a Mac window made with
[MyGo](https://github.com/egoist/mygo), pinned to one version in `go.mod`. It
is a Go module of its own (`agentmonitor/app`, this folder), so the main
module stays standard-library only and free of cgo.

The app does not start the server. It asks one that already runs on this
computer (it may run with `-no-web`), on the port the first of these names:
`ARGUS_UPSTREAM_PORT`, `port` in the app's `settings.json`
([../docs/DESKTOP.md](../docs/DESKTOP.md)), the build (the port of
`updates.url` in `mygo.json`, 7850). While none answers, the window shows
"Not connected" and loads the page as soon as one does.

## How it is laid out

A MyGo project: `main.go`, `mygo.json` (name, identifier, icon and the
Info.plist keys) and `resources/`. What `main.go` wires is in the files beside
it: `app.go` (the window), `wiring.go` (menus and closing), `connect.go` (what
the page asks of its window), `updates.go` (newer versions), `refuse.go`, and `hook.go`, which `hook_drive.go`
replaces in the test build.

| Folder | What is in it |
| --- | --- |
| `internal/page` | the one handler behind the window: the embedded pages, `/api` and `/theme` passed on, downloads, the app's line in the window; `shell/` holds what the window adds to a page |
| `internal/window` | the window's options, its memory and filling a screen |
| `internal/navigation` | the rule that keeps the window on its page |
| `internal/menu` | the menus and what their items tell the page |
| `internal/updating` | when to look for a newer version and what the popup says |
| `internal/comeback` | closing, coming back, and keeping the window's place |
| `internal/guard` | a test that the module reaches only this computer |
| `internal/ownhome`, `internal/openfiles` | checks of the test build |
| `drive/` | the test build's driver and its scenarios |
| `scripts/` | `bundle.sh`, `finish.sh`, `release.sh`, `update-port.sh`, `bundle-check.sh`, `scenarios.sh` |

The pages and the server's shared code come from the main module, which this
one reaches with a `replace` directive. Nothing in the main module imports the
app.

## Building

Needs Go 1.27.3 or newer and the Xcode command line tools, on a Mac.

    app/scripts/bundle.sh               # build/argus.noindex/Argus.app
    VERSION=1.2.0 app/scripts/bundle.sh
    app/scripts/bundle.sh --port=7901   # another server port

The script runs `go tool mygo build`, which packages the app as `mygo.json`
says, with the icon `resources/AppIcon.icns`
(`packaging/macos/desktop/make-icon.sh` draws it anew from `web/favicon.svg`).
The script adds
the port (that of `updates.url` in `mygo.json`, as a release has it, unless
`--port` names another) and the version: that of the newest release in
`CHANGELOG.md` (`VERSION` replaces it). `finish.sh` adds the number of commits as the build
number and the commit for About (with "with uncommitted changes" after it
when the checkout has any), then signs the app again; `mygo build` runs it
too (`macos.signCommand`). The script takes the built app out of LaunchServices. The app is signed ad hoc
and not notarized. The script never starts it.

    app/scripts/bundle-check.sh         # check the built app's structure

## Releases

The app updates itself with MyGo's updater. It asks the monitor on this Mac
(`GET /updates/…`, from the folder the configuration names in `updates.dir`)
at its start, every hour and when the pages reach the monitor again. A newer
version is offered in one popup, "Argus 0.2.0 is ready", with **Update** and
**Later**; "Check for Updates…" in the Argus menu looks at once. While the
monitor has no manifest yet (204), as before the first release, there is
nothing newer, and a version already offered stays offered. A monitor that
cannot serve releases (404: no `updates.dir`, a folder it cannot read) is a
check that did not happen. An update that was begun and did not come about is
said once at the next start.

`app/mygo.json` (`updates`) holds the public key the updates are checked with
and the address the app asks. Its port is the one every release is built for.
`mygo build` takes only an HTTPS address; the app asks the monitor over the
loopback instead, and MyGo checks each file against the key. The private half,
`mygo-update.key` of `mygo keygen`, stays in a password manager: without it the
installed app accepts no further update.

A release is made only from a commit that `make check` passed on. A run that
ends green on a clean checkout records its commit in the repository's common
git folder, `argus-checked/`, which every worktree sees; the newest 20 are
kept.

Once, the version installed by hand:

1. `mkdir -p ~/argus-releases`, add `"updates": { "dir": "~/argus-releases" }`
   to the monitor's configuration and restart the monitor. Until the folder is
   there, the app says that it could not check.
2. On main's tip, after `make check`:

       app/scripts/release.sh 0.1.0 --by-hand

   builds `build/argus.noindex/Argus.app` and tags `v0.1.0`. Put that app in
   place by hand. An app built without the key cannot update itself.

Each later release: add its section to `CHANGELOG.md`, commit, run
`make check`, and on main's tip

    MYGO_UPDATER_PRIVATE_KEY="$(cat ~/.config/argus-keys/mygo-update.key)" app/scripts/release.sh 0.2.0

(`--dry-run` builds and signs only). The version must be newer than the last
`v…` tag. The script writes the archive and then the manifest into
`~/argus-releases` (`ARGUS_RELEASES` names another folder) and
tags `v0.2.0`. Nothing is uploaded. `mygo build` makes no delta updates for a
feed it cannot read over HTTPS, so an update copies the whole app from this
Mac.

## Developing

In this folder:

    go tool mygo dev -browser=false

builds a development app, "Argus Dev", with an identifier of its own, opens
its window and rebuilds it as the Go code changes. The pages are built into
the app, so after a change under `web/` type `r` and Enter. It shares the
installed app's `settings.json` and `window.json`; without a port there or in
the environment it asks 7842, not being built by `bundle.sh`. Without `-browser=false`, MyGo also serves the app to web browsers on a port.

## Testing

    make check          # in this folder: vet, build, tests; on a Mac the scenarios too
    make vet            # only go vet and the build
    make cover          # only the tests and their coverage
    make scenarios      # only the window scenarios (Mac)

`make check` runs `go tool mygo vet`, `go vet`, `go build` for both processors
of a Mac, `go vet -tags drive` and `go test`; the repository's `make check`
runs all of these but the drive tests and the scenarios. The
tests run on MyGo's fake desktop (`apptest`), with no window on the screen.
They run the scripts of `shell/` with Node 22 or newer, and skip that one test
when there is no Node. `make check` fails when the tests run less than 90 % of
the module's statements; the code behind the `drive` tag is not counted.

`app/scripts/bundle.sh --test` builds an app that runs a scenario file in a
window nobody sees (`drive/`, see `drive/scenarios/README.md`). It uses
private web view calls. Its code is behind the `drive` build tag, and a test
checks that the normal build holds none of it.

## How it behaves

- The window loads `mygo://localhost/`, MyGo's own scheme. One handler
  (`internal/page`) serves the embedded pages and passes `/api` and `/theme`
  to the server on 127.0.0.1. Nothing listens on a port.
- The configuration's `ui.theme` is read from the server and put on the page
  before it is served, so the first paint has the right colours. Before the
  page arrives the window shows the colour of the theme it saw last, or
  follows the system before it has seen one. Starting waits for no server.
- The window's size and place, and that theme, are kept in
  `~/Library/Application Support/Argus/window.json`, when the window closes
  and each time it has come to rest after a move or a resize. A file that
  cannot be read or written is logged once and the app goes on. A window whose
  title bar is on no screen is moved back onto one. The minimum size is
  1100x720.
- The title bar is hidden. The page's top bar drags the window: `app.css` of
  the pages marks the bar and its controls with MyGo's `--app-region`, and
  `shell/window.css` leaves the window buttons the room MyGo says they take.
- A double-click on an empty part of the bar fills the usable area of the
  screen the window is on, and the next one puts the window back, whatever
  the system's title bar setting says (`shell/fill.js`, which calls
  `Filling.Toggle`; `window/fill.go`; MyGo's own double-click action never sees
  the second press). A filled window that was moved or resized is filled
  again. What is remembered between starts is the window as it was before
  filling. A double-click on a control is the control's.
- The system hands the web view the keyboard as Tab would, which focuses the
  skip link. A focus on that link that no Tab brought is given back, and the
  next Tab goes to it; every other focus stays (`shell/keys.js`).
- A person's click on a link to an `http` or `https` address opens it in the
  default browser. A link of any other kind that leaves the page does nothing.
- The window stays on the app's own page: every other navigation of the page
  is refused, whether a click, a script or a dropped file started it, and no
  second window opens (`internal/navigation`). Frames and forms are held by
  the page's content policy. If the rule cannot be put on the page there is no
  window: the app says so and ends (`refuse.go`).
- A download (the container log) is fetched by the app and written to the
  Downloads folder. A name that is taken gets a number; nothing is replaced or
  opened (`page/download.go`; `shell/download.js` asks for it, as MyGo's web
  view saves nothing of the app's own scheme). A file has its name only once it
  is whole: until then it is a hidden `.argus-*.part` beside it. Quitting
  gives the download up and removes that; a killed app leaves it. In a folder
  without hard links an empty file holds the name while the whole one is
  renamed over it; an app killed in that moment leaves the empty file too.
- A saved or failed download and a link that could not be opened show one
  short line in the window (`page/notice.go`, `shell/notice.js`).
- Closing the window (the red button, Command-W) hides it and the app keeps
  running; a click on the Dock icon brings it back, Quit ends it
  (`internal/comeback`). A full screen window is hidden with the app. A second
  start shows the running app's window and ends. A menu item that acts on the
  page also shows the window before it acts. The page of a hidden window stops
  its animations and clocks, and WebKit slows its timers down.
- The menus have the standard App, File, Edit, View and Window items, with
  Settings…, Back, Refresh and zoom (`internal/menu`). About shows the
  version.
- A port setting that cannot be used leaves the window on a page that says so.
- MyGo writes a Go panic to `~/Library/Logs/Argus/crash.log`.

## Events from the menus

The menus do not change the page themselves. Each sends a MyGo event
(`internal/menu`), which `shell/menu.js` hands on as an event on `window`, which
the page listens to with `addEventListener`.

| Event | Menu item | Key |
| --- | --- | --- |
| `argus:preferences` | Argus > Settings… | Command-, |
| `argus:refresh` | View > Refresh | Command-R |
| `argus:back` | View > Back | Command-[ |

## Requests that change something

WebKit sends the app neither `Origin` nor fetch metadata. The app therefore:

- refuses a request for `/api` or `/theme` whose host is not `localhost`, or
  that names another origin, site or referrer;
- gives the server its own origin only for a POST, PUT, PATCH or DELETE that
  carries the page's session token header. Only a script of the same origin
  can add that header.

The server's own checks are unchanged, and it checks the token's value.
