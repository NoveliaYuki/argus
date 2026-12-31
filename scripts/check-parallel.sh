#!/bin/sh
# Runs the independent gates of `make check` in parallel while keeping each
# gate's output buffered in deterministic order.
#
# Output order when all gates pass matches the sequential `make check`:
#   fmt, vet, cross, types, lint, cover, browser-parse, privacy, security, app
#
# When any gate fails, passing gates print first and failing gates print last
# (under clear headers) so tail-based callers always see the failure details.
set -eu

repo="$(cd "$(dirname "$0")/.." && pwd)"
make_bin="${MAKE:-make}"
work="$(mktemp -d "${TMPDIR:-/tmp}/check-parallel.XXXXXX")"
pids=""
interrupted=0

stop_all() {
	for pid in $pids; do
		kill "$pid" 2>/dev/null || true
	done
}

cleanup() {
	rc=$?
	if [ "$interrupted" -ne 0 ]; then
		stop_all
		wait 2>/dev/null || true
	fi
	rm -rf "$work"
	exit "$rc"
}

trap cleanup EXIT
trap 'interrupted=1; exit 130' INT
trap 'interrupted=1; exit 143' TERM

# Make flags from a parent `make -j` must not leak into independent sub-makes.
unset MAKEFLAGS MFLAGS

order="fmt vet cross types lint cover browser-parse privacy security app"

run_gate() {
	name="$1"
	shift
	(
		rc=0
		"$@" >"$work/$name.log" 2>&1 || rc=$?
		printf '%s\n' "$rc" >"$work/$name.rc"
	) &
	pids="$pids $!"
}

go_var="${GO:-go}"
node_var="${NODE:-node}"
cover_min="${COVER_MIN:-90}"
test_timeout="${TEST_TIMEOUT:-20m}"
priv_theme="${AGENT_MONITOR_PRIVATE_THEME:-}"
priv_terms="${AGENT_MONITOR_FORBIDDEN_TERMS:-}"
security_strict="${SECURITY_STRICT:-1}"

run_gate fmt "$make_bin" --no-print-directory -C "$repo" fmt \
	"NODE=$node_var"
run_gate vet "$make_bin" --no-print-directory -C "$repo" vet \
	"GO=$go_var"
run_gate cross "$make_bin" --no-print-directory -C "$repo" cross \
	"GO=$go_var"
run_gate types "$make_bin" --no-print-directory -C "$repo" types \
	"NODE=$node_var"
run_gate lint "$make_bin" --no-print-directory -C "$repo" lint \
	"GO=$go_var" "NODE=$node_var"
run_gate cover "$make_bin" --no-print-directory -C "$repo" cover \
	"GO=$go_var" "COVER_MIN=$cover_min" "TEST_TIMEOUT=$test_timeout"
run_gate browser-parse "$make_bin" --no-print-directory -C "$repo" browser-parse \
	"NODE=$node_var"
run_gate privacy "$make_bin" --no-print-directory -C "$repo" privacy \
	"AGENT_MONITOR_PRIVATE_THEME=$priv_theme" \
	"AGENT_MONITOR_FORBIDDEN_TERMS=$priv_terms"
if [ "$security_strict" = "0" ]; then
	run_gate security sh "$repo/scripts/security-check.sh" --full
else
	run_gate security sh "$repo/scripts/security-check.sh" --full --strict
fi
run_gate app "$make_bin" --no-print-directory -C "$repo/app" vet cover \
	"GO=$go_var" "COVER_MIN=$cover_min" "TEST_TIMEOUT=$test_timeout"

wait

failed=""
exit_code=0
for name in $order; do
	rc="$(cat "$work/$name.rc" 2>/dev/null || echo 1)"
	if [ "$rc" -ne 0 ]; then
		failed="$failed $name"
		if [ "$exit_code" -eq 0 ]; then
			exit_code="$rc"
		fi
	fi
done

if [ -z "$failed" ]; then
	for name in $order; do
		cat "$work/$name.log"
	done
	exit 0
fi

for name in $order; do
	rc="$(cat "$work/$name.rc" 2>/dev/null || echo 1)"
	if [ "$rc" -eq 0 ]; then
		cat "$work/$name.log"
	fi
done

for name in $failed; do
	rc="$(cat "$work/$name.rc" 2>/dev/null || echo 1)"
	echo "=== FAILED: $name (exit $rc) ==="
	cat "$work/$name.log"
done
echo "check-parallel: failed:$failed"
exit "$exit_code"
