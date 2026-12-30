# Browser checks

Headless Chrome drives the real program, built into a temporary folder and
started on a free 127.0.0.1 port with invented data only, with real mouse
and keyboard input. Needs Node 22+, Chrome (or Chromium) and git; no npm
packages. Each check builds the program, serves it, drives a throw-away
Chrome over the DevTools protocol and stops what it started.

```sh
make browser-check                   # every check, dark page then light page
make browser-check AREA=containers   # one area: containers, containers-many, containers-stacks
node test/browser/run.mjs --list     # the checks and what each proves
node test/browser/library.mjs --theme light --out /tmp/shots   # one check on its own
```

`run.mjs` runs the checks in the order of its `checks` list, passes their
output through, goes on after a failure and ends with a table of the
assertions of each. `--area a,b`, `--theme dark|light`, `--out DIR` and
`--chrome PATH` are described at the top of the file. A check that is
marked `light` there is also run with `--theme light`.
`--timeout SECONDS` (default 900) stops a check that runs longer, with its
whole process group, and counts it as failed. The time counts from the
moment the check holds its heavy-run slot (it prints `SLOT held`), so a long
wait for a slot takes nothing from it; a check that waits for no slot
(it never says `waiting for a heavy-run slot`) counts from its start. The
wait has a bound of its own, `--slot-wait SECONDS` (default 7200, two hours),
and a check still without a slot then is stopped with a failure that says so.
`lib/cap.mjs` holds the rule (`capDeadline`) and the watch the runner uses.

Nothing a check starts outlives it. The rules, in plain words:

- Every server and Chrome runs in a process group of its own, and the
  check writes it down: a small record file in `am-check-registry` inside
  the temporary folder of the machine (`AM_CHECK_REGISTRY` moves it) holds
  who runs the check (pid and start time), its temporary folder, and the
  pid, process group and start time of each process it started.
- When the check ends, fails, throws, receives SIGINT, SIGTERM or SIGHUP,
  or loses its parent (the runner or the shell), every one of them is
  stopped (SIGTERM, SIGKILL after 5 s) and the temporary folder, with
  Chrome's profile, and the record are removed. `run.mjs` passes its own
  SIGINT, SIGTERM and SIGHUP on to the check it runs, and its timeout
  stops the check the same way.
- SIGKILL cannot be caught. Then a small detached watchdog
  (`lib/watchdog.mjs`) waits for the check to be gone and does the same
  from the record. If even the watchdog is gone (a whole session killed,
  a restart), the next check or mascot script that starts sweeps: for each
  record whose check is no longer running it stops the processes the
  record names, and removes its folders and the record.
- The sweep is careful. A record whose check is still running is left alone,
  so checks in parallel never touch each other. A process is stopped only
  when its pid still has the recorded start time (a pid that was handed
  on to something else does not) and its command line carries that
  check's own temporary folder, or the recorded command for a program
  that does not run from the folder; never by name or by a pattern over the
  machine. Only folders a record names, and folders named
  `agent-monitor-check-XXXXXX` with no record that are over a day old,
  belong to this user and have no process in them, are removed. Nothing
  else is stopped or deleted: not the owner's monitor or its ports, not
  any other Chrome.
- `cleanup.mjs` proves the ends it can catch by running a small check
  (`lib/cleanup-child.mjs`) twelve ways, four of them under `run.mjs`
  (its timeout, and the runner stopped with SIGINT, SIGTERM, SIGKILL), and
  looking for leftovers. Every check prints `SLOT held` once it holds its heavy-run slot (`Harness.main` does) and `cleanup.mjs` starts
  its 90 s READY wait there (a wait for a slot is waited out, up to 30 minutes); only the runner's 12 s timeout
  scenario runs the small check with the slots off, so that scenario does not depend on the machine's slots (the runner's timeout counts from the `SLOT held` line). `sweep.mjs` proves the sweep, in a temporary
  folder of its own (its READY waits count from the `SLOT held` line too, and made-up small checks show it:
  `lib/slotwait.mjs`): a check and its watchdog killed with SIGKILL, the
  next start removing that Chrome and folder, and look-alikes (a similar
  folder and process with no record, a record whose check is alive, a
  record naming an unrelated process) left alone.

A script that starts its own server or Chrome uses `Guard` and `startGroup`
of the harness (see `test/mascots`); the record, the watchdog and the sweep
come with them.

## Coverage of the pages' scripts

`make browser-cover` runs the checks and the unit tests measured and prints,
for each script of `web/` that the program embeds (without `web/vendor`), the
lines that ran; it fails under `COVER_MIN`. It takes as long as
`browser-check`. To do it in parts, run areas with `JS_COVERAGE` naming a
folder and join them:

```sh
JS_COVERAGE=/tmp/cover node test/browser/run.mjs --area containers --theme dark
make browser-cover-join COVER_IN=/tmp/cover
```

Two shipped scripts outside `web/` run in the checks' browser and are counted
too: `internal/prdrafts/frame/mermaid-frame.js` (the sandboxed diagram frame,
`prrender.mjs`) and `app/internal/page/shell/keys.js` (`bar.mjs` runs its
text). Left out: the other scripts of `app/internal/page/shell/` (`download.js`,
`fill.js`, `menu.js`, `notice.js`, `offline.js`). Only the app's window serves
them, so no browser check loads them; `app/`'s Go tests run all of them but
`offline.js` in Node, outside this figure. Third-party libraries are not
counted.

A line counts when it holds code: not blank, not a comment, more than
brackets, commas and words such as `else`. It is **run when any of its code
ran**, not all of it: the table's `partly` column counts the run lines that
also hold code which did not (an early return never taken, one arm of a `?:`),
so a figure that asked for all of a line would be lower. Lines of a table of
data count as run once the script is loaded. `devtools/jscover.mjs --missed
folder...` lists the lines not run.

With `JS_COVERAGE` set, every page of a check has Chrome's precise coverage
on (`lib/jscover.mjs`); without it nothing is installed. Measured pages run
slower, so a check of time or frame cost may fail only then. Not seen, though
it may run:

- what runs once a page is being left (`pagehide`), or between the take and the
  leaving when the check itself sends the page on;
- the first moments of a tab a check opens with an address
  (`Target.createTarget` with a URL, as in `fresh.mjs`), until it is attached;
- what a diagram frame ran, when the frame leaves the page before a take;
- the rest of a check whose page crashed, as one that steps back and leaves by
  itself at once may: it ends, saying so;
- a browser the check kills, and a take that fails (said in one `jscover:`
  line);
- the copies of scripts that `livereload.mjs` edits. Any other take of a text
  that is not the file's, such as one of an earlier commit, fails the gate.
  Node writes no hash of the text it ran, so `browser-cover-join` writes one
  into Node's takes right after its run (`jscover.mjs --stamp`). A take made
  with `NODE_V8_COVERAGE` and not stamped is judged by its length only;
- WebKit: the app's scenarios drive the same pages and are not measured.

## Heavy-run slots (a machine-wide limit)

At most 6 heavy runs (browser checks and other full test suites) run at once on a machine, whoever starts them:
`run.mjs`, a check run on its own, a script or an agent. Each check (`Harness.main`) takes a slot before it builds,
starts the server or Chrome, and keeps it until it ends. A slot is `slot-1` ... `slot-6` in
`~/Library/Application Support/heavy-slots/`, held with an exclusive flock for as long as the holder lives:
`lib/heavyslot.mjs` makes a small `/usr/bin/lockf` child hold it, which ends when the check's pipe closes, so a
crashed or killed check frees its slot at once and nothing stale is left. A check that has to wait prints once
`waiting for a heavy-run slot (6 in use)`, retries every 2 s, and says `heavy-slot: waited N s`; `run.mjs` shows that
time per check in its summary. Other tools on the same machine may take the same slots by locking the same files.

- `limit` in that folder holds the number (6); it is read at every try, so it can be changed without code.
- `HEAVY_SLOTS_OFF=1` switches the limit off for one command (emergencies). `HEAVY_SLOTS_DIR` moves the folder (tests).
- Who holds what: each holder writes a JSON line (`pid`, `command`, `since`, and `card` when the run names a task) into
  its slot file; it counts only while the slot's lock is held, and a slot nobody locks is free.
- Battery saver: while `mode.json` of the queue folder (`SUITES_DIR`, see [SUITES.md](../../docs/SUITES.md)) says the
  effective mode is `saver`, the limit is the lower of the `limit` file and 2. Holders above a lowered limit are not
  stopped, they count, and a new run waits until fewer than the limit are left. Without `SUITES_DIR` there is no saver.
- Priority reserve: `HEAVY_SLOTS_CARD` (a task id such as `TASK-12`) names the task a run serves; it is written as
  `card` into the slot file, and nothing is written when it is unset. `code-red.json` in the slots folder
  (`{"version", "open": [task ids], "heavy_slots", "updated"}`) lists the open priority tasks. While `open` is not
  empty, `heavy_slots` of the normal limit are kept for runs whose task is listed and the rest keeps the other runs
  going: with `limit` the limit in force, `full` the `limit` file and `reserved` the file's `heavy_slots`, there is
  no reserve when `reserved <= 0`, `limit < 2` or `full < 1`, else the other runs have
  `max(1, limit - ceil(limit * min(reserved, full) / full))` slots and the priority runs the rest. A holder counts as
  priority work only while its task is listed. A run is admitted only when fewer than `limit` slots are held in all
  and fewer than its own share; a holder is never stopped or paused. A missing, unreadable or malformed file, or an
  empty `open`, means no reserve. When the reserve is what holds a run back, it says
  `waiting for a heavy-run slot (priority reserve: 2 of 2 for other runs in use)`.
- Counting and taking happen under an exclusive lock on `.take.lock` in the slots folder (a `lockf` child as well), so
  two takers cannot both pass a share.
- `heavyslots.mjs` proves it, in slot folders of its own: seven parallel runs never exceed six holders, a SIGKILLed
  holder frees its slot, the limit file and the off switch work; the reserve held (the other runs wait at their share,
  priority runs take the reserved slots), released, the other runs keeping their share, holders never stopped, a bad
  `code-red.json` meaning no reserve, the task written into the slot file, and the saver's cap of two (alone and
  together with the reserve).

## Files

- `<area>.mjs`: one file per area; its header says what it proves. Each
  exports nothing and ends with `Harness.main(...)`, which prints
  `N passed, M failed` and exits non-zero on a failure.
- `oldsurfaces.mjs`: the old board, cards, Activity and Tests panels, bot counters and roster of bots are not
  reachable on any page or old address; the Slimes mode draws exactly the agents of the work feed; a slime's box opens
  the same document as a Professional box; the slime library is served and the old tree is not.
- `bar.mjs`: the one bar on every page and opened page: nothing overlaps, leaves it or is cut short, its empty parts
  move the window, the mascot stays inside it in every outfit, Back, Escape, Preferences and Refresh
  (`lib/refresh-check.mjs`: one press reads each source once, after the answer; `--press` runs that part alone); and at
  every width from 601 to 1440 px nothing in it lies over anything else and no word is cut mid-letter
  (`lib/bar-walk.mjs`, `--walk` runs that part alone).
- `slimes.mjs`: the Slimes mode of the Agents page and the slim top bar, the canvas the slimes are painted on
  (`lib/slimes-canvas.mjs`: zoom, pixel ratio, lost context, reduced motion, no WebGL2, sharp edges;
  `lib/slimes-canvas-press.mjs`: swaps of theme and presses; `lib/slimes-canvas-sight.mjs`: out of sight and out of
  view) and, on a part of the designs, real clicks that count and that must not (just left by a hop, just outside the
  box, while a slime is read or changes colours). `--only clicks-100` and `--only clicks-220` click every design.
- `clicks.mjs`: every special click of `web/slimes/README.md` with a real pointer while the canvas paints the slime,
  the clicks on slimes, names and cards far out in both looks (`lib/far-clicks-check.mjs`), and taps of a finger at two
  phone sizes. `--again` runs the second click during a jump alone, `--far` the far view, `--phone` the taps.
- `library.mjs`: the slimes library page (`#/slimes-catalogue`): every design and animation, hover, click, reduced
  motion.
- `memory3d-pictures.mjs`: not a check and no area of `run.mjs`: pictures of the Memory map, to set beside those of
  another version of the page.
- `lib/harness.mjs`: the shared set-up and helpers: `Harness` (build,
  serve, Chrome, evaluate, mouse, keyboard, screenshots, the contrast
  audit, the visibility checks), `options()` (`--out`, `--chrome`,
  `--theme`, `--example`, `--only`), the movable clock and the reserved ports that are never used.
- `lib/slotwait.mjs`: the wait for a small check's `SLOT` line, then for its `READY` line counted from there.
- `lib/sweep.mjs`, `lib/watchdog.mjs`: the record of what a check started, the
  watchdog and the sweep of the next start (see above).
- `runcap.mjs`: proves the time cap of `run.mjs` with a stand-in for a check (`lib/cap-child.mjs`) and the cap scaled
  down to 3 s: an area that waited 2.5 s for its slot still gets its full cap, a stuck one is stopped after the cap of
  running, a wait that never ends is stopped at its own bound.
- `cleanup.mjs`, `sweep.mjs`: the checks of those rules (`lib/cleanup-child.mjs` is their small check).

## Adding a check

Copy a small one (`library.mjs`), keep its structure (`Harness.main`,
`h.build()`, `h.serve(...)`, `h.browser()`, `h.check(name, ok, detail)`),
use only invented data, and add it to `checks` in `run.mjs`. Name an
assertion after what it proves.

A check reads none of the machine's own folders: `h.serve` starts a server
only with a configuration given to it (`-config` or `-example`), in a
temporary home, and without the variables that name folders and services of
this machine (`ASYS_*`, `ORCA_*`, `DOCKER_*` and the like; `serverEnv`). It
looks for container runtimes in an empty computer of its own, so it finds one
only through a configured `containers.socket`, or in a folder the check itself
names in `AGENT_MONITOR_CONTAINERS_ROOT`. What a check needs of those it passes
itself.
