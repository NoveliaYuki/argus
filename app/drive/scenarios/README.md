# Scenarios

The test build (`../../scripts/bundle.sh --test`) runs one scenario file and quits. Its
window is never seen: no Dock icon, no focus, and it stays outside every screen.
`place` orders it in there, behind every other window and fully clear, so the
page is visible to itself and animations and streams run as they would in front
of someone. While a display comes or goes it is ordered out, as macOS then brings
windows back to a screen. A run ends at once should the window have a screen. It zooms and
minimises only between `zoomguard off` and `zoomguard on`, where a scenario
shows that neither is asked for, and a drag asked of it is only counted.
A page cannot take an element full screen (it would get a window on a real
screen): the web view refuses it, and the run says so at its start.
Pictures come from the web view itself.

    ARGUS_SCENARIO=<file>    the scenario to run
    ARGUS_OUT=<folder>       where pictures and samples go
    ARGUS_UPSTREAM_PORT=<n>  the server to read from

Without a server of its own a run only reads: the app refuses every change
before it leaves. To try changes and restarts, let the run start a server:

    ARGUS_OWN_SERVER=<server program>
    ARGUS_OWN_ARGS=<its arguments, for example -config scratch.json>
    ARGUS_OWN_HOME=<an empty folder, used as its home>

`ARGUS_WINDOW_FILE=<file>` keeps the window's size and place in that file;
without it a run remembers nothing. `ARGUS_DOWNLOADS=<folder>` stands in for
Downloads; without it a run saves nothing. No real screen is filled and no
browser is opened. With `ARGUS_INSTANCE=<name>` a second start of the run's
app is caught as the installed app catches one. A run in which an expectation fails ends with status 1.

`ARGUS_COMPARE_PID=<pid>` measures one more process alongside (read only).

The test build starts only with a home of its own: set `HOME` and
`CFFIXED_USER_HOME` to the same folder, one of the run's own: not your home
and no folder above it. The `files` command looks at what
the app and the processes it uses hold open at that moment (not at files written
and closed before). It fails when the web view's content process is not among
them, when nothing is open in the run's home, or when a file of your home is.
It also fails when the folder that holds the run's home is your home or holds
it, as no file could then be told from the run's.

A run ends after 285 s whatever happens. After a run, unregister the app:

    /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -u <app>

`make -C app scenarios` (`../../scripts/scenarios.sh`, part of
`make -C app check` on a Mac) builds the test app and a server and runs
`shell.txt`, `shell-again.txt`, `bad-port.txt` and, once with each built-in
theme, `clicks.txt` this way. The idle readings take minutes and run only when
named: `../../scripts/scenarios.sh idle-slimes idle-still`.

## Commands, one per line

| Command | Does |
|---|---|
| `place` | orders the window in outside every screen, so that the page draws |
| `hide`, `unhide` | hides the web view, so the page is hidden; and back |
| `report` | says where the window is and that nothing took focus |
| `key on\|off` | the window says it is in front, or stops saying so; nothing takes focus |
| `keyview`, `focusweb` | the web view gets the keyboard through the key view loop, or by name |
| `type tab\|backtab\|enter\|esc\|down\|cmd-comma` | one key, sent to the web view (a command's key is offered to the menus too) |
| `responder [class]` | the class of the window's first responder; fails unless it is the one named |
| `say <words>` | prints a line |
| `hidden` | fails when the window is ordered in |
| `shown` | fails unless the window is ordered in within 5 s (`unseen` says where) |
| `asked <n>` | the app has asked n times for its window to be shown; a placed one is then ordered in again, unseen |
| `resize <w> <h>` | gives the window that size where it is |
| `close` | what the red button does |
| `again` | starts the app a second time; that start must end by itself |
| `dock` | what a click on the Dock icon tells the app |
| `files` | fails when a file of the person's home is held open, or nothing can be told |
| `sleep <seconds>` | waits |
| `wait <seconds> <expression>` | waits until the expression is true in the page |
| `js <body>`, `jsfile <file>` | runs script in the page and prints what it returns |
| `layers` | the layers the web view has put on the screen, as `window.__layers`: what the screen gets, where a `shot` is drawn afresh and always sharp |
| `density <1\|2\|0>` | the pixels a point of the screen the page draws for, 0 for the screen's own |
| `click <selector>`, `press <file>` | a mouse press at an element, or at the point a script returns |
| `dblclick <selector>`, `dblpress <file>`, `dblat <x> <y>` | the same as a double-click |
| `menu <title>` | does what choosing that menu item does; needs `place` first |
| `publish <name>` | copies the releases of `ARGUS_RELEASES/<name>` into `ARGUS_FEED`, the manifest last |
| `unpublish` | takes the manifests out of `ARGUS_FEED`: nothing released |
| `load <address>` | a navigation the page did not start |
| `opened` | the addresses handed to the stand-in for the browser |
| `shot <name>` | a picture of the page |
| `pids`, `sockets` | the app's processes and their connections |
| `windows self`, `windows other` | whether a window is on screen and covered |
| `measure <label> <seconds> [counting]` | CPU and memory; with `counting`, frames during the reading |
| `sample <seconds>` | where the web view's processes spend their time |
| `server stop`, `server start` | the run's own server |
| `expect <seconds> <expression>` | fails the run unless the expression becomes true |
| `expectopened <JSON list>` | the browser was handed exactly these |
| `expectkey <modifiers> <key> <title>` | the menu item's key, as `cmd r Refresh` |
| `bounds keep <name>`, `bounds is <name>`, `bounds size <w> <h>` | the window's size and place |
| `bounds filed` | the window's remembered place is where the window is now |
| `drags <n>` | the app asked for a drag of the window n times since the last `drags` |
| `zooms <n>` | it asked for a zoom or minimise n times since the last `zooms` |
| `zoomguard off\|on` | lets such a request act (the window then has a screen and the run ends); it is on at first |
| `saved <name\|name>` | the files in the stand-in for Downloads |
| `unseen` | the window is outside every screen and nothing took focus |
| `play` | does the steps of `window.__play`, an async generator the scenario installed: each `{press: [x, y]}` is a click sent to the web view, with `shot`, `say`, `ok` and `fail` |
| `quit` | ends the run |
| `quitdownloading <name\|name>` | ends the run while a download is being written; the stand-in for Downloads then holds only these files |

A step of `play` may also be a gesture, sent one event each 16 ms while the
step returns at once: `{move: [x1, y1, x2, y2, n]}`, `{drag: [the same]}`,
`{wheel: [x, y, dx, dy, n]}` (pixels per event), `{pinch: [x, y, each, n]}`
(magnification per event), `{flick: [x, y, dx, dy, n]}` (two fingers that flick,
with their phases and the run-out); and `{menu: title}`, the menu command. `{double: [x, y]}`
is a double-click, `{layers: true}`, `{density: n}` and `{resize: [w, h]}` are those commands and `{row: text}` prints a line with the load average. For a move
the window says for 2 s that it is key, or the page would take no hover; for a
drag the left button reads as held.

## Files

A script has no length limit of its own, as a browser check has none; each
function in it has (60 lines, 10 paths). The steps a scenario plays are one
script, loaded after what it shares, which leaves its names on `window`:
`play-lib.js`, `diagram-input.js`, `clicks-lib.js`, `sharp-lib.js`, `perf-lib.js`
and `compare-lib.js`.

| Scenario | Looks at |
|---|---|
| `perf-pages.txt`, `perf-diagram-real.txt`, `perf-map.txt`, `perf-scroll.txt`, `perf-cards.txt` | time to the first changed frame, longest gap and frames a second of each interaction, with the load and an empty page beside it (`perf-lib.js`); run with `../../scripts/scenarios.sh <name>` |
| `perf-first.txt` | the longest frame of the diagram's first two finger move, drag and pinch, right after the cards are whole and after 10 s at rest, with 200 worker cards and with the demo's own; a frame over 34 ms fails (`perf-first.js`); run with `../../scripts/scenarios.sh perf-first` |
| `sharp.txt`, `sharp-slimes.txt` | the diagram after every kind of zoom, in either look, at 2 and 1 pixels a point: each layer of it holds the pixels it covers, no fewer (blurred) and no more (coarse); asserts. Run with `../../scripts/scenarios.sh sharp` |
| `sharp-pages.txt` | the same of every page in both looks, the Memory map zoomed, opened pages, the drawer and the diagram over the whole window; asserts. Run with `../../scripts/scenarios.sh sharp-pages` |
| `perf-zoom-25.txt`, `perf-zoom-60.txt` | frames of a pan and a zoom of the diagram, one input a frame, with that many worker cards (`perf-zoom.js`) |
| `perf-causes.txt` | what takes the time: the map's drag, a long document, 200 cards without slimes or without the cards out of view |
| `map-theme.txt` | Memory: the time to a first and a later visit, and the map's colours after the theme was switched on another page, against a map first built in that theme; run with `../../scripts/scenarios.sh map-theme` |
| `reach.txt` | which gestures of the drive reach the page |
| `probe.txt` | whether the page renders in an unseen window |
| `pages.txt` | a picture of every page |
| `shell.txt`, `shell-again.txt` | the theme, the bar's drag areas, filling the screen and back, the menu items, links, refused navigations, downloads, closing and the ways back, a second start, the window's size over a restart |
| `bad-port.txt` | the window on a port setting that cannot be used |
| `interact.txt` | the top bar and clicks on the diagram |
| `own.txt`, `long-outage.txt` | streams, changes and restarts (own server) |
| `idle.txt`, `causes.txt`, `causes-layers.txt` | idle cost and where it comes from |
| `frames.txt` | frame times and CPU while the diagram is panned and zoomed |
| `groups.txt`, `ways.txt`, `clock.txt`, `layered.txt` | which idle movements cost, and rough trials of cheaper ways |
| `final.txt`, `many.txt`, `pan-both.txt` | idle cost and frame times; `many.txt` wants a server of its own with demo data |
| `same.txt` | pictures with every movement held, and clicks |
| `look.txt` | what is on the first page |
| `canvas.txt` | the yardstick with the slimes on the canvas: standing still, then panning and zooming |
| `many-canvas.txt` | the same with forty invented worker cards (own server) |
| `memory.txt` | what the page holds with the drawings and with the canvas |
| `controls.txt`, `spike.txt`, `probe-gl.txt` | early readings: what an unpainted drawing costs, two slimes on a canvas, whether a picture shows the canvas |
| `compare.txt` | the same moment on the canvas and as drawings, 100 and 220 %, dark and light; compare with `../imgdiff` |
| `outfits-compare.txt` | the same for the logo in the built-in theme's outfits (own server, `logo.outfits` on) |
| `docs-wait.txt`, `docs-wait.js` | a job page and a task page whose answer is held back 2.5 s, dark and light: what they show at once and when they are whole, with pictures of both states |
| `reacts.txt` | what reacts: hover, click, the logo's props and eyes, a badge, the Professional look, a lost context |
| `idle-slimes.txt` | idle CPU, memory and canvas frames with 14 slimes (own server, demo data) |
| `idle-still.txt` | nothing is drawn while hidden or in the Professional look (own server, demo data) |
| `idle-spin-slimes-14.txt`, `-25`, `idle-spin-professional-14.txt`, `-25` | what that many turning spinners cost at rest in either look: 30 s each way, twice (`spinners.js`, `spinners-turn.js`) |
| `clicks.txt` | real clicks on slimes the canvas paints and on the cards beside them, at 100 and 220 %, and on the logo, its glass and its lamp; asserts. `make -C app scenarios` runs it once with each built-in theme |
| `clicks-busy.txt` | `clicks.txt` at 220 % alone in a page kept busy by long tasks, the last design's releases told late; asserts. Run with `../../scripts/scenarios.sh clicks-busy` |
| `clicks-amid.txt` | the same with the slime or card drawn anew, a second, or a late release between press and release; asserts. Run with `../../scripts/scenarios.sh clicks-amid` |
| `clicks-theme.txt` | the same with a change of theme between press and release, or its fade still going on at the press; asserts. Run with `../../scripts/scenarios.sh clicks-theme` |
| `drag.txt` | a drag from a card, a slime, a text or a chip pans the diagram all the way and opens nothing; in Memory, the reader over the table and the map is widened and narrowed by its edge; asserts. Run with `../../scripts/scenarios.sh drag` |
| `presses.txt` | presses and drags outside the diagram (panel handles, the map, the logo, a link) with a late release, a redraw or a change of theme before the release; asserts. Run with `../../scripts/scenarios.sh presses` |
| `pointer.txt` | frames while the pointer moves and rests and the logo is read again |
| `trackpad.txt` | two fingers on the diagram with real events: a pinch near a corner keeps the point under the fingers, a flick moves the view by all that was sent, a far one stops with a card in sight; asserts. Run with `../../scripts/scenarios.sh trackpad` |
