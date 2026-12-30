#!/bin/sh
# Privacy check of the working tree, part of `make check`: nothing of a
# private theme pack and no forbidden term may be in the repository.
#
#   scripts/privacy-check.sh [--repo DIR]
#
# Its inputs come only from the environment, both outside the repository:
#   AGENT_MONITOR_PRIVATE_THEME    a private theme pack folder
#   AGENT_MONITOR_FORBIDDEN_TERMS  a term list (see scan-forbidden.sh)
# With neither set it says in one line that it is skipped, and passes.
# `make check` also takes them from an optional local.mk in the repository
# folder (see the Makefile). When that file exists it must hold only those
# two settings (blank lines and # comments aside) and git must ignore it;
# otherwise the check refuses to run (it names only the line).
#
# It scans the working tree: tracked files and untracked files that are
# not ignored, their contents and (for terms) their names. The git history
# is scanned separately, by hand (scripts/scan-forbidden.sh). It fails when
# a file of the repository
#   - has the same content as a file of the private pack (its .git folder
#     and empty files left out),
#   - holds the path data (d="...", 40 characters or more) of one of the
#     pack's drawings, also when it is spread over other lines,
#   - holds a line of 40 or more characters of one of the pack's .json or
#     .css files (surrounding spaces left out),
#   - or holds a forbidden term (scan-forbidden.sh --tree-only).
#
# It prints places only ("tree: docs/x.md: line 12"), never the matching
# text, the private pack's file names or contents, or the terms. Exit
# status: 0 clean (or skipped), 1 on any hit, 2 when it cannot run (for
# example a pack folder or term list inside the repository).
set -eu

REPO=""
while [ $# -gt 0 ]; do
	case "$1" in
	--repo)
		[ $# -ge 2 ] || { echo "privacy-check: --repo needs a folder" >&2; exit 2; }
		REPO="$2"
		shift 2
		;;
	-h | --help)
		awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
		exit 0
		;;
	*)
		echo "privacy-check: unknown argument: $1 (the inputs come from the environment)" >&2
		exit 2
		;;
	esac
done

SCRIPTS="$(cd "$(dirname "$0")" && pwd)"

# local.mk names private places of this machine: only the two paths, and
# never published.
LOCAL_DIR="${REPO:-$SCRIPTS/..}"
if [ -f "$LOCAL_DIR/local.mk" ]; then
	bad="$(tr -d '\r' <"$LOCAL_DIR/local.mk" | awk '
		/^[ \t]*$/ || /^[ \t]*#/ { next }
		/^[ \t]*AGENT_MONITOR_(PRIVATE_THEME|FORBIDDEN_TERMS)[ \t]*[:?]?=[ \t]*[^ \t$\\;#][^$\\;#]*$/ { next }
		{ print NR; exit }')"
	if [ -n "$bad" ]; then
		echo "privacy-check: local.mk may hold only the two paths (AGENT_MONITOR_PRIVATE_THEME = ... and AGENT_MONITOR_FORBIDDEN_TERMS = ...); line $bad is something else" >&2
		exit 2
	fi
	if (cd "$LOCAL_DIR" && git ls-files --error-unmatch local.mk >/dev/null 2>&1); then
		echo "privacy-check: local.mk is tracked by git; remove it from the index (git rm --cached local.mk)" >&2
		exit 2
	fi
	if ! (cd "$LOCAL_DIR" && git check-ignore -q local.mk); then
		echo "privacy-check: git does not ignore local.mk; add /local.mk to .gitignore" >&2
		exit 2
	fi
fi

PACK="${AGENT_MONITOR_PRIVATE_THEME:-}"
TERMS="${AGENT_MONITOR_FORBIDDEN_TERMS:-}"
case "$PACK" in
"~/"*) PACK="$HOME/${PACK#??}" ;;
esac
case "$TERMS" in
"~/"*) TERMS="$HOME/${TERMS#??}" ;;
esac

if [ -z "$PACK" ] && [ -z "$TERMS" ]; then
	echo "privacy check skipped: AGENT_MONITOR_PRIVATE_THEME and AGENT_MONITOR_FORBIDDEN_TERMS are not set (a private theme pack folder and a term list, both outside the repository)"
	exit 0
fi

if [ -z "$REPO" ]; then
	REPO="$SCRIPTS/.."
fi
REPO="$(cd "$REPO" && git rev-parse --show-toplevel 2>/dev/null)" || {
	echo "privacy-check: not a git repository" >&2
	exit 2
}
REPO_REAL="$(cd "$REPO" && pwd -P)"

STATUS=0
note() {
	# The worst exit status wins: 2 (cannot run) over 1 (hits) over 0.
	if [ "$1" -eq 2 ] || { [ "$1" -eq 1 ] && [ "$STATUS" -ne 2 ]; }; then
		STATUS=$1
	fi
}

# 1. Forbidden terms in the working tree.
if [ -n "$TERMS" ]; then
	code=0
	"$SCRIPTS/scan-forbidden.sh" --tree-only --repo "$REPO" "$TERMS" || code=$?
	note "$code"
else
	echo "privacy check: no term list (AGENT_MONITOR_FORBIDDEN_TERMS is not set), so terms are not scanned"
fi

# 2. The private theme pack.
if [ -z "$PACK" ]; then
	echo "privacy check: no private theme (AGENT_MONITOR_PRIVATE_THEME is not set), so no theme files are compared"
	exit "$STATUS"
fi
if [ ! -d "$PACK" ] || [ ! -r "$PACK" ]; then
	echo "privacy-check: cannot read the private theme folder (AGENT_MONITOR_PRIVATE_THEME)" >&2
	exit 2
fi
PACK_REAL="$(cd "$PACK" && pwd -P)"
case "$PACK_REAL/" in
"$REPO_REAL"/*)
	echo "privacy-check: the private theme folder must live outside the repository" >&2
	exit 2
	;;
esac
case "$REPO_REAL/" in
"$PACK_REAL"/*)
	echo "privacy-check: the private theme folder must not contain the repository" >&2
	exit 2
	;;
esac

WORK="$(mktemp -d "${TMPDIR:-/tmp}/privacy-check.XXXXXX")"
# One work folder per run, removed only when this run ends. A signal must
# END the run (a trap that only cleans up lets a shell go on running with
# its work folder gone: the hits file is then missing and the count empty).
trap 'rm -rf "$WORK"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# The private files, without the pack's own git folder.
find "$PACK_REAL" -name .git -prune -o -type f -print >"$WORK/private"
private="$(grep -c . "$WORK/private" || true)"
private="${private:-0}"

# Contents to look for (kept in the work folder only, never printed):
#   same   - the git object ids of the non-empty private files;
#   lines  - every line of 40 or more characters (spaces around it left
#            out) of a .json or .css file, and of a drawing's path data;
#   flat   - each drawing's path data of 40 or more characters with every
#            run of white space made one space (for copies wrapped
#            differently).
: >"$WORK/same"
: >"$WORK/lines"
: >"$WORK/flat"
while IFS= read -r f; do
	[ -s "$f" ] || continue
	git hash-object --no-filters -- "$f" >>"$WORK/same"
	case "$f" in
	*.json | *.css | *.JSON | *.CSS)
		# The two @media rules the format allows say nothing private, and
		# every stylesheet may hold them.
		tr -d '\r' <"$f" | awk '
			{ sub(/^[[:space:]]+/, ""); sub(/[[:space:]]+$/, "") }
			/^@media[[:space:]]*\([[:space:]]*prefers-reduced-motion[[:space:]]*:[[:space:]]*(reduce|no-preference)[[:space:]]*\)[[:space:]]*\{?$/ { next }
			length($0) >= 40 { print }' >>"$WORK/lines"
		;;
	*.svg | *.SVG)
		tr -d '\r' <"$f" | awk -v lines="$WORK/lines" -v flat="$WORK/flat" '
			{ text = text $0 "\n" }
			END {
				s = text
				while (match(s, /[[:space:]]d[[:space:]]*=[[:space:]]*("[^"]*"|\047[^\047]*\047)/)) {
					v = substr(s, RSTART, RLENGTH)
					s = substr(s, RSTART + RLENGTH)
					sub(/^[^"\047]*["\047]/, "", v)
					v = substr(v, 1, length(v) - 1)
					n = split(v, part, "\n")
					for (i = 1; i <= n; i++) {
						l = part[i]
						sub(/^[[:space:]]+/, "", l); sub(/[[:space:]]+$/, "", l)
						if (length(l) >= 40) print l >> lines
					}
					gsub(/[[:space:]]+/, " ", v)
					sub(/^ /, "", v); sub(/ $/, "", v)
					if (length(v) >= 40) print v >> flat
				}
			}'
		;;
	esac
done <"$WORK/private"
sort -u "$WORK/same" -o "$WORK/same"
sort -u "$WORK/lines" -o "$WORK/lines"
sort -u "$WORK/flat" -o "$WORK/flat"

# mask hides forbidden terms in a file name that must be printed.
: >"$WORK/terms"
if [ -n "$TERMS" ] && [ -r "$TERMS" ]; then
	tr -d '\r' <"$TERMS" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' | grep -v -e '^#' -e '^$' >"$WORK/terms" || true
fi
mask() {
	if [ ! -s "$WORK/terms" ]; then
		cat
		return
	fi
	awk -v list="$WORK/terms" '
		BEGIN { while ((getline t < list) > 0) terms[++n] = tolower(t) }
		{
			line = $0
			for (i = 1; i <= n; i++) {
				out = ""; rest = line
				while ((p = index(tolower(rest), terms[i])) > 0) {
					out = out substr(rest, 1, p - 1) "***"
					rest = substr(rest, p + length(terms[i]))
				}
				line = out rest
			}
			print line
		}'
}

HITS="$WORK/hits"
: >"$HITS"
cd "$REPO"
git ls-files -z --cached --others --exclude-standard | tr '\0' '\n' >"$WORK/files"
files=0
while IFS= read -r f; do
	[ -f "$f" ] || continue
	files=$((files + 1))
	shown="$(printf '%s' "$f" | mask)"
	if [ -s "$WORK/same" ] && grep -q -x -F -- "$(git hash-object --no-filters -- "$f")" "$WORK/same"; then
		printf 'tree: %s: the same content as a file of the private theme\n' "$shown" >>"$HITS"
		continue
	fi
	n=""
	if [ -s "$WORK/lines" ]; then
		n="$(LC_ALL=C grep -n -I -F -f "$WORK/lines" -- "$f" 2>/dev/null | cut -d: -f1 | tr '\n' ' ' | sed 's/ $//')" || true
	fi
	if [ -n "$n" ]; then
		printf 'tree: %s: line %s\n' "$shown" "$n" >>"$HITS"
	elif [ -s "$WORK/flat" ] && LC_ALL=C grep -I -q . -- "$f" 2>/dev/null &&
		tr -s '[:space:]' ' ' <"$f" | LC_ALL=C grep -q -F -f "$WORK/flat"; then
		printf 'tree: %s: path data of a private drawing, spread over other lines\n' "$shown" >>"$HITS"
	fi
done <"$WORK/files"

# The work folder must still be here: never read a missing file as "no hits".
[ -f "$HITS" ] || { echo "privacy-check: its work folder vanished while it ran" >&2; exit 2; }
found="$(grep -c . "$HITS" || true)"
case "$found" in
'' | *[!0-9]*) echo "privacy-check: could not count its hits" >&2; exit 2 ;;
esac
if [ "$found" -gt 0 ]; then
	cat "$HITS"
	echo "privacy-check: $found place(s) hold content of the private theme ($private private files compared with $files files of the working tree)." >&2
	note 1
else
	echo "privacy check: no content of the private theme in the working tree ($private private files compared with $files files)."
fi
exit "$STATUS"
