#!/bin/sh
# Prints the server port for a mygo.json: updates.url's port when set
# (https://127.0.0.1:<port>/updates), or 7850 when updates.github is set
# (owner/repo). Fails when neither is valid.
#
#   app/scripts/update-port.sh app/mygo.json
set -eu

url="$(plutil -extract updates.url raw -o - "$1" 2>/dev/null)" || url=
if [ -n "$url" ]; then
	port="$(printf '%s\n' "$url" | sed -n 's|^https://127\.0\.0\.1:\([1-9][0-9]\{0,4\}\)/updates$|\1|p')"
	if [ -z "$port" ] || [ "$port" -gt 65535 ]; then
		echo "update-port.sh: updates.url in $1 is not https://127.0.0.1:<port>/updates: $url" >&2
		exit 1
	fi
	echo "$port"
	exit 0
fi

github="$(plutil -extract updates.github raw -o - "$1" 2>/dev/null)" || github=
if [ -n "$github" ]; then
	if ! printf '%s\n' "$github" | grep -Eqx '[^/[:space:]]+/[^/[:space:]]+'; then
		echo "update-port.sh: updates.github in $1 is not owner/repo: $github" >&2
		exit 1
	fi
	echo "7850"
	exit 0
fi

echo "update-port.sh: $1 has neither updates.url nor updates.github" >&2
exit 1
