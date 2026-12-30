# Platforms

The server is one binary with the interface inside. It runs on macOS
(the main target), Linux and Windows. Everywhere it listens on 127.0.0.1
only and reads its settings from `config.json` in the user configuration
folder (see [CONFIGURATION.md](CONFIGURATION.md)); without that file it
shows an invented demo team.

## Live changes

While a page is open, the live source learns of changes to Orca's data
files from the operating system: kqueue on macOS (and the BSDs), inotify
on Linux, both through Go's standard library. On Windows (and wherever
they are not available or fail) it looks at the files' size and time every
250 ms instead, so a change waits up to a quarter of a second longer
(about an eighth on average). The inotify path is checked by `go vet` for
Linux in `make check`; its tests run only on a Linux machine. See
[DATA-SOURCES.md](DATA-SOURCES.md), "Reading on change".

## macOS

The program can keep itself running at login, with no script and no build
tools:

```sh
agent-monitor init               # first configuration file, if you have none
agent-monitor service install    # start at login, start again after a crash
agent-monitor service install -config ~/monitor.json -port 7842 -tailnet-port 7843
agent-monitor service show       # the options the installed service starts with
agent-monitor service status     # installed? loaded? running? at which address
agent-monitor service restart    # start it again now (launchctl kickstart -k)
agent-monitor service uninstall  # unload it and remove its file
agent-monitor doctor             # check Orca, the configuration, the port and the service
```

Before it writes anything, `service install` checks that `serve` with those
options would start: the settings file is valid (the same check as
`agent-monitor check`), `-tailnet-port` is only given while `access.tailnet`
is on, the two ports differ, and no other program holds them. If not, it
says why and writes nothing, so the service never restarts in a loop.

`service install` writes `~/Library/LaunchAgents/app.agent-monitor.plist`
and loads it with `launchctl bootstrap gui/<your user id>`. The file runs
the program you ran it with, by its absolute path, as `agent-monitor serve`
followed by exactly the options you gave `service install`: `-config FILE`
(written as an absolute path), `-port N` and `-tailnet-port N` (none given:
the program reads the configuration from the standard place and uses its
own ports; a changed set of options replaces the file and loads it again),
with `RunAtLoad`
and a `KeepAlive` that starts it again after a crash, at most every 10
seconds (`ThrottleInterval`); a `PATH` with the usual Homebrew and system
folders; and no secrets. Its output goes to
`~/Library/Logs/agent-monitor/agent-monitor.log`. It says what it does, and
run again it changes nothing when the file is the same and the service is
loaded. If you move or reinstall the program, run `service install` again
from the new place. `uninstall` keeps the logs. The service and the
install script below use different names: do not run both, they would
fight for the port (`service install` refuses while the script's service is
installed). Run it only on macOS; elsewhere it says so and does nothing.

Two helper scripts install it as a LaunchAgent for your user as well, from
a source checkout (they build the program first), so it starts
at login and restarts if it ever stops unexpectedly.

```sh
packaging/macos/install.sh --dry-run   # print every step, change nothing
packaging/macos/install.sh             # install or update
packaging/macos/remove.sh --dry-run
packaging/macos/remove.sh [--purge]    # remove the agent (--purge also deletes the logs)
```

`install.sh` does, in this order:

1. runs the optional local hook `sync-config.sh` from the configuration
   folder when it exists (for example a script of yours that regenerates
   `config.json` from your bot registry); if it fails, nothing changes;
2. builds a new binary into a temporary folder (needs Go);
3. validates `config.json` with the **new** binary; on any problem it stops
   and the installed monitor keeps running as it was;
4. puts the binary into the configuration folder;
5. writes the LaunchAgent `local.agent-monitor` and checks it with
   `plutil`;
6. restarts the agent (`launchctl bootout`, then `launchctl bootstrap`);
7. waits until the page answers on `http://127.0.0.1:<port>/` and prints
   the address.

| What | Where |
| --- | --- |
| Binary and `config.json` (and your `sync-config.sh`) | `~/Library/Application Support/agent-monitor/` |
| Log | `~/Library/Logs/agent-monitor/agent-monitor.log` |
| LaunchAgent | `~/Library/LaunchAgents/local.agent-monitor.plist` |

The agent runs the binary without flags, so it reads `config.json` from the
configuration folder; it gets the `PATH` of the shell that ran the install,
so it finds `orca` and the container tools there. Run the install again
after changing the source or the port (bots, teams and looks reload by
themselves).

`remove.sh` stops the agent and deletes the LaunchAgent and the binary; it
keeps `config.json`, the hook and (without `--purge`) the logs.

Both scripts take `--dry-run` (or `-n`), which prints every step, and for
the install the LaunchAgent it would write, without running, building,
writing or starting anything. Their tests (`packaging/macos`) run only in
dry-run mode, with a temporary home folder and recording stand-ins for
`launchctl`, `go`, `curl`, `plutil` and `git`.

## Linux

Run it as a systemd user service. A sample unit is in
[`packaging/linux/agent-monitor.service`](../packaging/linux/agent-monitor.service).

```sh
make build
install -D -m 755 bin/agent-monitor ~/.local/bin/agent-monitor
install -D -m 644 packaging/linux/agent-monitor.service ~/.config/systemd/user/agent-monitor.service
~/.local/bin/agent-monitor check          # validate ~/.config/agent-monitor/config.json
systemctl --user daemon-reload
systemctl --user enable --now agent-monitor
journalctl --user -u agent-monitor -f     # follow its log
```

- The configuration file is `~/.config/agent-monitor/config.json` (or
  `$XDG_CONFIG_HOME/agent-monitor/config.json`).
- The unit sets a `PATH` with `~/.local/bin` and `/usr/local/bin`; adjust it
  if `orca` lives elsewhere, or set `source.orcaCommand` to a full path.
- To keep it running while you are logged out: `loginctl enable-linger`.
- To update: build, `install` the binary again, run `agent-monitor check`
  and `systemctl --user restart agent-monitor`.
- To remove: `systemctl --user disable --now agent-monitor`, then delete the
  unit file and the binary.
- Containers: Docker (rootless or system), Podman (`podman.socket`) and
  Colima are found through their usual sockets.

## Windows

There is no installer; start it by hand.

```powershell
# build on Windows (or cross-compile elsewhere with GOOS=windows ./scripts/build.sh)
go build -o agent-monitor.exe ./cmd/agent-monitor
.\agent-monitor.exe                 # demo team, or %AppData%\agent-monitor\config.json
.\agent-monitor.exe check           # validate the configuration
```

- The configuration file is `%AppData%\agent-monitor\config.json`.
- Open the address it prints (`http://127.0.0.1:7842/` by default). Stop it
  with Ctrl+C.
- To start it at login, put a shortcut to `agent-monitor.exe` into the
  Startup folder (Win+R, `shell:startup`), or create a task in the Task
  Scheduler that runs it "At log on" for your user only.
- Containers: runtimes on Windows speak over named pipes, which the monitor
  does not use; the containers section says so politely unless
  `containers.socket` names a socket file (or `DOCKER_HOST` is a `unix://`
  address).
