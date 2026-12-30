# Working on Argus

Argus is small on purpose; these rules keep it that way.

## Ground rules

- **Go standard library only.** No modules besides the standard library,
  so the root module has no `go.sum`. The one exception is the desktop app,
  Argus, in `app/`: a Go module of its own (its own `go.mod` and
  `go.sum`) that uses MyGo; the modules it links are listed in
  `app/NOTICES.md`. The main program stays standard library only.
- **Plain web.** The interface is plain HTML, CSS and JavaScript modules:
  no framework, no build step, no npm packages, nothing loaded from a CDN.
  Types are JSDoc comments that TypeScript only reads (`make types`); it is
  a development tool pinned in `devtools/`, nothing of which ships.
  The only code of others is the copies of mermaid, KaTeX and the gemoji
  list that the PR previews' GitHub rendering embeds, recorded
  with their sources and licences in `docs/THIRD-PARTY.md`.
  No inline scripts or inline event handlers (the Content-Security-Policy
  forbids them). Animations use only `transform` and `opacity` and stop
  under "reduce motion".
- **Local, read-only, no secrets.** Never add an outbound connection, a
  write to anything the monitor shows, or a path where text reaches the
  page or the log without the redaction step. See
  [docs/SECURITY.md](docs/SECURITY.md); the acceptance tests will tell you.
- **Nothing setup-specific.** No real bot names, personal paths, user
  names, e-mail addresses or host names, not in code, tests, docs,
  screenshots or commit messages. Use invented examples (the built-in demo
  teams show the style). Screenshots come from the demo only.
- **Your own art, in theme packs.** The slime and the icons are drawn as
  SVG for this project. Everything a slime wears comes from a theme pack
  ([docs/THEMES.md](docs/THEMES.md)); the repository ships only the two
  neutral built-in packs in `themes/`. A real team's designs live in its
  own pack outside the repository, and neither its designs nor its shape
  (how many bots, their hierarchy, what they do) belong in examples,
  tests, fixtures, screenshots or docs; `make check` runs the privacy
  check when it is pointed at such a pack (see
  [docs/BUILDING.md](docs/BUILDING.md)).

## Before you commit

```sh
make devtools        # once, and after devtools/ changes a version: TypeScript, Prettier and ESLint (npm), golangci-lint (Go)
make check           # gofmt, Prettier, go vet and build (darwin, linux, windows), JavaScript types, lint, go test -race with 90 % coverage (app/ too), privacy check
make browser-check   # if you touched the interface (Node 22+, Chrome); AREA=name runs one area
make acceptance      # if you touched reading, timers or connections
```

Tests use invented data only and never need the network, your files or a
running Orca. Add a test for every behaviour you change; for the page, add
a check to the matching browser script.

## Style

- `make lint` holds new code to the limits (at most 10 decision paths per
  JavaScript function and 15 per Go function, about 60 lines, a doc comment on
  every export). Older findings are recorded; once you mend one, run `make
  lint-prune`, see [docs/BUILDING.md](docs/BUILDING.md#lint-and-the-limits).
- `gofmt`, and Prettier for JavaScript and CSS (`make format` writes both,
  after `make devtools`); small packages with a doc comment saying what they are for.
- Do not start a bracket with a JSDoc cast, Prettier would move the cast onto the whole expression; use a local variable.
- Messages for people (errors, notices, log lines, empty states) are plain,
  calm sentences.
- Commit subjects in the imperative ("Add the weather chip"), describing
  what changes for a user or a developer.

## Where things are

| Folder | What is in it |
| --- | --- |
| `cmd/agent-monitor` | the program (package `main`): flags, wiring, the acceptance tests |
| `internal/<package>` | all the code, with its Go tests beside it (`testdata/` for fixtures) |
| `web`, `themes` | the interface and the built-in theme packs, embedded into the binary |
| `test/browser` | the headless browser checks, one file per area, with a shared runner and harness |
| `test/mascots` | two development tools that compare mascots and builds picture by picture |
| `scripts` | build and check tooling: build, privacy check, forbidden-terms scan, acceptance check |
| `packaging` | the files that keep the program running: macOS LaunchAgent scripts, Linux unit |
| `internal/tooling` | Go tests of the shell scripts |
| `docs` | the documentation |

`make help` lists every job. Each of `test/browser`, `test/mascots`,
`scripts` and `packaging` has a README.

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains the packages, the data
flow, the browser API and how to add a section;
[docs/BUILDING.md](docs/BUILDING.md) how to build and test.
