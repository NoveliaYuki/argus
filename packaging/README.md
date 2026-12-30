# Packaging per platform

The files that keep the program running on a computer; docs/PLATFORMS.md
explains them. Nothing here is part of the binary.

- `macos/install.sh`, `macos/remove.sh`: install or remove a LaunchAgent
  (`--dry-run` prints every step and changes nothing; the Go tests in
  `internal/tooling` run only that).
- `linux/agent-monitor.service`: a systemd user unit.

Windows has no installer: start the program by hand.
