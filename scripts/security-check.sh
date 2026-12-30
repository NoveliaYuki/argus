#!/bin/sh
# Security checks for agent-monitor: secret scanning (gitleaks), dependency
# vulnerability scanning (trivy), and static analysis (opengrep).
#
#   scripts/security-check.sh [MODE] [--strict] [--state-file PATH] [--on-new-finding CMD]
#
# Modes (default: --full):
#   --precommit     fast staged secret scan (gitleaks protect --staged, <1s)
#   --full          gitleaks (no-git), trivy (go.mod, app/go.mod), opengrep
#   --gitleaks      full working-tree secret scan (gitleaks detect --no-git)
#   --trivy         fixable HIGH,CRITICAL vuln scan on go.mod and app/go.mod
#   --trivy-weekly  weekly full trivy scan (updates DB; all severities report
#                   plus fixable HIGH,CRITICAL gate and repo misconfig check)
#   --opengrep      tuned Error-level Go/JS rules (.opengrep/rules.yml)
#
# Options:
#   --strict              exit 2 if a tool binary is missing instead of skipping
#   --state-file PATH     (--trivy-weekly) track seen Target:VulnerabilityID:Severity
#                         lines in PATH; removes PATH when no vulnerabilities remain
#   --on-new-finding CMD  (--trivy-weekly, requires --state-file) run CMD once when
#                         new findings appear (TRIVY_NEW_FINDINGS_FILE and stdin)
#   -h, --help            show this help
#
# Exit status: 0 clean (or skipped when tool absent without --strict),
# 1 on any finding, 2 on usage error or missing tool with --strict.
set -eu

MODE=""
STRICT=0
STATE_FILE=""
ON_NEW_FINDING=""

set_mode() {
	if [ -n "$MODE" ]; then
		echo "security-check: choose one mode (got --$MODE and --$1)" >&2
		exit 2
	fi
	MODE="$1"
}

while [ $# -gt 0 ]; do
	case "$1" in
	--precommit) set_mode precommit ;;
	--full) set_mode full ;;
	--gitleaks) set_mode gitleaks ;;
	--trivy) set_mode trivy ;;
	--trivy-weekly) set_mode trivy-weekly ;;
	--opengrep) set_mode opengrep ;;
	--strict) STRICT=1 ;;
	--state-file)
		if [ $# -lt 2 ] || [ -z "$2" ]; then
			echo "security-check: --state-file requires a non-empty path" >&2
			exit 2
		fi
		STATE_FILE="$2"
		shift
		;;
	--on-new-finding)
		if [ $# -lt 2 ] || [ -z "$2" ]; then
			echo "security-check: --on-new-finding requires a non-empty command" >&2
			exit 2
		fi
		ON_NEW_FINDING="$2"
		shift
		;;
	-h | --help)
		awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
		exit 0
		;;
	*)
		echo "security-check: unknown argument: $1" >&2
		exit 2
		;;
	esac
	shift
done

[ -n "$MODE" ] || MODE="full"

if [ -n "$STATE_FILE" ] || [ -n "$ON_NEW_FINDING" ]; then
	if [ "$MODE" != "trivy-weekly" ]; then
		echo "security-check: --state-file and --on-new-finding require --trivy-weekly" >&2
		exit 2
	fi
fi
if [ -n "$ON_NEW_FINDING" ] && [ -z "$STATE_FILE" ]; then
	echo "security-check: --on-new-finding requires --state-file" >&2
	exit 2
fi
if [ -n "$STATE_FILE" ]; then
	case "$STATE_FILE" in
	/*) ;;
	*) STATE_FILE="$PWD/$STATE_FILE" ;;
	esac
fi

TMP_DIR=""
cleanup() {
	if [ -n "$TMP_DIR" ]; then
		rm -rf "$TMP_DIR"
	fi
}
trap cleanup EXIT

REPO="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO"

STATUS=0
note() {
	# Worst status wins: 2 (error / strict missing tool) > 1 (finding) > 0 (clean).
	if [ "$1" -eq 2 ] || { [ "$1" -eq 1 ] && [ "$STATUS" -ne 2 ]; }; then
		STATUS=$1
	fi
}

require_tool() {
	tool="$1"
	if command -v "$tool" >/dev/null 2>&1; then
		return 0
	fi
	if [ "$STRICT" -eq 1 ]; then
		echo "security-check: $tool is not installed (--strict)" >&2
		note 2
		return 1
	fi
	echo "security-check: $tool not installed, skipping"
	return 1
}

run_gitleaks_precommit() {
	require_tool gitleaks || return 0
	echo "==> gitleaks (staged)"
	code=0
	gitleaks protect --staged --redact --no-banner --config .gitleaks.toml --source . || code=$?
	if [ "$code" -ne 0 ]; then
		note 1
	fi
}

run_gitleaks_full() {
	require_tool gitleaks || return 0
	echo "==> gitleaks (working tree, --no-git)"
	code=0
	gitleaks detect --no-git --redact --no-banner --config .gitleaks.toml --source . || code=$?
	if [ "$code" -ne 0 ]; then
		note 1
	fi
}

run_trivy_gate() {
	require_tool trivy || return 0
	for mod in go.mod app/go.mod; do
		if [ ! -f "$mod" ]; then
			echo "security-check: missing $mod" >&2
			note 2
			continue
		fi
		echo "==> trivy ($mod, fixable HIGH/CRITICAL)"
		code=0
		trivy fs --scanners vuln --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 --quiet "$mod" || code=$?
		if [ "$code" -ne 0 ]; then
			note 1
		fi
	done
}

parse_trivy_json() {
	json_file="$1"
	[ -s "$json_file" ] || return 0
	if command -v python3 >/dev/null 2>&1; then
		python3 - "$json_file" <<'PY'
import json, sys

with open(sys.argv[1], encoding="utf-8") as fh:
    raw = fh.read().strip()
if not raw:
    sys.exit(0)
data = json.loads(raw)
for res in data.get("Results") or []:
    target = res.get("Target") or ""
    for vuln in res.get("Vulnerabilities") or []:
        vid = vuln.get("VulnerabilityID") or ""
        sev = vuln.get("Severity") or "UNKNOWN"
        if vid:
            print(f"{target}:{vid}:{sev}")
PY
	elif command -v jq >/dev/null 2>&1; then
		jq -r '(.Results // [])[] | (.Target // "") as $t | (.Vulnerabilities // [])[] | select(.VulnerabilityID) | "\($t):\(.VulnerabilityID):\(.Severity // "UNKNOWN")"' "$json_file"
	else
		echo "security-check: python3 or jq is required to parse trivy JSON output" >&2
		return 2
	fi
}

write_state_atomic() {
	src="$1"
	dst="$2"
	dst_dir="$(dirname "$dst")"
	mkdir -p "$dst_dir"
	tmp_state="$(mktemp "$dst_dir/.trivy-state.XXXXXX")"
	if ! cp "$src" "$tmp_state" || ! mv "$tmp_state" "$dst"; then
		rm -f "$tmp_state"
		return 1
	fi
}

sync_trivy_state() {
	current_findings="$1"
	if [ ! -s "$current_findings" ]; then
		rm -f "$STATE_FILE"
		return 0
	fi
	prev_findings="$TMP_DIR/prev-findings.txt"
	new_findings="$TMP_DIR/new-findings.txt"
	if [ -f "$STATE_FILE" ]; then
		LC_ALL=C sort -u "$STATE_FILE" >"$prev_findings"
	else
		: >"$prev_findings"
	fi
	LC_ALL=C comm -23 "$current_findings" "$prev_findings" >"$new_findings"
	if [ -s "$new_findings" ]; then
		count="$(wc -l <"$new_findings" | tr -d ' ')"
		echo "==> trivy weekly: $count new finding(s)"
		if [ -n "$ON_NEW_FINDING" ]; then
			hook_rc=0
			TRIVY_NEW_FINDINGS_FILE="$new_findings" sh -c "$ON_NEW_FINDING" <"$new_findings" || hook_rc=$?
			if [ "$hook_rc" -ne 0 ]; then
				echo "security-check: --on-new-finding command failed (exit $hook_rc)" >&2
				note 2
				return 0
			fi
		fi
		write_state_atomic "$current_findings" "$STATE_FILE"
	elif [ ! -f "$STATE_FILE" ] || ! cmp -s "$current_findings" "$prev_findings"; then
		write_state_atomic "$current_findings" "$STATE_FILE"
	fi
}

run_trivy_weekly() {
	require_tool trivy || return 0
	echo "==> trivy weekly (updating vulnerability DB)"
	code=0
	trivy fs --download-db-only --quiet || code=$?
	if [ "$code" -ne 0 ]; then
		echo "security-check: trivy DB update failed" >&2
		note 2
		return 0
	fi
	raw_findings=""
	json_scan_failed=0
	if [ -n "$STATE_FILE" ]; then
		TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/security-check.XXXXXX")"
		raw_findings="$TMP_DIR/raw-findings.txt"
		: >"$raw_findings"
	fi
	for mod in go.mod app/go.mod; do
		if [ ! -f "$mod" ]; then
			echo "security-check: missing $mod" >&2
			note 2
			json_scan_failed=1
			continue
		fi
		echo "==> trivy weekly report ($mod, all severities including unfixed)"
		trivy fs --scanners vuln --severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL --skip-db-update --exit-code 0 --quiet "$mod" || true
		if [ -n "$STATE_FILE" ]; then
			json_out="$TMP_DIR/trivy-$(printf '%s' "$mod" | tr '/' '_').json"
			json_rc=0
			trivy fs --scanners vuln --severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL --skip-db-update --format json --exit-code 0 --quiet "$mod" >"$json_out" || json_rc=$?
			if [ "$json_rc" -ne 0 ]; then
				echo "security-check: trivy JSON scan failed for $mod" >&2
				note 2
				json_scan_failed=1
			elif ! parse_trivy_json "$json_out" >>"$raw_findings"; then
				echo "security-check: failed to parse trivy JSON for $mod" >&2
				note 2
				json_scan_failed=1
			fi
		fi
		echo "==> trivy weekly gate ($mod, fixable HIGH/CRITICAL)"
		code=0
		trivy fs --scanners vuln --severity HIGH,CRITICAL --ignore-unfixed --skip-db-update --exit-code 1 --quiet "$mod" || code=$?
		if [ "$code" -ne 0 ]; then
			note 1
		fi
	done
	if [ -n "$STATE_FILE" ] && [ "$json_scan_failed" -eq 0 ]; then
		current_findings="$TMP_DIR/current-findings.txt"
		LC_ALL=C sort -u "$raw_findings" >"$current_findings"
		sync_trivy_state "$current_findings"
	fi
	echo "==> trivy weekly misconfig check (.)"
	code=0
	trivy fs --scanners misconfig --severity MEDIUM,HIGH,CRITICAL \
		--skip-db-update \
		--skip-dirs internal/prdrafts/thirdparty \
		--skip-dirs devtools/node_modules \
		--skip-dirs build \
		--skip-dirs bin \
		--skip-dirs dist \
		--exit-code 1 --quiet "$REPO" || code=$?
	if [ "$code" -ne 0 ]; then
		note 1
	fi
}

run_opengrep() {
	require_tool opengrep || return 0
	echo "==> opengrep (Go/JS ERROR rules)"
	code=0
	opengrep scan \
		--config .opengrep/rules.yml \
		--severity ERROR \
		--error \
		--exclude internal/prdrafts/thirdparty \
		--exclude devtools/node_modules \
		--exclude build \
		--exclude bin \
		--exclude dist \
		. || code=$?
	if [ "$code" -ne 0 ]; then
		note 1
	fi
}

case "$MODE" in
precommit)
	run_gitleaks_precommit
	;;
full)
	run_gitleaks_full
	run_trivy_gate
	run_opengrep
	;;
gitleaks)
	run_gitleaks_full
	;;
trivy)
	run_trivy_gate
	;;
trivy-weekly)
	run_trivy_weekly
	;;
opengrep)
	run_opengrep
	;;
esac

if [ "$STATUS" -ne 0 ]; then
	echo "security-check: failed (exit $STATUS)" >&2
else
	echo "security-check: ok"
fi
exit "$STATUS"
