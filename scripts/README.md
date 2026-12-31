# Build and check tooling

POSIX shell scripts, each started by a `make` target (`make help` lists
them); the Go tests of the scripts are in `internal/tooling`.

| Script | Used by | What it does |
| --- | --- | --- |
| `build.sh` | `make build` | builds `bin/agent-monitor` (`GOOS`, `GOARCH`, `VERSION`) |
| `install-app.sh` | `make install-app` | builds Argus.app and installs it to `~/Applications` (`APP_DIR`, `VERSION`; `--dry-run`) |
| `check-parallel.sh` | `make check` | runs the independent check gates in parallel with buffered output (failures last) |
| `privacy-check.sh` | `make privacy` (part of `make check`) | no private theme pack content or forbidden term in the working tree |
| `scan-forbidden.sh` | `make scan TERMS=...`, `privacy-check.sh` | the forbidden-terms scan of the tree and the git history |
| `acceptance-check.sh` | `make acceptance` | idle CPU and no outbound connection of a running binary |
| `at-times.sh` | `make check-times` | runs a command with `TZ` set to a zone where it is 03:00, 12:00 and 22:30 |

The browser checks are in `test/browser`, the install files in `packaging`.
