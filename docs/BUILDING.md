# Building and testing

## Requirements

- Go 1.24 or newer. Nothing else: the program uses the standard library
  only and has no `go.sum`.
- For `make check`: Node.js 22 or newer, Go 1.26 or newer, and TypeScript,
  Prettier, ESLint and golangci-lint installed once with `make devtools` (`npm
  ci` in `devtools/`, install scripts off, versions from its lock file;
  golangci-lint built at the version `devtools/tools.mod` pins, which leaves
  `go.mod` alone). The program needs none of them.
- For the headless browser checks: Node.js 22 or newer and Chrome or
  Chromium (no npm packages).
- git, for the tests and the browser check of the PR previews' base and
  compare pickers (they make temporary repositories; the Go tests are
  skipped without git). The program itself needs git only to read the
  local clones named in `prDrafts.repos`.

## Build

```sh
make build                      # bin/agent-monitor, version from git describe
VERSION=1.2.0 make build        # stamp a version
GOOS=linux GOARCH=amd64 ./scripts/build.sh
GOOS=windows ./scripts/build.sh # bin/agent-monitor.exe
go build ./cmd/agent-monitor    # plain go build works too
```

The web interface in `web/` and the built-in theme packs in `themes/` are
embedded into the binary with `go:embed`; there is no build step for them.
Edit a file under `web/` or `themes/`, rebuild, reload.

The Mac and Android apps are a module of their own in `app/`, with their own
requirements; [../app/README.md](../app/README.md) says how to build each.

## Run while developing

```sh
go run ./cmd/agent-monitor -example studio -port 0  # invented team, a free port
go run ./cmd/agent-monitor -config ./my-test.json   # your own (invented) configuration
go run ./cmd/agent-monitor -web-dir web             # the pages from disk: edit, no rebuild
```

With `-web-dir` open pages follow your edits by themselves (see
[v2/ARCH-NOTES.md](v2/ARCH-NOTES.md)).

Keep real configurations outside the repository; `.gitignore` already
ignores `config.json` and `*.local.json` at the top.

## Quality gates

```sh
make check
```

runs every gate that must stay green:

- `gofmt` and Prettier (no Go, JavaScript or CSS file may need formatting;
  `make format` writes it, with the settings in `.prettierrc.json`);
- `go vet` for `GOOS=darwin`, `linux` and `windows`, and `make cross`: the
  server built for each of them;
- `make types`: TypeScript reads the JSDoc types of every tracked `.js` and
  `.mjs` file but the third-party ones (`checkJs`, `noEmit`; a project for
  each `devtools/tsconfig.*.json`, shared types in `devtools/argus.d.ts`). A
  script in no project fails. Without the tool it fails and says to run
  `make devtools`;
- `make lint`, below;
- `make cover`: `go test -race -count=1` of all packages with a coverage
  profile (`-coverpkg=./... -coverprofile`), failing when the tests together
  run less than 90 % of the statements. Among the tests is
  `TestServedPathsAreTheProduct`: the program serves only the product, see
  [ARCHITECTURE.md](ARCHITECTURE.md#static-files);
- `make -C app vet cover`: of the desktop app, `go vet`, a build for the two
  processors of a Mac and the same gate for its tests (without its
  scenarios);
- not among these, for it takes as long as the browser checks: `make
  browser-cover` measures the lines of the pages' scripts that the checks and
  the unit tests run, see
  [test/browser/README.md](../test/browser/README.md#coverage-of-the-pages-scripts);
- the privacy check of the working tree (`make privacy`,
  `scripts/privacy-check.sh`, with its paths from the environment or an
  optional `local.mk`), below.

The tests never need the network, your files or a running Orca: they use
invented data, temporary folders and stand-ins (an invented orca, an
invented container runtime on a temporary unix socket, an invented weather
service on 127.0.0.1). They include the acceptance proofs of the hard
requirements in `cmd/agent-monitor/acceptance_test.go` (read-only against an invented bots
folder, redaction of made-up secrets end to end, listening address,
Host/Origin refusal, demo mode with no `orca` on the `PATH`, and the
static "no outbound connection" check) and the dry-run tests of the macOS
scripts, of the forbidden-terms scan and of the privacy check.

### Lint and the limits

`make lint` runs ESLint (`devtools/eslint.config.mjs`, with the rules of our own
in `devtools/eslint-rules.mjs`) on the scripts and golangci-lint
(`devtools/golangci.yml`) on the Go code of this module and of `app/`. Beyond
their usual rules:

- a function has at most 10 decision paths in JavaScript and 15 in Go, and about
  60 lines. A function called where it stands counts like any other, but the one
  wrapper around a whole classic script. A scenario of the app's driver
  (`app/drive/scenarios/`) is read as the body of an async function, and that
  function counts as the script's module scope: the file has no limit, each
  function in it has. Check scripts and Go tests are not held to a length;
- every export has a doc comment, in `test/` too, and in JavaScript the comment
  says what the export is, not its types alone. A function a script assigns to
  `window.X` or `root.X` is an export;
- a script that no block of the configuration names is held to all of this, and
  a Go file that no run reads fails the check (`testdata/` and folders that
  start with `_` or a dot are left out, as `./...` leaves them);
- a Go function literal declared at package level has the length of a function
  (`devtools/funclit.go`; it is not recorded);
- in Go nothing but `//nolint:gosec // reason` silences a finding, and generated
  files are linted like the others.

What did not meet the rules when they came in is recorded
(`devtools/eslint-suppressions.json`, `devtools/go-lint-record.json`), by file
and rule or function. A new finding fails, and so does a recorded one that is
gone: after mending one, `make lint-prune` takes it out of the record. It never
adds one. Code moved to another file takes its entry with it:
`node devtools/lint.mjs --record` writes the Go record anew, and
`make lint-suppress RULE=complexity` ESLint's for that rule, after which
`make lint-prune` takes out the old place. Read the diff: both also take in
what is new. No rule may be recorded more often, over all files, than at the
merge base with `main`, when the repository has that commit and a record in it.

### The privacy check

The repository ships only neutral things; a real team's designs live in a
private theme pack outside it. `make check` therefore also runs
`scripts/privacy-check.sh`, which takes its inputs only from the
environment:

| Variable | What it names |
| --- | --- |
| `AGENT_MONITOR_PRIVATE_THEME` | your private theme pack folder (outside the repository) |
| `AGENT_MONITOR_FORBIDDEN_TERMS` | your list of forbidden terms (outside the repository; see [The forbidden-terms scan](#the-forbidden-terms-scan)) |

With neither set it prints one line saying it is skipped, and passes. With
them set it scans the working tree (tracked and untracked files that are
not ignored) and fails when a file has the same content as a file of the
private pack (its `.git` folder and empty files left out), holds the path
data (`d="..."`, 40 characters or more) of one of its drawings (also
wrapped over other lines), or a line of 40 or more characters of one of
its `.json` or `.css` files (the two `@media (prefers-reduced-motion: ...)`
rules the format allows do not count), or when a forbidden term appears
in a file or a file name. It prints places only (`tree: docs/x.md: line
12`), never the matching text, the private files' names or contents, or
the terms, and refuses (exit 2) a pack folder or term list inside the
repository. The git history is scanned separately, by hand (`make scan`,
below).

```sh
AGENT_MONITOR_PRIVATE_THEME=~/private/my-theme \
AGENT_MONITOR_FORBIDDEN_TERMS=~/private/forbidden-terms.txt make check
```

So that every `make check` (and `make check-times`, `make scan`) in your
own checkout runs it without setting anything, put the two paths in a
file `local.mk` in the repository folder. Git ignores it (`/local.mk` in
`.gitignore`), and it holds only these two settings (blank lines and `#`
comments aside):

```make
AGENT_MONITOR_PRIVATE_THEME = /Users/you/private/my-theme
AGENT_MONITOR_FORBIDDEN_TERMS = /Users/you/private/forbidden-terms.txt
```

The Makefile reads it when it is there; its values win over the
environment's, and the command line wins over both (`make check
AGENT_MONITOR_PRIVATE_THEME= AGENT_MONITOR_FORBIDDEN_TERMS=` skips the
check once). The privacy check refuses to run (exit 2, naming the line
only) when `local.mk` holds anything else (another setting, a make
expansion such as `$(HOME)`), and when git would publish it (not ignored,
or tracked). `TestPrivacyLocalMk` proves all of this with an invented
repository, pack and term list.

### The forbidden-terms scan

Keep a list of terms that must never appear in the repository (names of a
real team, personal paths, user names, e-mail addresses, host names,
private repository names) in a file **outside** the repository, one term
per line; blank lines and lines starting with `#` are ignored, matching
ignores case. Then:

```sh
make scan TERMS=~/private/forbidden-terms.txt
make scan                                        # with the term list in local.mk
AGENT_MONITOR_FORBIDDEN_TERMS=~/private/forbidden-terms.txt ./scripts/scan-forbidden.sh
```

It scans the working tree (tracked files and untracked ones that are not
ignored: contents and file names) and the whole git history, which
`make check` does not: every file version reachable from any branch, tag
or the reflog, every commit message, author and committer, and ref names.
It prints each hit as a place only (`tree: docs/x.md: line 12`,
`history: commit 1a2b3c4d5e6f: ...`), never the matching text or the term
list, and exits 1 on any hit, 2 when it cannot run (no list, an empty
list, or a list inside the repository). A hit in the history stays until
the history is rewritten; a new commit does not remove it.

## Further checks

```sh
make browser-check   # every headless browser script, dark and light
make browser-check AREA=containers   # one area (containers and containers-many)
make help            # every job, one line each
make acceptance      # idle CPU and no outbound connection of a running binary
make scan TERMS=~/somewhere/forbidden-terms.txt
```

- `make browser-check` runs `test/browser/run.mjs`, which runs these scripts
  one after the other and ends with a table of the assertions of each
  (`AREA=name[,name]` picks areas by name; `node test/browser/run.mjs --list`
  names them and the scripts are described in
  [test/browser/README.md](../test/browser/README.md)): the Agents page in both
  modes (`agents3.mjs`, `slimes.mjs`), the check that the old board, cards,
  Activity and Tests panels and the roster of bots are not reachable
  (`oldsurfaces.mjs`), the slimes library page (`library.mjs`), Memory
  (`memory.mjs`, `memory3d.mjs`, `memory3d-names.mjs`, `memory-resize.mjs`, `memory-turn.mjs`), Usage and System (`v3-usage-system.mjs`), the
  containers and PR previews checks, the freshness label, the logo's outfits,
  the appearance, the phone app, the live reload and the checks of the runner
  itself. Then it runs the structural checks again on the light page, with
  `--theme light` (the same assertions; the few that compare a colour expect that theme's).
- Every script built on `test/browser/lib/harness.mjs` (and
  `test/browser/prpreviews.mjs`) takes `--theme light|dark|system` (or the
  environment variable `AGENT_MONITOR_CHECK_THEME`): every page of the
  check opens with that appearance chosen, as in Settings. The
  harness's `audit(state)` is the contrast audit (WCAG AA: 4.5:1 for
  text, 3:1 for large text and the icons of controls, over every text on
  screen against the backgrounds behind it; left out: what the hover
  focus dims on purpose, disabled controls and hidden text); the
  appearance, containers and PR previews checks call it at their screen
  states.
  None of them uses a real team or a real team's designs: they run on
  the built-in examples, on invented setups each writes into its own
  temporary folder (`classicTree()` in `test/browser/lib/harness.mjs` and the
  setups written out in the scripts) and on the built-in packs; see
  [ARCHITECTURE.md](ARCHITECTURE.md#browser-checks) for what each proves.
  Each builds the program into a temporary folder, runs it on a free
  port with every configuration location pointed there, drives a
  throw-away headless Chrome over the DevTools protocol, and stops what
  it started by process group. Add `--out DIR` to a script to keep its
  screenshots. Set `CHROME` (or `--chrome PATH`) when Chrome is not in
  its usual place.
- A check leaves nothing behind, however it ends. Each server and Chrome
  it starts is written into a small record (in `am-check-registry` in the
  temporary folder: the check's pid and start time, its temporary folder,
  and each process's pid, process group and start time) and runs in a
  process group of its own. When the check ends, fails, throws or gets
  SIGINT, SIGTERM or SIGHUP (also from `run.mjs`, whose timeout does the
  same), the groups are stopped (SIGTERM, then SIGKILL after 5 s) and the
  folder (`agent-monitor-check-*`, with Chrome's profile) is removed. When the
  check is killed with SIGKILL, a small watchdog does it from the record;
  and if that is gone too, the next browser check or mascot script
  that starts stops what the record of every finished check names and
  removes its folders. That sweep leaves alone a check that is still running
  (checks may run in parallel), stops only a process that still has the
  recorded start time and carries that check's own folder in its command
  line, never goes by name or by a pattern over the machine, and removes
  an `agent-monitor-check-*` folder with no record only when it is over a
  day old, is yours and nothing runs in it. `node test/browser/cleanup.mjs`
  and `node test/browser/sweep.mjs` prove it (see
  [test/browser/README.md](../test/browser/README.md)); the scripts in
  `test/mascots` follow the same rules.
- Every browser check starts Chrome so that it does not put the page in
  the background (it may stop drawing a window it thinks covered), checks
  first that the page is visible and draws its frames, and at the end that
  it never became hidden in between (with the times it did): a page that
  is not drawn fails every check of motion, frames and the clock rules for
  that one reason, and the checks named "the page under test is visible
  ..." and "... stayed visible ..." then say so.
- The checks do not depend on the real date, time of day or time zone. The
  page's clock (`Date`) can be moved by a check (it starts at the real
  time, as the program's does); rules that use the time of day move it
  there and back. The logo's weather place gets a time zone about 12 hours
  away from the browser's own, whatever that is, so its night is the
  browser's day. To see that every check holds at any time,
  `make check-times` runs `make check browser-check` three times, each with
  `TZ` set to a time zone in which it is 03:00, 12:00 or 22:30 right now
  (`scripts/at-times.sh HH:MM ... -- command` picks the zone; the program,
  the tests, Node and Chrome all follow `TZ`, so they agree).
- The demo's activity is a function of the clock and has quiet stretches
  (up to about a minute without a new event), so no check waits for the
  demo's next event with a short deadline: the checks feed in their own
  events, the Go acceptance test starts the program's clock at a moment
  when the demo sends mail soon, and the live check, which measures the
  demo's own pushes, waits up to three minutes for enough of them (the
  longest wait found over three days of the demo was 72 s).
- `make acceptance` (`scripts/acceptance-check.sh`) builds a binary, runs it
  with an invented demo team, and checks that it uses no CPU with no
  browser connected (at most 50 ms in 10 s, before and after pages
  watched), and that while pages watch every live stream its only internet
  sockets are its own listener on 127.0.0.1 and the connections accepted
  on it (`lsof`).
- `make scan` is [the forbidden-terms scan](#the-forbidden-terms-scan) of
  the tree and the history.
- Two development tools compare pictures and are not part of
  `make browser-check`: `test/mascots/pixels.mjs` compares the mascots
  and the logo with reference renders kept outside the
  repository (`--theme` names the pack the references wear), and
  `test/mascots/compare.mjs` compares two builds frame by frame on a
  virtual clock, to show that a change of the engine or a move of art
  into a pack changes nothing a person can see (see
  [ARCHITECTURE.md](ARCHITECTURE.md#browser-checks) and
  [MASCOTS.md](MASCOTS.md)).

The README pictures are made from invented demo data with `node
test/browser/bar-pictures.mjs --only agents --out DIR`, and again with
`--theme light` (the `agents-1440x900.png` of each), so they show invented
names and a built-in pack only.
