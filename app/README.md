# Argus

The pages in `web/`, in a window made with
[MyGo](https://github.com/egoist/mygo), pinned to one version in `go.mod`: a
Mac app and an Android app from one module. It is a Go module of its own
(`agentmonitor/app`, this folder), so the main module stays standard-library
only and free of cgo.

The app does not start the server. The Mac app asks one that already runs on
this computer (it may run with `-no-web`), on the port the first of these names:
`ARGUS_UPSTREAM_PORT`, `port` in the app's `settings.json`
([../docs/DESKTOP.md](../docs/DESKTOP.md)), the build (7850 for
`updates.github`, or the port of `updates.url` in `mygo.json`). While none
answers, the window shows "Not connected" and loads the page as soon as one
does. The Android app looks for it elsewhere
([Running on Android](#running-on-android)).

## How it is laid out

A MyGo project: `main.go`, `mygo.json` (name, identifier, icon, the
Info.plist keys and the `android` settings) and `resources/`. What `main.go`
wires is in the files beside it: `app.go` (the window), `updates.go` (newer
versions), `refuse.go`, and one file per system for what differs.
`app_darwin.go` (menus and closing), `connect_darwin.go` (what the page asks of
its window) and `hook_darwin.go`, which `hook_drive.go` replaces in the test
build, are the Mac's; `app_android.go`, `connect_android.go` and
`hook_android.go` are the phone's. What the phone's app does with its window is
in `phone.go`, without that ending, so that it is tested on any computer. In
`internal/page` the files that only choose a system's values end the same way;
what they choose between is in files without that ending, so the tests of both
run on any computer.

| Folder | What is in it |
| --- | --- |
| `internal/page` | the one handler behind the window: the embedded pages, `/api` and `/theme` passed on, event streams, downloads, the app's line in the window; `shell/` holds what the window adds to a page |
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

## Building the Mac app

Needs Go 1.27.3 or newer and the Xcode command line tools, on a Mac.

    app/scripts/bundle.sh               # build/argus.noindex/Argus.app
    VERSION=1.2.0 app/scripts/bundle.sh
    app/scripts/bundle.sh --port=7901   # another server port

The script runs `go tool mygo build`, which packages the app as `mygo.json`
says, with the icon `resources/AppIcon.icns`
(`packaging/macos/desktop/make-icon.sh` draws it anew from `web/favicon.svg`).
The script adds
the port (7850 for `updates.github`, or that of `updates.url` in `mygo.json`,
unless `--port` names another) and the version: that of the newest release in
`CHANGELOG.md` (`VERSION` replaces it). `finish.sh` adds the number of commits as the build
number and the commit for About (with "with uncommitted changes" after it
when the checkout has any), then signs the app again; `mygo build` runs it
too (`macos.signCommand`). The script takes the built app out of LaunchServices. The app is signed ad hoc
and not notarized. The script never starts it.

    app/scripts/bundle-check.sh         # check the built app's structure

## Building the Android app

Needs Go 1.27.3 or newer, a JDK 17 or newer and the Android SDK with its NDK
(Android Studio installs both), named by `ANDROID_HOME` and `JAVA_HOME` if they
are not where MyGo looks. `go tool mygo doctor` says what is missing. From the
repository's root:

    go -C app tool mygo build -platform android/arm64 -version 1.2.0

writes `argus-1.2.0.apk`, to install on a device, and `argus-1.2.0.aab`, for a
store, to `build/argus.noindex/android/`. The first build downloads Gradle and
its modules, so the computer must be online that once. The version code is made
from the version (1.2.0 is 10200). The app runs on Android 8 (API 26) or newer.

Without a keystore the build is signed with the debug key, which is enough to
install it on your own device. To sign with your own, name it in `mygo.json`
(`android.keystore`, `android.keyAlias`) and give its password in
`MYGO_ANDROID_KEYSTORE_PASSWORD`. Keep the keystore out of the repository.

A build made like this cannot be debugged, and the app switches the web
inspector off in every build. An Android system that is itself a debug build
(`userdebug`, as many emulator images are) turns the inspector on for every
app whatever the app says. Only `-debug` makes a debuggable APK.

The manifest also asks for `ACCESS_NETWORK_STATE`, `POST_NOTIFICATIONS` and
`FOREGROUND_SERVICE`, which Argus does not use: the pinned MyGo declares them
itself and has no supported way to leave them out.

## Running on Android

The app asks the server URL stored as `monitor` in `settings.json` inside its
user data folder, or the build's default (`http://127.0.0.1:7850`). It accepts:

- an `https://<host>[:<port>]` URL (for example over a private VPN mesh), or
- a loopback or emulator address (`http://127.0.0.1:<port>`,
  `http://localhost:<port>`, `http://[::1]:<port>` or `http://10.0.2.2:<port>`).

Plain `http://` to any other host, credentials, paths, query strings and
fragments are refused. Change the URL live from Settings (**Monitor server**) or
from the "Not connected" screen; active event streams reconnect immediately.

With a cable or an emulator, `adb` brings the computer's server to the device:

    adb reverse tcp:7842 tcp:7842

Use the server's port on both sides: the server answers only to its own. A
build can also set its default URL:

    MYGO_LDFLAGS="-X main.defaultAddress=http://127.0.0.1:7842" \
      go -C app tool mygo build -platform android/arm64 -version 1.2.0

The forwarding ends when the cable is taken out or `adb` restarts; run the
command again.

## Releases

The app updates itself with MyGo's native GitHub Releases updater configured
in `app/mygo.json` (`updates.github`: `NoveliaYuki/argus`). Every Mac checks
the latest signed release on GitHub at startup, every hour, and when the pages
reach the monitor again. A newer version is offered in one popup, "Argus 0.2.0
is ready", with **Update** and **Later**; "Check for Updates…" in the Argus
menu looks at once. Background checks stay quiet when offline or before the
first release exists; manual checks show a one-line notice. An update that was
begun and did not come about is said once at the next start.

`app/mygo.json` (`updates`) holds the Ed25519 public key updates are verified
against and the GitHub repository (`NoveliaYuki/argus`). The private half,
`mygo-update.key` of `mygo keygen`, stays in a password manager: without it the
installed app accepts no further update. Test builds (`drive` tag) inject an
offline local `UpdateSource` (`page.Releases`) and never contact GitHub.

A release is made only from a commit that `make check` passed on. A run that
ends green on a clean checkout records its commit in the repository's common
git folder, `argus-checked/`, which every worktree sees; the newest 20 are
kept.

To build a signed release (tar.gz, dmg, `update-darwin-arm64.json`,
`install.sh`, `SHA256SUMS`) and optionally publish it to GitHub Releases:

    MYGO_UPDATER_PRIVATE_KEY="$(cat ~/.config/argus-keys/mygo-update.key)" app/scripts/release.sh 0.2.0
    MYGO_UPDATER_PRIVATE_KEY="$(cat ~/.config/argus-keys/mygo-update.key)" app/scripts/release.sh 0.2.0 --publish

Options:

- `--dry-run` builds and signs only (writes nothing, makes no tag, never uploads).
- `--local-dir <dir>` or `--out <dir>` writes artifacts to that folder instead of
  `ARGUS_RELEASES` or `build/argus.noindex/releases/<version>` (manifest last).
- `--port=<port>` overrides the default server port (`7850` for `updates.github`).
- `--skip-dmg` skips building the `.dmg` installer image.
- `--publish` uploads the artifacts and changelog notes to GitHub release `v<version>`
  using `gh release create`.
- `--by-hand` builds `build/argus.noindex/Argus.app` for manual first install and
  tags `v<version>` without requiring `MYGO_UPDATER_PRIVATE_KEY`.

The version must be newer than the last `v…` tag and have its section in
`CHANGELOG.md`.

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

The tests cover what both systems do. The files that end in `_android.go` are
only compiled for Android, so vet them with the NDK's compiler after a change:

    GOOS=android GOARCH=arm64 CGO_ENABLED=1 \
      CC="$ANDROID_HOME/ndk/<version>/toolchains/llvm/prebuilt/<host>/bin/aarch64-linux-android26-clang" \
      go -C app vet . ./internal/...

`app/scripts/bundle.sh --test` builds an app that runs a scenario file in a
window nobody sees (`drive/`, see `drive/scenarios/README.md`). It uses
private web view calls. Its code is behind the `drive` build tag, and a test
checks that the normal build holds none of it.

## How the Mac app behaves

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

## How the Android app behaves

The same pages, the same handler and the same rules for links, navigation and
requests that change something. What differs:

- The page's origin is `https://mygo.localhost`, as the Android web view loads
  no scheme of an app's own.
- There are no menus, no title bar and no window to place. The system's bars
  take the colour of the page's top bar in light and dark (`shell/bars.js`, which
  calls `Bars.Paint`), and the page stays clear of them and of the keyboard. The
  theme is kept for the next start.
- The system's back button closes what lies over the page first (the rail, a
  dialog; `web/app/back.js`), then goes to the page before, and on the first
  page sends the app to the background.
- The web view hands the page a small piece of an event stream only once more
  follows, so 4 KiB of comment follow each event.
- It also never tells the app that the page closed a stream. The page names each
  stream it opens and says which it closed (`shell/streams.js`, `Streams.Close`).
  Each page's name is when it began, and it says it as it loads
  (`Streams.Page`). The app then ends the streams of the page before; a late
  word or request of an older page changes nothing, in whatever order it
  arrives. All of them end when the page is lost.
- If Android ends the page's process, the app opens a new window.
- A download is saved through the system's "save as" (`page/download_android.go`):
  the app fetches the whole file first, so a failed download leaves nothing.
  Cancelling says nothing.

## Requests that change something

WebKit sends the app neither `Origin` nor fetch metadata. Android's web view
sends `Origin` with some requests and no fetch metadata. The app therefore:

- refuses a request for `/api` or `/theme` whose host is not `localhost`, which
  both web views name, or that names a site or referrer, or an origin, other
  than the page's own (`mygo://localhost` on the Mac, `https://mygo.localhost`
  on Android);
- gives the server its own origin only for a POST, PUT, PATCH or DELETE that
  carries the page's session token header. Only a script of the same origin
  can add that header.

The server's own checks are unchanged, and it checks the token's value.
