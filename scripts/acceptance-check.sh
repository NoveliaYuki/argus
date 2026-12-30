#!/bin/sh
# Scripted acceptance checks of a real, running binary:
#
#   1. idle CPU: with no browser connected the program uses (almost) no CPU;
#   2. no outbound connection: while pages watch every live stream (bots,
#      containers, PR drafts), the program's only internet sockets are its
#      own listener on 127.0.0.1 and the connections accepted on it;
#   3. idle again after the last page left.
#
#   scripts/acceptance-check.sh        (or: make acceptance)
#
# It builds the program into a temporary folder and runs it there with an
# invented demo team, HOME pointed at that folder, a random free port and a
# container socket path that does not exist (so no real runtime is
# touched). It stops what it started by process id. Needs curl, and lsof for
# step 2 (macOS has both).
set -eu

REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/agent-monitor-accept.XXXXXX")"
PID=""
CURLS=""
FAIL=0

cleanup() {
	for p in $CURLS; do kill "$p" 2>/dev/null || true; done
	if [ -n "$PID" ]; then kill "$PID" 2>/dev/null || true; fi
	rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

ok() { printf 'ok    %s\n' "$*"; }
bad() {
	printf 'FAIL  %s\n' "$*"
	FAIL=1
}

# cpu_ms prints the CPU time (user + system) of $PID in milliseconds.
cpu_ms() {
	if [ -r "/proc/$PID/stat" ]; then
		hz="$(getconf CLK_TCK 2>/dev/null || echo 100)"
		awk -v hz="$hz" '{ sub(/^.*\) /, ""); print int(($12 + $13) * 1000 / hz) }' "/proc/$PID/stat"
	else
		# macOS ps: [[dd-]hh:]mm:ss.cc
		ps -o time= -p "$PID" | awk '{
			n = split($1, p, ":"); s = 0
			for (i = 1; i <= n; i++) { v = p[i]; sub(/^[0-9]+-/, "", v); s = s * 60 + v }
			print int(s * 1000 + 0.5) }'
	fi
}

echo "building into $WORK"
(cd "$REPO" && CGO_ENABLED=0 go build -o "$WORK/agent-monitor" ./cmd/agent-monitor)
mkdir -p "$WORK/home" "$WORK/drafts"
cat >"$WORK/config.json" <<EOF
{
  "version": 1,
  "source": { "kind": "demo" },
  "containers": { "socket": "$WORK/no-runtime.sock" },
  "prDrafts": { "dir": "$WORK/drafts" },
  "bots": [
    { "id": "conductor", "name": "Conductor", "role": "coordinator" },
    { "id": "lumen", "name": "Lumen", "parent": "conductor", "role": "lead", "team": "lumen" },
    { "id": "lumen-builder", "name": "Lumen-Builder", "parent": "lumen", "role": "builder", "team": "lumen" },
    { "id": "lumen-reviewer", "name": "Lumen-Reviewer", "parent": "lumen", "role": "reviewer", "team": "lumen" }
  ]
}
EOF

HOME="$WORK/home" XDG_CONFIG_HOME="$WORK/home/xdg" AGENT_MONITOR_CONFIG="" AGENT_MONITOR_PORT="" \
	DOCKER_HOST="" "$WORK/agent-monitor" -config "$WORK/config.json" -port 0 >"$WORK/out.log" 2>&1 &
PID=$!
URL=""
i=0
while [ -z "$URL" ] && [ $i -lt 100 ]; do
	URL="$(sed -n 's/.*running at \(http:\/\/127\.0\.0\.1:[0-9]*\/\).*/\1/p' "$WORK/out.log" | head -n 1)"
	[ -n "$URL" ] || sleep 0.1
	i=$((i + 1))
done
if [ -z "$URL" ]; then
	cat "$WORK/out.log"
	echo "the program did not start" >&2
	exit 2
fi
PORT="$(printf '%s' "$URL" | sed 's/.*:\([0-9]*\)\/$/\1/')"
if [ "$PORT" = "7842" ]; then
	echo "refusing to check on port 7842" >&2
	exit 2
fi
echo "program: $URL (pid $PID)"

idle_check() {
	label="$1"
	sleep 2
	a="$(cpu_ms)"
	sleep 10
	b="$(cpu_ms)"
	used=$((b - a))
	if [ "$used" -le 50 ]; then
		ok "$label: ${used} ms of CPU in 10 s with no browser connected (limit 50 ms, 0.5%)"
	else
		bad "$label: ${used} ms of CPU in 10 s with no browser connected (limit 50 ms)"
	fi
}

# 1. Idle right after start.
idle_check "idle after start"

# 2. Watched: every live stream open; list the program's internet sockets.
for path in api/stream api/containers/stream api/prdrafts/stream; do
	curl -sN -o /dev/null "$URL$path" &
	CURLS="$CURLS $!"
done
if command -v lsof >/dev/null 2>&1; then
	foreign=""
	samples=0
	a="$(cpu_ms)"
	for s in 1 2 3 4 5 6 7 8; do
		sleep 1
		lsof -nP -a -p "$PID" -i >"$WORK/lsof.txt" 2>/dev/null || true
		samples=$((samples + 1))
		# NAME is the last column (before an optional "(STATE)").
		bad_lines="$(awk -v own="127.0.0.1:$PORT" 'NR > 1 {
			name = $(NF); if (name ~ /^\(/) name = $(NF - 1)
			split(name, ends, "->")
			if (ends[1] != own) print }' "$WORK/lsof.txt")"
		if [ -n "$bad_lines" ]; then foreign="$foreign$bad_lines
"; fi
	done
	b="$(cpu_ms)"
	n="$(awk 'NR > 1' "$WORK/lsof.txt" | wc -l | tr -d ' ')"
	if [ -z "$foreign" ]; then
		ok "no outbound connection: $samples listings while watched, every socket is the listener on 127.0.0.1:$PORT or accepted on it ($n in the last one)"
	else
		bad "a socket that is not the program's own listener:"
		printf '%s' "$foreign"
	fi
	echo "      (CPU while three streams were open for 8 s: $((b - a)) ms)"
else
	echo "skip  no outbound connection: lsof is not installed"
	sleep 8
fi
for p in $CURLS; do kill "$p" 2>/dev/null || true; done
CURLS=""

# 3. Idle again once the pages are gone.
idle_check "idle after the last page left"

kill "$PID" 2>/dev/null || true
wait "$PID" 2>/dev/null || true
PID=""
if [ "$FAIL" -ne 0 ]; then
	echo "acceptance checks failed"
	exit 1
fi
echo "all acceptance checks passed"
