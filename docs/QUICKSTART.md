# Quick start

The README's Quick start, step by step. It takes a few minutes on a Mac
that runs Orca.

1. **Install it.** This is a private app: build it from a checkout with
   `make build` and use `./bin/agent-monitor` ([BUILDING.md](BUILDING.md)).

2. **Write a first configuration.**

   ```sh
   agent-monitor init
   ```

   It finds Orca and writes `config.json` in the `agent-monitor` folder of
   your user configuration folder (`~/Library/Application Support` on a Mac),
   with generic settings and one invented placeholder entry. Run again it
   changes nothing. Without Orca it says so, tells you how to fix that and
   writes the demo source (exit status 1). See
   [CONFIGURATION.md](CONFIGURATION.md).

3. **Start it at login.**

   ```sh
   agent-monitor service install
   ```

   This keeps the monitor running from now on: it starts at login and
   again after a crash ([PLATFORMS.md](PLATFORMS.md)). Run
   `agent-monitor doctor` at any time: it checks Orca, the configuration,
   the port and the service, and says how to fix what it finds.

4. **Open it.** The page is at <http://127.0.0.1:7842/>, the program's
   default address (the `port` setting or `AGENT_MONITOR_PORT` change it;
   `agent-monitor service status` prints the address in use). It listens on
   127.0.0.1 only.

Next, describe your own team in the configuration file
([TEAM.md](TEAM.md)); the bots and projects are the only part that differs
from one computer to another. The configuration reloads while the monitor
runs.

## How it is checked

`TestQuickStartStepsWorkInAFreshHomeFolder` (in `cmd/agent-monitor`, run by
`make check`) runs steps 2 and 3 in a temporary home folder with a stand-in
for `launchctl`: `init`, `doctor`, `service install`, `doctor` again, and
the same steps a second time, which change nothing. It never touches the
real LaunchAgents folder or a running monitor.
