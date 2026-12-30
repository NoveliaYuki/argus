#!/bin/sh
# Prints the port of updates.url in a mygo.json: the one port that every build
# carrying the updates key asks (bundle.sh, release.sh). Fails when the address
# is not the monitor's, https://127.0.0.1:<port>/updates.
#
#   app/scripts/update-port.sh app/mygo.json
set -eu

url="$(plutil -extract updates.url raw -o - "$1" 2>/dev/null)" || url=
port="$(printf '%s\n' "$url" | sed -n 's|^https://127\.0\.0\.1:\([1-9][0-9]\{0,4\}\)/updates$|\1|p')"
if [ -z "$port" ] || [ "$port" -gt 65535 ]; then
	echo "update-port.sh: updates.url in $1 is not https://127.0.0.1:<port>/updates: $url" >&2
	exit 1
fi
echo "$port"
