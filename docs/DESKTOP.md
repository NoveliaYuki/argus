# Argus, the Mac app

Argus is the monitor's web interface in a Mac window of its own, with its
own Dock icon. It is for macOS 13 or newer. It is one program inside
`Argus.app`: the pages are built into it, and the data comes from a monitor
server that already runs on this computer.

The app does not start a server, stop one or read the monitor's data itself.
Set the server up first, for example with `packaging/macos/install.sh` or
`agent-monitor service install` ([PLATFORMS.md](PLATFORMS.md)).

## Install

Argus is a private app. Build it from a checkout, with Go 1.27.3 or newer and the Xcode command line
tools (`xcode-select --install`):

    make install-app

The first build downloads Go modules, so the Mac must be online that once.
The app is built for the Mac you build on, signed ad hoc and copied to
`~/Applications/Argus.app`. Nothing is started.

- `make install-app APP_DIR=/some/folder` installs there instead; the app is
  then not added to Launchpad or Spotlight.
- The app's version is that of the newest release in `CHANGELOG.md` (without
  one, the date of the commit built, as year.month.day), its build number the
  number of commits, and About names the commit. A build of a checkout with
  uncommitted changes says so after the commit. `VERSION=1.2.3` replaces the
  version.
- The app updates itself from signed GitHub Releases (`NoveliaYuki/argus`):
  when a newer version is published, a popup offers **Update** or **Later**,
  and "Check for Updates…" in the Argus menu looks at once.
  [../app/README.md](../app/README.md#releases) says how a release is built
  and published. Without releases, pull, quit the app (Command-Q) and run the
  command again.
- To remove it, delete the app and `~/Library/Application Support/Argus`.

The app keeps its window place (`window.json`) and its settings (`settings.json`) in `~/Library/Application Support/Argus`.

## How it connects to the server

The app asks `http://127.0.0.1:<port>` and nothing else. It passes the page's
requests for `/api` and `/theme` there; it listens on no port itself. The
server may run with `-no-web`, as the app brings its own pages.

While no monitor answers, the window says "Not connected" and loads the page
as soon as one does. Starting waits for no server: until the page is there the
window has the colour of the theme it saw last.

The port is the first of these that is set:

1. the environment variable `ARGUS_UPSTREAM_PORT`;
2. `port` in `~/Library/Application Support/Argus/settings.json`, for
   example `{"port": 7901}`;
3. the port the app was built with: 7850 for `updates.github` (or the port of
   `updates.url` in `app/mygo.json`), which `make install-app` and every
   release use, unless `app/scripts/bundle.sh` or `release.sh` was given
   `--port=<number>`.

A monitor on its own default, 7842, is therefore not found by itself: name
that port in `settings.json`. Updates come from the same port.

An app opened from Finder, the Dock or Spotlight does not see the variables of
your shell, so use `settings.json` for an installed app. The app reads the
port when it starts. It does not read the server's `config.json`: if you
changed the server's port there, name it here too. With a value that is not a
port, or a `settings.json` that cannot be read, the window opens and says that
the port setting cannot be used.

## The window

- The top bar is the title bar: drag an empty part of it to move the window.
- A double-click on an empty part of it fills the screen the window is on,
  below the menu bar and beside the Dock, and the next one puts the window
  back. This does not follow the title bar setting of System Settings.
- The size and place are remembered between starts, as they were before
  filling. If their file cannot be read or written the app still runs, and
  says so once in its log.
- Closing the window hides it and the app keeps running: click the Dock icon
  to bring it back, or press Command-Q to quit. The server keeps running
  either way.
- Links to web pages open in your browser.
- A downloaded container log is saved to your Downloads folder. It replaces no
  file and nothing opens it.
- A short line in the window says when a file was saved or could not be, and
  when a link could not be opened.

The menus hold Settings (Command-,), Refresh (Command-R) and Back
(Command-[).

## Permissions

The app talks to `127.0.0.1` only and reads nothing of yours but its own
settings, so it needs no permission, except that macOS may ask about the
Downloads folder when a log is saved there. The server is what reads your folders:
give a permission macOS asks for to the server program, not to the app.

## The first time you open it

The app is not signed with an Apple developer certificate and is not
notarised. If macOS refuses to open it, either open System Settings, Privacy &
Security, and choose Open Anyway, or run this with the path of your copy:

    xattr -dr com.apple.quarantine "$HOME/Applications/Argus.app"

## Android

The same module builds an Android app, with the same pages. It needs a JDK 17
or newer and the Android SDK with its NDK. From the repository's root:

    go -C app tool mygo build -platform android/arm64 -version 1.2.0

It connects to a configurable monitor server URL (`https://<host>[:<port>]`,
for example over Tailscale, or a loopback/emulator `http://` address via
`adb reverse`), editable live from Settings (**Monitor server**) or the "Not
connected" screen. How to build, sign and connect it is in
[../app/README.md](../app/README.md#building-the-android-app).

## Building it

See [../app/README.md](../app/README.md) for the code and
`make -C app help` for the targets (`check`, `scenarios`, `bundle`,
`bundle-check`, `clean`). The licences of the libraries in the app are in
[../app/NOTICES.md](../app/NOTICES.md).
