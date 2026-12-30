#!/bin/sh
# Removes the server's LaunchAgent of this user.
#
#   packaging/macos/remove.sh [--dry-run] [--purge]
#
# Stops the agent (launchctl bootout), deletes the LaunchAgent file and the
# installed binary. The configuration folder (config.json, the optional
# sync-config.sh hook) and the logs are kept unless --purge is given, which
# also deletes the logs folder; config.json and the hook are never deleted,
# because they are yours.
#
# --dry-run prints every step without stopping or deleting anything.
set -eu

LABEL="local.agent-monitor"
DRY=0
PURGE=0

usage() {
	# The comment block at the top of this file, without the "#".
	awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
}

for arg in "$@"; do
	case "$arg" in
	--dry-run | -n) DRY=1 ;;
	--purge) PURGE=1 ;;
	-h | --help)
		usage
		exit 0
		;;
	*)
		echo "remove.sh: unknown argument: $arg" >&2
		usage >&2
		exit 2
		;;
	esac
done

if [ -z "${HOME:-}" ]; then
	echo "remove.sh: HOME is not set" >&2
	exit 1
fi
if [ "$DRY" -eq 0 ] && [ "$(uname -s)" != "Darwin" ]; then
	echo "remove.sh: this script removes a macOS LaunchAgent; see docs/PLATFORMS.md for Linux and Windows" >&2
	exit 1
fi

CONF_DIR="$HOME/Library/Application Support/agent-monitor"
BIN="$CONF_DIR/agent-monitor"
LOG_DIR="$HOME/Library/Logs/agent-monitor"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
UID_NOW="$(id -u)"

step() {
	if [ "$DRY" -eq 1 ]; then
		printf 'would: %s\n' "$*"
	else
		printf '==> %s\n' "$*"
	fi
}

if [ "$DRY" -eq 1 ]; then
	echo "Dry run: nothing is stopped or deleted."
fi

step "stop the agent: launchctl bootout gui/$UID_NOW/$LABEL"
if [ "$DRY" -eq 0 ]; then
	launchctl bootout "gui/$UID_NOW/$LABEL" 2>/dev/null || echo "(the agent was not running)"
fi

step "delete $PLIST"
step "delete $BIN"
if [ "$DRY" -eq 0 ]; then
	rm -f "$PLIST" "$BIN" "$BIN.new"
fi

if [ "$PURGE" -eq 1 ]; then
	step "delete the logs in $LOG_DIR"
	if [ "$DRY" -eq 0 ]; then
		rm -rf "$LOG_DIR"
	fi
else
	step "keep the logs in $LOG_DIR (--purge deletes them)"
fi
step "keep $CONF_DIR/config.json and the sync-config.sh hook"

if [ "$DRY" -eq 1 ]; then
	echo "Dry run finished; nothing was changed."
else
	echo "agent-monitor was removed."
fi
