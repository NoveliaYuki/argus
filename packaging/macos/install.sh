#!/bin/sh
# Installs or updates the server as a macOS LaunchAgent for this user.
#
#   packaging/macos/install.sh [--dry-run]
#
# Steps, in order (each is printed before it runs):
#   1. run the optional local hook sync-config.sh from the configuration
#      folder (for example to regenerate config.json from a bot registry);
#   2. build a new binary into a temporary folder;
#   3. validate the configuration with the NEW binary; on any problem stop
#      here, so the running monitor and its binary stay as they are;
#   4. put the binary into the configuration folder;
#   5. write the LaunchAgent (label local.agent-monitor) and check it;
#   6. restart the agent;
#   7. wait until the page answers on 127.0.0.1.
#
# Folders: binary and config.json in ~/Library/Application Support/agent-monitor/,
# logs in ~/Library/Logs/agent-monitor/, the agent in ~/Library/LaunchAgents/.
#
# --dry-run prints every step (and the LaunchAgent it would write) without
# running, building, writing or starting anything.
set -eu

LABEL="local.agent-monitor"
DRY=0

usage() {
	# The comment block at the top of this file, without the "#".
	awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
}

for arg in "$@"; do
	case "$arg" in
	--dry-run | -n) DRY=1 ;;
	-h | --help)
		usage
		exit 0
		;;
	*)
		echo "install.sh: unknown argument: $arg" >&2
		usage >&2
		exit 2
		;;
	esac
done

if [ -z "${HOME:-}" ]; then
	echo "install.sh: HOME is not set" >&2
	exit 1
fi
if [ "$DRY" -eq 0 ] && [ "$(uname -s)" != "Darwin" ]; then
	echo "install.sh: this script installs a macOS LaunchAgent; see docs/PLATFORMS.md for Linux and Windows" >&2
	exit 1
fi

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
CONF_DIR="$HOME/Library/Application Support/agent-monitor"
CONFIG="$CONF_DIR/config.json"
HOOK="$CONF_DIR/sync-config.sh"
BIN="$CONF_DIR/agent-monitor"
LOG_DIR="$HOME/Library/Logs/agent-monitor"
AGENTS="$HOME/Library/LaunchAgents"
PLIST="$AGENTS/$LABEL.plist"
UID_NOW="$(id -u)"

step() {
	if [ "$DRY" -eq 1 ]; then
		printf 'would: %s\n' "$*"
	else
		printf '==> %s\n' "$*"
	fi
}

# xml escapes text for the property list.
xml() {
	printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g'
}

# port_of prints the "port" of a JSON settings text (7842 when there is none).
port_of() {
	p="$(sed -n 's/^[[:space:]]*"port"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' | head -n 1)"
	printf '%s\n' "${p:-7842}"
}

# The agent runs the binary without flags: it reads config.json from its
# default place (the configuration folder above), or shows the demo team
# while there is none.
plist() {
	cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>$LABEL</string>
	<key>ProgramArguments</key>
	<array>
		<string>$(xml "$BIN")</string>
	</array>
	<key>EnvironmentVariables</key>
	<dict>
		<key>PATH</key>
		<string>$(xml "$AGENT_PATH")</string>
	</dict>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<dict>
		<key>SuccessfulExit</key>
		<false/>
	</dict>
	<key>ThrottleInterval</key>
	<integer>10</integer>
	<key>ProcessType</key>
	<string>Background</string>
	<key>StandardOutPath</key>
	<string>$(xml "$LOG_DIR/agent-monitor.log")</string>
	<key>StandardErrorPath</key>
	<string>$(xml "$LOG_DIR/agent-monitor.log")</string>
</dict>
</plist>
EOF
}

# The agent finds orca and the container tools on the PATH of this shell.
AGENT_PATH="${PATH:-/usr/bin:/bin:/usr/sbin:/sbin}"

if [ "$DRY" -eq 1 ]; then
	echo "Dry run: nothing is run, built, written or started."
fi

# 1. The optional local hook.
if [ -f "$HOOK" ]; then
	step "run the local hook $HOOK"
	if [ "$DRY" -eq 0 ]; then
		# An executable hook runs as its own program (its #! line picks the
		# shell); otherwise sh runs it.
		if [ -x "$HOOK" ]; then
			hook_ok() { (cd "$CONF_DIR" && "$HOOK"); }
		else
			hook_ok() { (cd "$CONF_DIR" && /bin/sh "$HOOK"); }
		fi
		if ! hook_ok; then
			echo "install.sh: the hook $HOOK failed; nothing was changed" >&2
			exit 1
		fi
	fi
else
	step "skip the local hook (no $HOOK)"
fi

# 2. Build.
WORK=""
cleanup() {
	if [ -n "$WORK" ]; then rm -rf "$WORK"; fi
}
trap cleanup EXIT INT TERM
NEW="(new binary)"
step "build a new binary from $REPO"
if [ "$DRY" -eq 0 ]; then
	WORK="$(mktemp -d "${TMPDIR:-/tmp}/agent-monitor-install.XXXXXX")"
	NEW="$WORK/agent-monitor"
	version="$(cd "$REPO" && git describe --tags --always --dirty 2>/dev/null || echo dev)"
	(cd "$REPO" && CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=$version" -o "$NEW" ./cmd/agent-monitor)
fi

# 3. Validate with the new binary before anything is replaced.
if [ -f "$CONFIG" ]; then
	step "check $CONFIG with the new binary (stop on any problem)"
	if [ "$DRY" -eq 0 ]; then
		if ! "$NEW" check -config "$CONFIG"; then
			echo "install.sh: the configuration has problems (see above); the installed monitor was left as it is" >&2
			exit 1
		fi
		PORT="$("$NEW" print -config "$CONFIG" 2>/dev/null | port_of)"
	else
		PORT="$(port_of <"$CONFIG")"
	fi
else
	step "no $CONFIG yet: the monitor starts in demo mode with an invented team"
	PORT=7842
fi
if [ -n "${AGENT_MONITOR_PORT:-}" ]; then
	echo "Note: AGENT_MONITOR_PORT is set in this shell, but the agent does not inherit it; it uses port $PORT."
fi

# 4. The binary.
step "create $CONF_DIR and $LOG_DIR"
step "install the binary as $BIN"
if [ "$DRY" -eq 0 ]; then
	mkdir -p "$CONF_DIR" "$LOG_DIR" "$AGENTS"
	cp "$NEW" "$BIN.new"
	chmod 755 "$BIN.new"
	mv -f "$BIN.new" "$BIN"
fi

# 5. The LaunchAgent.
step "write the LaunchAgent $PLIST and check it with plutil"
if [ "$DRY" -eq 1 ]; then
	echo "----- $PLIST -----"
	plist
	echo "-----"
else
	plist >"$PLIST.new"
	plutil -lint "$PLIST.new" >/dev/null
	mv -f "$PLIST.new" "$PLIST"
fi

# 6. Restart.
step "stop the running agent: launchctl bootout gui/$UID_NOW/$LABEL"
step "start the agent: launchctl bootstrap gui/$UID_NOW $PLIST"
if [ "$DRY" -eq 0 ]; then
	launchctl bootout "gui/$UID_NOW/$LABEL" 2>/dev/null || true
	# bootout returns before the old process is gone; give it a moment.
	i=0
	while launchctl print "gui/$UID_NOW/$LABEL" >/dev/null 2>&1 && [ $i -lt 20 ]; do
		sleep 0.5
		i=$((i + 1))
	done
	launchctl bootstrap "gui/$UID_NOW" "$PLIST"
fi

# 7. Wait for the page.
URL="http://127.0.0.1:$PORT/"
step "wait until $URL answers (up to 30 seconds)"
if [ "$DRY" -eq 0 ]; then
	i=0
	until curl -fsS -o /dev/null --max-time 2 "$URL" 2>/dev/null; do
		i=$((i + 1))
		if [ $i -ge 30 ]; then
			echo "install.sh: the page did not answer; see $LOG_DIR/agent-monitor.log" >&2
			exit 1
		fi
		sleep 1
	done
	echo "agent-monitor is running at $URL"
else
	echo "Dry run finished; nothing was changed."
fi
