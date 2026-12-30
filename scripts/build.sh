#!/bin/sh
# Builds bin/agent-monitor (bin/agent-monitor.exe for Windows targets) with the
# web interface embedded. Set GOOS/GOARCH to cross-compile and VERSION to
# override the version stamped into the binary.
set -eu

cd "$(dirname "$0")/.."

version="${VERSION:-}"
if [ -z "$version" ]; then
	version="$(git describe --tags --always --dirty 2>/dev/null || echo dev)"
fi

out="bin/agent-monitor"
if [ "$(go env GOOS)" = "windows" ]; then
	out="$out.exe"
fi

mkdir -p bin
CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=$version" -o "$out" ./cmd/agent-monitor
echo "built $out ($version)"
